import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DatabaseActor } from '../src/database.js';
import { migrate } from '../src/migrate.js';

const quotaBytes = 6_000;

test('storage quota reserves transfers in flight, not every discovered recording', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'voicecan-storage-quota-'));
  const config = await loadConfig({
    VOICECAN_DATA_DIR: dataDir,
    VOICECAN_PUBLIC_BASE_URL: 'http://127.0.0.1:8787',
    VOICECAN_SIMULATOR: 'true',
    VOICECAN_LOG_LEVEL: 'silent',
    VOICECAN_MAX_FILE_BYTES: '4096',
    // The quota under test must be the only reason a transfer is refused.
    VOICECAN_DISK_WARNING_RATIO: '0.98',
    VOICECAN_DISK_STOP_RATIO: '0.999',
  });
  migrate(config);
  const db = new DatabaseActor(config.databaseFile);
  const app = await buildServer(config, { database: db });
  t.after(async () => { await app.close(); await db.close(); await rm(dataDir, { recursive: true, force: true }); });

  const setup = await app.inject({ method: 'POST', url: '/api/v1/setup/admin', payload: { username: 'admin', password: 'correct horse battery staple' } });
  const groupId = setup.json().data.group_id as string;
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'admin', password: 'correct horse battery staple' } });
  const headers = { cookie: String(login.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': login.json().data.csrf_token as string, origin: 'http://127.0.0.1:8787' };
  const storage = await app.inject({ method: 'PATCH', url: '/api/v1/admin/storage', headers, payload: { max_storage_bytes: quotaBytes, warning_ratio: 0.98, stop_ratio: 0.999, reason: 'Quota reservation test' } });
  assert.equal(storage.statusCode, 200, storage.body);

  const simulated = await app.inject({ method: 'POST', url: '/api/v1/simulator/devices', headers, payload: { manufacturer: 'Voicecan', sn: 'QUOTA-1', model: 'CAPSO', group_id: groupId } });
  assert.equal(simulated.statusCode, 201, simulated.body);
  const deviceId = simulated.json().data.device.id as string;
  const now = (): string => new Date().toISOString();

  // A Device reports a backlog far above the quota. Discovery alone must not
  // reserve it: an offline Device would otherwise hold the platform's storage
  // for recordings it may never deliver.
  for (let session = 1; session <= 10; session += 1) {
    await db.run("INSERT INTO recording_files(id,device_id,credential_epoch,session_id,attribute,revision,expected_size,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'pending',?,?)", [`file-backlog-${session}`, deviceId, 1, session, 0, 1, 900, now(), now()]);
  }
  const plan = (session: number, contentLength: number) => app.inject({
    method: 'POST', url: '/api/v1/simulator/files', headers,
    payload: { device_id: deviceId, session_id: session, attribute: 0, content_length: contentLength },
  });

  // Pulling one recording from that backlog is allowed: the quota only has to
  // cover stored bytes plus transfers that are actually in flight.
  const pulled = await plan(11, 2_000);
  assert.equal(pulled.statusCode, 201, pulled.body);
  assert.equal(pulled.json().data.transport, 'filesystem_http');
  const fileId = pulled.json().data.file_id as string;
  await db.run("UPDATE recording_files SET status='syncing',transport='filesystem_http',updated_at=? WHERE id=?", [now(), fileId]);

  // 2,000 in flight + 3,900 still fits; a full-size file no longer does.
  assert.equal((await plan(12, 3_900)).statusCode, 201);
  const refused = await plan(13, 4_096);
  assert.equal(refused.statusCode, 507, refused.body);
  assert.equal(refused.json().code, 'STORAGE_QUOTA_EXCEEDED');

  // Committing the transfer moves its bytes from reserved to stored, so the
  // same space is never admitted twice.
  await db.run("UPDATE recording_files SET status='synced',actual_size=2000,storage_locator='filesystem://quota-1',sha256=?,synced_at=?,updated_at=? WHERE id=?", ['0'.repeat(64), now(), now(), fileId]);
  const afterCommit = await plan(14, 4_096);
  assert.equal(afterCommit.statusCode, 507, afterCommit.body);
  assert.equal(afterCommit.json().code, 'STORAGE_QUOTA_EXCEEDED');
  assert.equal((await plan(15, 4_000)).statusCode, 201);
});
