import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import type { ServerConfig } from './config.js';
import { seedDemoShowcase } from './demo-showcase.js';
import { SCHEMA_VERSION } from './schema.js';
import { hashPassword } from './security.js';
import type { StoredFile } from './storage.js';
import { FilesystemStorage } from './storage.js';

export const DEMO_IDS = {
  admin: 'user_demo_admin', viewer: 'user_demo_viewer', group: 'group_demo',
  device: 'dev_demo_recorder',
  recording: 'file_demo-sample', application: 'app_demo_showcase', webhook: 'endpoint_demo_disabled',
} as const;

// Generated public audio, independent of protocol fixtures and real recordings.
// Emit bounded chunks through the same streaming storage path as real uploads.
function* sampleWav(): Generator<Buffer> {
  const rate = 16_000; const samples = rate * 2; const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + samples * 2, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(samples * 2, 40);
  yield header;
  for (let start = 0; start < samples; start += 1600) {
    const chunk = Buffer.alloc(3200);
    for (let i = 0; i < 1600; i++) {
      const position = start + i;
      const fade = Math.min(1, position / 1600, (samples - position) / 1600);
      chunk.writeInt16LE(Math.round(2000 * fade * Math.sin(2 * Math.PI * 440 * position / rate)), i * 2);
    }
    yield chunk;
  }
}

