/**
 * Firmware versions are free-form strings (`v0.8.1`, `0.6.4`, `v0.5.4-dev`).
 * Selecting the "latest" package by insertion time quietly offers an older
 * build after a backport is uploaded, so ordering follows the version itself
 * and falls back to insertion time only when the strings are not comparable.
 */
export type FirmwareVersionParts = { numbers: number[]; prerelease: string };

export function parseFirmwareVersion(version: string): FirmwareVersionParts | null {
  const match = /^[vV]?(\d+(?:\.\d+)*)(?:[-+](.*))?$/.exec(version.trim());
  if (!match) return null;
  return { numbers: match[1]!.split('.').map((part) => Number(part)), prerelease: match[2] ?? '' };
}

/** Ascending comparison: negative when `a` is older, 0 when equal. */
export function compareFirmwareVersions(a: string, b: string): number {
  const left = parseFirmwareVersion(a); const right = parseFirmwareVersion(b);
  if (!left || !right) return a.localeCompare(b);
  const length = Math.max(left.numbers.length, right.numbers.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0);
    if (difference !== 0) return difference;
  }
  // A prerelease sorts below the release it precedes; a plain build () wins.
  if (left.prerelease === right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;
  return left.prerelease.localeCompare(right.prerelease);
}

/** Highest version wins; insertion time only breaks ties between equal versions. */
export function pickLatestFirmware<T extends { version: string; created_at?: string }>(rows: readonly T[]): T | undefined {
  return rows.reduce<T | undefined>((best, candidate) => {
    if (!best) return candidate;
    const order = compareFirmwareVersions(candidate.version, best.version);
    if (order !== 0) return order > 0 ? candidate : best;
    const newer = String(candidate.created_at ?? '').localeCompare(String(best.created_at ?? ''));
    return newer > 0 ? candidate : best;
  }, undefined);
}
