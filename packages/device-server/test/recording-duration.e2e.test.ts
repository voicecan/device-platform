import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DatabaseActor } from '../src/database.js';
import { DEMO_IDS, seedDemo } from '../src/demo.js';
import { migrate } from '../src/migrate.js';

test('duration sorting backfills matching recordings before pagination and places unknown durations last', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'voicecan-duration-sort-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const config = await loadConfig({ VOICECAN_DATA_DIR: dataDir, VOICECAN_DEPLOYMENT_PROFILE: 'edge',
    VOICECAN_VIEWER_ALLOW_PASSWORD_CHANGE: 'false', VOICECAN_LOG_LEVEL: 'silent' });
  migrate(config);
  const password = 'viewer testing password';
  await seedDemo(config, { VOICECAN_DEMO_ADMIN_PASSWORD: 'administrator testing password', VOICECAN_DEMO_VIEWER_PASSWORD: password });
  const db = new DatabaseActor(config.databaseFile);
  const time = '2025-01-01T00:00:00.000Z';
  const session = 1_735_689_600;
  const longest = 'file_duration-from-header';
  const locator = 'du/' + longest;
  // A synthetic LC3 container header for 300 frames at 10 ms per frame.
  const bytes = Buffer.alloc(18);
  const size = bytes.length + 300 * 22;
  bytes.writeUInt16LE(0xcc1c, 0);
  bytes.writeUInt16LE(18, 2);
  bytes.writeUInt16LE(160, 4);
  bytes.writeUInt16LE(160, 6);
  bytes.writeUInt16LE(1, 8);
  bytes.writeUInt16LE(1000, 10);
  bytes.writeUInt32LE(300 * 160, 14);
  const path = join(config.storageDir, locator);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  await truncate(path, size);
  try {
    const fixtures = [
      { id: longest, session, status: 'synced', duration: null, locator, size },
      { id: 'file_duration-short-a', session: session + 1, status: 'synced', duration: 1000 },
      { id: 'file_duration-short-b', session: session + 2, status: 'synced', duration: 1000 },
      { id: 'file_duration-unknown', session: session + 3, status: 'pending', duration: null },
      { id: 'file_duration-outside-date', session: session + 5, status: 'synced', duration: 4000 },
    ];
    for (const fixture of fixtures) {
      await db.run(`INSERT INTO recording_files(id,device_id,credential_epoch,session_id,attribute,revision,
        expected_size,actual_size,status,storage_locator,media_container,duration_ms,created_at,updated_at)
        VALUES(?,?,1,?,0,1,?,?,?,?,?,?,?,?)`, [fixture.id, DEMO_IDS.device, fixture.session, fixture.size ?? 100,
        fixture.size ?? null, fixture.status, fixture.locator ?? null, fixture.locator ? null : 'lc3', fixture.duration, time, time]);
    }
  } finally {
    await db.close();
  }

  const app = await buildServer(config);
  try {
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'demo', password } });
    assert.equal(login.statusCode, 200, login.body);
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const base = `/api/v1/files?limit=1&device_id=${DEMO_IDS.device}&search=DEMO&recorded_after=${session * 1000}&recorded_before=${(session + 4) * 1000}`;
    for (const [sort, expected] of [
      ['duration_desc', [longest, 'file_duration-short-b', 'file_duration-short-a', 'file_duration-unknown']],
      ['duration_asc', ['file_duration-short-b', 'file_duration-short-a', longest, 'file_duration-unknown']],
    ] as const) {
      let cursor: string | null = null;
      for (const id of expected) {
        const response = await app.inject({ url: base + '&sort=' + sort + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), headers: { cookie } });
        assert.equal(response.statusCode, 200, response.body);
        const page = response.json().data;
        assert.equal(page.total_count, expected.length);
        assert.equal(page.items.length, 1);
        assert.equal(page.items[0].id, id);
        if (id === longest) assert.equal(page.items[0].timing.duration_ms, 3000);
        cursor = page.next_cursor;
      }
      assert.equal(cursor, null);
    }
  } finally {
    await app.close();
  }
});
