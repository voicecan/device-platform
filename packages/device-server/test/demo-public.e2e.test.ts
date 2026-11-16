import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { seedDemo } from '../src/demo.js';
import { migrate } from '../src/migrate.js';
import { verifyDemo } from '../../../scripts/verify-demo.mjs';

test('deployment verifier exercises the real HTTP assets, streaming audio, session policy and WebSocket gateway', { timeout: 30_000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'voicecan-demo-http-'));
  const passwords = { VOICECAN_DEMO_ADMIN_PASSWORD: 'private test admin password', VOICECAN_DEMO_VIEWER_PASSWORD: 'public test viewer password' };
  const config = await loadConfig({ VOICECAN_DATA_DIR: dataDir, VOICECAN_DEPLOYMENT_PROFILE: 'edge', VOICECAN_VIEWER_ALLOW_PASSWORD_CHANGE: 'false', VOICECAN_LOG_LEVEL: 'silent' });
  migrate(config); await seedDemo(config, passwords);
  const app = await buildServer(config);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  await verifyDemo({ DEMO_BASE_URL: address, VOICECAN_DEMO_VIEWER_PASSWORD: passwords.VOICECAN_DEMO_VIEWER_PASSWORD });
});
