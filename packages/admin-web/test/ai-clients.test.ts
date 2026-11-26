import assert from 'node:assert/strict';
import test from 'node:test';
import { aiClientCatalog, aiClientNames, aiClientOrder, aiClientTransport, otherAiClients } from '../src/recording-use-paths.js';

test('every offered AI client has a name and a transport', () => {
  for (const id of aiClientOrder) {
    assert.ok(aiClientNames[id]?.length, `${id} needs a display name`);
    assert.ok(['stdio', 'http', 'both'].includes(aiClientCatalog[id].transport), `${id} needs a transport`);
  }
  assert.equal(new Set(aiClientOrder).size, aiClientOrder.length, 'no duplicates');
});

test('the transport decides whether an address is required', () => {
  // Clients that run the handshake themselves can use stdio on this computer.
  assert.equal(aiClientTransport('codex'), 'both');
  assert.equal(aiClientTransport('claude'), 'both');
  assert.equal(aiClientTransport('hermes'), 'both');
  // A client without OAuth support stays on stdio.
  assert.equal(aiClientTransport('deepseek_harness'), 'stdio');
  // Connector-style clients are always given an address.
  for (const id of ['dots', 'claude_duet', 'grok', 'muse', 'qwen_work'] as const) {
    assert.equal(aiClientTransport(id), 'http', id);
  }
});

test('the fallback entry accepts either transport', () => {
  assert.deepEqual([...otherAiClients], ['generic']);
  assert.equal(aiClientTransport('generic'), 'both');
  assert.equal(aiClientNames.generic, 'Other MCP client');
});
