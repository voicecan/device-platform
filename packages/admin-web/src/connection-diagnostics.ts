export type ConnectionStage = 'backup' | 'load_sdk' | 'select_device' | 'authenticate' | 'reconnect' | 'read_status' | 'prepare_network' | 'check_wifi' | 'configure_wifi' | 'wait_wifi' | 'report_status' | 'wifi_connected' | 'configure_server' | 'wait_server' | 'server_connected';
export type ConnectionEvent = { stage: ConnectionStage; state: 'running' | 'done' | 'failed'; at: number; code?: string };
export const stageLabels: Record<ConnectionStage, string> = {
  backup: 'Save recovery backup', load_sdk: 'Load device support', select_device: 'Select nearby Bluetooth device', authenticate: 'Verify device binding', reconnect: 'Reconnect nearby device', read_status: 'Read device status', prepare_network: 'Prepare Wi-Fi settings', check_wifi: 'Check existing Wi-Fi connection', configure_wifi: 'Send Wi-Fi settings', wait_wifi: 'Wait for device Wi-Fi', report_status: 'Save device status', wifi_connected: 'Device confirmed Wi-Fi connected', configure_server: 'Send server address', wait_server: 'Confirm server connection', server_connected: 'Server confirmed device online',
};
const codes = new Set([
  'BLUETOOTH_SELECTION_CANCELLED', 'DEVICE_SELECTION_CANCELED', 'BLUETOOTH_SELECTION_FAILED',
  'BLUETOOTH_NOT_SUPPORTED', 'WEB_BLUETOOTH_UNSUPPORTED', 'BLUETOOTH_PERMISSION_DENIED', 'BLUETOOTH_SECURITY_BLOCKED', 'BLUETOOTH_USER_GESTURE_REQUIRED', 'BLUETOOTH_CONNECTION_PENDING', 'BLUETOOTH_PAIRING_STALE',
  'BLE_DEVICE_NOT_FOUND', 'BLE_DEVICE_MISMATCH', 'GATT_UNAVAILABLE', 'GATT_CONNECTION_FAILED', 'GATT_SERVICE_UNAVAILABLE', 'GATT_SERVICE_DISCOVERY_FAILED', 'GATT_CHARACTERISTIC_UNAVAILABLE', 'GATT_CHARACTERISTIC_DISCOVERY_FAILED', 'GATT_NOTIFICATION_SETUP_TIMEOUT', 'GATT_NOTIFICATIONS_FAILED',
  'GATT_DISCONNECTED_DURING_SERVICE_DISCOVERY', 'GATT_DISCONNECTED_DURING_CHARACTERISTIC_DISCOVERY', 'GATT_DISCONNECTED_DURING_NOTIFICATION_SETUP', 'GATT_OPERATION_TIMEOUT',
  'WIFI_SETTINGS_REJECTED_NETWORK_CONNECTED', 'WIFI_CONFIGURATION_REJECTED', 'DEVICE_WIFI_NOT_CONNECTED', 'NETWORK_AVAILABLE_TIMEOUT', 'SERVER_ONLINE_TIMEOUT', 'RESPONSE_MISMATCH', 'RECOVERY_BACKUP_FAILED', 'DEVICE_CREDENTIAL_UNAVAILABLE', 'DEVICE_CREDENTIAL_KEY_UNAVAILABLE', 'BINDING_SESSION_REQUIRED', 'INVALID_DEVICE_SERVER_URL', 'CSRF_FAILED', 'STORAGE_LOW_SPACE', 'DEVICE_DISCONNECTED', 'TIMEOUT', 'AUTHENTICATION_FAILED',
]);
export function connectionErrorCode(error: unknown): string {
  const value = error instanceof Error ? error.message : '';
  const explicit = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  for (const code of codes) if (explicit === code || new RegExp(`\\b${code}\\b`).test(value)) return code;
  if (error instanceof Error && error.name === 'NotFoundError') return 'BLUETOOTH_SELECTION_CANCELLED';
  if (error instanceof Error && error.name === 'NotSupportedError') return 'BLUETOOTH_NOT_SUPPORTED';
  if (/disconnect|not connected/i.test(value)) return 'DEVICE_DISCONNECTED';
  if (/timeout|timed out/i.test(value)) return 'TIMEOUT';
  return 'CONNECTION_FAILED';
}
const browserBluetoothRetry = 'On some computers, such as Macs, you may need to disconnect a previously paired device and forget it in system Bluetooth settings. Then return to this page and use the connect button to try again in the browser.';

