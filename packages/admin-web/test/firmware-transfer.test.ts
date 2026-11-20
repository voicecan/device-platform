import assert from 'node:assert/strict';
import test from 'node:test';
import { bleChunkLadder, firmwareActionFor, firmwareErrorCopy, firmwareInstallBlocker, firmwareRefusalCopy, nextTransferSample, releaseNotesForLocale, shortFirmwareStatus, transferPercent, usbBlocksFirmwareInstall } from '../src/firmware-transfer.js';

test('the first transfer report seeds the sample without inventing a speed', () => {
  assert.deepEqual(nextTransferSample(null, 4_096, 1_000), { bytes: 4_096, at: 1_000, speed: 0 });
});

test('the smoothed speed follows the growing offset', () => {
  const first = nextTransferSample(null, 0, 0);
  const second = nextTransferSample(first, 100_000, 1_000);
  assert.equal(Math.round(second.speed), 100_000);
  const third = nextTransferSample(second, 300_000, 2_000);
  assert.equal(Math.round(third.speed), 140_000);
});

test('a report that moves backwards keeps the previous sample', () => {
  const sample = nextTransferSample(null, 10_000, 1_000);
  assert.deepEqual(nextTransferSample(sample, 9_000, 2_000), sample);
  assert.deepEqual(nextTransferSample(sample, 20_000, 1_000), sample);
});

test('percent never moves backwards and is clamped to the range', () => {
  assert.equal(transferPercent(0, 1_000, null), 0);
  assert.equal(transferPercent(250, 1_000, null), 25);
  assert.equal(transferPercent(250, 1_000, 40), 40);
  assert.equal(transferPercent(1_500, 1_000, null), 100);
  assert.equal(transferPercent(10, 0, 65), 65);
});

test('known device states block an install before the request is sent', () => {
  assert.equal(firmwareInstallBlocker({ recording: true, transferring: true, udisk: true }), 'recording');
  assert.equal(firmwareInstallBlocker({ recording: false, transferring: true, udisk: true }), 'transfer');
  assert.equal(firmwareInstallBlocker({ recording: false, transferring: false, udisk: true }), 'udisk');
  assert.equal(firmwareInstallBlocker({ recording: false, transferring: false, udisk: false }), null);
});

test('refusals carry a sentence the operator can act on', () => {
  assert.match(firmwareRefusalCopy('DEVICE_OTA_RECORDING'), /^Stop the recording/);
  assert.match(firmwareRefusalCopy(null, 'udisk'), /^Eject the U-disk/);
  assert.match(firmwareRefusalCopy('DEVICE_OTA_CHECK_02'), /refused the firmware transfer/);
  assert.match(firmwareRefusalCopy('DEVICE_BUSY'), /busy/);
  assert.match(firmwareRefusalCopy(null), /did not accept/);
});

test('an enabled but unconnected U-disk does not block an install', () => {
  assert.equal(usbBlocksFirmwareInstall(0), false);
  assert.equal(usbBlocksFirmwareInstall(1), false, 'enabled but no host is attached');
  assert.equal(usbBlocksFirmwareInstall(2), true, 'mounted as a U-disk');
  assert.equal(usbBlocksFirmwareInstall(null), false);
  assert.equal(usbBlocksFirmwareInstall(undefined), false);
});

test('the button checks first unless a package is available', () => {
  assert.equal(firmwareActionFor({ stage: 'idle', retry: 'check', updateAvailable: false }), 'check');
  assert.equal(firmwareActionFor({ stage: 'ready', retry: 'check', updateAvailable: false }), 'check');
  assert.equal(firmwareActionFor({ stage: 'ready', retry: 'check', updateAvailable: true }), 'upgrade');
});

test('a failure repeats the action that failed', () => {
  assert.equal(firmwareActionFor({ stage: 'failed', retry: 'upgrade', updateAvailable: true }), 'upgrade');
  assert.equal(firmwareActionFor({ stage: 'failed', retry: 'check', updateAvailable: false }), 'check');
});

