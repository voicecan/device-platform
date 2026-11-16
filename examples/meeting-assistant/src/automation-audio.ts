import { createReadStream } from 'node:fs';
import { open, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { LC3Decoder } from '@caitun/lc3';
import type { RecordingFile } from '@voicecan/contracts';
import { parseLc3Header, waveHeader, writeWaveFrame, type Lc3Header } from '@voicecan/server-client/recording-media';

export type AudioPart = { path: string; start: number; end: number | null };
export const maxTranscriptionBytes = 24_000_000;

async function readHeader(path: string, size: number): Promise<Lc3Header> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(size, 256));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return parseLc3Header(buffer.subarray(0, bytesRead), size);
  } finally {
    await handle.close();
  }
}

let wasmUrl: Promise<string> | undefined;
async function nodeDecoders(header: Lc3Header): Promise<LC3Decoder[]> {
  wasmUrl ??= readFile(new URL(import.meta.resolve('@caitun/lc3/wasm/lc3-wasm.wasm'))).then((wasm) =>
    'data:application/wasm;base64,' + wasm.toString('base64'));
  const url = await wasmUrl;
  const decoders: LC3Decoder[] = [];
  try {
    for (let channel = 0; channel < header.channels; channel += 1) {
      decoders.push(await LC3Decoder.create({
        sampleRate: header.sampleRate, frameDurationUs: header.frameDurationUs,
        frameBytes: header.frameBytes, bitrate: header.bitrate / header.channels, locateFile: () => url,
      }));
    }
    return decoders;
  } catch (error) {
    for (const decoder of decoders) decoder.close();
    throw error;
  }
}

async function* decodedFrames(path: string, header: Lc3Header, decoders: LC3Decoder[]) {
  let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let frames = 0;
  const frameSize = header.blockBytes + 2;
  for await (const incoming of createReadStream(path, { start: header.dataOffset })) {
    const chunk = pending.length ? Buffer.concat([pending, incoming]) : incoming as Buffer;
    let offset = 0;
    while (offset + frameSize <= chunk.length) {
      if (chunk.readUInt16LE(offset) !== header.blockBytes) throw new Error('INVALID_LC3_FRAME');
      const start = offset + 2;
      yield decoders.map((decoder, channel) => {
        const channelOffset = start + channel * header.frameBytes;
        return decoder.decode(chunk.subarray(channelOffset, channelOffset + header.frameBytes));
      });
      if (++frames === header.frameCount) return;
      offset += frameSize;
    }
    pending = chunk.subarray(offset);
  }
  throw new Error('TRUNCATED_LC3_RECORDING');
}

export async function* audioParts(file: RecordingFile, path: string, directory: string, maxSeconds: number): AsyncGenerator<AudioPart> {
  const size = (await stat(path)).size;
  const duration = file.timing.duration_ms ?? file.media.duration_ms;
  if (duration !== null && duration > maxSeconds * 1000) throw new Error('RECORDING_TOO_LONG');
  if (file.media.container === 'wav') {
    if (size > maxTranscriptionBytes) throw new Error('WAV_UPLOAD_LIMIT');
    yield { path, start: 0, end: duration === null ? null : duration / 1000 };
    return;
  }
  if (file.media.container !== 'lc3' && (file.media.container || file.attribute !== 0)) throw new Error('UNSUPPORTED_AUDIO_FORMAT');
  const header = await readHeader(path, size);
  if (header.durationSeconds <= 0 || header.durationSeconds > maxSeconds) throw new Error('RECORDING_TOO_LONG_OR_EMPTY');
  const framesPerPart = Math.floor(60 * header.sampleRate / header.frameSamples);
  const decoders = await nodeDecoders(header);
  const frames = decodedFrames(path, header, decoders);
  try {
    for (let first = 0; first < header.frameCount; first += framesPerPart) {
      const last = Math.min(header.frameCount, first + framesPerPart);
      const startSample = first * header.frameSamples;
      const endSample = Math.min(header.totalSamples, last * header.frameSamples);
      const partPath = join(directory, 'part-' + first + '.wav');
      const handle = await open(partPath, 'wx', 0o600);
      try {
        await handle.writeFile(waveHeader(header.sampleRate, header.channels, endSample - startSample));
        const bytes = new ArrayBuffer(header.frameSamples * header.channels * 2 * 64);
        const view = new DataView(bytes);
        let offset = 0;
        for (let index = first; index < last; index += 1) {
          const frame = await frames.next();
          if (frame.done) throw new Error('TRUNCATED_LC3_RECORDING');
          const samples = Math.min(header.frameSamples, endSample - index * header.frameSamples);
          offset = writeWaveFrame(view, offset, frame.value, samples);
          if (offset === bytes.byteLength) {
            await handle.writeFile(new Uint8Array(bytes));
            offset = 0;
          }
        }
        if (offset) await handle.writeFile(new Uint8Array(bytes, 0, offset));
      } finally {
        await handle.close();
      }
      yield { path: partPath, start: startSample / header.sampleRate, end: endSample / header.sampleRate };
      await rm(partPath, { force: true });
    }
  } finally {
    await frames.return(undefined);
    for (const decoder of decoders) decoder.close();
  }
}