export function connectionAdvice(code: string): string {
  if (code === 'WIFI_SETTINGS_REJECTED_NETWORK_CONNECTED') return 'The new Wi-Fi settings were rejected, but a fresh device reading confirms an existing connection. Use the current Wi-Fi to finish setup, or change the network in advanced options.';
  if (code === 'WIFI_CONFIGURATION_REJECTED') return 'The device runtime reported that Wi-Fi settings were rejected. A connection was not confirmed. This error does not identify a wrong password or an incompatible mixed-security network.';
  if (code === 'SERVER_ONLINE_TIMEOUT') return 'The device confirmed Wi-Fi connected, but this server received no device connection within 60 seconds. Keep the computer and service running. Check that the device can reach the server address, and check firewall or guest-network isolation. If it still does not connect, long-press the device button for 8 seconds to restart it.';
  if (['DEVICE_WIFI_NOT_CONNECTED', 'NETWORK_AVAILABLE_TIMEOUT'].includes(code)) return 'The latest device reading did not confirm a Wi-Fi connection. Check whether Wi-Fi is enabled and the network is reachable. If settings were just changed, check the network name, security and password.';
  if (code === 'RECOVERY_BACKUP_FAILED') return 'Recovery backup failed. Check server disk space and recovery key files. No device credential was sent.';
  if (code === 'DEVICE_CREDENTIAL_UNAVAILABLE') return 'This server has no active credential for this device. Check its binding before trying again.';
  if (code === 'DEVICE_CREDENTIAL_KEY_UNAVAILABLE') return 'This server cannot read the device credential. Check the server recovery keys before trying again.';
  if (code === 'BLUETOOTH_SELECTION_CANCELLED' || code === 'DEVICE_SELECTION_CANCELED') return 'No Bluetooth device was selected. Select the device in the browser chooser to continue.';
  if (code === 'WEB_BLUETOOTH_UNSUPPORTED') return 'This browser or page context does not support Web Bluetooth. Use a supported browser over HTTPS or localhost.';
  if (code === 'BLUETOOTH_NOT_SUPPORTED') return 'The browser or device does not support this Bluetooth operation. Check the browser and device firmware compatibility.';
  if (code === 'BLUETOOTH_PERMISSION_DENIED') return 'Bluetooth permission was denied. Check browser site permission and system Bluetooth access, then retry.';
  if (code === 'BLUETOOTH_SECURITY_BLOCKED') return 'Browser security policy blocked Bluetooth access. Open this page over HTTPS or localhost and check embedded-page permissions.';
  if (code === 'BLUETOOTH_SELECTION_FAILED') return 'The browser could not open the Bluetooth device chooser.';
  if (code === 'BLUETOOTH_USER_GESTURE_REQUIRED') return 'The Bluetooth chooser must be opened directly from a user action.';
  if (code === 'BLUETOOTH_CONNECTION_PENDING') return 'A Bluetooth device connection is already in progress. Wait for it to finish before trying again.';
  if (code === 'BLE_DEVICE_NOT_FOUND') return 'The browser can no longer find this device. Select it again with Connect BLE.';
  if (code === 'BLE_DEVICE_MISMATCH') return 'The selected Bluetooth device does not match this device record. Select the intended device and try again.';
  if (code === 'GATT_UNAVAILABLE') return 'The selected Bluetooth device does not expose a GATT server. Select the intended device and check browser compatibility.';
  if (code === 'GATT_CONNECTION_FAILED') return `The Bluetooth connection could not be established. This device is already bound. Its server binding remains unchanged. Keep it awake and nearby and check that Bluetooth is on. ${browserBluetoothRetry}`;
  if (code === 'GATT_SERVICE_UNAVAILABLE') return 'The selected device does not expose the required Voicecan BLE service. Confirm the device model and firmware, then try again.';
  if (code === 'GATT_SERVICE_DISCOVERY_FAILED') return 'The browser could not inspect the Voicecan BLE service. Reconnect the device and try again.';
  if (code === 'GATT_CHARACTERISTIC_UNAVAILABLE') return 'The selected device does not expose the required Voicecan BLE characteristics. Confirm the firmware version and try again.';
  if (code === 'GATT_CHARACTERISTIC_DISCOVERY_FAILED') return 'The browser could not read the Voicecan BLE characteristics. Reconnect the device and try again.';
  if (code === 'GATT_NOTIFICATION_SETUP_TIMEOUT') return 'The device did not confirm Bluetooth notifications in time. Keep it awake and nearby, then retry.';
  if (code === 'GATT_NOTIFICATIONS_FAILED') return 'Bluetooth notifications could not be enabled on the selected device. Reconnect and retry; if this persists, check browser and device firmware compatibility.';
  if (code.startsWith('GATT_DISCONNECTED_DURING_')) return 'The Bluetooth connection ended. Keep the device awake and nearby, then reconnect.';
  if (code === 'GATT_OPERATION_TIMEOUT') return 'The device did not respond in time. Keep it awake and nearby, then retry the connection.';
  if (code === 'TIMEOUT') return 'This connection step timed out. Check the device and server status, then retry.';
  if (code === 'DEVICE_DISCONNECTED') return 'The Bluetooth connection ended. Keep the device awake and nearby, then reconnect.';
  if (code === 'RESPONSE_MISMATCH') return 'The device reply did not match the current command. Close other device connections and retry; persistent failures require a runtime compatibility check.';
  if (code === 'BLUETOOTH_PAIRING_STALE') return `Bluetooth pairing or access may be out of date. ${browserBluetoothRetry} Its server binding remains unchanged.`;
  if (code === 'AUTHENTICATION_FAILED') return 'The device rejected its saved binding credential. Check that the selected device belongs to this server before retrying.';
  if (code === 'INVALID_DEVICE_SERVER_URL') return 'The configured device server address is invalid. Check the server address before retrying.';
  if (code === 'BINDING_SESSION_REQUIRED') return 'The binding task session is no longer available. Reopen the original binding task and retry.';
  if (code === 'CSRF_FAILED') return 'The browser session could not be verified. Refresh this page, sign in again if needed, and retry.';
  if (code === 'STORAGE_LOW_SPACE') return 'The server cannot accept recordings because its disk is too full. Free space or change the storage location, then retry.';
  return 'This step did not complete. Retry after checking the device and local service. The stage and error code below identify where it stopped.';
}
export function advanceConnection(events: ConnectionEvent[], stage: ConnectionStage, at = Date.now()): ConnectionEvent[] {
  return [...events.map((event) => event.state === 'running' ? { ...event, state: 'done' as const } : event), { stage, state: 'running' as const, at }].slice(-24);
}

