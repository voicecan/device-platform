import assert from 'node:assert/strict';
import test from 'node:test';
import { bindingTaskUrl, deviceListUrl, devicePageUrl, newBindingPathUrl, readAiPage, readDeviceWorkspace, urlForView } from '../src/navigation.js';

const bindingUrl = 'http://127.0.0.1:8787/admin?binding_intent=bind_example&binding_path=app&binding_path_locked=1&view=provision';

test('the old automation link opens Online API and switching AI pages uses canonical URLs', () => {
  const legacy = new URL('http://127.0.0.1:8790/admin?view=open-platform&ai_path=automation');
  assert.equal(readAiPage(legacy.searchParams), 'online-api');
  const onlineApi = urlForView(legacy.href, 'online-api');
  assert.equal(onlineApi.search, '?view=online-api');
  assert.equal(readAiPage(onlineApi.searchParams), 'online-api');
  assert.equal(readAiPage(urlForView(onlineApi.href, 'connection-management').searchParams), 'connection-management');
  assert.equal(urlForView(onlineApi.href, 'open-platform').search, '?view=open-platform');
});

test('leaving device binding removes binding-flow query parameters', () => {
  const url = urlForView(bindingUrl, 'groups');

  assert.equal(url.href, 'http://127.0.0.1:8787/admin?view=groups');
});

test('entering device binding from another page does not revive stale binding state', () => {
  const staleUrl = 'http://127.0.0.1:8787/admin?view=groups&binding_intent=bind_example&binding_path=app&binding_path_locked=1';
  const url = urlForView(staleUrl, 'provision');

  assert.equal(url.href, 'http://127.0.0.1:8787/admin?view=provision');
});

test('updating the current binding view retains its active flow state', () => {
  const url = urlForView(bindingUrl, 'provision');

  assert.equal(url.searchParams.get('binding_intent'), 'bind_example');
  assert.equal(url.searchParams.get('binding_path'), 'app');
  assert.equal(url.searchParams.get('binding_path_locked'), '1');
});


test('history restores the original binding without stale device or launch parameters', () => {
  const url = bindingTaskUrl('https://platform.example/admin?view=devices&device=other#launch=secret', 'bind_original', 'app');
  assert.equal(url.origin, 'https://platform.example');
  assert.equal(url.searchParams.get('view'), 'provision');
  assert.equal(url.searchParams.get('binding_intent'), 'bind_original');
  assert.equal(url.searchParams.get('binding_path'), 'app');
  assert.equal(url.searchParams.get('binding_path_locked'), '1');
  assert.equal(url.searchParams.has('device'), false);
  assert.equal(url.hash, '');
});

test('switching a committed binding method starts a new flow without the old task or launch token', () => {
  const url = newBindingPathUrl(bindingUrl + '#launch=secret', 'web');
  assert.equal(url.href, 'http://127.0.0.1:8787/admin?view=provision&binding_path=web');
});

test('device-list navigation leaves a selected device and any binding task behind', () => {
  const url = deviceListUrl('http://127.0.0.1:8788/admin?view=provision&device=dev_a&binding_intent=old&binding_path=web&binding_path_locked=1#launch=secret');
  assert.equal(url.href, 'http://127.0.0.1:8788/admin?view=devices');
});

test('a legacy recording link opens the selected device recordings and keeps its filters', () => {
  const legacy = new URL('http://127.0.0.1:8790/admin?view=files&recording_device=dev_a&recording_status=synced&analyze_recording=file_a');
  const destination = readDeviceWorkspace(legacy.searchParams);
  assert.deepEqual(destination, { deviceId: 'dev_a', page: 'recordings' });

  const url = devicePageUrl(legacy.href, destination.deviceId, destination.page);
  assert.equal(url.searchParams.get('view'), 'devices');
  assert.equal(url.searchParams.get('device'), 'dev_a');
  assert.equal(url.searchParams.get('device_page'), 'recordings');
  assert.equal(url.searchParams.get('recording_status'), 'synced');
  assert.equal(url.searchParams.get('analyze_recording'), 'file_a');
  assert.equal(url.searchParams.has('recording_device'), false);
});

test('device subpages keep the same device and clear unrelated recording actions', () => {
  const original = 'http://127.0.0.1:8790/admin?view=devices&device=dev_a&device_page=recordings&recording_status=synced&analyze_recording=file_a';
  const diagnostics = devicePageUrl(original, 'dev_a', 'diagnostics');
  assert.deepEqual(readDeviceWorkspace(diagnostics.searchParams), { deviceId: 'dev_a', page: 'diagnostics' });
  assert.equal(diagnostics.searchParams.get('recording_status'), 'synced');
  assert.equal(diagnostics.searchParams.has('analyze_recording'), false);

  const firmware = devicePageUrl(diagnostics.href, 'dev_a', 'firmware');
  assert.equal(firmware.searchParams.get('device_page'), 'firmware');
  assert.deepEqual(readDeviceWorkspace(firmware.searchParams), { deviceId: 'dev_a', page: 'firmware' });

  const anotherDevice = devicePageUrl(firmware.href, 'dev_b');
  assert.deepEqual(readDeviceWorkspace(anotherDevice.searchParams), { deviceId: 'dev_b', page: 'details' });
  assert.equal(anotherDevice.searchParams.has('recording_status'), false);
  assert.equal(deviceListUrl(firmware.href).search, '?view=devices');
});
