import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionErrorCode, connectionAdvice, advanceConnection, connectionChecks } from '../src/connection-diagnostics.js';
test('diagnostics retain only an approved code, never arbitrary credential-bearing error text', () => {
  assert.equal(connectionErrorCode(new Error('WIFI_CONFIGURATION_REJECTED: secret-input')), 'WIFI_CONFIGURATION_REJECTED');
  assert.equal(connectionErrorCode(new Error('secret-input')), 'CONNECTION_FAILED');
  assert.doesNotMatch(connectionAdvice('WIFI_CONFIGURATION_REJECTED'), /incorrect password/);
  assert.match(connectionAdvice('WIFI_CONFIGURATION_REJECTED'), /A connection was not confirmed/);
  assert.match(connectionAdvice('WIFI_CONFIGURATION_REJECTED'), /does not identify a wrong password or an incompatible mixed-security network/);
  assert.doesNotMatch(connectionAdvice('WIFI_CONFIGURATION_REJECTED'), /not WPA|not legacy WPA/);
});

test('stale Bluetooth pairing points the operator back to the system Bluetooth settings', () => {
  assert.equal(connectionErrorCode(new Error('BLUETOOTH_PAIRING_STALE')), 'BLUETOOTH_PAIRING_STALE');
  assert.match(connectionAdvice('BLUETOOTH_PAIRING_STALE'), /Bluetooth settings/);
  assert.match(connectionAdvice('GATT_DISCONNECTED_DURING_SERVICE_DISCOVERY'), /awake and nearby/);
  assert.doesNotMatch(connectionAdvice('GATT_DISCONNECTED_DURING_SERVICE_DISCOVERY'), /forget|binding mode/);
});

test('known connection errors keep their stage-specific guidance for an already-bound device', () => {
  for (const code of ['GATT_CONNECTION_FAILED', 'GATT_NOTIFICATION_SETUP_TIMEOUT', 'GATT_NOTIFICATIONS_FAILED', 'GATT_CHARACTERISTIC_DISCOVERY_FAILED']) {
    assert.equal(connectionErrorCode({ code, message: 'NetworkError: Connection attempt failed' }), code);
    assert.doesNotMatch(connectionAdvice(code), /binding mode|binding flow|pairing mode/);
  }
  assert.match(connectionAdvice('GATT_CONNECTION_FAILED'), /already bound|binding remains unchanged/i);
  assert.match(connectionAdvice('BLE_DEVICE_MISMATCH'), /selected Bluetooth device/i);
  assert.match(connectionAdvice('AUTHENTICATION_FAILED'), /credential/i);
});

test('permission, capability, device and server failures do not share misleading advice', () => {
  assert.match(connectionAdvice('WEB_BLUETOOTH_UNSUPPORTED'), /does not support Web Bluetooth/);
  assert.match(connectionAdvice('BLUETOOTH_PERMISSION_DENIED'), /permission/);
  assert.doesNotMatch(connectionAdvice('BLUETOOTH_PERMISSION_DENIED'), /does not support/);
  assert.match(connectionAdvice('GATT_OPERATION_TIMEOUT'), /device did not respond/);
  assert.match(connectionAdvice('TIMEOUT'), /connection step timed out/);
  assert.match(connectionAdvice('DEVICE_WIFI_NOT_CONNECTED'), /did not confirm a Wi-Fi connection/);
  assert.doesNotMatch(connectionAdvice('DEVICE_WIFI_NOT_CONNECTED'), /wrong password|incorrect password/);
  assert.match(connectionAdvice('CSRF_FAILED'), /session/);
  assert.match(connectionAdvice('BINDING_SESSION_REQUIRED'), /binding task/);
});
test('progress preserves completed steps as the next step begins', () => {
  const events = advanceConnection(advanceConnection([], 'backup', 1), 'select_device', 2);
  assert.equal(events[0]?.state, 'done'); assert.equal(events[1]?.state, 'running');
});

test('finishing a Wi-Fi command does not prove a connection; server failure preserves the positive Wi-Fi check', () => {
  const at = 0;
  assert.deepEqual(connectionChecks([]), { wifi: 'waiting', server: 'waiting' });
  assert.deepEqual(connectionChecks([{ stage: 'configure_wifi', state: 'done', at }, { stage: 'wait_wifi', state: 'done', at }, { stage: 'report_status', state: 'running', at }]), { wifi: 'checking', server: 'waiting' });
  assert.deepEqual(connectionChecks([{ stage: 'configure_wifi', state: 'failed', at }]), { wifi: 'failed', server: 'waiting' });
  const observed = [{ stage: 'configure_wifi', state: 'done', at }, { stage: 'wifi_connected', state: 'done', at }, { stage: 'wait_server', state: 'failed', at }] as const;
  assert.deepEqual(connectionChecks([...observed]), { wifi: 'connected', server: 'failed' });
  assert.deepEqual(connectionChecks([...observed, { stage: 'configure_wifi', state: 'running', at: 1 }]), { wifi: 'checking', server: 'waiting' });
  assert.deepEqual(connectionChecks([...observed.slice(0, 2), { stage: 'server_connected', state: 'done', at }]), { wifi: 'connected', server: 'connected' });
});
