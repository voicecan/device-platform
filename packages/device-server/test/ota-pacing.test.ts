import assert from 'node:assert/strict';
import test from 'node:test';
import { capOtaRate, nextOtaRate, otaCautiousGrowth, otaPacingDefaults, otaPanRateCap, otaWindowBudgetBytes, shouldResumeTransfer } from '../src/ota-pacing.js';

test('the first window starts under the device receive queue', () => {
  const budget = otaWindowBudgetBytes(otaPacingDefaults.startBytesPerSecond, 1_480);
  // Ten chunks of 1480 bytes fit in the device queue; stay above one chunk and
  // below that depth so the very first burst cannot overflow it.
  assert.ok(budget >= 1_480, 'at least one chunk');
  assert.ok(budget < 10 * 1_480, 'below the receive queue depth');
});

test('a clean window probes upward and a lossy one halves', () => {
  const start = otaPacingDefaults.startBytesPerSecond;
  const faster = nextOtaRate(start, false);
  const slower = nextOtaRate(start, true);
  assert.equal(faster, Math.round(start * otaPacingDefaults.growth));
  assert.equal(slower, Math.max(otaPacingDefaults.minimumBytesPerSecond, Math.round(start * otaPacingDefaults.backoff)), 'a halved start rate lands on the floor');
});

test('the rate stays inside the configured bounds', () => {
  assert.equal(nextOtaRate(otaPacingDefaults.maximumBytesPerSecond, false), otaPacingDefaults.maximumBytesPerSecond);
  assert.equal(nextOtaRate(otaPacingDefaults.minimumBytesPerSecond, true), otaPacingDefaults.minimumBytesPerSecond);
  assert.equal(nextOtaRate(0, false), Math.round(otaPacingDefaults.startBytesPerSecond * otaPacingDefaults.growth));
});

test('the probe reaches Wi-Fi speeds quickly', () => {
  let rate = otaPacingDefaults.startBytesPerSecond;
  for (let window = 0; window < 9; window += 1) rate = nextOtaRate(rate, false);
  assert.ok(rate > 1_000_000, `reached ${Math.round(rate / 1024)} KB/s after nine windows`);
});

test('after a loss the rate creeps up instead of racing', () => {
  const lossy = nextOtaRate(80 * 1024, false, otaPacingDefaults, true);
  assert.equal(lossy, Math.round(80 * 1024 * otaCautiousGrowth), 'cautious growth applies once the link complained');
  const fresh = nextOtaRate(80 * 1024, false, otaPacingDefaults, false);
  assert.ok(fresh > lossy, 'the first phase still probes hard');
});

test('a transfer resumes only while the offset keeps moving', () => {
  assert.equal(shouldResumeTransfer({ attempts: 0, nextOffset: 315_540, resumeOffset: 0 }), true);
  assert.equal(shouldResumeTransfer({ attempts: 0, nextOffset: 315_540, resumeOffset: 315_540 }), false, 'no progress since the last attempt');
  assert.equal(shouldResumeTransfer({ attempts: 8, nextOffset: 900_000, resumeOffset: 0 }), false, 'attempt budget spent');
  assert.equal(shouldResumeTransfer({ attempts: 7, nextOffset: 900_000, resumeOffset: 0, maxAttempts: 8 }), true, 'last attempt still allowed');
});

test('a Bluetooth PAN relay caps the paced rate', () => {
  assert.equal(capOtaRate(4 * 1024 * 1024, otaPanRateCap), otaPanRateCap);
  assert.equal(capOtaRate(96 * 1024, otaPanRateCap), 96 * 1024, 'a slower rate is left alone');
  assert.equal(capOtaRate(4 * 1024 * 1024, null), 4 * 1024 * 1024, 'no cap on Wi-Fi');
});
