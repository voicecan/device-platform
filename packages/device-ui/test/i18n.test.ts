import assert from 'node:assert/strict';
import test from 'node:test';
import { deviceUiErrorText, deviceUiText } from '../src/i18n.js';

test('localized device errors preserve concrete browser details', () => {
  assert.equal(
    deviceUiText('zh-CN', 'Bluetooth notifications could not be enabled on the selected device. Reconnect and retry; if this persists, check browser and device firmware compatibility.\nNotSupportedError: GATT operation not permitted'),
    '无法启用所选设备的蓝牙通知。请重新连接后重试；若持续失败，请检查浏览器和设备固件兼容性。\nNotSupportedError: GATT operation not permitted',
  );
});

test('device binding copy distinguishes binding from network setup', () => {
  assert.equal(deviceUiText('zh-CN', 'Bind Voicecan device'), '绑定 Voicecan 设备');
  assert.equal(deviceUiText('zh-CN', 'Device binding grant'), '设备绑定凭证');
  assert.equal(deviceUiText('zh-CN', 'Connect & bind'), '连接并绑定');
  assert.equal(deviceUiText('zh-CN', 'Connect and bind the nearby device'), '连接并绑定附近设备');
  assert.equal(deviceUiText('zh-CN', 'Configure the device network'), '配置设备网络');
});

test('GATT discovery disconnect guidance is localized without hiding browser details', () => {
  assert.equal(
    deviceUiText('zh-CN', 'The Bluetooth connection ended while discovering the Voicecan service. Try the following steps:\n1. Pair the device in this computer\'s Bluetooth settings first.\n2. Keep the device awake and nearby.\n3. Close other apps that are connected to it.\n4. If it still fails after re-pairing, long-press the device button for 8 seconds to restart it, then try again.\nNetworkError: GATT Server is disconnected.'),
    '发现 Voicecan 蓝牙服务时连接已断开，请按以下步骤排查：\n1. 先在此电脑的系统蓝牙设置中完成配对。\n2. 让设备保持唤醒并放在附近。\n3. 关闭其他正在连接该设备的应用。\n4. 如果重新配对后仍然失败，请长按设备按键 8 秒重启设备后再试。\nNetworkError: GATT Server is disconnected.',
  );
});

test('a failed connection keeps the browser detail without telling a bound user to rebind', () => {
  const source = 'Bluetooth connection could not be established. Keep the device awake and nearby, check that Bluetooth is on, and retry. If another app is connected to it, disconnect that app first. On some computers, such as Macs, you may need to disconnect a previously paired device and forget it in system Bluetooth settings. Then return to this page and use the connect button to try again in the browser.\nNetworkError: Connection Error: Connection attempt failed.';
  const message = deviceUiText('zh-CN', source);
  assert.match(message, /^无法建立蓝牙连接。/);
  assert.match(message, /Mac.*系统蓝牙设置.*忽略此设备.*浏览器重新发起连接/);
  assert.doesNotMatch(message, /绑定模式|重新绑定/);
  assert.match(message, /NetworkError: Connection Error: Connection attempt failed\.$/);
  assert.match(deviceUiErrorText('en', new Error(source)), /forget it in system Bluetooth settings.*try again in the browser/);
  assert.match(deviceUiErrorText('zh-CN', new Error(source)), /忽略此设备.*浏览器重新发起连接/);
});

test('connection stage failures remain readable in Chinese', () => {
  for (const source of ['Web Bluetooth is unavailable', 'Bluetooth device disconnected', 'Connect to the nearby device before configuring its network', 'The device network did not become available before the timeout', 'The device did not confirm its server connection before the timeout']) {
    assert.notEqual(deviceUiText('zh-CN', source), source);
  }
  assert.match(deviceUiText('zh-CN', 'The device did not confirm its server connection before the timeout'), /服务器/);
});

test('connector failures follow the chosen language even when the upstream message does not', () => {
  const failure = new Error('CONNECTOR_TIMEOUT: 本地管理端响应超时');
  assert.match(deviceUiErrorText('en', failure), /^The connection page did not respond/);
  assert.match(deviceUiErrorText('zh-CN', failure), /^连接页响应超时/);
});

test('battery and storage telemetry labels are localized', () => {
  assert.equal(deviceUiText('zh-CN', 'Charging'), '充电中');
  assert.equal(deviceUiText('zh-CN', '{free} free of {total}', { free: '512 MB', total: '1 GB' }), '512 MB 可用，共 1 GB');
  assert.equal(deviceUiText('zh-CN', '{hours} h estimated recording time', { hours: 72 }), '预计可录音 72 小时');
});
