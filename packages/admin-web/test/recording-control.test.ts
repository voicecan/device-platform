import assert from 'node:assert/strict';
import test from 'node:test';
import { recordingModeControl, recordingPrimaryControl, recordingResultMessage, recordingSegmentDurationSupported, recordingSegmentLabel, recordingSegmentOptions, waitForRecordingCommand } from '../src/recording-control.js';

test('recording mode uses current microphone settings and refuses unknown settings', () => {
  assert.deepEqual(recordingModeControl('lookback', { microphone_mode: 2, microphone_gain_db: 17 }), { kind: 'recording_mode', mode: 'lookback', microphoneMode: 2, microphoneGainDb: 17 });
  assert.deepEqual(recordingModeControl('lookback', { microphone_mode: 3, microphone_gain_db: 17 }), { kind: 'recording_mode', mode: 'lookback', microphoneMode: 3, microphoneGainDb: 17 });
  for (const status of [{ microphone_mode: null, microphone_gain_db: 3 }, { microphone_mode: 0, microphone_gain_db: null }, { microphone_mode: 4, microphone_gain_db: 2 }, { microphone_mode: 0, microphone_gain_db: 32 }]) assert.throws(() => recordingModeControl('smart_capture', status), /RECORDING_SETTINGS_UNAVAILABLE/);
});

test('segment selector supports the reviewed runtime and only Start sends the selected minutes', () => {
  assert.equal(recordingSegmentDurationSupported, true);
  assert.deepEqual([...recordingSegmentOptions], [0, 15, 30, 45, 60]);
  assert.equal(recordingSegmentLabel(0), 'No auto-splitting');
  assert.equal(recordingSegmentLabel(45), '45 minutes');
  assert.deepEqual(recordingPrimaryControl('start'), { kind: 'recording', action: 'start', maxDurationMinutes: 0 });
  for (const minutes of recordingSegmentOptions) {
    assert.deepEqual(recordingPrimaryControl('start', minutes), { kind: 'recording', action: 'start', maxDurationMinutes: minutes });
    for (const action of ['stop', 'resume'] as const) assert.deepEqual(recordingPrimaryControl(action, minutes), { kind: 'recording', action });
  }
});

test('recording confirmation waits through dispatch and running before succeeding', async () => {
  const statuses = ['dispatched', 'running', 'succeeded']; const reads: string[] = [];
  const result = await waitForRecordingCommand({ id: 'cmd-1', status: 'queued', error_code: null }, async (id) => { reads.push(id); return { id, status: statuses.shift()!, error_code: null }; }, new AbortController().signal, { pause: async () => undefined });
  assert.equal(result.status, 'succeeded'); assert.deepEqual(reads, ['cmd-1', 'cmd-1', 'cmd-1']);
});

test('recording failures and pending deadlines never become success notices', async () => {
  for (const status of ['failed', 'expired']) await assert.rejects(waitForRecordingCommand({ id: 'cmd', status, error_code: 'DEVICE_RESULT_05' }, async () => { throw new Error('not reached'); }, new AbortController().signal), /DEVICE_RESULT_05/);
  await assert.rejects(waitForRecordingCommand({ id: 'cmd', status: 'running', error_code: null }, async () => { throw new Error('not reached'); }, new AbortController().signal, { timeoutMs: 0 }), /RECORDING_COMMAND_PENDING/);
  await assert.rejects(waitForRecordingCommand({ id: 'cmd', status: 'running', error_code: null }, async () => { throw new Error('not reached'); }, new AbortController().signal, { timeoutMs: 0, pendingErrorCode: 'DEVICE_COMMAND_PENDING' }), /DEVICE_COMMAND_PENDING/);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(waitForRecordingCommand({ id: 'cmd', status: 'queued', error_code: null }, async () => { throw new Error('not reached'); }, abort.signal), { name: 'AbortError' });
  assert.match(recordingResultMessage('DEVICE_RESULT_02'), /USB disk/);
  assert.match(recordingResultMessage('DEVICE_RESULT_02', true), /noise reduction/);
});

test('every device recording result code becomes actionable copy', () => {
  assert.match(recordingResultMessage('DEVICE_RESULT_06'), /authorize/);
  assert.match(recordingResultMessage('DEVICE_RESULT_01'), /storage/);
  assert.match(recordingResultMessage('DEVICE_RESULT_04'), /already recording/);
  assert.match(recordingResultMessage('DEVICE_RESULT_07'), /rejected the recording command/);
  assert.match(recordingResultMessage('DEVICE_RESULT_AB'), /rejected the recording command/);
  assert.match(recordingResultMessage('RESPONSE_MISMATCH'), /firmware/);
  assert.match(recordingResultMessage('RESPONSE_INCOMPLETE'), /firmware/);
  assert.match(recordingResultMessage('GATT_OPERATION_TIMEOUT'), /Bluetooth/);
  assert.match(recordingResultMessage('DEVICE_DISCONNECTED'), /Reconnect/);
  assert.equal(recordingResultMessage('SOMETHING_ELSE'), 'SOMETHING_ELSE');
});
