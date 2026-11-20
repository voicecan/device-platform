import { displayDemoName } from './resource-labels.js';
import { errorCopy, LocaleContext } from './i18n.js';
import { connectionReading, connectionReport, type ConnectionReading } from './connection-reading.js';
import { advanceConnection, connectionAdvice, connectionErrorCode, stageLabels, type ConnectionEvent, type ConnectionStage } from './connection-diagnostics.js';
import { connectDeviceNetwork, type WifiSettings } from './connect-device-network.js';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { connectBoundDevice, type BluetoothDeviceHandle, type BoundDeviceMaintenance, type DeviceControl } from '@voicecan/device-connect-web';
import { api, apiBinary, errorMessage } from './api.js';
import { randomUuidV4 } from './random.js';
import { recordingModeControl, recordingPrimaryControl, recordingResultMessage, recordingSegmentDurationSupported, recordingSegmentLabel, recordingSegmentOptions, waitForRecordingCommand, type RecordingControlCommand } from './recording-control.js';
import { DEFAULT_AUTO_SHUTDOWN_INTERVAL, DEFAULT_RECORDING_SEGMENT_MINUTES, isAutoShutdownInterval, readDeviceControlPreferences, saveDeviceControlPreferences } from './device-control-preferences.js';
import { RecordingLibrary } from './recording-library.js';
import type { RecordingEntry } from './recording-entry.js';
import { devicePageUrl, type DevicePage } from './navigation.js';
import { deviceConnectionState, recordingSyncCounts } from './device-connection-state.js';
import { DeviceWifiDialog } from './device-wifi-dialog.js';
import { RecordingStorageNotice, useRecordingStorageCheck } from './setup-preflight.js';
import { bleChunkLadder, firmwareActionFor, firmwareErrorCopy, firmwareInstallBlocker, firmwareRefusalCopy, nextTransferSample, releaseNotesForLocale, transferPercent, usbBlocksFirmwareInstall, type TransferSample } from './firmware-transfer.js';
import { TransferRing } from './firmware-transfer-ring.js';
import { Button, DataTable, Field, Icon, Select, Toast, collectionOf, formatLocalDateTime, type Translate } from './ui.js';

type DeviceRow = Record<string, unknown>;
type BleInfo = { model: string; serialNumber: string; hardwareVersion: string; firmwareVersion: string };
type BleIdentity = { id?: string; name?: string };
type BleConnectOptions = { device?: BluetoothDeviceHandle; deviceId?: string; deviceName?: string; skipTimeSync?: boolean; allowPrompt?: boolean; silent?: boolean };
type ActiveTransfer = {
  file_id: string; expected_size: number; transferred_bytes: number | null; started_at: string;
  bytes_per_second: number | null; transport: string | null;
};
type SyncProgress = {
  device: { id: string; online: boolean; connection_epoch: number; claim_status: string; last_seen_at: string | null };
  summary: { total: number; pending: number; syncing: number; synced: number; failed: number; synced_bytes: number; round_total: number; round_completed: number };
  active_transfer: ActiveTransfer | null;
  sync_mode?: 'selected' | 'automatic';
};
type DeviceStatusSnapshot = {
  source: 'ws' | 'ble'; record_state: number | null; record_mode: number | null; microphone_mode: number | null; microphone_gain_db: number | null;
  usb_state: number | null; wifi_state: number | null; wifi_mode: number | null; relay_state: number | null; privacy_mode: boolean | null; earphone_recording: boolean | null;
  storage_total_kb: number | null; storage_free_kb: number | null; recording_hours: number | null; battery_state: string | null; battery_percent: number | null; battery_temperature_c: number | null; battery_voltage_mv: number | null; work_time_seconds: number | null; accumulated_work_time_seconds: number | null; status_updated_at: string | null; storage_updated_at: string | null; battery_updated_at: string | null; updated_at: string;
};
type FirmwareStage = 'idle' | 'checking' | 'ready' | 'transferring' | 'verifying' | 'rebooting' | 'done' | 'failed';
/** The firmware card offers the developer channel: that is where internal builds land. */
const firmwareChannel = 'production' as const;
/** Longest silence the server lane may sit in before the transfer counts as dead. */
const serverOtaStallMs = 30_000;
const bluetoothOtaTimeoutMs = 150_000;
/**
 * A transfer resumes from the offset the Device already stored, so an attempt
 * that fails is retried for as long as the offset keeps moving. The reviewed
 * core still aborts on the Device's Bluetooth heartbeat, which is why this is
 * needed on the browser side as well as in the server lane.
 */
const transferResumeAttempts = 24;
const transferStalledAttempts = 2;

function withTimeout<T>(work: Promise<T>, milliseconds: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => reject(new Error(message)), milliseconds);
    work.then((value) => { globalThis.clearTimeout(timer); resolve(value); },
      (error: unknown) => { globalThis.clearTimeout(timer); reject(error); });
  });
}
type OtaProgress = { active: boolean; command_id: string | null; version: string | null; total_bytes: number; transferred_bytes: number; percent: number; started_at: string | null; accepted?: boolean; phase?: 'waiting' | 'streaming' | 'verifying'; rate_bytes_per_second?: number; link?: 'wifi' | 'pan' | 'unknown' };

type DeviceStatusWorkspace = { device: DeviceRow; status: DeviceStatusSnapshot | null; auto_shutdown: { interval: string; updated_at: string | null } | null; refresh_available: boolean; polling_interval_seconds: number };
type BleSessionGrant = { device_id: string; serial_number: string; device_token: string; ble_service_uuid: string };
type FirmwareWorkspace = { device: DeviceRow; firmware: { id: string | number; version: string; hw_version: string; release_channel: 'production' | 'developer'; source: 'uploaded' | 'official'; release_notes: string; package_size: number; checksum: string; crc16: number; max_ble_chunk: number; is_required: boolean; published_at: string | null; up_to_date: boolean } };

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/'); const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB']; let size = value; let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size >= 10 || unit === 0 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

function formatSpeed(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) || value <= 0 ? '—' : `${formatBytes(value)}/s`;
}

function percentage(value: number | null | undefined): number | null {
  return value === null || value === undefined || !Number.isFinite(value) ? null : Math.max(0, Math.min(100, value));
}

