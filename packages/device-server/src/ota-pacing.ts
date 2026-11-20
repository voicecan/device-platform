/**
 * The Device never reports how much of the image it has absorbed: it only
 * re-requests an offset when its receive queue overflows. Pacing therefore has
 * to be adaptive — probe upward while nothing is lost, halve on the first
 * re-request — so the send rate converges on what the current link can carry
 * (a Bluetooth PAN is an order of magnitude slower than a Wi-Fi join).
 */
export type OtaPacing = {
  startBytesPerSecond: number;
  minimumBytesPerSecond: number;
  maximumBytesPerSecond: number;
  windowMs: number;
  growth: number;
  backoff: number;
};

export const otaPacingDefaults: OtaPacing = {
  // The first window must fit the Device's ten-chunk receive queue, otherwise it
  // overflows immediately: 34 KB/s over 400 ms is ~13.9 KB.
  startBytesPerSecond: 34 * 1024,
  minimumBytesPerSecond: 24 * 1024,
  maximumBytesPerSecond: 4 * 1024 * 1024,
  windowMs: 400,
  // Probing hard is fine until the link answers with a rewind. After that the
  // rate only creeps up: a Bluetooth PAN absorbs ~80 KB/s and a faster ramp just
  // fills the socket buffer, which makes the reported progress run ahead of what
  // the Device has actually written.
  growth: 1.6,
  backoff: 0.5,
};

/** Growth factor once the link has shown it cannot keep up. */
export const otaCautiousGrowth = 1.15;

/** Windows to hold the rate after a loss before probing upward again. */
export const otaPacingCooldownWindows = 2;

/** Bytes allowed in one pacing window, floored at a single chunk so progress never stalls. */
export function otaWindowBudgetBytes(rate: number, chunkSize: number, pacing: OtaPacing = otaPacingDefaults): number {
  const budget = Math.floor(rate * pacing.windowMs / 1_000);
  return Math.max(chunkSize, budget);
}

/**
 * Multiplicative decrease on loss; otherwise grow — quickly while the link has
 * never complained, cautiously once it has (`sawLoss`).
 */
export function nextOtaRate(current: number, overloaded: boolean, pacing: OtaPacing = otaPacingDefaults, sawLoss = false): number {
  const rate = Number.isFinite(current) && current > 0 ? current : pacing.startBytesPerSecond;
  const growth = sawLoss ? otaCautiousGrowth : pacing.growth;
  const next = overloaded ? rate * pacing.backoff : rate * growth;
  return Math.round(Math.min(pacing.maximumBytesPerSecond, Math.max(pacing.minimumBytesPerSecond, next)));
}

/**
 * A transfer that lost data is worth resuming while the Device keeps making
 * progress; the same offset twice means the image or the link is broken.
 */
export function shouldResumeTransfer(state: {
  attempts: number;
  nextOffset: number;
  resumeOffset: number;
  maxAttempts?: number;
}): boolean {
  const limit = state.maxAttempts ?? 8;
  if (state.attempts >= limit) return false;
  return state.nextOffset > state.resumeOffset;
}

/** A Bluetooth PAN relay carries roughly 80 KB/s; never pace above this ceiling. */
export const otaPanRateCap = 150 * 1024;

/** Clamp a paced rate to the ceiling the current link can plausibly carry. */
export function capOtaRate(rate: number, cap: number | null): number {
  if (!cap || !Number.isFinite(cap)) return rate;
  return Math.min(rate, cap);
}
