import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DatabaseActor } from '../src/database.js';
import { migrate } from '../src/migrate.js';

const older = Buffer.from('official firmware fixture v0.8.0');
const newer = Buffer.from('official firmware fixture v0.9.0, published after the first import');

test('a firmware check imports the official release once and notices newer releases', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'voicecan-firmware-on-demand-'));
  const config = await loadConfig({ VOICECAN_DATA_DIR: dataDir, VOICECAN_PUBLIC_BASE_URL: 'http://127.0.0.1:8787', VOICECAN_LOG_LEVEL: 'silent' });
  migrate(config);
  const db = new DatabaseActor(config.databaseFile);
  const app = await buildServer(config, { database: db });
  t.after(async () => { await app.close(); await db.close(); await rm(dataDir, { recursive: true, force: true }); });

  const setup = await app.inject({ method: 'POST', url: '/api/v1/setup/admin', payload: { username: 'admin', password: 'correct horse battery staple' } });
  const groupId = setup.json().data.group_id as string;
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'admin', password: 'correct horse battery staple' } });
  const headers = { cookie: String(login.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': login.json().data.csrf_token as string };
  const timestamp = new Date().toISOString();
  await db.run("INSERT INTO devices(id,manufacturer,sn,model,hardware_version,firmware_version,group_id,online,created_at,updated_at) VALUES(?,?,?,?,?,?,?,1,?,?)", ['device-b100', 'Voicecan', 'B100-0001', 'CAPSO', 'B100', 'v0.7.0', groupId, timestamp, timestamp]);
  const check = (actor = headers) => app.inject({ method: 'GET', url: '/api/v1/devices/device-b100/firmware/latest?channel=production', headers: actor });
  const catalog = async () => (await app.inject({ method: 'GET', url: '/api/v1/admin/firmware-packages', headers })).json().data as Array<{ id: string; version: string; status: string; object_path: string }>;

  // A stub release server whose published build can change between checks.
  const originalFetch = globalThis.fetch;
  let published: { version: string; body: Buffer; notes: string } = { version: 'v0.8.0', body: older, notes: '1. 优化浏览器体验' };
  let offline = false;
  const releaseServer: string[] = [];
  const metadataFor = (): Record<string, unknown> => ({ id: `official-${published.version}`, version: published.version, hw_version: 'B100', release_channel: 'production', release_notes: published.notes, package_size: published.body.length, checksum: createHash('sha256').update(published.body).digest('hex'), crc16: 41825, max_ble_chunk: 236, is_required: false, published_at: '2026-11-18T00:00:00.000Z', up_to_date: false, file_url: `/api/v1/public/device-firmware/official-${published.version}/file` });
  globalThis.fetch = async (input) => {
    const url = String(input);
    releaseServer.push(url);
    if (offline) throw new Error('release server unreachable');
    if (url.includes('hw_version=B99')) return new Response(JSON.stringify({ success: false }), { status: 404, headers: { 'content-type': 'application/json' } });
    if (url.includes('/latest?')) return new Response(JSON.stringify({ success: true, data: metadataFor() }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.endsWith(`/official-${published.version}/file`)) return new Response(published.body, { status: 200, headers: { 'content-type': 'application/octet-stream', 'content-length': String(published.body.length) } });
    throw new Error(`unexpected firmware request: ${url}`);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const downloads = () => releaseServer.filter((url) => url.endsWith('/file')).length;

  // The Device page has one button, so the check itself fills the empty catalog.
  // Read-only accounts keep the plain answer: a check never writes the catalog.
  const viewer = await app.inject({ method: 'POST', url: '/api/v1/users', headers, payload: { username: 'firmware-viewer', password: 'viewer correct horse battery staple' } });
  assert.equal(viewer.statusCode, 201, viewer.body);
  assert.equal((await app.inject({ method: 'PUT', url: `/api/v1/user-groups/${groupId}/members`, headers, payload: { user_id: viewer.json().data.id, role: 'viewer' } })).statusCode, 201);
  const viewerLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'firmware-viewer', password: 'viewer correct horse battery staple' } });
  const viewerHeaders = { cookie: String(viewerLogin.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': viewerLogin.json().data.csrf_token as string };
  const viewerCheck = await check(viewerHeaders);
  assert.equal(viewerCheck.statusCode, 404, viewerCheck.body);
  assert.equal(viewerCheck.json().code, 'FIRMWARE_NOT_FOUND');
  assert.equal(releaseServer.length, 0, 'a read-only account must not fill the catalog');

  const first = await check();
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().data.firmware.version, 'v0.8.0');
  assert.equal(first.json().data.firmware.source, 'official');
  assert.equal(first.json().data.firmware.hw_version, 'B100');
  assert.equal(first.json().data.firmware.release_channel, 'production');
  assert.equal(first.json().data.firmware.up_to_date, false);
  assert.equal(first.json().data.firmware.release_notes, '1. 优化浏览器体验');
  assert.deepEqual(await readFile(join(config.firmwareDir, first.json().data.firmware.object_path)), older);
  assert.equal((await catalog()).length, 1);
  assert.equal(downloads(), 1);

  // A second check asks the release server again but holds the same build: no download.
  const recheck = await check();
  assert.equal(recheck.statusCode, 200, recheck.body);
  assert.equal(recheck.json().data.firmware.version, 'v0.8.0');
  assert.equal(downloads(), 1, 'an already imported release must not be downloaded again');

  // The package route keeps streaming the verified local copy without the network.
  const packageResponse = await app.inject({ method: 'GET', url: '/api/v1/devices/device-b100/firmware/package?channel=production', headers });
  assert.equal(packageResponse.statusCode, 200, packageResponse.body);
  assert.equal(packageResponse.headers['x-voicecan-firmware-version'], 'v0.8.0');
  assert.deepEqual(packageResponse.rawPayload, older);
  assert.equal(downloads(), 1);

  // A release published later is picked up by the next check.
  published = { version: 'v0.9.0', body: newer, notes: '2. 新增功能' };
  const upgraded = await check();
  assert.equal(upgraded.statusCode, 200, upgraded.body);
  assert.equal(upgraded.json().data.firmware.version, 'v0.9.0');
  assert.equal(upgraded.json().data.firmware.release_notes, '2. 新增功能');
  assert.deepEqual(await readFile(join(config.firmwareDir, upgraded.json().data.firmware.object_path)), newer);
  assert.equal(downloads(), 2);
  const twoReleases = await catalog();
  assert.deepEqual(twoReleases.map((row) => row.version).sort(), ['v0.8.0', 'v0.9.0']);

  // A withdrawn release stays withdrawn: the check falls back to the local build.
  const newestId = twoReleases.find((row) => row.version === 'v0.9.0')!.id;
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/admin/firmware-packages/${newestId}/archive`, headers })).statusCode, 200);
  const afterArchive = await check();
  assert.equal(afterArchive.statusCode, 200, afterArchive.body);
  assert.equal(afterArchive.json().data.firmware.version, 'v0.8.0');
  assert.equal(downloads(), 2, 'an archived release must not be imported again');

  // An unreachable release server still answers from the local catalog, and the
  // failure cools down instead of stalling every later click.
  offline = true;
  const beforeOutage = releaseServer.length;
  const outage = await check();
  assert.equal(outage.statusCode, 200, outage.body);
  assert.equal(outage.json().data.firmware.version, 'v0.8.0');
  const afterOutage = releaseServer.length;
  assert.ok(afterOutage > beforeOutage, 'the check must ask the release server');
  assert.equal((await check()).statusCode, 200);
  assert.equal(releaseServer.length, afterOutage, 'a failed source is not retried on every click');

  // A release server without a build for this hardware keeps the local answer.
  await db.run('UPDATE devices SET hardware_version=? WHERE id=?', ['B99', 'device-b100']);
  offline = false;
  const unmatched = await check();
  assert.equal(unmatched.statusCode, 404, unmatched.body);
  assert.equal(unmatched.json().code, 'FIRMWARE_NOT_FOUND');
});
