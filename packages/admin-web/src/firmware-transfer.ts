export type TransferSample = { bytes: number; at: number; speed: number };

/**
 * Tracks the smoothed speed of an OTA transfer. Offsets only grow, so a report
 * that moves backwards keeps the previous sample instead of showing a negative
 * speed, and the first delta seeds the estimate without a long ramp-up.
 */
export function nextTransferSample(previous: TransferSample | null, bytes: number, at: number): TransferSample {
  if (!previous) return { bytes, at, speed: 0 };
  if (bytes <= previous.bytes) return previous;
  const elapsed = at - previous.at;
  // A resumed transfer reports its absolute offset, and chunk callbacks can
  // arrive within the same millisecond: measuring over such a window produces
  // megabytes per second out of a few kilobytes. Only sample wide windows.
  if (elapsed < minimumSampleMs) return previous;
  const instant = (bytes - previous.bytes) / (elapsed / 1_000);
  const speed = previous.speed > 0 ? previous.speed * 0.6 + instant * 0.4 : instant;
  return { bytes, at, speed };
}

/** Shortest window a transfer sample is allowed to cover. */
export const minimumSampleMs = 250;

/** Percent for a byte offset, clamped so a late sample cannot move backwards. */
export function transferPercent(bytes: number, total: number, previous: number | null): number | null {
  if (!Number.isFinite(total) || total <= 0) return previous;
  const percent = Math.max(0, Math.min(100, Math.floor(bytes / total * 100)));
  return previous === null ? percent : Math.max(previous, percent);
}

/**
 * U-disk mode is only a problem while the device is actually mounted on a host.
 * `usb_state` 1 means the U-disk feature is enabled but nothing is connected;
 * installs work in that state, so only 2 (connected) blocks them.
 */
export function usbBlocksFirmwareInstall(usbState: number | null | undefined): boolean {
  return Number(usbState ?? 0) === 2;
}

export type FirmwareInstallBlocker = 'recording' | 'transfer' | 'udisk';

/**
 * The device refuses an install while it is recording, syncing or exported as a
 * U-disk. Checking the known state first turns a silent refusal into a reason.
 */
export function firmwareInstallBlocker(state: { recording: boolean; transferring: boolean; udisk: boolean }): FirmwareInstallBlocker | null {
  if (state.recording) return 'recording';
  if (state.transferring) return 'transfer';
  if (state.udisk) return 'udisk';
  return null;
}

/** Operator-facing sentence for a blocked or refused install, keyed for i18n. */
export function firmwareRefusalCopy(code: string | null | undefined, blocker?: FirmwareInstallBlocker | null): string {
  if (blocker === 'recording') return 'Stop the recording before installing firmware.';
  if (blocker === 'transfer') return 'Wait for the file transfer to finish before installing firmware.';
  if (blocker === 'udisk') return 'Eject the U-disk on the device before installing firmware.';
  switch (code) {
    case 'DEVICE_OTA_RECORDING': return 'Stop the recording before installing firmware.';
    case 'DEVICE_OTA_TRANSFERRING': return 'Wait for the file transfer to finish before installing firmware.';
    case 'DEVICE_OTA_UDISK_MODE': return 'Eject the U-disk on the device before installing firmware.';
    case 'DEVICE_BUSY':
    case 'DEVICE_OTA_UNAVAILABLE': return 'The device was busy. Try again in a moment.';
    default: return /^DEVICE_OTA_(?:CHECK|STATUS)_/.test(code ?? '') || code === 'DEVICE_OTA_REJECTED'
      ? 'The device refused the firmware transfer. Try again when it is idle.'
      : 'The device did not accept the firmware transfer. Wait until it is idle and try again.';
  }
}

export type FirmwareAction = 'check' | 'upgrade';

/**
 * The card has one button whose meaning depends on state: a failure repeats the
 * action that failed, an available package installs, everything else checks.
 */
export function firmwareActionFor(state: {
  stage: string;
  retry: FirmwareAction;
  updateAvailable: boolean;
}): FirmwareAction {
  if (state.stage === 'failed') return state.retry;
  if (state.updateAvailable) return 'upgrade';
  return 'check';
}

export type ReleaseNotesLocale = 'zh' | 'en';

/**
 * Release notes are a single free-text field. Releases that carry both
 * languages can mark blocks with "[zh]"/"[en]"; otherwise the text is shown as
 * published and the caller labels the language so a reader knows why it is not
 * translated.
 */
export function releaseNotesForLocale(notes: string, locale: ReleaseNotesLocale): { lines: string[]; language: ReleaseNotesLocale; translated: boolean } {
  const lines = notes.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const blocks = splitLanguageBlocks(lines);
  if (blocks) return { lines: blocks[locale], language: locale, translated: true };
  const language: ReleaseNotesLocale = hasChinese(lines.join(' ')) ? 'zh' : 'en';
  return { lines, language, translated: language === locale };
}

function splitLanguageBlocks(lines: string[]): Record<ReleaseNotesLocale, string[]> | null {
  const blocks: Record<ReleaseNotesLocale, string[]> = { zh: [], en: [] };
  const found = new Set<ReleaseNotesLocale>();
  let current: ReleaseNotesLocale | null = null;
  for (const line of lines) {
    const marker = /^\[(zh|en)\]\s*(.*)$/i.exec(line);
    if (marker) { current = marker[1]!.toLowerCase() as ReleaseNotesLocale; found.add(current); if (marker[2]) blocks[current].push(marker[2]); continue; }
    if (current) blocks[current].push(line);
  }
  if (!found.has('zh') || !found.has('en')) return null;
  return { zh: blocks.zh, en: blocks.en };
}

function hasChinese(text: string): boolean {
  return /[一-鿿]/.test(text);
}

/**
 * SDK failures arrive as multi-line diagnostics (message plus the raw DOM
 * exception). The ring shows one short sentence, so keep the first one.
 */
export function shortFirmwareStatus(message: string): string {
  const firstLine = message.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
  if (!firstLine) return message.trim();
  if (firstLine.length <= 90) return firstLine;
  const sentence = /^(.{1,90}?[.!?])(?:\s|$)/.exec(firstLine)?.[1];
  return sentence ?? `${firstLine.slice(0, 87)}…`;
}

/**
 * The core reports a bounded number of unrelated frames; anything above that
 * means the link is too noisy to keep the exchange open.
 */
export function firmwareErrorCopy(message: string): string {
  if (/^OTA_UNRELATED_FRAME_LIMIT/.test(message)) return 'The device sent too many unrelated messages. Try again.';
  return shortFirmwareStatus(message);
}

/**
 * The reviewed core paces one chunk per ~10 ms, so the only lever left is the
 * chunk itself: 180 bytes carries ~14 KB/s, 220 bytes ~17 KB/s.
 *
 * Bigger payloads are dropped by the Device without failing the write (a
 * 228-byte payload cost half the throughput once, silently), so the ladder never
 * starts above what this fleet accepts and steps down when an attempt moves no
 * bytes. The transport limit itself belongs to the reviewed runtime.
 */
export const bleChunkCandidates = [220, 200, 180] as const;

export function bleChunkLadder(advertised: number | null | undefined): number[] {
  const largest = bleChunkCandidates[0];
  const preferred = Number(advertised ?? 0) > 0 ? Math.min(Number(advertised), largest) : largest;
  // Only step down: a package that advertises less than the largest candidate
  // must never be tried above it.
  return [preferred, ...bleChunkCandidates.filter((size) => size < preferred)];
}
