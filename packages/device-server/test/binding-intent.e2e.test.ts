import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { migrate } from '../src/migrate.js';
import { ApiError } from '../../admin-web/src/api-error.js';
import { bindingBrowserRequest } from '../../admin-web/src/binding-browser-session.js';

test('binding intent survives browser refresh and remains server-authoritative without a page callback', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'voicecan-binding-intent-'));
  const config = await loadConfig({
    VOICECAN_DATA_DIR: dataDir,
    VOICECAN_PUBLIC_BASE_URL: 'http://127.0.0.1:8787',
    VOICECAN_DEVICE_ADVERTISE_HOST: '192.168.50.20',
    VOICECAN_BLE_SERVICE_UUID: '1a12',
    VOICECAN_LOG_LEVEL: 'silent',
  });
  migrate(config);
  const app = await buildServer(config);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });

  const setup = await app.inject({ method: 'POST', url: '/api/v1/setup/admin', payload: { username: 'admin', password: 'correct horse battery staple' } });
  assert.equal(setup.statusCode, 201, setup.body);
  const groupId = setup.json().data.group_id as string;
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'admin', password: 'correct horse battery staple' } });
  const adminHeaders = { cookie: String(login.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': login.json().data.csrf_token as string };

  const localGroups = await app.inject({ method: 'GET', url: '/api/v1/user-groups', headers: { authorization: `Bearer vcd_local_${config.localOperatorKey.toString('base64url')}` } });
  assert.equal(localGroups.statusCode, 200, localGroups.body);
  assert.equal(localGroups.json().data[0].id, groupId);
  const rejectedLocalKey = await app.inject({ method: 'GET', url: '/api/v1/user-groups', headers: { authorization: 'Bearer vcd_local_invalid' } });
  assert.equal(rejectedLocalKey.statusCode, 401, rejectedLocalKey.body);

  const badAddress = 'ws://127.0.0.1:8787/device/v1/ws';
  const check = await app.inject({ method: 'POST', url: '/api/v1/settings/device-access', headers: adminHeaders, payload: { device_ws_url: badAddress } });
  assert.equal(check.json().data.device_ws_issue, 'DEVICE_WS_LOOPBACK');
  assert.equal(check.json().data.preferred_device_ws_url, 'ws://192.168.50.20:8787/device/v1/ws');
  const badBinding = await app.inject({ method: 'POST', url: '/api/v1/binding-intents', headers: adminHeaders, payload: { group_id: groupId, allowed_origin: 'http://127.0.0.1:8787', device_ws_url: badAddress } });
  assert.equal(badBinding.statusCode, 400);
  assert.equal(badBinding.json().code, 'DEVICE_WS_LOOPBACK');

  const created = await app.inject({ method: 'POST', url: '/api/v1/binding-intents', headers: adminHeaders, payload: { group_id: groupId, allowed_origin: 'http://127.0.0.1:8787', expected_sn: 'INTENT-0001', display_name: 'AI prepared recorder', network_mode: 'existing', locale: 'en', idempotency_key: 'binding-test-1' } });
  assert.equal(created.statusCode, 201, created.body);
  const bindingIntentTtlMs = Date.parse(created.json().data.expires_at) - Date.now();
  assert.ok(bindingIntentTtlMs > 29 * 60_000 && bindingIntentTtlMs <= 30 * 60_000, `unexpected binding intent TTL: ${bindingIntentTtlMs}ms`);
  const intentId = created.json().data.id as string;
  const launchUrl = new URL(created.json().data.launch_url as string);
  assert.equal(launchUrl.searchParams.get('binding_intent'), intentId);
  const launchToken = new URLSearchParams(launchUrl.hash.slice(1)).get('launch');
  assert.ok(launchToken?.startsWith('vcd_bind_'));

  const exchanged = await app.inject({ method: 'POST', url: '/api/v1/binding-intents/exchange', headers: { origin: 'http://127.0.0.1:8787' }, payload: { launch_token: launchToken } });
  assert.equal(exchanged.statusCode, 200, exchanged.body);
  assert.equal(exchanged.json().data.status, 'user_action');
  let browserCookie = String(exchanged.headers['set-cookie']).split(';')[0]!;
  assert.match(browserCookie, /^vc_binding=/);
  const launchReplay = await app.inject({ method: 'POST', url: '/api/v1/binding-intents/exchange', headers: { origin: 'http://127.0.0.1:8787' }, payload: { launch_token: launchToken } });
  assert.equal(launchReplay.statusCode, 403, launchReplay.body);

  const refreshedBeforeSelection = await app.inject({ method: 'GET', url: `/api/v1/binding-intents/${intentId}/browser`, headers: { cookie: browserCookie } });
  assert.equal(refreshedBeforeSelection.statusCode, 200, refreshedBeforeSelection.body);
  assert.equal(refreshedBeforeSelection.json().data.display_name, 'AI prepared recorder');
  assert.equal(refreshedBeforeSelection.json().data.ble_service_uuid, '00001a12-0000-1000-8000-00805f9b34fb');
  assert.equal('ble_name_prefix' in refreshedBeforeSelection.json().data, false);
  assert.equal(refreshedBeforeSelection.json().data.device_ws_url, 'ws://192.168.50.20:8787/device/v1/ws');

  const withoutBindingCookie = await app.inject({ method: 'GET', url: `/api/v1/binding-intents/${intentId}/browser`, headers: adminHeaders });
  assert.equal(withoutBindingCookie.statusCode, 200, 'administrator can still read a task after the browser cookie expires');
  const deniedGrant = await app.inject({ method: 'POST', url: `/api/v1/binding-intents/${intentId}/grant`, headers: adminHeaders, payload: {} });
  assert.equal(deniedGrant.statusCode, 401);
  assert.equal(deniedGrant.json().code, 'BINDING_SESSION_REQUIRED');
  const resumedPaths: string[] = [];
  let resumedCookie = adminHeaders.cookie;
  const resumedGrant = await bindingBrowserRequest<{ provisioning_token: string }>(async <T>(path: string, options?: RequestInit): Promise<T> => {
    resumedPaths.push(path);
    const response = await app.inject({ method: options?.method === 'POST' ? 'POST' : 'GET', url: `/api/v1${path}`, headers: { ...adminHeaders, cookie: resumedCookie, origin: 'http://127.0.0.1:8787' }, ...(options?.body ? { payload: {} } : {}) });
    if (response.headers['set-cookie']) {
      browserCookie = String(response.headers['set-cookie']).split(';')[0]!;
      resumedCookie = `${adminHeaders.cookie}; ${browserCookie}`;
    }
    const payload = response.json();
    if (response.statusCode >= 400) throw new ApiError(response.statusCode, payload.code, payload.message);
    return payload.data as T;
  }, intentId, 'grant');
  assert.deepEqual(resumedPaths, [`/binding-intents/${intentId}/grant`, `/binding-intents/${intentId}/reopen`, `/binding-intents/${intentId}/grant`]);
  const claim = await app.inject({ method: 'POST', url: '/api/v1/provisioning-sessions/claim', headers: { origin: 'http://127.0.0.1:8787' }, payload: { provisioning_token: resumedGrant.provisioning_token, manufacturer: 'Voicecan', serial_number: 'INTENT-0001', bluetooth_name: 'CAPSO-INTENT', device_ws_url: badAddress } });
  assert.equal(claim.statusCode, 201, claim.body);
  assert.equal(claim.json().data.wss_url, 'ws://192.168.50.20:8787/device/v1/ws');
  assert.equal(claim.json().data.display_name, 'AI prepared recorder');
  const recovery = await app.inject({ method: 'GET', url: '/api/v1/admin/backups/status', headers: adminHeaders });
  assert.equal(recovery.statusCode, 200);
  assert.equal(recovery.json().data.current, true, 'the newly issued device credential must already have a verified recovery copy');

  for (const stage of ['ble_authenticated', 'configured']) {
    const progress = await app.inject({ method: 'POST', url: `/api/v1/provisioning-sessions/${claim.json().data.provisioning_session_id}/progress`, headers: { origin: 'http://127.0.0.1:8787' }, payload: { continuation_token: claim.json().data.continuation_token, stage } });
    assert.equal(progress.statusCode, 200, progress.body);
  }

  const refreshedAfterConfiguration = await app.inject({ method: 'GET', url: `/api/v1/binding-intents/${intentId}/browser`, headers: { cookie: browserCookie } });
  assert.equal(refreshedAfterConfiguration.statusCode, 200, refreshedAfterConfiguration.body);
  assert.equal(refreshedAfterConfiguration.json().data.status, 'configured');
  assert.equal(refreshedAfterConfiguration.json().data.device_id, claim.json().data.device_id);
  const authoritativeStatus = await app.inject({ method: 'GET', url: `/api/v1/binding-intents/${intentId}`, headers: adminHeaders });
  assert.equal(authoritativeStatus.statusCode, 200, authoritativeStatus.body);
  assert.equal(authoritativeStatus.json().data.status, 'configured');
  assert.equal(authoritativeStatus.json().data.device_id, claim.json().data.device_id);
  const history = await app.inject({ method: 'GET', url: '/api/v1/binding-intents?filter=unfinished&limit=10&offset=0', headers: adminHeaders });
  assert.equal(history.statusCode, 200, history.body);
  const entry = history.json().data.items.find((row: { id: string }) => row.id === intentId);
  assert.equal(entry.status, 'configured');
  assert.equal(entry.serial_number, 'INTENT-0001');
  assert.equal(entry.binding_path, 'web');
  for (const secret of ['browser_session_hash', 'launch_token_hash', 'device_token', 'token_ciphertext']) assert.equal(secret in entry, false);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/binding-intents?limit=1000', headers: adminHeaders })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/binding-intents?offset=-1', headers: adminHeaders })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/binding-intents', headers: { cookie: browserCookie } })).statusCode, 401, 'single-task cookie cannot enumerate history');
  const reopenPath = `/api/v1/binding-intents/${intentId}/reopen`;
  assert.equal((await app.inject({ method: 'POST', url: reopenPath, headers: { cookie: adminHeaders.cookie, origin: 'http://127.0.0.1:8787' }, payload: {} })).statusCode, 403, 'reopen requires CSRF');
  assert.equal((await app.inject({ method: 'POST', url: reopenPath, headers: { ...adminHeaders, origin: 'http://evil.invalid' }, payload: {} })).statusCode, 403);
  const reopened = await app.inject({ method: 'POST', url: reopenPath, headers: { ...adminHeaders, origin: 'http://127.0.0.1:8787' }, payload: {} });
  assert.equal(reopened.statusCode, 200, reopened.body);
  assert.equal(reopened.json().data.id, intentId);
  const newCookie = String(reopened.headers['set-cookie']).split(';')[0]!;
  assert.notEqual(newCookie, browserCookie);
  const restored = await app.inject({ method: 'GET', url: `/api/v1/binding-intents/${intentId}/browser`, headers: { cookie: newCookie } });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().data.provisioning_session_id, claim.json().data.provisioning_session_id);
  assert.equal(restored.json().data.device_id, claim.json().data.device_id);
  assert.equal(restored.json().data.status, 'configured');
  assert.equal(restored.json().data.expires_at, created.json().data.expires_at, 'reopening history does not extend device authorization');
  const configuredGrant = await app.inject({ method: 'POST', url: `/api/v1/binding-intents/${intentId}/grant`, headers: { cookie: newCookie }, payload: {} });
  assert.equal(configuredGrant.statusCode, 409, 'renewing the browser cookie cannot restart configured work');
  const outsider = await app.inject({ method: 'POST', url: '/api/v1/users', headers: adminHeaders, payload: { username: 'history-outsider', password: 'another long password', role: 'user' } });
  assert.equal(outsider.statusCode, 201);
  const outsiderLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'history-outsider', password: 'another long password' } });
  const outsiderHeaders = { cookie: String(outsiderLogin.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': outsiderLogin.json().data.csrf_token as string, origin: 'http://127.0.0.1:8787' };
  for (const target of [intentId, 'missing']) assert.equal((await app.inject({ method: 'POST', url: `/api/v1/binding-intents/${target}/reopen`, headers: outsiderHeaders, payload: {} })).statusCode, 404);

  const archivePath = `/api/v1/binding-intents/${intentId}/history`;
  const archive = (archived: boolean, headers = adminHeaders) => app.inject({ method: 'PATCH', url: archivePath, headers, payload: { archived } });
  const list = async (filter: string, headers = adminHeaders) => {
    const response = await app.inject({ method: 'GET', url: `/api/v1/binding-intents?filter=${filter}`, headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().data.items as { id: string; status: string }[];
  };
  assert.equal((await archive(true, { ...adminHeaders, 'x-csrf-token': '' })).statusCode, 403);
  assert.equal((await archive(true, outsiderHeaders)).statusCode, 404);
  assert.equal((await archive(true)).statusCode, 200);
  assert.equal((await archive(true)).statusCode, 200);
  assert.equal((await list('unfinished')).some((task) => task.id === intentId), false);
  assert.equal((await list('all')).some((task) => task.id === intentId), false);
  assert.equal((await list('archived')).find((task) => task.id === intentId)?.status, 'configured');

  const peer = await app.inject({ method: 'POST', url: '/api/v1/users', headers: adminHeaders, payload: { username: 'history-peer', password: 'history peer password', role: 'system_admin' } });
  assert.equal(peer.statusCode, 201);
  const peerLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'history-peer', password: 'history peer password' } });
  const peerHeaders = { ...adminHeaders, cookie: String(peerLogin.headers['set-cookie']).split(';')[0]! };
  assert.equal((await list('all', peerHeaders)).some((task) => task.id === intentId), true);
  assert.equal((await list('archived', peerHeaders)).some((task) => task.id === intentId), false);
  assert.equal((await archive(false)).statusCode, 200);
  assert.equal((await list('archived')).some((task) => task.id === intentId), false);
  assert.equal((await list('unfinished')).find((task) => task.id === intentId)?.status, 'configured');
});
