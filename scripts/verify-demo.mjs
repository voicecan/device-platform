import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export async function verifyDemo(environment = process.env) {
  const base = new URL(environment.DEMO_BASE_URL);
  if (base.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(base.hostname)) throw new Error('Demo verification requires HTTPS');
  if (base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw new Error('DEMO_BASE_URL must be an origin without credentials');
  const password = environment.VOICECAN_DEMO_VIEWER_PASSWORD;
  if (!password) throw new Error('VOICECAN_DEMO_VIEWER_PASSWORD is required');
  const request = (path, options = {}) => fetch(new URL(path, base), { ...options, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  for (const path of ['/health/ready', '/admin', '/admin/app.js', '/admin/lc3-wasm.wasm']) {
    const response = await request(path); assert.equal(response.status, 200, `Public asset ${path}`); await response.body?.cancel();
  }
  const setup = await request('/api/v1/setup/status');
  assert.equal((await setup.json()).data.status, 'ready');
  const login = await request('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'demo', password }) });
  assert.equal(login.status, 200, 'Demo viewer login');
  const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const csrf = (await login.json()).data.csrf_token;
  const headers = { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' };
  try {
    const me = (await (await request('/api/v1/auth/me', { headers })).json()).data;
    assert.equal(me.role, 'user'); assert.equal(me.membership_role, 'viewer');
    assert.equal(me.can_change_password, false); assert.equal(me.can_mutate_group, false);
    const refreshed = await request('/api/v1/auth/refresh', { method: 'POST', headers, body: '{}' });
    assert.equal(refreshed.status, 200, 'Viewer session refresh'); await refreshed.body?.cancel();
    const devices = (await (await request('/api/v1/devices', { headers })).json()).data;
    assert.ok(devices.some(device => device.id === 'dev_demo_recorder'));
    for (const path of ['/api/v1/devices/dev_demo_recorder/sync', '/api/v1/recordings/file_demo-sample/retry']) {
      const denied = await request(path, { method: 'POST', headers, body: JSON.stringify({ reason: 'Demo verification' }) });
      assert.equal(denied.status, 403, 'Viewer business write denied'); assert.equal((await denied.json()).code, 'VIEWER_READ_ONLY');
    }
    const change = await request('/api/v1/auth/change-password', { method: 'POST', headers, body: '{}' });
    assert.equal(change.status, 403); assert.equal((await change.json()).code, 'PASSWORD_CHANGE_DISABLED');
    for (const path of ['/api/v1/users', '/api/v1/user-groups/group_demo/members', '/api/v1/open-platform/applications/app_demo_showcase', '/api/v1/open-platform/overview', '/api/v1/open-platform/oauth-clients', '/api/v1/open-platform/call-logs', '/api/v1/open-platform/download-grants', '/api/v1/open-platform/security-alerts', '/api/v1/event-endpoints/endpoint_demo_disabled/deliveries?status=dead', '/api/v1/audit-logs', '/api/v1/admin/storage']) {
      const response = await request(path, { headers }); assert.equal(response.status, 200, `Viewer inspection ${path}`);
      const body = await response.text(); assert.doesNotMatch(body, /password_hash|token_hash|secret_ciphertext|token_ciphertext/);
    }
    const application = (await (await request('/api/v1/open-platform/applications/app_demo_showcase', { headers })).json()).data;
    assert.equal(application.collaborator_role, 'viewer'); assert.ok(application.credentials.length); assert.ok(application.webhooks.length);
    for (const path of ['/api/v1/admin/backups/status', '/api/v1/admin/backups/export']) {
      const response = await request(path, { headers }); assert.equal(response.status, 404, 'Viewer cannot read backups'); await response.body?.cancel();
    }
    const credential = await request('/api/v1/open-platform/applications/app_demo_showcase/credentials', { method: 'POST', headers, body: JSON.stringify({ name: 'Demo verification', scopes: ['devices:sync'], reason: 'Demo verification' }) });
    assert.equal(credential.status, 403, 'Viewer cannot issue credentials with write scopes');
    assert.equal((await credential.json()).code, 'SCOPE_EXCEEDS_ACCOUNT');
    const recording = (await (await request('/api/v1/recordings/file_demo-sample', { headers })).json()).data;
    const audio = await request('/api/v1/files/file_demo-sample/content', { headers });
    assert.equal(audio.status, 200); assert.match(audio.headers.get('content-type'), /audio\/wav/);
    const hash = createHash('sha256'); let bytes = 0;
    for await (const chunk of audio.body) { hash.update(chunk); bytes += chunk.length; }
    assert.equal(bytes, 64_044); assert.equal(hash.digest('hex'), recording.sha256);
    // A successful handshake followed by authentication rejection validates the
    // public WSS Upgrade path without enrolling or controlling a real device.
    const wsUrl = new URL('/device/v1/ws', base); wsUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    await new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl); let opened = false;
      const timer = setTimeout(() => { socket.close(); reject(new Error('WSS verification timed out')); }, 10_000);
      socket.onopen = () => { opened = true; };
      socket.onerror = () => { clearTimeout(timer); reject(new Error('Public WSS connection failed')); };
      socket.onclose = (event) => { clearTimeout(timer); opened && event.code === 1008 ? resolve() : reject(new Error('Expected unauthenticated WSS rejection')); };
    });
  } finally {
    const logout = await request('/api/v1/auth/logout', { method: 'POST', headers, body: '{}' }); await logout.body?.cancel();
  }
  process.stdout.write('Public Demo HTTPS, assets, viewer access, write restrictions, audio integrity and WSS checks passed.\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verifyDemo().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
