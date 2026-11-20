import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectFirmwarePackage, FirmwarePackageError } from '@voicecan/device-core/node';
import { firmwarePackageMessage, maximumFirmwareImageBytes } from '../src/firmware-package.js';

test('every problem the core can report has an operator sentence', () => {
  for (const problem of ['TRUNCATED', 'NOT_A_PACKAGE', 'VERSION_UNUSABLE', 'LENGTH_MISMATCH', 'CHECKSUM_MISMATCH', 'INCONSISTENT'] as const) {
    const copy = firmwarePackageMessage(problem);
    assert.ok(copy.length > 0, problem);
    assert.match(copy, /\.$/, `${problem} should read as a sentence`);
    // The header layout must not leak through operator copy.
    assert.doesNotMatch(copy, /offset|byte|endian|magic|\d{1,3}\s*bytes/i, problem);
  }
});

test('an unpackageable file is rejected by the reviewed core', async () => {
  const cases: Array<[Buffer, string]> = [
    // Long enough to carry a container header, but without one.
    [Buffer.from('custom firmware fixture'.repeat(8)), 'NOT_A_PACKAGE'],
    [Buffer.alloc(8), 'TRUNCATED'],
  ];
  for (const [payload, problem] of cases) {
    await assert.rejects(inspectFirmwarePackage(new Uint8Array(payload)), (error: unknown) => {
      assert.ok(error instanceof FirmwarePackageError, String(error));
      assert.equal(error.problem, problem);
      assert.equal(error.code, `FIRMWARE_PACKAGE_${problem}`);
      assert.ok(firmwarePackageMessage(error.problem).length > 0);
      return true;
    });
  }
});

test('the upload cap stays a transport limit', () => {
  assert.equal(maximumFirmwareImageBytes, 32 * 1024 * 1024);
});
