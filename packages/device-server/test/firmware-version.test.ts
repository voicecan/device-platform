import assert from 'node:assert/strict';
import test from 'node:test';
import { compareFirmwareVersions, parseFirmwareVersion, pickLatestFirmware } from '../src/firmware-version.js';

test('versions compare numerically, not lexically', () => {
  assert.ok(compareFirmwareVersions('v0.8.1', 'v0.8.0') > 0);
  assert.ok(compareFirmwareVersions('v0.10.0', 'v0.9.9') > 0, 'v0.10 is newer than v0.9');
  assert.ok(compareFirmwareVersions('0.6.4', 'v0.6.4') === 0, 'the v prefix is optional');
  assert.ok(compareFirmwareVersions('v0.7.12', 'v0.8.0') < 0);
  assert.ok(compareFirmwareVersions('v0.8.1', 'v0.8.1.0') === 0, 'trailing zero components are equal');
});

test('prereleases sort below the release they precede', () => {
  assert.ok(compareFirmwareVersions('v0.5.4-dev', 'v0.5.4') < 0);
  assert.ok(parseFirmwareVersion('v0.5.4-dev')?.prerelease === 'dev');
});

test('an unparseable version falls back to string order instead of throwing', () => {
  assert.equal(parseFirmwareVersion('nightly'), null);
  assert.ok(compareFirmwareVersions('nightly', 'v0.8.0') !== 0);
});

test('the newest row wins by version even when it was inserted first', () => {
  const rows = [
    { version: 'v0.7.12', created_at: '2026-11-18T13:47:06.917Z' },
    { version: 'v0.8.1', created_at: '2026-11-17T12:58:28.607Z' },
    { version: 'v0.8.0', created_at: '2026-11-17T11:16:04.739Z' },
    { version: 'v0.7.43', created_at: '2026-11-17T05:51:46.567Z' },
  ];
  assert.equal(pickLatestFirmware(rows)?.version, 'v0.8.1');
  assert.equal(pickLatestFirmware([]), undefined);
});

test('equal versions fall back to the newest insertion', () => {
  const rows = [
    { version: 'v0.8.0', created_at: '2026-11-17T11:16:04.739Z' },
    { version: 'v0.8.0', created_at: '2026-11-18T09:00:00.000Z' },
  ];
  assert.equal(pickLatestFirmware(rows)?.created_at, '2026-11-18T09:00:00.000Z');
});
