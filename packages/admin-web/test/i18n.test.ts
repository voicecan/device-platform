import assert from 'node:assert/strict';
import test from 'node:test';
import { errorCopy, translate } from '../src/i18n.js';

test('localized Admin errors preserve concrete browser details', () => {
  assert.equal(
    translate('zh-CN', 'Bluetooth notifications could not be enabled on the selected device. Reconnect and retry; if this persists, check browser and device firmware compatibility.\nNotSupportedError: GATT operation not permitted'),
    '无法启用所选设备的蓝牙通知。请重新连接后重试；若持续失败，请检查浏览器和设备固件兼容性。\nNotSupportedError: GATT operation not permitted',
  );
});

test('Open Platform and device binding copy is localized', () => {
  assert.equal(translate('zh-CN', 'Open platform'), '开放平台');
  assert.equal(translate('zh-CN', 'Application control plane'), '应用控制面');
  assert.equal(translate('zh-CN', 'Permissions are loaded from the server catalog and shared by REST and MCP.'), '权限从服务器目录加载，并由 REST 与 MCP 共享。');
  assert.equal(translate('zh-CN', 'Bind device'), '连接设备');
  assert.equal(translate('zh-CN', 'Bind in browser'), '在网页端绑定');
  assert.equal(translate('zh-CN', 'Bind in native app'), '在 App 端绑定');
  assert.equal(translate('zh-CN', 'Open Voicecan Connect and tap “Scan binding QR”.'), '打开 Voicecan Connect，点击“扫描绑定二维码”。');
  assert.equal(translate('zh-CN', 'Create binding task QR code'), '生成绑定任务二维码');
  assert.equal(translate('zh-CN', "The task QR uses the server address derived from this binding's Device WebSocket address."), '任务二维码使用从本次绑定所选设备 WebSocket 地址推导出的服务端地址。');
  assert.equal(translate('zh-CN', 'APK download link reserved'), 'APK 下载链接预留位');
  assert.equal(translate('zh-CN', 'Back up credentials before binding'), '绑定前必须备份凭据');
  assert.equal(translate('zh-CN', 'View backup guide'), '查看备份指引');
  assert.equal(translate('zh-CN', 'Export complete recovery backup'), '一键导出完整恢复包');
  assert.match(translate('zh-CN', 'Device binding Tokens remain encrypted in the database; the package includes the keyring and Token pepper required after restore.'), /密钥环和 Token pepper/);
  assert.match(translate('zh-CN', 'If this server is reset or the binding Token is lost, data on the device cannot be read. Only a factory reset can unlock the device, and the existing data cannot be recovered.'), /只有返厂重置才能解除设备锁定/);
  assert.equal(translate('zh-CN', 'Configure network and confirm binding'), '配置网络并确认绑定');
  assert.equal(translate('zh-CN', 'Event types'), '事件类型');
  assert.equal(translate('zh-CN', 'Attribute {value}', { value: 2 }), '属性 2');
  assert.equal(translate('zh-CN', 'device.capabilities_changed'), '设备能力已变更');
});

test('GATT discovery disconnect guidance is localized without hiding browser details', () => {
  assert.equal(
    translate('zh-CN', 'The Bluetooth connection ended while discovering the Voicecan service. Try the following steps:\n1. Pair the device in this computer\'s Bluetooth settings first.\n2. Keep the device awake and nearby.\n3. Close other apps that are connected to it.\n4. If it still fails after re-pairing, long-press the device button for 8 seconds to restart it, then try again.\nNetworkError: GATT Server is disconnected.'),
    '发现 Voicecan 蓝牙服务时连接已断开，请按以下步骤排查：\n1. 先在此电脑的系统蓝牙设置中完成配对。\n2. 让设备保持唤醒并放在附近。\n3. 关闭其他正在连接该设备的应用。\n4. 如果重新配对后仍然失败，请长按设备按键 8 秒重启设备后再试。\nNetworkError: GATT Server is disconnected.',
  );
});

test('Admin connection guidance separates a failed BLE link from binding state', () => {
  const message = translate('zh-CN', 'Bluetooth connection could not be established. Keep the device awake and nearby, check that Bluetooth is on, and retry. If another app is connected to it, disconnect that app first. On some computers, such as Macs, you may need to disconnect a previously paired device and forget it in system Bluetooth settings. Then return to this page and use the connect button to try again in the browser.\nNetworkError: Connection Error: Connection attempt failed.');
  assert.match(message, /^无法建立蓝牙连接。/);
  assert.match(message, /Mac.*系统蓝牙设置.*忽略此设备.*浏览器重新发起连接/);
  assert.doesNotMatch(message, /绑定模式|重新绑定/);
  assert.match(message, /NetworkError: Connection Error: Connection attempt failed\.$/);
  assert.match(translate('zh-CN', 'The Bluetooth connection could not be established. This device is already bound. Its server binding remains unchanged. Keep it awake and nearby and check that Bluetooth is on. On some computers, such as Macs, you may need to disconnect a previously paired device and forget it in system Bluetooth settings. Then return to this page and use the connect button to try again in the browser.'), /设备已经绑定，服务器绑定状态未改变/);
});

test('Admin labels network and server timeouts separately', () => {
  assert.match(translate('zh-CN', 'The device network did not become available before the timeout'), /网络可用/);
  assert.match(translate('zh-CN', 'The device did not confirm its server connection before the timeout'), /服务器/);
  assert.notEqual(translate('zh-CN', 'The previously selected Bluetooth device no longer exposes a GATT server'), 'The previously selected Bluetooth device no longer exposes a GATT server');
});

test('an API error can be displayed in either language without its raw server prose', () => {
  const message = errorCopy('INVALID_CREDENTIALS: Username or password is invalid');
  assert.equal(translate('en', message), 'Incorrect username or password.');
  assert.equal(translate('zh-CN', message), '用户名或密码不正确。');
  assert.equal(translate('zh-CN', errorCopy('INVALID_CREDENTIALS: Current password is invalid')), '当前密码不正确。');
  assert.equal(translate('zh-CN', errorCopy('INTERNAL_ERROR: unlocalized server diagnostic')), '操作失败，请重试。');
});
