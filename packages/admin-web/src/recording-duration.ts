import { useEffect, useEffectEvent, useState } from 'react';
import { fetchLc3Header } from './lc3-stream.js';
import { canReadRecording, playableFormat, type RecordingEntry } from './recording-entry.js';

export function reportedDuration(file: RecordingEntry): number | undefined {
  return file.timing?.duration_ms ?? file.media?.duration_ms ?? undefined;
}

export function canReadDurationFromHeader(file: RecordingEntry): boolean {
  return canReadRecording(file) && playableFormat(file) === 'lc3';
}

export function useRecordingDurations(files: RecordingEntry[] | undefined) {
  const [durations, setDurations] = useState<ReadonlyMap<string, number>>(new Map());
  const readMissing = useEffectEvent(async (entries: RecordingEntry[], signal: AbortSignal) => {
    const queue = entries.filter((file) => !reportedDuration(file) && canReadDurationFromHeader(file) && !durations.has(file.id));
    const readNext = async () => {
      while (queue.length && !signal.aborted) {
        const file = queue.shift()!;
        try {
          const header = await fetchLc3Header(file.id, signal);
          const minimumSize = header.dataOffset + header.frameCount * (header.blockBytes + 2);
          if (signal.aborted || minimumSize > header.fileSize) continue;
          const milliseconds = Math.round(header.durationSeconds * 1000);
          setDurations((previous) => new Map(previous).set(file.id, milliseconds));
        } catch {
          // An unavailable or unsupported header leaves the duration unknown.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, readNext));
  });

  useEffect(() => {
    if (!files?.length) return;
    const controller = new AbortController();
    void readMissing(files, controller.signal);
    return () => controller.abort();
  }, [files]);

  return durations;
}
