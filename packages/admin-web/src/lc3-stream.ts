import { LC3Decoder } from '@caitun/lc3';
import wasmUrl from '@caitun/lc3/wasm/lc3-wasm.wasm?url';
import { parseLc3Header, type Lc3Header } from './lc3-format.js';

export function recordingContentPath(fileId: string): string {
  return `/api/v1/files/${encodeURIComponent(fileId)}/content`;
}

class ByteReader {
  #chunk: Uint8Array | undefined;
  #offset = 0;

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  async readExact(length: number): Promise<Uint8Array> {
    const output = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      if (!this.#chunk || this.#offset >= this.#chunk.byteLength) {
        const { value, done } = await this.reader.read();
        if (done) throw new Error('The recording ended before all audio data arrived.');
        this.#chunk = value;
        this.#offset = 0;
        continue;
      }
      const count = Math.min(length - filled, this.#chunk.byteLength - this.#offset);
      output.set(this.#chunk.subarray(this.#offset, this.#offset + count), filled);
      this.#offset += count;
      filled += count;
    }
    return output;
  }

  async cancel(): Promise<void> {
    await this.reader.cancel().catch(() => {});
  }
}

async function openRange(fileId: string, start: number, end: number | undefined, signal: AbortSignal) {
  const response = await fetch(recordingContentPath(fileId), {
    headers: { range: `bytes=${start}-${end ?? ''}` },
    signal,
  });
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') ?? '');
  const size = Number(range?.[3]);
  const rangeEnd = Number(range?.[2]);
  if (response.status !== 206 || !response.body || !range || Number(range[1]) !== start ||
      !Number.isSafeInteger(size) || rangeEnd !== Math.min(end ?? size - 1, size - 1) || rangeEnd < start) {
    await response.body?.cancel().catch(() => {});
    if ([401, 403, 404].includes(response.status)) throw new Error('This recording is no longer available.');
    throw new Error('Audio range requests are not supported.');
  }
  return { reader: new ByteReader(response.body.getReader()), size, length: rangeEnd - start + 1 };
}

async function readPrefix(fileId: string, bytes: number, signal: AbortSignal) {
  const { reader, size, length } = await openRange(fileId, 0, bytes - 1, signal);
  try {
    return { bytes: await reader.readExact(length), size };
  } finally {
    await reader.cancel();
  }
}

export async function fetchLc3Header(fileId: string, signal: AbortSignal): Promise<Lc3Header> {
  let prefix = await readPrefix(fileId, 18, signal);
  if (prefix.bytes.length === 18) {
    const length = new DataView(prefix.bytes.buffer, prefix.bytes.byteOffset, prefix.bytes.byteLength).getUint16(2, true);
    if (length > 18 && length <= 256 && length <= prefix.size) prefix = await readPrefix(fileId, length, signal);
  }
  const header = parseLc3Header(prefix.bytes, prefix.size);
  if (header.frameCount <= 0) throw new Error('This recording contains no playable audio.');
  return header;
}

export async function createLc3Decoders(header: Lc3Header): Promise<LC3Decoder[]> {
  const results = await Promise.allSettled(Array.from({ length: header.channels }, () => LC3Decoder.create({
    sampleRate: header.sampleRate,
    frameDurationUs: header.frameDurationUs,
    bitrate: header.bitrate / header.channels,
    frameBytes: header.frameBytes,
    locateFile: () => wasmUrl,
  })));
  const decoders = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  if (decoders.length !== header.channels) {
    for (const decoder of decoders) decoder.close();
    throw new Error('The audio decoder could not start.');
  }
  return decoders;
}

export async function* readLc3Frames(fileId: string, header: Lc3Header, decoders: readonly LC3Decoder[], signal: AbortSignal, startFrame = 0) {
  const offset = header.dataOffset + startFrame * (header.blockBytes + 2);
  const { reader, size } = await openRange(fileId, offset, undefined, signal);
  try {
    if (size !== header.fileSize) throw new Error('This recording changed. Try again.');
    for (let index = startFrame; index < header.frameCount; index += 1) {
      signal.throwIfAborted();
      const length = await reader.readExact(2);
      const blockLength = length[0]! | (length[1]! << 8);
      if (blockLength !== header.blockBytes) throw new Error('The recording contains an invalid audio frame.');
      const block = await reader.readExact(blockLength);
      signal.throwIfAborted();
      yield decoders.map((decoder, channel) => decoder.decode(block.subarray(channel * header.frameBytes, (channel + 1) * header.frameBytes)));
    }
  } finally {
    await reader.cancel();
  }
}
