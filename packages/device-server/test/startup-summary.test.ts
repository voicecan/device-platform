import assert from 'node:assert/strict';
import test from 'node:test';
import { formatStartupSummary } from '../src/startup-summary.js';

test('startup summary asks the operator to initialize before exposing access', () => {
  const pending = formatStartupSummary({ adminUrl: 'http://127.0.0.1:8787/admin', deviceWsUrl: 'ws://192.168.1.8:8787/device/v1/ws', detailedLogPath: 'data/logs/device-server.log', dataDirectory: 'data', setupPending: true });
  assert.match(pending, /Admin:\s+http:\/\/127\.0\.0\.1:8787\/admin/);
  assert.match(pending, /Keep this server private until setup is complete/);
  assert.match(pending, /create the first administrator/);
  const ready = formatStartupSummary({ adminUrl: 'http://127.0.0.1:8787/admin', deviceWsUrl: 'ws://127.0.0.1:8787/device/v1/ws', detailedLogPath: null, dataDirectory: 'data' });
  assert.match(ready, /Setup:\s+complete/);
  assert.doesNotMatch(ready, /First-time setup is required/);
});
