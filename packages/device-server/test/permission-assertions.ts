import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';

/**
 * POSIX mode bits do not exist on Windows: `chmod`/`stat` report 0o666 for files
 * and 0o777 for directories whatever the ACL says, so ownership assertions
 * cannot hold there. The file is still resolved, so a missing path keeps failing
 * on every platform.
 */
export const posixPermissionsEnforced = process.platform !== 'win32';

/** Asserts the exact permission bits on Unix; on Windows only that the path exists. */
export async function assertMode(path: string, expected: number): Promise<void> {
  const info = await stat(path);
  if (!posixPermissionsEnforced) return;
  assert.equal(info.mode & 0o777, expected, `${path} should be ${expected.toString(8)}`);
}

/** Asserts no group/other bits on Unix; on Windows only that the path exists. */
export async function assertOwnerOnly(path: string): Promise<void> {
  const info = await stat(path);
  if (!posixPermissionsEnforced) return;
  assert.equal(info.mode & 0o077, 0, `${path} must not be group or world accessible`);
}
