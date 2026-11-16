import assert from 'node:assert/strict';
import test from 'node:test';
import { initialRecordingFilters, readRecordingFilters, recordingListPath, recordingWorkspaceLink, writeRecordingFilters } from '../src/recording-query.js';
test('recording filters preserve device scope and encode opaque cursor independently',()=>{
 const path=recordingListPath({...initialRecordingFilters,device:'dev_a',status:'synced',after:'2026-10-04',before:'2026-10-04',search:'SN & 2',cursor:'next+cursor='});
 const url=new URL(path,'http://localhost');
 assert.equal(url.searchParams.get('device_id'),'dev_a');
 assert.equal(url.searchParams.get('cursor'),'next+cursor=');
 assert.equal(url.searchParams.get('search'),'SN & 2');
 assert.equal(Number(url.searchParams.get('recorded_after')),new Date('2026-10-04T00:00:00').getTime());
 assert.equal(Number(url.searchParams.get('recorded_before')),new Date('2026-10-05T00:00:00').getTime());
 assert.equal(url.searchParams.has('from'), false);
 assert.equal(url.searchParams.get('sort'),'recorded_desc');
 assert.equal(url.searchParams.get('limit'),'25');
});

test('single-recording handoff restores the selected file and the library filters', () => {
  const filters = { ...initialRecordingFilters, device: 'dev_a', before: '2026-10-04', search: 'SN & 2' };
  const setup = new URL(recordingWorkspaceLink('open-platform', filters, 'file_a'), 'http://localhost');
  const returned = new URL(recordingWorkspaceLink('files', readRecordingFilters(setup.searchParams), setup.searchParams.get('analyze_recording')!), setup);
  assert.equal(returned.searchParams.get('view'), 'devices');
  assert.equal(returned.searchParams.get('device'), 'dev_a');
  assert.equal(returned.searchParams.get('device_page'), 'recordings');
  assert.equal(returned.searchParams.get('analyze_recording'), 'file_a');
  assert.deepEqual(readRecordingFilters(returned.searchParams), filters);
});

test('recording filters use the device workspace scope when the URL carries another device filter', () => {
  const params = new URLSearchParams('view=devices&device=dev_a&device_page=recordings&recording_device=dev_b');
  const filters = readRecordingFilters(params);
  const path = new URL(recordingListPath({ ...filters, cursor: '' }), 'http://localhost');
  assert.equal(path.searchParams.get('device_id'), 'dev_a');
});

test('duration sorting survives URL restoration and reaches the filtered files API', () => {
  for (const sort of ['duration_asc', 'duration_desc'] as const) {
    const filters = { ...initialRecordingFilters, device: 'dev_a', status: 'synced', sort };
    const url = new URLSearchParams();
    writeRecordingFilters(url, filters);
    assert.deepEqual(readRecordingFilters(url), filters);
    const query = new URL(recordingListPath({ ...readRecordingFilters(url), cursor: 'next' }), 'http://localhost').searchParams;
    assert.equal(query.get('sort'), sort);
    assert.equal(query.get('status'), 'synced');
    assert.equal(query.get('cursor'), 'next');
  }
});