export async function seedDemo(config: ServerConfig, environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (config.databaseDriver !== 'sqlite' || config.storageDriver !== 'server_relay' || config.deploymentProfile !== 'edge') throw new Error('DEMO_REQUIRES_SQLITE_EDGE_RELAY');
  if (config.viewerAllowPasswordChange) throw new Error('DEMO_REQUIRES_VIEWER_PASSWORD_CHANGES_DISABLED');
  const adminPassword = environment.VOICECAN_DEMO_ADMIN_PASSWORD;
  const viewerPassword = environment.VOICECAN_DEMO_VIEWER_PASSWORD;
  if (!adminPassword || !viewerPassword || adminPassword.length < 12 || viewerPassword.length < 12 || adminPassword === viewerPassword) throw new Error('DEMO_REQUIRES_DISTINCT_PASSWORDS_AT_LEAST_12_CHARACTERS');
  // Precompute hashes before opening the write transaction. Existing passwords
  // are never overwritten; normal administrator recovery remains authoritative.
  const [adminHash, viewerHash] = await Promise.all([hashPassword(adminPassword), hashPassword(viewerPassword)]);
  const markerPath = resolve(config.dataDir, 'demo-instance.json');
  const database = new DatabaseSync(config.databaseFile, { enableForeignKeyConstraints: true });
  try {
    const version = database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number };
    if (version.version !== SCHEMA_VERSION) throw new Error('DEMO_MIGRATION_REQUIRED');
    try {
      const marker = JSON.parse(await readFile(markerPath, 'utf8')) as { kind?: string };
      if (marker.kind !== 'voicecan-public-demo') throw new Error('DEMO_MARKER_INVALID');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const users = database.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
      if (users.count !== 0) throw new Error('DEMO_REFUSES_EXISTING_INSTALLATION');
      await writeFile(markerPath, JSON.stringify({ kind: 'voicecan-public-demo', version: 1 }), { mode: 0o600, flag: 'wx' });
    }
    const storage = new FilesystemStorage(config.storageDir);
    const locator = storage.locator(DEMO_IDS.recording);
    const recording = database.prepare('SELECT id FROM recording_files WHERE id=?').get(DEMO_IDS.recording);
    // Repair a missing sample file after an interrupted first seed. Refuse to
    // replace an immutable object; receive() also enforces this atomically.
    let stored: StoredFile | undefined;
    try { await stat(storage.resolveLocator(locator)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      stored = await storage.receive(DEMO_IDS.recording, Readable.from(sampleWav()), 64_044);
    }
    if (!recording && !stored) {
      // A previous attempt stored the sample before committing its metadata.
      const { createHash } = await import('node:crypto');
      const { createReadStream } = await import('node:fs');
      const hash = createHash('sha256'); let bytes = 0;
      for await (const chunk of createReadStream(storage.resolveLocator(locator))) { bytes += chunk.length; hash.update(chunk); }
      if (bytes !== 64_044) throw new Error('DEMO_SAMPLE_INVALID');
      stored = { locator, size: bytes, sha256: hash.digest('hex') };
    }
    const timestamp = new Date().toISOString();
    database.exec('BEGIN IMMEDIATE');
    try {
      const userInsert = database.prepare('INSERT INTO users(id,username,normalized_username,display_name,role,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING');
      userInsert.run(DEMO_IDS.admin, 'demo-admin', 'demo-admin', 'Demo administrator', 'system_admin', adminHash, timestamp, timestamp);
      userInsert.run(DEMO_IDS.viewer, 'demo', 'demo', 'Shared demo viewer', 'user', viewerHash, timestamp, timestamp);
      database.prepare('INSERT INTO user_groups(id,name,created_at,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING').run(DEMO_IDS.group, 'Public demonstration', timestamp, timestamp);
      const membership = database.prepare('INSERT INTO group_memberships(id,user_id,group_id,role,created_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING');
      membership.run('membership_demo_admin', DEMO_IDS.admin, DEMO_IDS.group, 'group_admin', timestamp, timestamp);
      membership.run('membership_demo_viewer', DEMO_IDS.viewer, DEMO_IDS.group, 'viewer', timestamp, timestamp);
      const viewer = database.prepare('SELECT u.role,m.role AS membership_role,m.active,u.disabled_at FROM users u JOIN group_memberships m ON m.user_id=u.id WHERE m.id=? AND u.id=? AND m.group_id=?').get('membership_demo_viewer', DEMO_IDS.viewer, DEMO_IDS.group) as { role: string; membership_role: string; active: number; disabled_at: string | null } | undefined;
      if (!viewer || viewer.role !== 'user' || viewer.membership_role !== 'viewer' || !viewer.active || viewer.disabled_at) throw new Error('DEMO_VIEWER_POLICY_CHANGED');
      database.prepare('INSERT INTO devices(id,manufacturer,sn,display_name,model,group_id,online,created_at,updated_at) VALUES(?,?,?,?,?,?,0,?,?) ON CONFLICT(id) DO NOTHING').run(DEMO_IDS.device, 'Demo', 'DEMO-RECORDER-001', 'Demo recorder (sample data)', 'Public demonstration', DEMO_IDS.group, timestamp, timestamp);
      if (!recording && stored) {
        database.prepare(`INSERT INTO recording_files(id,device_id,credential_epoch,session_id,attribute,revision,expected_size,actual_size,sha256,status,transport,storage_locator,media_container,media_codec,media_content_type,media_filename_extension,media_sample_rate_hz,media_channels,media_bit_depth,duration_ms,media_metadata_source,created_at,synced_at,updated_at)
          VALUES(?,?,1,1,1,1,?,?,?,'synced','server_relay',?,'wav','pcm_s16le','audio/wav','wav',16000,1,16,2000,'server_verified',?,?,?)`).run(DEMO_IDS.recording, DEMO_IDS.device, stored.size, stored.size, stored.sha256, stored.locator, timestamp, timestamp, timestamp);
      }
      seedDemoShowcase(database, config, timestamp, DEMO_IDS);
      database.prepare('UPDATE server_settings SET setup_completed_at=COALESCE(setup_completed_at,?) WHERE singleton=1').run(timestamp);
      database.exec('COMMIT');
    } catch (error) { database.exec('ROLLBACK'); throw error; }
    await rm(resolve(config.dataDir, 'setup-token'), { force: true });
    await writeFile(resolve(config.dataDir, 'demo-ready'), 'ready\n', { mode: 0o600 });
  } finally { database.close(); }
}
