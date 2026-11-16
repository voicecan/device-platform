import { open } from 'node:fs/promises';
import { parseLc3Header } from '@voicecan/server-client/recording-media';
import type { Database, SqlStatement } from './database.js';
import type { S3ImmutableStorage } from './s3-storage.js';
import type { FilesystemStorage } from './storage.js';

type StoredRecording = { id: string; storage_locator: string; actual_size: number | string };
const baseHeaderBytes = 18;
const maximumHeaderBytes = 256;

async function readDuration(file: StoredRecording, storage: FilesystemStorage, s3: S3ImmutableStorage | null): Promise<number | null> {
  const size = Number(file.actual_size);
  const locator = file.storage_locator;
  if (!Number.isSafeInteger(size) || size < baseHeaderBytes) return null;
  try {
    const readHeader = async (length: number): Promise<Buffer> => {
      const buffer = Buffer.alloc(length);
      if (locator.startsWith('s3:')) {
        const stream = await s3?.open(locator, { start: 0, end: length - 1 });
        if (!stream) throw new Error('Recording storage is unavailable');
        let offset = 0;
        for await (const chunk of stream) {
          const count = Math.min(chunk.length, length - offset);
          buffer.set(chunk.subarray(0, count), offset);
          offset += count;
          if (offset === length) break;
        }
        return buffer.subarray(0, offset);
      }
      const handle = await open(storage.resolveLocator(locator), 'r');
      try {
        if ((await handle.stat()).size !== size) throw new Error('Recording size changed');
        const { bytesRead } = await handle.read(buffer, 0, length, 0);
        return buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    };
    let bytes = await readHeader(baseHeaderBytes);
    if (bytes.length < baseHeaderBytes) return null;
    const headerSize = bytes.readUInt16LE(2);
    if (headerSize > maximumHeaderBytes || headerSize > size) return null;
    if (headerSize > baseHeaderBytes) bytes = await readHeader(headerSize);
    const header = parseLc3Header(bytes, size);
    const minimumSize = header.dataOffset + header.frameCount * (header.blockBytes + 2);
    return header.frameCount > 0 && minimumSize <= size ? Math.round(header.durationSeconds * 1000) : null;
  } catch {
    return null;
  }
}

export async function fillMissingRecordingDurations(
  db: Database, storage: FilesystemStorage, s3: S3ImmutableStorage | null, where: string, params: unknown[],
): Promise<void> {
  let lastId = '';
  for (;;) {
    const files = await db.all<StoredRecording>(`SELECT f.id,f.storage_locator,f.actual_size
      FROM recording_files f JOIN devices d ON d.id=f.device_id
      WHERE ${where} AND f.id>? AND f.status='synced' AND f.deletion_status='active'
        AND f.duration_ms IS NULL AND f.storage_locator IS NOT NULL
        AND (LOWER(f.media_container)='lc3' OR (COALESCE(f.media_container,'')='' AND f.attribute=0))
      ORDER BY f.id LIMIT 8`, [...params, lastId]);
    if (!files.length) return;
    const updates = await Promise.all(files.map(async (file): Promise<SqlStatement | null> => {
      const duration = await readDuration(file, storage, s3);
      if (!duration) return null;
      return {
        sql: `UPDATE recording_files SET duration_ms=? WHERE id=? AND storage_locator=? AND status='synced'
          AND deletion_status='active' AND duration_ms IS NULL AND EXISTS (
            SELECT 1 FROM recording_files f JOIN devices d ON d.id=f.device_id WHERE f.id=recording_files.id AND ${where}
          )`,
        params: [duration, file.id, file.storage_locator, ...params],
      };
    }));
    const statements = updates.filter((update) => update !== null);
    if (statements.length) await db.batch(statements);
    lastId = files.at(-1)!.id;
  }
}
