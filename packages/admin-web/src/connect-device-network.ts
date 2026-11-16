import { connectionErrorCode } from './connection-diagnostics.js';
import type { ConnectionStage } from './connection-diagnostics.js';
export type WifiSettings = { ssid: string; password: string; encryption: 'open' | 'wpa2' | 'wpa3' };
type NetworkStatus = { wifiConfigured: boolean };

/** A lost or stale reply does not prove the write failed; verify the device state instead. */
function isAmbiguousDeviceReply(cause: unknown): boolean {
  if (['RESPONSE_MISMATCH', 'TIMEOUT', 'GATT_OPERATION_TIMEOUT'].includes(connectionErrorCode(cause))) return true;
  const message = cause instanceof Error ? cause.message : String(cause);
  return /RESPONSE_INCOMPLETE|COMMAND_TIMEOUT/.test(message);
}

/** Keep server configuration after a positive network reading, using the current binding. */
export async function connectDeviceNetwork<T extends NetworkStatus>(input: {
  session: { configureWifi(settings: WifiSettings): Promise<T>; refresh(): Promise<T>; configureServer(url: string): Promise<void> };
  wifi?: WifiSettings | undefined;
  serverUrl: string;
  onStatus(status: T): Promise<void>;
  onWifiConnected?(): void;
  onComplete?(): void;
  onStage?: (stage: ConnectionStage) => void;
  confirmOnline?: (check: 'current' | 'reconnected') => Promise<boolean>;
  pause?: () => Promise<void>;
}): Promise<void> {
  let url: URL;
  try { url = new URL(input.serverUrl); } catch { throw new Error('INVALID_DEVICE_SERVER_URL'); }
  if (!['ws:', 'wss:'].includes(url.protocol) || ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(url.hostname)) throw new Error('INVALID_DEVICE_SERVER_URL');
  const pause = input.pause ?? (() => new Promise<void>((resolve) => globalThis.setTimeout(resolve, 2_000)));
  let status: T | undefined;
  let wifiReplyUncertain = false;
  if (input.wifi) {
    input.onStage?.('configure_wifi');
    try { status = await input.session.configureWifi(input.wifi); }
    catch (cause) {
      if (connectionErrorCode(cause) === 'WIFI_CONFIGURATION_REJECTED') {
        const observed = await input.session.refresh().catch((readError: unknown) => {
          throw isAmbiguousDeviceReply(readError) ? cause : readError;
        });
        await input.onStatus(observed);
        if (observed.wifiConfigured) {
          input.onStage?.('wifi_connected');
          throw new Error('WIFI_SETTINGS_REJECTED_NETWORK_CONNECTED');
        }
        throw cause;
      }
      if (!isAmbiguousDeviceReply(cause)) throw cause;
      wifiReplyUncertain = true;
    }
  } else {
    input.onStage?.('check_wifi');
  }

  if (!status?.wifiConfigured) {
    input.onStage?.('wait_wifi');
    const deadline = Date.now() + 30_000;
    let lastReadError: unknown;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      if (attempt > 0 || status) await pause();
      if (Date.now() > deadline) break;
      // A Wi-Fi switch can disrupt BLE replies. Probe for a new server
      // connection while retrying reads, without sending the Wi-Fi settings again.
      if (wifiReplyUncertain && await input.confirmOnline?.('reconnected').catch(() => false)) {
        input.onStage?.('wifi_connected');
        input.onWifiConnected?.();
        input.onStage?.('server_connected');
        input.onComplete?.();
        return;
      }
      try {
        status = await input.session.refresh();
        lastReadError = undefined;
        if (status.wifiConfigured) break;
      } catch (cause) {
        if (!isAmbiguousDeviceReply(cause)) throw cause;
        lastReadError = cause;
      }
    }
    if (!status?.wifiConfigured) {
      if (status) await input.onStatus(status);
      throw lastReadError ?? new Error('DEVICE_WIFI_NOT_CONNECTED');
    }
  }

  input.onStage?.('report_status');
  await input.onStatus(status);
  input.onStage?.('wifi_connected');
  input.onWifiConnected?.();
  input.onStage?.('configure_server');
  let serverReplyUncertain = false;
  try { await input.session.configureServer(url.toString()); }
  catch (cause) {
    if (!isAmbiguousDeviceReply(cause) || !input.confirmOnline) throw cause;
    serverReplyUncertain = true;
  }
  if (input.confirmOnline) {
    input.onStage?.('wait_server');
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (await input.confirmOnline(serverReplyUncertain ? 'reconnected' : 'current')) { input.onStage?.('server_connected'); input.onComplete?.(); return; }
      await pause();
    }
    throw new Error('SERVER_ONLINE_TIMEOUT');
  }
  input.onComplete?.();
}
