import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_AUTO_SHUTDOWN_INTERVAL, DEFAULT_RECORDING_SEGMENT_MINUTES, readDeviceControlPreferences, saveDeviceControlPreferences } from '../src/device-control-preferences.js';

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}

test('new device control cards default to 30 minutes for auto shutdown and segmentation', () => {
  const storage = new MemoryStorage();
  assert.equal(DEFAULT_AUTO_SHUTDOWN_INTERVAL, '30min');
  assert.equal(DEFAULT_RECORDING_SEGMENT_MINUTES, 30);
  assert.deepEqual(readDeviceControlPreferences('dev-1', storage), {});
});

test('successful control updates are saved per device and merged', () => {
  const storage = new MemoryStorage();
  const first = saveDeviceControlPreferences('dev-1', { autoShutdownInterval: '1h' }, storage);
  assert.equal(first.autoShutdownInterval, '1h');
  assert.match(String(first.updatedAt), /^\d{4}-\d{2}-\d{2}T/);

  saveDeviceControlPreferences('dev-1', { recordingSegmentMinutes: 45 }, storage);
  const merged = readDeviceControlPreferences('dev-1', storage);
  assert.equal(merged.autoShutdownInterval, '1h');
  assert.equal(merged.recordingSegmentMinutes, 45);
  assert.equal(typeof merged.updatedAt, 'string');
  assert.deepEqual(readDeviceControlPreferences('dev-2', storage), {});
});

test('invalid or stale local preferences never override defaults', () => {
  const storage = new MemoryStorage();
  storage.setItem('voicecan.device.control-preferences.v1.dev-1', '{bad json');
  assert.deepEqual(readDeviceControlPreferences('dev-1', storage), {});

  storage.setItem('voicecan.device.control-preferences.v1.dev-1', JSON.stringify({ autoShutdownInterval: '2h', recordingSegmentMinutes: 12 }));
  assert.deepEqual(readDeviceControlPreferences('dev-1', storage), {});
});

test('storage failures are best-effort', () => {
  const storage = {
    getItem(): string | null { throw new Error('unavailable'); },
    setItem(): void { throw new Error('unavailable'); },
  };
  assert.deepEqual(readDeviceControlPreferences('dev-1', storage), {});
  assert.doesNotThrow(() => saveDeviceControlPreferences('dev-1', { autoShutdownInterval: '30min' }, storage));
});