test('bilingual notes pick the block for the page language', () => {
  const notes = '[zh]\n1. 优化配网体验\n2. 增强安全性\n[en]\n1. Smoother provisioning\n2. Stronger access control';
  const zh = releaseNotesForLocale(notes, 'zh');
  assert.deepEqual(zh.lines, ['1. 优化配网体验', '2. 增强安全性']);
  assert.equal(zh.translated, true);
  const en = releaseNotesForLocale(notes, 'en');
  assert.deepEqual(en.lines, ['1. Smoother provisioning', '2. Stronger access control']);
  assert.equal(en.translated, true);
});

test('single-language notes keep their text and report the language', () => {
  const chinese = releaseNotesForLocale('1. 优化配网体验\n2. 增强安全性', 'en');
  assert.equal(chinese.language, 'zh');
  assert.equal(chinese.translated, false, 'the caller labels the language instead of hiding the text');
  assert.equal(chinese.lines.length, 2);
  const english = releaseNotesForLocale('1. Faster sync', 'en');
  assert.deepEqual(english.lines, ['1. Faster sync']);
  assert.equal(english.translated, true);
});

test('a cancelled Bluetooth chooser collapses to one short sentence', () => {
  const message = 'No Bluetooth device was selected. Choose a nearby device advertising the required Service UUID and try again.\nNotFoundError: User cancelled the requestDevice() chooser.';
  assert.equal(shortFirmwareStatus(message), 'No Bluetooth device was selected.');
});

test('other failures keep their first sentence and stay short', () => {
  assert.equal(shortFirmwareStatus('The transfer timed out. Try again.'), 'The transfer timed out. Try again.');
  assert.equal(shortFirmwareStatus('FIRMWARE_PACKAGE_INVALID: Firmware package headers do not match the downloaded file.'), 'FIRMWARE_PACKAGE_INVALID: Firmware package headers do not match the downloaded file.');
  assert.equal(shortFirmwareStatus('x'.repeat(200)).length, 88, 'hard truncation keeps an ellipsis');
  assert.equal(shortFirmwareStatus(''), '');
});

test('a resumed offset and back-to-back callbacks do not fake a huge speed', () => {
  // Resumed at 13%: the first callback seeds the sample.
  const first = nextTransferSample(null, 300_000, 1_000);
  assert.equal(first.speed, 0);
  // Chunks arrive within the same tick; a naive delta would report MB/s.
  const burst = nextTransferSample(first, 340_000, 1_002);
  assert.equal(burst.speed, 0, 'window too short to measure');
  assert.equal(burst.bytes, 300_000, 'the sample stays at the last measured offset');
  // 500 ms later the measured rate is realistic (~80 KB/s).
  const measured = nextTransferSample(burst, 340_000, 1_500);
  assert.ok(measured.speed > 60_000 && measured.speed < 100_000, `speed ${measured.speed}`);
});

test('the unrelated-frame limit has its own sentence', () => {
  assert.equal(firmwareErrorCopy('OTA_UNRELATED_FRAME_LIMIT'), 'The device sent too many unrelated messages. Try again.');
  assert.equal(firmwareErrorCopy('No Bluetooth device was selected. Choose a nearby device advertising the required Service UUID and try again.\nNotFoundError: x'), 'No Bluetooth device was selected.');
});

test('the Bluetooth payload ladder starts big and steps down', () => {
  assert.deepEqual(bleChunkLadder(236), [220, 200, 180], 'the advertised 236 is a frame budget, not a payload ceiling');
  assert.deepEqual(bleChunkLadder(200), [200, 180], 'a smaller advertised size wins');
  assert.deepEqual(bleChunkLadder(0), [220, 200, 180], 'unknown packages start at the largest safe candidate');
  assert.deepEqual(bleChunkLadder(null), [220, 200, 180]);
});
