import { waveHeader, writeWaveFrame } from '@voicecan/server-client/recording-media';
import { createLc3Decoders, fetchLc3Header, readLc3Frames } from './lc3-stream.js';

type SaveFilePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

export function waveSavePicker(): SaveFilePicker | undefined {
  const picker = (window as Window & { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
  return picker?.bind(window);
}

export async function saveWave(fileId: string, handle: FileSystemFileHandle, signal: AbortSignal, progress: (percent: number) => void): Promise<void> {
  const header = await fetchLc3Header(fileId, signal);
  const wave = waveHeader(header.sampleRate, header.channels, header.totalSamples);
  const decoders = await createLc3Decoders(header);
  let writer: FileSystemWritableFileStream | undefined;
  try {
    signal.throwIfAborted();
    writer = await handle.createWritable();
    await writer.write(wave);
    const chunk = new ArrayBuffer(header.frameSamples * header.channels * 2 * 64);
    const view = new DataView(chunk);
    let offset = 0;
    let samples = 0;
    for await (const frame of readLc3Frames(fileId, header, decoders, signal)) {
      const count = Math.min(header.frameSamples, header.totalSamples - samples);
      offset = writeWaveFrame(view, offset, frame, count);
      samples += count;
      if (offset === chunk.byteLength) {
        await writer.write(chunk);
        offset = 0;
        progress(Math.min(99, Math.floor(samples / header.totalSamples * 100)));
      }
    }
    if (offset) await writer.write(new Uint8Array(chunk, 0, offset));
    signal.throwIfAborted();
    await writer.close();
    writer = undefined;
    progress(100);
  } finally {
    if (writer) await writer.abort().catch(() => {});
    for (const decoder of decoders) decoder.close();
  }
}
