import type { Locale } from './i18n.js';
import { formatSessionTimestamp } from './recording-timestamp.js';
import type { Translate } from './ui.js';

export type RecordingEntry = {
  id: string;
  device_id: string;
  device_name?: string | null;
  device_sn?: string | null;
  session_id: number;
  attribute: number;
  revision: number;
  expected_size: number;
  actual_size: number | null;
  media?: { container: string | null; codec: string | null; duration_ms: number | null };
  timing?: { duration_ms: number | null; discovered_at: string; synced_at: string | null };
  created_at: string;
  synced_at: string | null;
  status: string;
  deletion_status?: string;
  error_code?: string | null;
};

export type RecordingPage = { items: RecordingEntry[]; total_count: number; next_cursor: string | null };

export function recordingTitle(file: RecordingEntry, locale: Locale, t: Translate): string {
  const time = formatSessionTimestamp(file.session_id, locale);
  return time === '—' ? t('Recording {reference}', { reference: file.id.slice(-8) }) : time;
}

export function playableFormat(file: RecordingEntry): 'wav' | 'lc3' | null {
  const container = file.media?.container?.toLowerCase();
  if (container === 'wav') return 'wav';
  if (container === 'lc3' || (!container && file.attribute === 0)) return 'lc3';
  return null;
}

export function canReadRecording(file: RecordingEntry): boolean {
  return file.status === 'synced' && (file.deletion_status === undefined || file.deletion_status === 'active');
}

/** Operators act on four recording states; a conflicting copy reads as failed. */
export type RecordingStatus = 'pending' | 'syncing' | 'synced' | 'failed';

export function recordingStatus(status: string): RecordingStatus {
  return status === 'pending' || status === 'syncing' || status === 'synced' ? status : 'failed';
}

export function recordingStatusLabel(status: RecordingStatus): 'Pending' | 'Syncing' | 'Synced' | 'Failed' {
  return status === 'pending' ? 'Pending' : status === 'syncing' ? 'Syncing' : status === 'synced' ? 'Synced' : 'Failed';
}

export function formatRecordingSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export function formatRecordingDuration(milliseconds: number | null | undefined): string {
  if (!milliseconds || !Number.isFinite(milliseconds) || milliseconds <= 0) return '—';
  const seconds = Math.max(1, Math.round(milliseconds / 1000));
  const pair = (number: number) => String(number).padStart(2, '0');
  // Always HH:MM:SS so durations line up in a table column.
  return `${pair(Math.floor(seconds / 3600))}:${pair(Math.floor(seconds / 60) % 60)}:${pair(seconds % 60)}`;
}