export type NetworkCheckState = 'waiting' | 'checking' | 'connected' | 'disconnected' | 'failed';
/** Only explicit positive device/server observations prove connection. A finished command does not. */
export function connectionChecks(events: ConnectionEvent[]): { wifi: NetworkCheckState; server: NetworkCheckState } {
  const start = events.findLastIndex((event) => event.stage === 'configure_wifi' || event.stage === 'check_wifi');
  if (start < 0) return { wifi: events.some((event) => event.stage === 'wifi_connected') ? 'connected' : 'waiting', server: 'waiting' };
  const attempt = events.slice(start);
  const wifiConfirmed = attempt.some((event) => event.stage === 'wifi_connected');
  const serverConfirmed = attempt.some((event) => event.stage === 'server_connected');
  const failed = attempt.some((event) => event.state === 'failed');
  const serverStarted = attempt.some((event) => event.stage === 'configure_server' || event.stage === 'wait_server');
  return {
    wifi: wifiConfirmed ? 'connected' : failed ? 'failed' : 'checking',
    server: serverConfirmed ? 'connected' : serverStarted ? failed ? 'failed' : 'checking' : 'waiting',
  };
}
export const checkLabels: Record<NetworkCheckState, string> = {
  disconnected: 'Not connected', waiting: 'Waiting for check', checking: 'Checking connection…', connected: 'Connection confirmed', failed: 'Connection not confirmed',
};
