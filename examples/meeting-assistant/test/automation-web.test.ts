import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildServer } from '../../../packages/device-server/src/app.js';
import { loadConfig } from '../../../packages/device-server/src/config.js';
import { DEMO_IDS, seedDemo } from '../../../packages/device-server/src/demo.js';
import { migrate } from '../../../packages/device-server/src/migrate.js';
import { startAutomationWebRunner } from '../src/automation-web.js';

test('web preview streams one authorized recording and sends the reviewed summary once', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'voicecan-web-trial-'));
  const config = await loadConfig({ VOICECAN_DATA_DIR: dataDir, VOICECAN_DEPLOYMENT_PROFILE: 'edge',
    VOICECAN_VIEWER_ALLOW_PASSWORD_CHANGE: 'false', VOICECAN_LOG_LEVEL: 'silent' });
  const passwords = { VOICECAN_DEMO_ADMIN_PASSWORD: 'private test admin password', VOICECAN_DEMO_VIEWER_PASSWORD: 'public test viewer password' };
  migrate(config);
  await seedDemo(config, passwords);
  const app = await buildServer(config);
  const runner = await startAutomationWebRunner(dataDir);
  t.after(async () => {
    await app.close();
    await new Promise<void>((done) => runner.close(() => done()));
    await rm(dataDir, { recursive: true, force: true });
  });

  const externalCalls: string[] = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    externalCalls.push(url);
    if (url.endsWith('/audio/transcriptions')) {
      assert.equal((init?.body as FormData).get('model'), 'gpt-transcribe');
      assert.equal(((init?.body as FormData).get('file') as File).size, 64_044);
      return Response.json({ text: 'Synthetic test speech.' });
    }
    const body = JSON.parse(String(init?.body));
    if (url.endsWith('/responses')) {
      assert.equal(body.model, 'gpt-5.4-mini');
      assert.match(body.input, /Synthetic test speech/);
      return Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify({
        reliable_speech: true, summary: 'Reviewed demo summary.', moments: [{ part: 0, note: 'Opening' }],
      }) }] }] });
    }
    assert.match(url, /^https:\/\/graph\.facebook\.com\//);
    assert.equal(body.to, '15550100200');
    assert.equal(body.template.components[0].parameters[0].text, 'AI notes · Reviewed demo summary.');
    return Response.json({ messages: [{ id: 'wamid.demo' }] });
  };

  async function login(username: string, password: string) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    assert.equal(response.statusCode, 200, response.body);
    return { cookie: String(response.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': response.json().data.csrf_token as string };
  }

  const headers = await login('demo-admin', passwords.VOICECAN_DEMO_ADMIN_PASSWORD);
  const viewer = await login('demo', passwords.VOICECAN_DEMO_VIEWER_PASSWORD);
  const previewUrl = '/api/v1/recording-automation/preview';
  const payload = { recording_id: DEMO_IDS.recording, api_key: 'test-key', transcription_model: 'gpt-transcribe', summary_model: 'gpt-5.4-mini', output: 'meeting', language: 'en' };
  assert.equal((await app.inject({ method: 'POST', url: previewUrl, headers: viewer, payload })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: previewUrl, headers: { cookie: headers.cookie }, payload })).statusCode, 403);
  const insecure = await app.inject({ method: 'POST', url: previewUrl, headers, payload, remoteAddress: '192.168.0.20' });
  assert.equal(insecure.json().code, 'AUTOMATION_SECURE_CONNECTION_REQUIRED');
  assert.equal(externalCalls.length, 0);
  const preview = await app.inject({ method: 'POST', url: previewUrl, headers, payload });
  assert.equal(preview.statusCode, 200, preview.body);
  assert.equal(preview.json().data.result.summary, 'Reviewed demo summary.');
  assert.equal(externalCalls.length, 2);
  assert.doesNotMatch(preview.body, /test-key/);

  const sendUrl = '/api/v1/recording-automation/send';
  const delivery = { recording_id: DEMO_IDS.recording, preview_id: preview.json().data.preview_id, recipient: '+15550100200',
    token: 'test-token', version: 'v24.0', phone_id: '1234', template: 'meeting_summary', template_language: 'en' };
  const sent = await app.inject({ method: 'POST', url: sendUrl, headers, payload: delivery });
  assert.equal(sent.statusCode, 200, sent.body);
  assert.equal(sent.json().data.message_id, 'wamid.demo');
  const replay = await app.inject({ method: 'POST', url: sendUrl, headers, payload: delivery });
  assert.equal(replay.json().data.message_id, 'wamid.demo');
  assert.equal((await app.inject({ method: 'POST', url: sendUrl, headers, payload: { ...delivery, recipient: '+15550100201' } })).statusCode, 409);
  assert.equal(externalCalls.length, 3);
});
