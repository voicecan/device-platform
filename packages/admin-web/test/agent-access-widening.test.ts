import assert from 'node:assert/strict';
import test from 'node:test';
import { agentAccessWideningBody } from '../src/recording-use-paths.js';

// The permissions endpoint is version-checked: a request without the version the
// page read is rejected as INVALID_REQUEST, which the interface reports as
// "Check the values and try again."
test('widening an Agent Access connection carries the version it read', () => {
  const body = agentAccessWideningBody(4, ['devices:read', 'devices:sync'], ['devices:sync']);
  assert.equal(body.version, 4);
  assert.deepEqual(body.permissions, ['devices:read', 'devices:sync']);
  assert.equal(body.reason, 'Add devices:sync from Agent Access');
  assert.ok(JSON.parse(JSON.stringify(body)).version === 4, 'the version survives serialization');
});

test('widening keeps the full preset scope list, not only the added scopes', () => {
  const scopes = ['devices:read', 'recordings:read', 'recordings:download_link:create', 'devices:sync'];
  const body = agentAccessWideningBody(1, scopes, ['devices:sync']);
  assert.deepEqual(body.permissions, scopes);
});
