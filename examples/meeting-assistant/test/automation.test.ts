import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { RecordingFile } from '@voicecan/contracts';
import { AutomationRuns } from '../src/automation.js';
import { ProviderFailure } from '../src/automation-providers.js';

const file = { id: 'file_test', device_id: 'dev_test', revision: 1, actual_size: 1000, sha256: 'digest' } as RecordingFile;
const result = { summary: 'Approved test content.', moments: [] };

test('replayed events and concurrent requests reuse one analysis and one accepted send', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'voicecan-automation-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let analyses = 0;
  let sends = 0;
  const processor = {
    source: async () => file,
    analyze: async () => { analyses += 1; return result; },
    send: async () => { sends += 1; return 'wamid.example'; },
  };
  const first = new AutomationRuns(dir, processor);
  const second = new AutomationRuns(dir, processor);
  await Promise.all([first.enqueue(file.id), second.enqueue(file.id)]);
  await Promise.all([first.analyze(file.id), second.analyze(file.id)]);
  await Promise.all([first.send(file.id), second.send(file.id)]);
  await second.send(file.id);
  assert.equal(analyses, 1);
  assert.equal(sends, 1);
  assert.equal((await second.read(file.id))?.phase, 'accepted');
});

test('known send rejection can be retried, then an uncertain outcome stops further attempts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'voicecan-automation-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let authorized = true;
  let sends = 0;
  const runs = new AutomationRuns(dir, {
    source: async () => { if (!authorized) throw new Error('RECORDING_UNAVAILABLE'); return file; },
    analyze: async () => result,
    send: async () => {
      if (++sends === 1) throw new ProviderFailure('whatsapp', 429);
      throw new ProviderFailure('whatsapp');
    },
  });
  await runs.enqueue(file.id);
  await runs.analyze(file.id);
  authorized = false;
  await runs.send(file.id);
  assert.equal(sends, 0);
  assert.equal((await runs.read(file.id))?.error, 'RECORDING_UNAVAILABLE');
  authorized = true;
  await runs.send(file.id, true);
  assert.equal((await runs.read(file.id))?.phase, 'rejected');
  await runs.send(file.id, true);
  assert.equal((await runs.read(file.id))?.phase, 'send_unknown');
  await runs.send(file.id, true);
  assert.equal(sends, 2);
});