function percentageLabel(value: number | null): string {
  if (value === null) return '—';
  if (value > 0 && value < 0.1) return '<0.1%';
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)}%`;
}

export function DeviceManagement({ deviceId, page, onSelectPage, t, canEdit, canRelease, canSync = true, onDevicesRefresh }: {
  deviceId: string; page: DevicePage; onSelectPage: (page: DevicePage) => void; t: Translate;
  canEdit: boolean; canRelease: boolean; canSync?: boolean; onDevicesRefresh: () => void;
}) {
  const locale = useContext(LocaleContext);
  const { blocked: storageBlocked } = useRecordingStorageCheck(page === 'recordings' && canRelease);
  const selectedDevice = useRef(deviceId);
  selectedDevice.current = deviceId;
  const [workspace, setWorkspace] = useState<SyncProgress>();
  const loadSequence = useRef(0);
  const progressSequence = useRef(0);
  const lastProgressSample = useRef<{ fileId: string; bytes: number } | undefined>(undefined);
  const quietLoadTimer = useRef<ReturnType<typeof globalThis.setTimeout> | undefined>(undefined);
  const syncedCount = useRef<number | undefined>(undefined);
  const activeTransferRef = useRef(false);
  const fastPollUntil = useRef(0);
  const [displayTransfer, setDisplayTransfer] = useState<ActiveTransfer | null>(null);
  const displayTransferRef = useRef<ActiveTransfer | null>(null);
  const [refreshError, setRefreshError] = useState('');
  const [capabilities, setCapabilities] = useState<unknown>();
  const [commands, setCommands] = useState<unknown>();
  const [deviceStatus, setDeviceStatus] = useState<DeviceStatusWorkspace>();
  const [bleConnected, setBleConnected] = useState(false);
  const [bleInfo, setBleInfo] = useState<BleInfo>();
  const [connectionReadings, setConnectionReadings] = useState<ConnectionReading[]>([]);
  const [wifiDialogOpen, setWifiDialogOpen] = useState(false);
  const [autoShutdown, setAutoShutdown] = useState<string>(DEFAULT_AUTO_SHUTDOWN_INTERVAL);
  const [recordingSegment, setRecordingSegment] = useState(String(DEFAULT_RECORDING_SEGMENT_MINUTES));
  const autoShutdownTouched = useRef(false);
  const bleSession = useRef<BoundDeviceMaintenance | undefined>(undefined);
  const recordingControlAbort = useRef<AbortController | undefined>(undefined);
  const bleDevice = useRef<BluetoothDeviceHandle | undefined>(undefined);
  const bleIdentity = useRef<BleIdentity>({});
  const bleReconnectTimer = useRef<ReturnType<typeof globalThis.setTimeout> | undefined>(undefined);
  const bleReconnectAttempts = useRef(0);
  const bleManualDisconnect = useRef(false);
  const bleConnecting = useRef(false);
  const bleNameAutoAttempt = useRef('');
  const statusRefreshAttempt = useRef('');
  const [busy, setBusy] = useState('');
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [deleteFileTarget, setDeleteFileTarget] = useState<RecordingEntry | null>(null);
  const [deleteFileReason, setDeleteFileReason] = useState('');
  const [deleteFileError, setDeleteFileError] = useState('');
  const [connectionEvents, setConnectionEvents] = useState<ConnectionEvent[]>([]);
  const [diagnosticNotice, setDiagnosticNotice] = useState('');
  const connectionStep = (stage: ConnectionStage): void => setConnectionEvents((events) => advanceConnection(events, stage));
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const speedSample = useRef<{ at: number; bytes: number } | undefined>(undefined);
  const progressCounts = useRef<string | undefined>(undefined);
  const [transferSpeed, setTransferSpeed] = useState<number | null>(null);
  const [firmware, setFirmware] = useState<FirmwareWorkspace>();
  const [firmwareStage, setFirmwareStage] = useState<FirmwareStage>('idle');
  const [firmwareError, setFirmwareError] = useState('');
  const firmwareRetry = useRef<'check' | 'upgrade'>('check');
  const [otaProgress, setOtaProgress] = useState<number | null>(null);
  const [otaSpeed, setOtaSpeed] = useState(0);
  // A Bluetooth install owns the single pending exchange: a status refresh in
  // the middle of it arrives as a non-OTA frame and aborts the transfer.
  const firmwareTransferActive = useRef(false);
  /** Highest percent seen in the current install, used to decide whether a retry helped. */
  const otaProgressRef = useRef(0);
  const [otaTransport, setOtaTransport] = useState<'ws' | 'ble' | null>(null);
  const [otaLink, setOtaLink] = useState<'wifi' | 'pan' | 'unknown' | null>(null);
  useEffect(() => () => { recordingControlAbort.current?.abort(); }, [deviceId]);
  useEffect(() => {
    if (page !== 'recordings') setDeleteFileTarget(null);
    if (page !== 'details') setWifiDialogOpen(false);
  }, [page]);

  // WSS status is cached by the gateway; BLE reads back the nearby device.
  useEffect(() => {
    if (!deviceId) return;
    let stopped = false; let inFlight = false;
    const timer = globalThis.setInterval(() => {
      if (inFlight || busyRef.current || firmwareTransferActive.current || globalThis.document?.visibilityState === 'hidden') return;
      inFlight = true;
      void (async () => {
        try {
          const sequence = loadSequence.current;
          const session = bleSession.current;
          if (session) {
            const status = await session.refresh();
            if (stopped) return;
            await reportBleStatus(session, session.info.serialNumber, status);
          }
          const next = await api<DeviceStatusWorkspace>(`/devices/${encodeURIComponent(deviceId)}/status`);
          if (!stopped && !busyRef.current && sequence === loadSequence.current) setDeviceStatus(next);
        } catch { /* workspace refresh owns the visible connection error */ }
        finally { inFlight = false; }
      })();
    }, 2_000);
    return () => { stopped = true; globalThis.clearInterval(timer); };
  }, [deviceId, bleConnected]);

  const load = async (selected = deviceId, quiet = false): Promise<void> => {
    if (!selected || selected !== selectedDevice.current) return;
    if (quiet && globalThis.document?.visibilityState === 'hidden') return;
    const sequence = ++loadSequence.current;
    if (!quiet) setBusy('loading');
    try {
      const base = '/devices/' + encodeURIComponent(selected);
      const [nextWorkspace, nextCommands, nextStatus, nextCapabilities] = await Promise.all([
        api<SyncProgress>(base + '/recording-progress'),
        api(base + '/commands'),
        api<DeviceStatusWorkspace>(base + '/status'),
        quiet ? Promise.resolve(undefined) : api(base + '/capabilities'),
      ]);
      if (sequence !== loadSequence.current || selected !== selectedDevice.current) return;
      setWorkspace(nextWorkspace);
      if (!quiet) setCapabilities(nextCapabilities);
      setCommands(nextCommands); setDeviceStatus(nextStatus); setRefreshError('');
    } catch (cause) { if (sequence === loadSequence.current) setRefreshError(errorMessage(cause)); }
    finally { if (sequence === loadSequence.current) setBusy((value) => value === 'loading' ? '' : value); }
  };

  const loadProgress = async (selected = deviceId): Promise<void> => {
    if (!selected || selected !== selectedDevice.current || globalThis.document?.visibilityState === 'hidden') return;
    const sequence = ++progressSequence.current;
    try {
      const progress = await api<SyncProgress>(`/devices/${encodeURIComponent(selected)}/recording-progress`);
      // A slow response that lands after a newer one would drag the bar backwards.
      if (sequence !== progressSequence.current || selected !== selectedDevice.current) return;
      const active = progress.active_transfer;
      const previous = lastProgressSample.current;
      if (active && previous && previous.fileId === active.file_id && typeof active.transferred_bytes === 'number' && active.transferred_bytes < previous.bytes) {
        // Within one file the transferred offset only grows; hold the high-water mark.
        active.transferred_bytes = previous.bytes;
      }
      lastProgressSample.current = active && typeof active.transferred_bytes === 'number' ? { fileId: active.file_id, bytes: active.transferred_bytes } : undefined;
      // A file leaves active_transfer as soon as the last chunk lands, and the
      // next request only arrives a few hundred ms later. Keep the finished bar
      // at 100% for that gap instead of blanking it until the next file starts.
      const shown = displayTransferRef.current;
      if (active) {
        displayTransferRef.current = active;
        setDisplayTransfer(active);
      } else if (shown && (progress.summary.pending > 0 || progress.summary.syncing > 0)) {
        const completed = { ...shown, transferred_bytes: shown.expected_size };
        displayTransferRef.current = completed;
        setDisplayTransfer(completed);
      } else if (shown) {
        displayTransferRef.current = null;
        setDisplayTransfer(null);
      }
      setWorkspace(progress);
      const next = `${progress.summary.total}:${progress.summary.pending}:${progress.summary.syncing}:${progress.summary.synced}:${progress.summary.failed}`;
      // Only a finished upload changes row state, so refresh the page once per
      // completed file (bursts collapse into one request) instead of on every
      // pending/syncing transition.
      const finishedOne = syncedCount.current !== undefined && progress.summary.synced > syncedCount.current;
      syncedCount.current = progress.summary.synced;
      // Keep the fast poll alive for a while after a finished file: the next
      // request goes out ~200 ms later and the gap must not hide that start.
      if (finishedOne || progress.active_transfer) fastPollUntil.current = Date.now() + 30_000;
      activeTransferRef.current = Boolean(progress.active_transfer) || Date.now() < fastPollUntil.current;
      if (finishedOne && quietLoadTimer.current === undefined) {
        quietLoadTimer.current = globalThis.setTimeout(() => {
          quietLoadTimer.current = undefined;
          void load(selected, true);
        }, 300);
      }
      progressCounts.current = next;
    } catch { /* the slower workspace refresh owns the visible error state */ }
  };

  useEffect(() => {
    bleManualDisconnect.current = true;
    if (bleReconnectTimer.current) { globalThis.clearTimeout(bleReconnectTimer.current); bleReconnectTimer.current = undefined; }
    bleReconnectAttempts.current = 0; bleNameAutoAttempt.current = ''; statusRefreshAttempt.current = ''; bleDevice.current = undefined; bleSession.current = undefined;
    try { const saved = deviceId ? globalThis.sessionStorage?.getItem(`voicecan.ble.device.${deviceId}`) : null; bleIdentity.current = saved ? JSON.parse(saved) as BleIdentity : {}; }
    catch { bleIdentity.current = {}; }
    setBleInfo(undefined); setBleConnected(false);
    setConnectionReadings([]); setWifiDialogOpen(false); setRefreshError(''); setConnectionEvents([]); setDiagnosticNotice('');
    setWorkspace(undefined); setCapabilities(undefined); setCommands(undefined); setDeviceStatus(undefined); setFirmware(undefined); setOtaProgress(null); setError(''); setNotice('');
    const savedPreferences = readDeviceControlPreferences(deviceId);
    autoShutdownTouched.current = savedPreferences.autoShutdownInterval !== undefined;
    setAutoShutdown(savedPreferences.autoShutdownInterval ?? DEFAULT_AUTO_SHUTDOWN_INTERVAL);
    setRecordingSegment(String(savedPreferences.recordingSegmentMinutes ?? DEFAULT_RECORDING_SEGMENT_MINUTES));
    speedSample.current = undefined; setTransferSpeed(null); progressCounts.current = undefined; lastProgressSample.current = undefined; syncedCount.current = undefined; activeTransferRef.current = false;
    displayTransferRef.current = null; fastPollUntil.current = 0; setDisplayTransfer(null);
    bleManualDisconnect.current = false;
    if (!deviceId) return;
    void load(deviceId);
    if (bleIdentity.current.id || bleIdentity.current.name) {
      const options: BleConnectOptions = { ...(bleIdentity.current.id ? { deviceId: bleIdentity.current.id } : {}), ...(bleIdentity.current.name ? { deviceName: bleIdentity.current.name } : {}), skipTimeSync: true, silent: true, allowPrompt: false };
      void connectBle(options).catch(() => undefined);
    }
    let progressTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    let stopped = false;
    const scheduleProgress = (): void => {
      progressTimer = globalThis.setTimeout(() => {
        void loadProgress(deviceId).finally(() => { if (!stopped) scheduleProgress(); });
      }, activeTransferRef.current ? 200 : 1_000);
    };
    scheduleProgress();
    const listTimer = globalThis.setInterval(() => void load(deviceId, true), 15_000);
    return () => { stopped = true; ++loadSequence.current; if (progressTimer !== undefined) globalThis.clearTimeout(progressTimer); if (quietLoadTimer.current !== undefined) { globalThis.clearTimeout(quietLoadTimer.current); quietLoadTimer.current = undefined; } bleManualDisconnect.current = true; if (bleReconnectTimer.current) { globalThis.clearTimeout(bleReconnectTimer.current); bleReconnectTimer.current = undefined; } globalThis.clearInterval(listTimer); void bleSession.current?.close(); bleSession.current = undefined; };
  }, [deviceId]);

  useEffect(() => {
    if (!wifiDialogOpen || bleSession.current || busy) return;
    const options: BleConnectOptions = bleDevice.current
      ? { device: bleDevice.current }
      : { ...(bleIdentity.current.id ? { deviceId: bleIdentity.current.id } : {}), ...(bleIdentity.current.name ? { deviceName: bleIdentity.current.name } : {}) };
    if (!options.device && !options.deviceId && !options.deviceName) return;
    bleManualDisconnect.current = false;
    void connectBle({ ...options, skipTimeSync: true, silent: true, allowPrompt: false }).catch(() => undefined);
  }, [wifiDialogOpen]);

  // After binding, the detail page may not have a saved handle yet. The
  // device was just granted to this origin, so getDevices() can reconnect by
  // its advertised name without opening the chooser again.
  useEffect(() => {
    if (!deviceId || !canEdit || busy || bleConnected || bleSession.current || bleConnecting.current || bleManualDisconnect.current) return;
    if (bleIdentity.current.id || bleIdentity.current.name) return;
    const name = String(deviceStatus?.device.display_name ?? deviceStatus?.device.model ?? '').trim();
    if (!name || bleNameAutoAttempt.current === `${deviceId}:${name}`) return;
    bleNameAutoAttempt.current = `${deviceId}:${name}`;
    void connectBle({ deviceName: name, skipTimeSync: true, silent: true, allowPrompt: false }).catch(() => undefined);
  }, [deviceId, deviceStatus?.device.display_name, deviceStatus?.device.model, busy, bleConnected]);

  useEffect(() => {
    if (!deviceId || !canEdit || !workspace?.device?.online || deviceStatus === undefined || deviceStatus.status || statusRefreshAttempt.current === deviceId) return;
    statusRefreshAttempt.current = deviceId;
    void (async () => {
      try { await api(`/devices/${encodeURIComponent(deviceId)}/status/refresh`, { method: 'POST', body: '{}' }); }
      catch { return; }
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await new Promise((resolve) => globalThis.setTimeout(resolve, 2_000));
        if (deviceId !== selectedDevice.current) return;
        try {
          const next = await api<DeviceStatusWorkspace>(`/devices/${encodeURIComponent(deviceId)}/status`);
          if (next.status) { setDeviceStatus(next); return; }
        } catch { return; }
      }
    })().catch(() => undefined);
  }, [deviceId, canEdit, workspace?.device?.online, deviceStatus]);

  useEffect(() => {
    const onVisibility = (): void => {
      if (globalThis.document?.visibilityState !== 'visible' || !deviceId) return;
      void loadProgress(deviceId);
      void load(deviceId, true);
    };
    globalThis.document?.addEventListener('visibilitychange', onVisibility);
    return () => globalThis.document?.removeEventListener('visibilitychange', onVisibility);
  }, [deviceId]);

  useEffect(() => {
    if (autoShutdownTouched.current) return;
    const interval = deviceStatus?.auto_shutdown?.interval;
    if (isAutoShutdownInterval(interval)) setAutoShutdown(interval);
  }, [deviceStatus?.auto_shutdown?.interval]);

  useEffect(() => {
    if (!workspace) { speedSample.current = undefined; setTransferSpeed(null); return; }
    const at = Date.now();
    const bytes = workspace.summary.synced_bytes + (workspace.active_transfer?.transferred_bytes ?? 0);
    const previous = speedSample.current;
    if (!previous) { speedSample.current = { at, bytes }; return; }
    const elapsed = (at - previous.at) / 1_000;
    if (elapsed < 0.45) return;
    const speed = Math.max(0, (bytes - previous.bytes) / elapsed);
    setTransferSpeed(speed > 0 ? speed : null);
    speedSample.current = { at, bytes };
  }, [workspace]);

  const beginEdit = (): void => { setDisplayName(String(current?.display_name ?? '')); setEditing(true); };
  const saveName = (): void => { void run('rename', () => api(`/devices/${encodeURIComponent(deviceId)}`, { method: 'PATCH', body: JSON.stringify({ display_name: displayName.trim() || null, reason: 'Administrator updated device display name' }) }), 'Device name updated.').then(() => setEditing(false)); };

  const run = async <T,>(key: string, operation: () => Promise<T>, success: string): Promise<T | undefined> => {
    if (busyRef.current && busyRef.current !== 'loading') return;
    busyRef.current = key;
    setBusy(key); setError(''); setNotice('');
    const connectionOperation = ['ble-connect', 'wifi-configure'].includes(key);
    if (connectionOperation) { setConnectionEvents([]); setDiagnosticNotice(''); }
    try { const value = await operation(); if (connectionOperation) setConnectionEvents((events) => events.map((event) => event.state === 'running' ? { ...event, state: 'done' } : event)); if (deviceId !== selectedDevice.current) return value; setNotice(success); await load(deviceId, true); onDevicesRefresh(); return value; }
    catch (cause) { if (deviceId !== selectedDevice.current || (key.startsWith('control:recording') && recordingControlAbort.current?.signal.aborted)) return undefined; if (connectionOperation) { const code = connectionErrorCode(cause); setConnectionEvents((events) => (events.length ? events : [{ stage: key === 'ble-connect' ? 'backup' : 'configure_wifi', at: Date.now(), state: 'running' } as ConnectionEvent]).map((event) => event.state === 'running' ? { ...event, state: 'failed', code } : event)); setError(''); } else setError(errorMessage(cause)); return undefined; }
    finally { if (deviceId === selectedDevice.current) { busyRef.current = ''; setBusy(''); } }
  };

  const toggleAttention = (): void => {
    const muted = !attentionMuted;
    if (!globalThis.confirm(t(muted ? 'Mute attention for this device? It will no longer count as offline in Overview.' : 'Unmute attention for this device?'))) return;
    void run('attention', () => api(`/devices/${encodeURIComponent(deviceId)}/attention`, { method: 'POST', body: JSON.stringify({ muted, reason: muted ? 'Administrator muted device attention' : 'Administrator unmuted device attention' }) }), muted ? 'Device attention muted.' : 'Device attention unmuted.');
  };

  const reportBleStatus = async (session: BoundDeviceMaintenance, serialNumber: string, status = session.status): Promise<void> => {
    if (deviceId === selectedDevice.current) { const reading = connectionReading(status); setConnectionReadings((readings) => [...readings, reading].slice(-24)); }
    await api(`/devices/${encodeURIComponent(deviceId)}/ble-status`, { method: 'POST', body: JSON.stringify({ serial_number: serialNumber, info: session.info, status }) });
  };
  function scheduleBleReconnect(): void {
    if (bleManualDisconnect.current || bleReconnectTimer.current) return;
    if (bleReconnectAttempts.current >= 6) { setDiagnosticNotice('Automatic Bluetooth reconnection stopped. Keep the device awake and nearby, close other apps using it, then select Connect BLE to try again.'); return; }
    const options: BleConnectOptions = bleDevice.current
      ? { device: bleDevice.current }
      : { ...(bleIdentity.current.id ? { deviceId: bleIdentity.current.id } : {}), ...(bleIdentity.current.name ? { deviceName: bleIdentity.current.name } : {}) };
    if (!options.device && !options.deviceId && !options.deviceName) return;
    const delay = Math.min(30_000, 1_000 * 2 ** bleReconnectAttempts.current);
    bleReconnectTimer.current = globalThis.setTimeout(() => {
      bleReconnectTimer.current = undefined;
      if (bleManualDisconnect.current || deviceId !== selectedDevice.current) return;
      bleReconnectAttempts.current += 1;
      void connectBle({ ...options, skipTimeSync: true, silent: true, allowPrompt: false })
        .then(() => { bleReconnectAttempts.current = 0; setDiagnosticNotice(''); })
        .catch(() => { if (bleReconnectAttempts.current >= 2) bleDevice.current = undefined; scheduleBleReconnect(); });
    }, delay);
  }

  const clearDisconnectedBleSession = (cause: unknown): void => {
    if (!/(?:device|gatt|bluetooth).*(?:disconnect|not connected)|(?:disconnect|not connected).*(?:device|gatt|bluetooth)/i.test(errorMessage(cause))) return;
    bleSession.current = undefined; setBleConnected(false); setBleInfo(undefined);
    scheduleBleReconnect();
  };

  async function establishBle(options: BleConnectOptions = {}): Promise<BoundDeviceMaintenance> {
    if (bleConnecting.current) throw new Error('BLUETOOTH_CONNECTION_PENDING');
    bleConnecting.current = true;
    try { return await establishBleUnlocked(options); }
    finally { bleConnecting.current = false; }
  }

  async function establishBleUnlocked(options: BleConnectOptions = {}): Promise<BoundDeviceMaintenance> {
    if (!options.silent) connectionStep('backup');
    const grant = await api<BleSessionGrant>(`/devices/${encodeURIComponent(deviceId)}/ble-maintenance-session`, { method: 'POST', body: '{}' });
    if (!options.silent) globalThis.dispatchEvent(new Event('voicecan:backup-saved'));
    const rawToken = decodeBase64Url(grant.device_token);
    try {
      let disconnected = false;
      let maintenance: BoundDeviceMaintenance | undefined;
      const session = await connectBoundDevice({
        rawToken, expectedSerialNumber: grant.serial_number, bleServiceUuid: grant.ble_service_uuid, coreModuleUrl: '/sdk/private/semantic_core.js',
        ...(options.device ? { device: options.device } : {}),
        ...(options.deviceId ? { deviceId: options.deviceId } : {}),
        ...(options.deviceName ? { deviceName: options.deviceName } : {}),
        skipTimeSync: options.skipTimeSync === true,
        allowPrompt: options.allowPrompt !== false,
        ...(options.silent ? {} : { onStage: connectionStep }),
        onDisconnected: () => {
          disconnected = true;
          if (maintenance && bleSession.current === maintenance) {
            bleSession.current = undefined; setBleConnected(false); setBleInfo(undefined); setNotice('');
            void maintenance.close().catch(() => undefined);
            if (!bleManualDisconnect.current) { setDiagnosticNotice('The Bluetooth connection ended. Reconnecting…'); scheduleBleReconnect(); }
          }
        },
      });
      maintenance = session;
      if (disconnected) { await session.close(); throw new Error('DEVICE_DISCONNECTED'); }
      if (deviceId !== selectedDevice.current) { await session.close(); throw new Error('DEVICE_SWITCHED'); }
      bleSession.current = session; setBleConnected(true); setBleInfo(session.info);
      bleDevice.current = session.device;
      const identity: BleIdentity = { ...(session.device.id ? { id: session.device.id } : {}), ...(session.device.name ? { name: session.device.name } : {}) };
      bleIdentity.current = identity;
      try { globalThis.sessionStorage?.setItem(`voicecan.ble.device.${deviceId}`, JSON.stringify(identity)); } catch { /* optional browser storage */ }
      try {
        const status = await session.refresh();
        await reportBleStatus(session, grant.serial_number, status);
        if (status.wifiConfigured && !options.silent) connectionStep('wifi_connected');
      } catch (cause) {
        if (bleSession.current === session) { bleSession.current = undefined; setBleConnected(false); setBleInfo(undefined); }
        await session.close().catch(() => undefined);
        throw cause;
      }
      return session;
    } finally { rawToken.fill(0); }
  }

  async function connectBle(options: BleConnectOptions = {}): Promise<void> {
    if (bleConnecting.current) throw new Error('BLUETOOTH_CONNECTION_PENDING');
    if (options.silent) {
      setBusy('ble-connect');
      try { await establishBle(options); await load(deviceId, true); }
      finally { setBusy(''); }
      return;
    }
    await run('ble-connect', async () => { await establishBle(options); }, 'Bluetooth maintenance connection established.');
  }

  const disconnectBle = async (): Promise<void> => {
    bleManualDisconnect.current = true;
    if (bleReconnectTimer.current) { globalThis.clearTimeout(bleReconnectTimer.current); bleReconnectTimer.current = undefined; }
    bleReconnectAttempts.current = 0;
    await bleSession.current?.close();
    bleSession.current = undefined; bleDevice.current = undefined; setBleConnected(false); setBleInfo(undefined); setDiagnosticNotice(''); setNotice('Bluetooth maintenance connection closed.');
  };

  const toggleBle = async (): Promise<void> => {
    if (bleConnected) { await disconnectBle(); return; }
    if (bleReconnectTimer.current) { globalThis.clearTimeout(bleReconnectTimer.current); bleReconnectTimer.current = undefined; }
    bleReconnectAttempts.current = 0;
    bleManualDisconnect.current = false;
    const known = Boolean(bleDevice.current || bleIdentity.current.id || bleIdentity.current.name);
    const options: BleConnectOptions = bleDevice.current
      ? { device: bleDevice.current }
      : { ...(bleIdentity.current.id ? { deviceId: bleIdentity.current.id } : {}), ...(bleIdentity.current.name ? { deviceName: bleIdentity.current.name } : {}) };
    await connectBle({ ...options, skipTimeSync: known, allowPrompt: true });
  };

  const rememberControlPreference = (targetDeviceId: string, control: DeviceControl): void => {
    if (targetDeviceId !== selectedDevice.current) return;
    if (control.kind === 'auto_shutdown') {
      saveDeviceControlPreferences(targetDeviceId, { autoShutdownInterval: control.interval });
    } else if (control.kind === 'recording' && control.action === 'start') {
      saveDeviceControlPreferences(targetDeviceId, { recordingSegmentMinutes: control.maxDurationMinutes ?? 0 });
    }
  };

  const runControl = async (control: DeviceControl, success: string): Promise<void> => { await run(`control:${control.kind}`, async () => {
    const targetDeviceId = deviceId;
    const recording = control.kind === 'recording' || control.kind === 'recording_mode';
    const controller = new AbortController();
    if (recording) { recordingControlAbort.current?.abort(); recordingControlAbort.current = controller; }
    try {
      const session = bleSession.current;
      if (session) {
        try {
          const status = await session.control(control);
          rememberControlPreference(targetDeviceId, control);
          const serialNumber = session.info.serialNumber;
          if (serialNumber && control.kind !== 'power' && control.kind !== 'factory_reset') await reportBleStatus(session, serialNumber, status);
          return status;
        } catch (cause) {
          clearDisconnectedBleSession(cause);
          // A stop can fail to be acknowledged even though the device stopped.
          // When the server also reaches the device, let the reviewed server path
          // settle the command instead of reporting a stop that took effect.
          const settleOverServer = control.kind === 'recording' && control.action === 'stop' && wsConnected && !controller.signal.aborted;
          if (!settleOverServer) throw cause;
          globalThis.console?.warn?.('Bluetooth stop reply was disrupted; settling over the server path', cause);
        }
      }
      if (!wsConnected) throw new Error('Connect the device through WebSocket or BLE before sending controls.');
      const command = await api<RecordingControlCommand>(`/devices/${encodeURIComponent(deviceId)}/control`, { method: 'POST', headers: { 'idempotency-key': randomUuidV4() }, body: JSON.stringify({ control, reason: 'Administrator requested reviewed device control' }) });
      if (recording || control.kind === 'auto_shutdown') {
        await waitForRecordingCommand(command, (id) => api<RecordingControlCommand>(`/commands/${encodeURIComponent(id)}`, { signal: controller.signal }), controller.signal, control.kind === 'auto_shutdown' ? { pendingErrorCode: 'DEVICE_COMMAND_PENDING' } : undefined);
        if (recording) {
          // The acknowledgement is followed by a fresh gateway status query.
          await api(`/devices/${encodeURIComponent(deviceId)}/status/refresh`, { method: 'POST', body: '{}' }).catch(() => undefined);
        }
      }
      rememberControlPreference(targetDeviceId, control);
      return command;
    } catch (cause) {
      const message = errorMessage(cause);
      globalThis.console?.warn?.('Device control failed', control, cause);
      if (control.kind === 'auto_shutdown' && message === 'DEVICE_COMMAND_PENDING') throw new Error('The device did not confirm the setting in time.');
      if (recording && !controller.signal.aborted) {
        const result = cause && typeof cause === 'object' && 'result' in cause ? Number(cause.result) : null;
        const code = result === null ? errorMessage(cause) : `DEVICE_RESULT_${result.toString(16).padStart(2, '0').toUpperCase()}`;
        throw new Error(recordingResultMessage(code, control.kind === 'recording_mode'));
      }
      throw cause;
    }
  }, success);
  };
  const configureWifiOperation = async (wifi: WifiSettings): Promise<void> => {
    const session = bleSession.current; if (!session) throw new Error('Connect with BLE before using nearby maintenance.');
    connectionStep('prepare_network');
    const progressPath = '/devices/' + encodeURIComponent(deviceId) + '/recording-progress';
    const [settings, before] = await Promise.all([
      api<{ preferred_device_ws_url: string }>('/settings/device-access'),
      api<SyncProgress>(progressPath),
    ]);
    try {
      await connectDeviceNetwork({
        session,
        wifi,
        serverUrl: settings.preferred_device_ws_url,
        onStatus: (status) => reportBleStatus(session, session.info.serialNumber, status),
        onStage: connectionStep,
        confirmOnline: async (check) => {
          const { device } = await api<SyncProgress>(progressPath);
          return device.online && (check === 'current' || device.connection_epoch > before.device.connection_epoch);
        },
      });
    }
    catch (cause) { clearDisconnectedBleSession(cause); throw cause; }
  };
  const confirmWifi = async (settings: WifiSettings): Promise<void> => {
    if (busy) return;
    const known = Boolean(bleSession.current || bleDevice.current || bleIdentity.current.id || bleIdentity.current.name);
    await run('wifi-configure', async () => {
      if (!bleSession.current) {
        bleManualDisconnect.current = false;
        const options: BleConnectOptions = bleDevice.current
          ? { device: bleDevice.current }
          : { ...(bleIdentity.current.id ? { deviceId: bleIdentity.current.id } : {}), ...(bleIdentity.current.name ? { deviceName: bleIdentity.current.name } : {}) };
        await establishBle({ ...options, skipTimeSync: known, allowPrompt: true });
      }
      await configureWifiOperation(settings);
    }, 'The server confirmed this device online. You can now sync recordings.');
  };
  const refreshDeviceStatus = async (): Promise<void> => {
    if (busy || firmwareTransferActive.current) return;
    if (!canEdit) { await load(); return; }
    setBusy('status-refresh'); setError('');
    try {
      const session = bleSession.current;
      if (session) {
        const status = await session.refresh();
        await reportBleStatus(session, session.info.serialNumber, status);
      } else if (wsConnected) {
        await api(`/devices/${encodeURIComponent(deviceId)}/status/refresh`, { method: 'POST', body: '{}' }).catch(() => undefined);
        await new Promise((resolve) => globalThis.setTimeout(resolve, 1_000));
      }
      await load(deviceId);
    } catch (cause) {
      clearDisconnectedBleSession(cause);
      setError(errorMessage(cause));
    } finally { setBusy(''); }
  };
  // One card drives the whole update: check the developer channel, then push the
  // package over the server connection, or over Bluetooth when the device is not
  // reachable that way. Progress lives in a ring, so the buttons stay put.
  const checkForFirmware = async (): Promise<void> => {
    firmwareRetry.current = 'check';
    setFirmwareStage('checking'); setFirmwareError('');
    try {
      const result = await api<FirmwareWorkspace>(`/devices/${encodeURIComponent(deviceId)}/firmware/latest?channel=${firmwareChannel}`);
      if (selectedDevice.current !== deviceId) return;
      setFirmware(result); setFirmwareStage('ready');
    } catch (cause) {
      if (selectedDevice.current !== deviceId) return;
      setFirmwareStage('failed'); setFirmwareError(errorMessage(cause));
    }
  };
  const watchOtaProgress = async (commandId: string, stallMs: number): Promise<string | null> => {
    let sample: TransferSample | null = null;
    let lastBytes = 0;
    let lastAdvanceAt = Date.now();
    for (let tick = 0; tick < 900; tick += 1) {
      await new Promise((resolve) => globalThis.setTimeout(resolve, 700));
      if (selectedDevice.current !== deviceId) return null;
      const [progress, command] = await Promise.all([
        api<OtaProgress>(`/devices/${encodeURIComponent(deviceId)}/firmware/ota-progress`).catch(() => undefined),
        api<{ status: string; error_code?: string | null }>(`/commands/${encodeURIComponent(commandId)}`).catch(() => undefined),
      ]);
      if (selectedDevice.current !== deviceId) return null;
      if (progress?.active) {
        setFirmwareStage(progress.phase === 'verifying' ? 'verifying' : 'transferring');
        setOtaLink(progress.link ?? null);
        if (progress.transferred_bytes > lastBytes) { lastBytes = progress.transferred_bytes; lastAdvanceAt = Date.now(); }
        setOtaProgress((previous) => { const next = transferPercent(progress.transferred_bytes, progress.total_bytes, previous); if (next !== null) otaProgressRef.current = Math.max(otaProgressRef.current, next); return next; });
        sample = nextTransferSample(sample, progress.transferred_bytes, Date.now());
        // Report the measured rate, but never above the rate the Server is
        // actually pacing to: one large window would otherwise flash a
        // multi-megabyte speed for a moment.
        const paced = progress.rate_bytes_per_second ?? 0;
        setOtaSpeed(paced > 0 ? Math.min(sample.speed || paced, paced) : sample.speed);
      }
      if (command?.status === 'failed') return command.error_code ?? 'DEVICE_OTA_REJECTED';
      if (command?.status === 'succeeded') { setFirmwareStage('rebooting'); return null; }
      // The lane may resume several times; only a long silence means it is dead.
      if (Date.now() - lastAdvanceAt > stallMs) return 'TRANSFER_STALLED';
    }
    return null;
  };
  const upgradeThroughServer = async (): Promise<void> => {
    const command = await api<{ id: string }>(`/devices/${encodeURIComponent(deviceId)}/ota`, {
      method: 'POST', headers: { 'idempotency-key': randomUuidV4() },
      body: JSON.stringify({ channel: firmwareChannel, force: firmware?.firmware.up_to_date === true, reason: 'Administrator approved firmware install' }),
    });
    const refusal = await watchOtaProgress(command.id, serverOtaStallMs);
    if (refusal === 'TRANSFER_STALLED') throw new Error(t('The transfer timed out. Try again.'));
    if (refusal) throw new Error(t(firmwareRefusalCopy(refusal)));
  };
  const upgradeThroughBluetooth = async (chunkSize: number): Promise<void> => {
    if (!bleSession.current) {
      bleManualDisconnect.current = false;
      const options: BleConnectOptions = bleDevice.current
        ? { device: bleDevice.current }
        : { ...(bleIdentity.current.id ? { deviceId: bleIdentity.current.id } : {}), ...(bleIdentity.current.name ? { deviceName: bleIdentity.current.name } : {}) };
      await establishBle({ ...options, allowPrompt: true });
    }
    const session = bleSession.current;
    if (!session) throw new Error('BLE_SESSION_UNAVAILABLE: Connect to the device over Bluetooth first.');
    let sample: TransferSample | null = null;
    try {
      const response = await apiBinary(`/devices/${encodeURIComponent(deviceId)}/firmware/package?channel=${firmwareChannel}`);
      const version = response.headers.get('x-voicecan-firmware-version') ?? '';
      const size = Number(response.headers.get('x-voicecan-firmware-size'));
      const crc16 = Number(response.headers.get('x-voicecan-firmware-crc16'));
      const advertisedChunk = Number(response.headers.get('x-voicecan-firmware-max-ble-chunk'));
      const content = new Uint8Array(await response.arrayBuffer());
      if (!version || !Number.isSafeInteger(size) || size !== content.byteLength || !Number.isSafeInteger(crc16) || crc16 < 0 || crc16 > 65_535) throw new Error('FIRMWARE_PACKAGE_INVALID: Firmware package headers do not match the downloaded file.');
      // `max_ble_chunk` is the budget for one BLE write including the protocol
      // frame, so the payload has to stay under it — the ladder decides.
      const result = await withTimeout(session.installFirmware({ version, size, crc16, content, force: firmware?.firmware.up_to_date === true, maxChunkSize: Math.min(chunkSize, advertisedChunk > 0 ? advertisedChunk : chunkSize) }, (percent) => {
        if (percent >= 100) setFirmwareStage('verifying');
        setOtaProgress((previous) => { const next = previous === null ? percent : Math.max(previous, percent); otaProgressRef.current = Math.max(otaProgressRef.current, next); return next; });
        sample = nextTransferSample(sample, Math.round(size * percent / 100), Date.now());
        setOtaSpeed(sample.speed);
      }), bluetoothOtaTimeoutMs, t('The transfer timed out. Try again.'));
      setOtaProgress(100);
      setFirmwareStage(result === 'already_current' ? 'done' : 'rebooting');
      await session.close().catch(() => undefined); bleSession.current = undefined; setBleConnected(false);
    } catch (cause) {
      const message = errorMessage(cause);
      // A device refusal arrives as a bare protocol code; say what to do instead.
      if (/^DEVICE_OTA_/.test(message)) throw new Error(t(firmwareRefusalCopy(message.split(':')[0])));
      throw cause;
    }
  };
  // A Bluetooth exchange that failed mid-frame can stay pending on the
  // transport; dropping the session makes the next attempt reconnect cleanly
  // (and renegotiate MTU). The device keeps the partial file either way.
  const dropBleSession = async (): Promise<void> => {
    const session = bleSession.current;
    if (!session) return;
    bleSession.current = undefined;
    setBleConnected(false); setBleInfo(undefined);
    await session.close().catch(() => undefined);
  };
  const startFirmwareUpgrade = async (): Promise<void> => {
    firmwareRetry.current = 'upgrade';
    const blocker = firmwareInstallBlocker({ recording: isRecording || isPaused, transferring: Boolean(activeTransfer), udisk: usbBlocksFirmwareInstall(status?.usb_state) });
    if (blocker) { setFirmwareStage('failed'); setFirmwareError(t(firmwareRefusalCopy(null, blocker))); return; }
    const transport = wsConnected ? 'ws' : 'ble';
    setFirmwareStage('transferring'); setFirmwareError(''); setOtaProgress(0); setOtaSpeed(0); otaProgressRef.current = 0;
    setOtaTransport(transport);
    firmwareTransferActive.current = true;
    try {
      // Bluetooth resumes from the offset the device already stored, so every
      // attempt moves the transfer forward even when the link drops. Retry while
      // the offset advances; give up only when an attempt made no progress.
      // A too-large payload fails on the very first write, so an attempt that
      // moved no bytes steps down the ladder instead of retrying the same size.
      const chunkLadder = bleChunkLadder(firmware?.firmware.max_ble_chunk);
      let chunkIndex = 0;
      let attempt = 0; let stalled = 0; let best = otaProgressRef.current;
      for (;;) {
        try {
          if (transport === 'ws') await upgradeThroughServer(); else await upgradeThroughBluetooth(chunkLadder[chunkIndex]!);
          break;
        } catch (cause) {
          if (transport === 'ws' || selectedDevice.current !== deviceId) throw cause;
          await dropBleSession();
          attempt += 1;
          const advanced = otaProgressRef.current > best;
          best = Math.max(best, otaProgressRef.current);
          if (!advanced && chunkIndex + 1 < chunkLadder.length) { chunkIndex += 1; stalled = 0; attempt -= 1; }
          else stalled = advanced ? 0 : stalled + 1;
          if (attempt >= transferResumeAttempts || stalled >= transferStalledAttempts) throw cause;
          setFirmwareError('');
          await new Promise((resolve) => globalThis.setTimeout(resolve, 400));
        }
      }
      if (selectedDevice.current !== deviceId) return;
      setFirmwareStage('done');
      await load(deviceId, true);
    } catch (cause) {
      if (selectedDevice.current !== deviceId) return;
      setFirmwareStage('failed'); setFirmwareError(errorMessage(cause));
      if (transport === 'ble') await dropBleSession();
    } finally {
      firmwareTransferActive.current = false;
      setOtaSpeed(0); setOtaTransport(null); setOtaLink(null);
    }
  };
  const runFirmwareAction = (): Promise<void> => {
    const next = firmwareActionFor({
      stage: firmwareStage, retry: firmwareRetry.current,
      updateAvailable: Boolean(firmware && !firmware.firmware.up_to_date),
    });
    return next === 'upgrade' ? startFirmwareUpgrade() : checkForFirmware();
  };

  // The page language decides which release-notes block is shown; a text that
  // only exists in one language is labelled instead of hidden.
  const releaseNotes = firmware ? releaseNotesForLocale(firmware.firmware.release_notes ?? '', locale === 'zh-CN' ? 'zh' : 'en') : null;

  const summary = workspace?.summary;
  const current = deviceStatus?.device;
  const deviceName = displayDemoName(deviceId, String(current?.display_name ?? current?.sn ?? t('Unnamed resource')), t);
  const attentionMuted = typeof current?.attention_muted_at === 'string' && current.attention_muted_at.length > 0;
  const connection = deviceConnectionState(workspace?.device.online ?? current?.online, bleConnected, deviceStatus?.status?.wifi_state);
  const counts = recordingSyncCounts(summary);
  const wsConnected = connection.canSync;
  const controlConnected = connection.canControl;
  const controlDisabled = !controlConnected || Boolean(busy);
  const connectingBle = busy === 'ble-connect';
  const latestCommands = collectionOf(commands);
  const latestSync = latestCommands.find((command) => command.type === 'recording.sync');

  const status = deviceStatus?.status;
  const storageUsedKb = status?.storage_total_kb !== null && status?.storage_total_kb !== undefined && status.storage_free_kb !== null && status.storage_free_kb !== undefined ? Math.max(0, status.storage_total_kb - status.storage_free_kb) : null;
  const recordState = status?.record_state;
  const recordMode = status?.record_mode;
  const isRecording = recordState === 1;
  const isPaused = recordState === 2;
  const recordingModeKnown = typeof recordMode === 'number';
  const lookbackMode = recordingModeKnown && (recordMode & 0x10) !== 0;
  const activeTransfer = workspace?.active_transfer;
  const recordingStateUnknown = ![0, 1, 2].includes(recordState ?? -1);
  const recordingDisabled = controlDisabled || !canEdit || recordingStateUnknown;
  const recordingModeDisabled = recordingDisabled || status?.microphone_mode === null || status?.microphone_gain_db === null;
  const recordingSegmentDisabled = !recordingSegmentDurationSupported || recordingDisabled || isRecording || isPaused;
  const recordingStateHint = canEdit && controlConnected && recordingStateUnknown ? t('Recording state is not available yet. Refresh the device status before using recording controls.') : undefined;
  const recordingSegmentHint = !recordingSegmentDurationSupported ? t('Segment length is not available in this protocol runtime; recordings start without a limit.') : recordingStateHint;
  const recordingNote = recordingStateHint;
  const recordingSegmentSelectOptions = recordingSegmentOptions.map((minutes) => ({ value: String(minutes), label: t(recordingSegmentLabel(minutes)) }));
  const changeRecordingMode = (mode: 'smart_capture' | 'lookback'): void => {
    try {
      if (!status) throw new Error('RECORDING_SETTINGS_UNAVAILABLE');
      void runControl(recordingModeControl(mode, status), 'Recording mode updated.');
    } catch (cause) { setError(recordingResultMessage(errorMessage(cause))); }
  };
  const batteryPercent = percentage(status?.battery_percent);
  const storageUsedPercent = status?.storage_total_kb && storageUsedKb !== null ? percentage(storageUsedKb / status.storage_total_kb * 100) : null;
  const storageBarWidth = storageUsedPercent !== null && storageUsedPercent > 0 ? Math.max(1.5, storageUsedPercent) : storageUsedPercent ?? 0;
  const wifiConnected = connection.wifi === 'connected';
  const statusModel = bleInfo?.model ?? current?.model;
  const statusSn = bleInfo?.serialNumber ?? current?.sn;
  const statusFirmware = bleInfo?.firmwareVersion ?? current?.firmware_version;
  const statusHardware = bleInfo?.hardwareVersion ?? current?.hardware_version;
  const batteryState = status?.battery_state;
  const batteryTone = batteryState === 'charging' ? 'charging' : batteryState === 'full' ? 'full' : batteryState === 'low' ? 'low' : batteryState ? 'normal' : 'unknown';
  const batteryStateLabel = batteryState === 'charging' ? t('Charging') : batteryState === 'full' ? t('Fully charged') : batteryState === 'low' ? t('Low battery') : batteryState === 'normal' ? t('Discharging') : '—';
  const activeBytes = displayTransfer?.transferred_bytes ?? 0;
  const currentFilePercent = displayTransfer && displayTransfer.transferred_bytes !== null && displayTransfer.expected_size > 0 ? percentage(activeBytes / displayTransfer.expected_size * 100) : null;
  const roundTotal = summary?.round_total ?? 0;
  const roundCompleted = summary?.round_completed ?? 0;
  const waitingFiles = (summary?.pending ?? 0) + (summary?.syncing ?? 0) + (summary?.failed ?? 0);
  const selectedSync = workspace?.sync_mode === 'selected';
  const waitingSelected = selectedSync && roundCompleted < roundTotal;
  const syncActive = Boolean(activeTransfer) || (selectedSync ? waitingSelected : ['queued', 'dispatched', 'running'].includes(String(latestSync?.status ?? '')));
  const sendingSync = busy === 'sync' || busy === 'sync-selected';
  const storagePaused = wsConnected && !activeTransfer && (selectedSync ? waitingSelected : waitingFiles > 0) ? storageBlocked : undefined;
  const overallPercent = summary
    ? roundTotal > 0
      ? percentage(roundCompleted / roundTotal * 100)
      : waitingFiles > 0 ? 0 : summary.total > 0 ? 100 : null
    : null;

  const syncRecordings = (): void => {
    void run('sync', () => api(`/devices/${encodeURIComponent(deviceId)}/sync`, { method: 'POST', headers: { 'idempotency-key': randomUuidV4() }, body: JSON.stringify({ mode: 'all' }) }), '');
  };
  const setAutomaticSync = (enabled: boolean): void => {
    void run('sync-preferences', () => api(`/devices/${encodeURIComponent(deviceId)}/recording-sync/preferences`, {
      method: 'PATCH', body: JSON.stringify({ automatic_sync: enabled }),
    }), '');
  };
  const syncSelectedRecordings = async (fileIds: string[]): Promise<void> => {
    busyRef.current = 'sync-selected';
    setBusy('sync-selected');
    setError('');
    setNotice('');
    try {
      await api(`/devices/${encodeURIComponent(deviceId)}/recording-sync/selected`, { method: 'POST', body: JSON.stringify({ file_ids: fileIds }) });
      await load(deviceId, true);
    } finally {
      if (deviceId === selectedDevice.current) { busyRef.current = ''; setBusy(''); }
    }
  };
  const requestDeleteFile = (file: RecordingEntry): void => {
    if (!canRelease || file.device_id !== deviceId) return;
    setDeleteFileTarget(file);
    setDeleteFileReason('');
    setDeleteFileError('');
  };
  const confirmDeleteFile = async (): Promise<void> => {
    const file = deleteFileTarget;
    const reason = deleteFileReason.trim();
    if (!file || !reason) return;
    setBusy(`delete:${file.id}`);
    setError('');
    setDeleteFileError('');
    try {
      const preview = await api<{ resource_version: string; confirmation_token: string }>(`/files/${encodeURIComponent(file.id)}/deletion-preview`, { method: 'POST', body: '{}' });
      await api(`/files/${encodeURIComponent(file.id)}`, { method: 'DELETE', body: JSON.stringify({ reason, resource_version: preview.resource_version, confirmation_token: preview.confirmation_token }) });
      setDeleteFileTarget(null);
      setDeleteFileReason('');
      setNotice('Recording object deleted. The original on the device was not deleted.');
      await load(deviceId, true);
      onDevicesRefresh();
    } catch (cause) {
      setDeleteFileError(errorMessage(cause));
    } finally {
      setBusy('');
    }
  };

  const lastSeen = workspace?.device.last_seen_at ?? current?.last_seen_at;
  const lastConnectionEvent = connectionEvents.at(-1);
  const pageHref = (destination: DevicePage): string => devicePageUrl(location.href, deviceId, destination).href;
  const followPage = (event: MouseEvent<HTMLAnchorElement>, destination: DevicePage): void => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onSelectPage(destination);
  };

  const diagnostics = connectionEvents.length ? <section className="connection-diagnostics" aria-label={t('Connection diagnostics')} aria-live="polite">
      <header><h3>{t('Last connection attempt')}</h3><Button kind="ghost" onClick={() => { const report = JSON.stringify(connectionReport(deviceId, typeof current?.firmware_version === 'string' ? current.firmware_version : null, connectionEvents, connectionReadings), null, 2); const url = URL.createObjectURL(new Blob([report], { type: 'application/json' })); const link = document.createElement('a'); link.href = url; link.download = 'voicecan-connection-diagnostics.json'; link.click(); globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000); setDiagnosticNotice('Diagnostics downloaded without passwords or device credentials.'); }}>{t('Download diagnostics')}</Button></header>
      <ol>{connectionEvents.map((event, index) => <li key={index} data-state={event.state}><span>{t(event.state === 'done' ? 'Completed' : event.state === 'failed' ? 'Failed' : 'In progress')}</span><div><strong>{t(stageLabels[event.stage])}</strong>{event.state === 'running' ? <p>{t(event.stage === 'select_device' ? 'Select your device in the browser Bluetooth chooser.' : event.stage === 'wait_server' ? 'Waiting up to 60 seconds for this server to receive the device connection.' : 'Keep this page open while this step completes.')}</p> : null}{event.code ? <div role="alert"><p>{t(connectionAdvice(event.code))}</p><code>{event.stage} · {event.code}</code></div> : null}</div><time>{new Date(event.at).toLocaleTimeString(locale, { hour12: false })}</time></li>)}</ol>
      {diagnosticNotice ? <p role="status">{t(diagnosticNotice)}</p> : null}
    </section> : null;

  // Progress polling re-renders this component several times a second. Keep the
  // recording table out of that path so its rows and scroll position stay put.
  const libraryCallbacks = useRef({ deleteFile: requestDeleteFile, syncSelected: syncSelectedRecordings });
  libraryCallbacks.current = { deleteFile: requestDeleteFile, syncSelected: syncSelectedRecordings };
  const onDeleteFile = useCallback((file: RecordingEntry) => libraryCallbacks.current.deleteFile(file), []);
  const onSyncSelectedFiles = useCallback((ids: string[]) => libraryCallbacks.current.syncSelected(ids), []);
  const syncToggleNode = useMemo(() => (canSync ? <label className="recording-sync-toggle is-inline" title={t(selectedSync ? 'New recordings stay pending until you choose Sync selected.' : 'Pending recordings upload automatically when the device is online.')}>
      <strong>{t('Automatic sync')}</strong>
      <input type="checkbox" role="switch" aria-label={t('Automatic sync')} checked={!selectedSync} disabled={Boolean(busy)} onChange={(event) => setAutomaticSync(event.currentTarget.checked)}/>
    </label> : undefined), [canSync, selectedSync, busy, t]);
  const syncAllNode = useMemo(() => (canSync && !selectedSync ? <Button type="button" kind="secondary" disabled={!wsConnected || syncActive || Boolean(busy) || Boolean(storagePaused)}
      onClick={syncRecordings}>{t('Sync all')}</Button> : undefined), [canSync, selectedSync, wsConnected, syncActive, busy, storagePaused, t]);
  const libraryRefreshVersion = [summary?.total, counts.pending, counts.syncing, counts.synced, counts.failed].join(':');
  const selectionLocked = !wsConnected || Boolean(activeTransfer) || Boolean(busy);
  const libraryNode = useMemo(() => <RecordingLibrary deviceId={deviceId} t={t} locale={locale} canSync={canSync}
      syncToggle={syncToggleNode}
      refreshVersion={libraryRefreshVersion}
      onDelete={canRelease ? onDeleteFile : undefined}
      onSyncSelected={canSync && workspace?.sync_mode ? onSyncSelectedFiles : undefined}
      selectionDisabled={selectionLocked}
      actions={syncAllNode}/>,
    [deviceId, t, locale, canSync, canRelease, workspace?.sync_mode, selectionLocked, onDeleteFile, onSyncSelectedFiles, syncToggleNode, syncAllNode, libraryRefreshVersion]);

  return <div className="device-workspace">
    <section className="device-workspace-toolbar">
      {editing ? <div className="device-name-editor">
        <input aria-label={t('Device name')} value={displayName} autoFocus maxLength={80} onChange={(event) => setDisplayName(event.target.value)} />
        <Button kind="secondary" disabled={Boolean(busy)} onClick={saveName}>{t('Save')}</Button>
        <Button kind="secondary" onClick={() => setEditing(false)}>{t('Cancel')}</Button>
      </div> : <div className="device-name-heading">
        {page === 'details' ? <h2>{deviceName}</h2> : <h2><a className="device-name-link" href={pageHref('details')} onClick={(event) => followPage(event, 'details')}>{deviceName}</a></h2>}
        {attentionMuted ? <span className="status-pill status-warning">{t('Attention muted')}</span> : null}
        {canEdit ? <button type="button" className="icon-button" aria-label={t('Edit device name')} title={t('Edit device name')} onClick={beginEdit}><Icon name="edit" size={16}/></button> : null}
      </div>}
    </section>
    {refreshError ? <div className="inline-alert inline-alert-error" role="alert">{t(errorCopy(refreshError))}</div> : null}
    {error ? <Toast message={t(errorCopy(error))} tone="error" onDismiss={() => setError('')}/> : notice ? <Toast message={t(notice)} tone="success" onDismiss={() => setNotice('')}/> : null}
    {page === 'details' ? <section className="device-status-card device-status-live">
      <header>
        <div><h3>{t('Device status')}</h3></div>
        <div className="device-status-header-actions">
          <span className={`status-pill ${bleConnected ? 'status-ready' : 'status-neutral'}`}>{bleConnected ? t('BLE connected') : !status ? t('Not read yet') : t(status.source === 'ble' ? 'Last read by BLE' : 'Last read through server')}</span>
          <Button kind="secondary" icon="refresh" disabled={Boolean(busy)} onClick={() => void refreshDeviceStatus()}>{busy === 'status-refresh' ? t('Refreshing…') : t('Refresh')}</Button>
          {canEdit ? <Button kind="secondary" disabled={Boolean(busy)} onClick={() => void toggleBle()}>{bleConnected ? t('Disconnect BLE') : t('Connect BLE')}</Button> : null}
        </div>
      </header>
      <div className="device-status-grid">
        <div className="device-status-overview">
          <div className="device-vitals">
            <article className={`device-vital device-vital-battery is-${batteryTone}`}>
              <div className="device-vital-heading"><span className="device-vital-icon"><Icon name="battery" size={21}/></span><div><span>{t('Battery')}</span><strong>{percentageLabel(batteryPercent)} <small>{batteryStateLabel}</small></strong></div></div>
              <div className="device-meter" role="progressbar" aria-label={t('Battery')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={batteryPercent ?? undefined}><span style={{ width: `${batteryPercent ?? 0}%` }}/></div>
              <footer><span>{status?.battery_temperature_c === null || status?.battery_temperature_c === undefined ? '—' : `${status.battery_temperature_c} °C`}</span><span>{status?.battery_voltage_mv === null || status?.battery_voltage_mv === undefined ? '—' : `${status.battery_voltage_mv} mV`}</span></footer>
            </article>
            <article className="device-vital device-vital-storage">
              <div className="device-vital-heading"><span className="device-vital-icon"><Icon name="storage" size={21}/></span><div><span>{t('Storage')}</span><strong>{percentageLabel(storageUsedPercent)} <small>{t('used')}</small></strong></div></div>
              <div className="device-meter" role="progressbar" aria-label={t('Storage')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={storageUsedPercent ?? undefined}><span style={{ width: `${storageBarWidth}%` }}/></div>
              <footer><span>{status?.storage_total_kb === null || status?.storage_total_kb === undefined || storageUsedKb === null ? '—' : t('{used} used of {total}', { used: formatBytes(storageUsedKb * 1024), total: formatBytes(status.storage_total_kb * 1024) })}</span><span>{status?.recording_hours === null || status?.recording_hours === undefined ? '—' : t('{count} hours', { count: status.recording_hours })}</span></footer>
            </article>
          </div>
          <dl className="device-protocol-status">
            <div><dt><Icon name="device"/>{t('Bluetooth name')}</dt><dd>{displayDemoName(deviceId, String(current?.display_name ?? statusModel ?? statusSn ?? '—'), t)}</dd></div>
            <div><dt><Icon name="code"/>{t('Serial number')}</dt><dd><code>{String(statusSn ?? '—')}</code></dd></div>
            <div><dt><Icon name="server"/>{t('Firmware')}</dt><dd>{String(statusFirmware ?? '—')}</dd></div>
            <div><dt><Icon name="server"/>{t('Hardware')}</dt><dd>{displayDemoName(deviceId, String(statusHardware ?? statusModel ?? '—'), t)}</dd></div>
            <div><dt><Icon name="pulse"/>{t('Connection')}</dt><dd className={`device-connection ${wsConnected ? 'is-online' : 'is-offline'}`}>{wsConnected ? t('Online') : t('Offline')}{!wsConnected && lastSeen ? <small>{t('Last seen')} {formatLocalDateTime(lastSeen, locale)}</small> : null}</dd></div>
            <div><dt><Icon name="wifi"/>Wi-Fi</dt><dd>{connection.wifi === 'unknown' ? t('Not read yet') : wifiConnected ? t('Connected') : t('Disconnected')}</dd></div>
          </dl>
        </div>
        <aside className="device-control-stack">
          <header><span className="device-vital-icon"><Icon name="pulse" size={20}/></span><div><strong>{t('Device controls')}</strong><small>{controlConnected ? t('Connection ready') : t('Connection required')}</small></div></header>
          {!canSync ? <div className="device-control-actions device-control-actions-compact" title={t('Read-only access: changes and credential creation are disabled.')}>{['Connect BLE', 'Enable USB', 'Apply auto shutdown', 'Restart', 'Shut down', 'Configure Wi-Fi', 'Reset configuration'].map((label) => <Button key={label} kind="secondary" disabled>{t(label)}</Button>)}</div> : null}
          {canEdit ? <div className="device-control-actions device-control-actions-compact"><Button kind="secondary" disabled={controlDisabled} onClick={() => void runControl({ kind: 'usb', enabled: !(status?.usb_state === 1 || status?.usb_state === 2) }, status?.usb_state === 1 || status?.usb_state === 2 ? 'USB mode disabled.' : 'USB mode enabled.')}>{status?.usb_state === 1 || status?.usb_state === 2 ? t('Disable USB') : t('Enable USB')}</Button><Button kind="secondary" disabled={Boolean(busy)} onClick={toggleAttention}>{attentionMuted ? t('Unmute attention') : t('Mute attention')}</Button></div> : null}
          {canEdit ? <div className="device-control-actions device-auto-shutdown-actions"><Select ariaLabel={t('Auto shutdown')} value={autoShutdown} disabled={controlDisabled} onChange={(value) => { autoShutdownTouched.current = true; setAutoShutdown(value); }} options={[['never', 'Never'], ['15min', '15 minutes'], ['30min', '30 minutes'], ['1h', '1 hour'], ['5h', '5 hours']].map(([value, label]) => ({ value: value!, label: t(label!) }))}/><Button kind="secondary" disabled={controlDisabled} onClick={() => { autoShutdownTouched.current = true; void runControl({ kind: 'auto_shutdown', interval: autoShutdown as 'never' | '15min' | '30min' | '1h' | '5h' }, 'Auto shutdown setting updated.'); }}>{t('Apply auto shutdown')}</Button></div> : null}
          {canEdit ? <div className="device-control-actions device-control-actions-compact"><Button kind="secondary" disabled={controlDisabled} onClick={() => { if (globalThis.confirm(t('Restart this device now?'))) void runControl({ kind: 'power', action: 'reboot' }, 'Restart requested.'); }}>{t('Restart')}</Button><Button kind="secondary" className="button-danger-hover" disabled={controlDisabled} onClick={() => { if (globalThis.confirm(t('Shut down this device now?'))) void runControl({ kind: 'power', action: 'shutdown' }, 'Shutdown requested.'); }}>{t('Shut down')}</Button><Button kind="secondary" disabled={Boolean(busy)} aria-haspopup="dialog" aria-controls={wifiDialogOpen ? 'device-wifi-dialog' : undefined} onClick={() => setWifiDialogOpen(true)}>{t('Configure Wi-Fi')}</Button>{canRelease ? <Button kind="secondary" className="button-danger-hover" disabled={controlDisabled} onClick={() => { if (globalThis.confirm(t('Reset device configuration? Recordings are preserved.'))) void runControl({ kind: 'factory_reset', scope: 'configuration' }, 'Configuration reset requested.'); }}>{t('Reset configuration')}</Button> : null}</div> : null}
          <section className="device-recording-controls" aria-label={t('Recording controls')} aria-busy={busy.startsWith('control:recording')}>
            <div className="device-recording-grid">
              <div className="device-recording-segment" title={recordingSegmentHint}>
                <Select ariaLabel={t('Segment length')} value={recordingSegment} onChange={setRecordingSegment} options={recordingSegmentSelectOptions} disabled={recordingSegmentDisabled}/>
              </div>
              <Button className={`device-recording-action${isRecording ? ' button-danger-hover' : ''}`} kind="secondary" disabled={recordingDisabled} title={recordingStateHint} onClick={() => void runControl(recordingPrimaryControl(isRecording ? 'stop' : isPaused ? 'resume' : 'start', Number(recordingSegment)), 'Recording control confirmed.')}>{isRecording ? t('Stop recording') : isPaused ? t('Resume recording') : t('Start recording')}</Button>
              <div className="device-recording-modes" role="group" aria-label={t('Recording mode')} title={recordingStateHint}>
                <button type="button" className={recordMode === 0 ? 'is-active' : undefined} aria-pressed={recordMode === 0} disabled={recordingModeDisabled || recordMode === 0} onClick={() => changeRecordingMode('smart_capture')}>{t('Smart Capture')}</button>
                <button type="button" className={lookbackMode ? 'is-active' : undefined} aria-pressed={lookbackMode} disabled={recordingModeDisabled || lookbackMode} onClick={() => changeRecordingMode('lookback')}>{t('Lookback')}</button>
              </div>
              <Button className="device-recording-action" kind="secondary" disabled={recordingDisabled || !isRecording || !recordingModeKnown} title={recordingStateHint ?? (!isRecording ? (lookbackMode ? t('Start a Lookback recording to preserve.') : t('Start a recording to insert a highlight.')) : undefined)} onClick={() => void runControl({ kind: 'recording', action: lookbackMode ? 'preserve' : 'highlight' }, lookbackMode ? 'Recording clip preserved.' : 'Highlight added.')}>{lookbackMode ? t('Preserve') : t('Highlight')}</Button>
            </div>
            {recordingNote ? <div className="device-recording-notes"><small>{recordingNote}</small></div> : null}
          </section>
        </aside>
      </div>
      {canEdit && wifiDialogOpen ? <DeviceWifiDialog name={deviceName} t={t} bluetooth={bleConnected} bluetoothConnecting={connectingBle}
        busy={Boolean(busy)} events={connectionEvents} onClose={() => setWifiDialogOpen(false)} onConnect={confirmWifi}/> : null}
      {!wifiDialogOpen && lastConnectionEvent && lastConnectionEvent.state !== 'done' ? <div className={lastConnectionEvent.state === 'failed' ? 'device-diagnostics-link inline-alert inline-alert-error' : 'device-diagnostics-link hint'} role={lastConnectionEvent.state === 'failed' ? 'alert' : 'status'}>
        <span>{t(stageLabels[lastConnectionEvent.stage])} · {t(lastConnectionEvent.state === 'failed' ? 'Failed' : 'In progress')}</span>
        <a href={pageHref('diagnostics')} onClick={(event) => followPage(event, 'diagnostics')}>{t('View connection diagnostics')}</a>
      </div> : null}
      <div className="device-card-footer">
        <a href={pageHref('recordings')} onClick={(event) => followPage(event, 'recordings')}>{t('View recording files')}<span aria-hidden="true">→</span></a>
      </div>
    </section> : null}
    {page === 'firmware' ? <>
    {canRelease ? <section className="firmware-panel">
      <p className="firmware-current">{t('Current firmware version: {version}', { version: String(current?.firmware_version ?? '—') })}</p>
      <div className="firmware-panel-actions"><Button disabled={firmwareStage === 'checking' || firmwareStage === 'transferring' || firmwareStage === 'verifying' || firmwareStage === 'rebooting'} onClick={() => void runFirmwareAction()}>{firmwareStage === 'checking' ? t('Checking…')
        : firmwareStage === 'transferring' || firmwareStage === 'verifying' || firmwareStage === 'rebooting' ? t('Installing…')
        : firmwareStage === 'failed' ? t('Try again')
        : firmware && !firmware.firmware.up_to_date ? t('Install')
        : t('Check for update')}</Button></div>
      <TransferRing
        percent={firmwareStage === 'done' || firmwareStage === 'rebooting' ? 100 : otaProgress ?? 0}
        tone={firmwareStage === 'failed' ? 'failed' : firmwareStage === 'done' || firmwareStage === 'rebooting' ? 'done' : 'active'}
        label={firmwareStage === 'failed' ? (firmwareError ? t(firmwareErrorCopy(firmwareError)) : t('Transfer failed')) : firmwareStage === 'verifying' ? t('Verifying…') : firmwareStage === 'rebooting' ? t('Rebooting…') : firmwareStage === 'done' ? t('Installed') : firmwareStage === 'transferring' ? (otaSpeed > 0 ? formatSpeed(otaSpeed) : `${otaProgress ?? 0}%`) : t('Idle')}
        detail={firmwareStage === 'transferring' ? (otaTransport === 'ws'
          ? `${t('over the server connection')}${otaLink === 'pan' ? ` · ${t('Bluetooth PAN')}` : otaLink === 'wifi' ? ` · ${t('Wi-Fi')}` : ''}`
          : otaTransport === 'ble' ? t('over Bluetooth') : undefined) : undefined}
      />
      {firmware && firmwareStage !== 'idle' ? <div className="firmware-package-line" aria-live="polite">
        <strong>{firmware.firmware.version}</strong>
        <span>{formatBytes(firmware.firmware.package_size)}</span>
        <span className="firmware-hash">SHA-256 {firmware.firmware.checksum.replace(/^sha256:/, '').slice(0, 16)}…</span>
        {firmware.firmware.up_to_date ? <span className="firmware-package-note">{t('already installed')}</span> : null}
      </div> : null}
      <div className="firmware-notes-slot">
        {firmware && firmwareStage !== 'idle' && releaseNotes && releaseNotes.lines.length > 0 ? <>
          <p className="firmware-notes-title">{releaseNotes.translated ? t('Release notes') : t('Release notes ({language})', { language: t(releaseNotes.language === 'zh' ? 'Chinese' : 'English') })}</p>
          <ul className="firmware-notes">{releaseNotes.lines.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}</ul>
        </> : null}
      </div>
    </section> : !canSync ? <section className="firmware-panel"><h3>{t('Firmware controls')}</h3><p>{t('Read-only access: device changes are disabled.')}</p></section> : null}
    </> : null}
    {page === 'recordings' ? <>
    {storagePaused ? <RecordingStorageNotice blocked={storagePaused} t={t} detail="Free disk space to let the server retry queued uploads."/> : null}
    <section className="sync-overview">
      <div className="sync-progress-panel">
        <div className="sync-progress-header"><span>{t('Transfer speed')}</span><strong>{formatSpeed(transferSpeed)}</strong></div>
        <div className="sync-progress-item">
          <div className="sync-progress-label"><span>{t('Current transfer')}</span><strong>{currentFilePercent !== null ? percentageLabel(currentFilePercent) : '—'}</strong></div>
          <div className="sync-progress-track" role={currentFilePercent !== null ? 'progressbar' : undefined} aria-label={t('Current transfer')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={currentFilePercent ?? undefined}><span style={{ width: `${currentFilePercent ?? 0}%` }}/></div>
        </div>
        <div className="sync-progress-item">
          <div className="sync-progress-label"><span>{t('Overall progress')}</span><strong>{percentageLabel(overallPercent)}</strong></div>
          <div className="sync-progress-track" role="progressbar" aria-label={t('Overall progress')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={overallPercent ?? undefined}><span style={{ width: `${overallPercent ?? 0}%` }}/></div>
        </div>
      </div>
      <div className="sync-metrics">
        {[['Pending', counts.pending, 'neutral'], ['Synced', counts.synced, 'ready'], ['Failed', counts.failed, 'failed'], ['Synced bytes', formatBytes(summary?.synced_bytes ?? 0), 'neutral']].map(([label, value, tone]) => <article key={String(label)} className={`sync-metric sync-metric-${tone}`}><span>{t(String(label))}</span><strong>{String(value)}</strong></article>)}
      </div>
    </section>
    {libraryNode}
    </> : null}
    {page === 'diagnostics' ? <>
      <section className="content-card device-diagnostics-summary">
        <h3>{t('Connection diagnostics')}</h3>
        <dl className="device-diagnostic-states">
          <div><dt>{t('Bluetooth')}</dt><dd>{t(bleConnected ? 'Connected' : 'Disconnected')}</dd></div>
          <div><dt>Wi-Fi</dt><dd>{t(connection.wifi === 'unknown' ? 'Not read yet' : wifiConnected ? 'Connected' : 'Disconnected')}</dd></div>
          <div><dt>{t('Server connection')}</dt><dd>{t(connection.server === 'unknown' ? 'Not read yet' : wsConnected ? 'Online' : 'Offline')}</dd></div>
        </dl>
      </section>
      {diagnostics ?? <section className="content-card device-diagnostics-summary"><h3>{t('Last connection attempt')}</h3>
        <p>{t('Connect BLE or configure Wi-Fi from device details to see the steps here.')}</p>
        <a href={pageHref('details')} onClick={(event) => followPage(event, 'details')}>{t('Device details')}</a>
      </section>}
    <section className="device-lower-grid"><article><p className="eyebrow">{t('Latest semantic command')}</p><DataTable data={latestCommands[0]} t={t} emptyMessage={t('No reviewed commands have been requested for this device.')}/></article><article><p className="eyebrow">{t('Public capability manifest')}</p><DataTable data={capabilities} t={t}/></article></section>
    </> : null}
    {page === 'recordings' && deleteFileTarget ? <div className="secret-dialog-backdrop"><section className="secret-dialog device-delete-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-recording-title">
      <header><span className="secret-dialog-icon"><Icon name="file" size={24}/></span><div><p className="eyebrow">{t('Recording file')}</p><h2 id="delete-recording-title">{t('Delete synchronized recording')}</h2><p>{t('The recording object will be deleted from the server. The original file on the device is not deleted.')}</p></div></header>
      <div className="device-delete-dialog-body"><Field id="recording-delete-reason" label={t('Reason for deletion')} value={deleteFileReason} onChange={setDeleteFileReason} maxLength={256} wide required/>{deleteFileError ? <div className="inline-alert inline-alert-error" role="alert">{t(errorCopy(deleteFileError))}</div> : null}</div>
      <div className="device-delete-dialog-actions"><Button kind="secondary" disabled={busy === `delete:${deleteFileTarget.id}`} onClick={() => { setDeleteFileTarget(null); setDeleteFileReason(''); setDeleteFileError(''); }}>{t('Cancel')}</Button><Button kind="secondary" className="button-danger-hover" disabled={!deleteFileReason.trim() || busy === `delete:${deleteFileTarget.id}`} onClick={() => void confirmDeleteFile()}>{busy === `delete:${deleteFileTarget.id}` ? t('Deleting…') : t('Delete')}</Button></div>
    </section></div> : null}
  </div>;
}
