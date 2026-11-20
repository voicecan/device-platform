import { FirmwarePackageError, type FirmwarePackageProblem } from '@voicecan/device-core/node';

/**
 * The OTA container layout lives inside the reviewed core. This module only
 * turns the problem codes it reports into operator-facing sentences, so the
 * public repository never describes the header itself.
 */
export const maximumFirmwareImageBytes = 32 * 1024 * 1024;

const messages: Readonly<Record<FirmwarePackageProblem, string>> = {
  TRUNCATED: 'The file is too small to contain an OTA image header.',
  NOT_A_PACKAGE: 'The file is not an OTA image: the container header is missing.',
  VERSION_UNUSABLE: 'The OTA image header does not carry a usable version string.',
  LENGTH_MISMATCH: 'The OTA image header length does not match the file size.',
  CHECKSUM_MISMATCH: 'The OTA image checksum does not match its payload.',
  INCONSISTENT: 'The OTA image header is not consistent with its payload.',
};

export function firmwarePackageMessage(problem: FirmwarePackageProblem): string {
  return messages[problem] ?? messages.INCONSISTENT;
}

/** Sentence for a rejected image, or null when the failure was not a packaging problem. */
export function firmwarePackageProblemMessage(error: unknown): string | null {
  return error instanceof FirmwarePackageError ? firmwarePackageMessage(error.problem) : null;
}
