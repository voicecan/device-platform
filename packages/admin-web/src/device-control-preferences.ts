import { recordingSegmentOptions } from './recording-control.js';

export const AUTO_SHUTDOWN_INTERVALS = ['never', '15min', '30min', '1h', '5h'] as const;
export type AutoShutdownInterval = (typeof AUTO_SHUTDOWN_INTERVALS)[number];

export const DEFAULT_AUTO_SHUTDOWN_INTERVAL: AutoShutdownInterval = '30min';
export const DEFAULT_RECORDING_SEGMENT_MINUTES = 30;

export type DeviceControlPreferences = {
  autoShutdownInterval?: AutoShutdownInterval;
  recordingSegmentMinutes?: number;
  updatedAt?: string;
};

type PreferenceStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function browserStorage(): PreferenceStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function isAutoShutdownInterval(value: unknown): value is AutoShutdownInterval {
  return typeof value === 'string' && (AUTO_SHUTDOWN_INTERVALS as readonly string[]).includes(value);
}

function isRecordingSegmentMinutes(value: unknown): value is number {
  return typeof value === 'number' && (recordingSegmentOptions as readonly number[]).includes(value);
}

export function deviceControlPreferencesKey(deviceId: string): string {
  return `voicecan.device.control-preferences.v1.${encodeURIComponent(deviceId)}`;
}

/** Last successfully applied control values, scoped to one device. */
export function readDeviceControlPreferences(deviceId: string, storage: PreferenceStorage | undefined = browserStorage()): DeviceControlPreferences {
  if (!deviceId || !storage) return {};
  try {
    const raw = storage.getItem(deviceControlPreferencesKey(deviceId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const value = parsed as Record<string, unknown>;
    const preferences: DeviceControlPreferences = {};
    if (isAutoShutdownInterval(value.autoShutdownInterval)) preferences.autoShutdownInterval = value.autoShutdownInterval;
    if (isRecordingSegmentMinutes(value.recordingSegmentMinutes)) preferences.recordingSegmentMinutes = value.recordingSegmentMinutes;
    if (typeof value.updatedAt === 'string') preferences.updatedAt = value.updatedAt;
    return preferences;
  } catch {
    return {};
  }
}

export function saveDeviceControlPreferences(deviceId: string, patch: { autoShutdownInterval?: AutoShutdownInterval; recordingSegmentMinutes?: number }, storage: PreferenceStorage | undefined = browserStorage()): DeviceControlPreferences {
  const current = readDeviceControlPreferences(deviceId, storage);
  const next: DeviceControlPreferences = { ...current, updatedAt: new Date().toISOString() };
  if (patch.autoShutdownInterval !== undefined) next.autoShutdownInterval = patch.autoShutdownInterval;
  if (patch.recordingSegmentMinutes !== undefined) next.recordingSegmentMinutes = patch.recordingSegmentMinutes;
  try {
    storage?.setItem(deviceControlPreferencesKey(deviceId), JSON.stringify(next));
  } catch {
    // Local persistence is best-effort; the device remains authoritative.
  }
  return next;
}
