export const recordingPageSize = 25;

export type RecordingFilters = {
  device: string;
  status: string;
  after: string;
  before: string;
  search: string;
  sort: 'recorded_desc' | 'recorded_asc' | 'received_desc' | 'duration_desc' | 'duration_asc';
};

export const initialRecordingFilters: RecordingFilters = {
  device: '', status: '', after: '', before: '', search: '', sort: 'recorded_desc',
};
const filterKeys = Object.keys(initialRecordingFilters) as (keyof RecordingFilters)[];

export function readRecordingFilters(params: URLSearchParams): RecordingFilters {
  const sort = params.get('recording_sort');
  const devicePage = params.get('view') === 'devices' && params.get('device_page') === 'recordings';
  return {
    device: (devicePage ? params.get('device') : params.get('recording_device')) ?? '',
    status: params.get('recording_status') ?? '',
    after: params.get('recording_after') ?? '',
    before: params.get('recording_before') ?? '',
    search: (params.get('recording_search') ?? '').slice(0, 128),
    sort: sort === 'recorded_asc' || sort === 'received_desc' || sort === 'duration_desc' || sort === 'duration_asc' ? sort : 'recorded_desc',
  };
}

export function writeRecordingFilters(params: URLSearchParams, filters: RecordingFilters): void {
  for (const key of filterKeys) {
    const name = 'recording_' + key;
    const value = filters[key];
    if (value && value !== initialRecordingFilters[key]) params.set(name, value);
    else params.delete(name);
  }
}

function dayBoundary(value: string, nextDay = false): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00');
  if (nextDay) date.setDate(date.getDate() + 1);
  const timestamp = date.getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function recordingListPath({ device, status, after, before, search, sort, cursor }: RecordingFilters & { cursor: string }): string {
  const params = new URLSearchParams({ limit: String(recordingPageSize), sort });
  if (device) params.set('device_id', device);
  if (status) params.set('status', status);
  if (search.trim()) params.set('search', search.trim());
  if (cursor) params.set('cursor', cursor);
  const start = dayBoundary(after);
  const end = dayBoundary(before, true);
  if (start !== null) params.set('recorded_after', String(start));
  if (end !== null) params.set('recorded_before', String(end));
  return '/files?' + params;
}

export function recordingWorkspaceLink(view: 'files' | 'open-platform', filters: RecordingFilters, recordingId?: string): string {
  const scoped = view === 'files' && Boolean(filters.device);
  const params = new URLSearchParams(scoped ? { view: 'devices', device: filters.device, device_page: 'recordings' } : { view });
  writeRecordingFilters(params, scoped ? { ...filters, device: '' } : filters);
  if (recordingId) params.set('analyze_recording', recordingId);
  return '/admin?' + params;
}
