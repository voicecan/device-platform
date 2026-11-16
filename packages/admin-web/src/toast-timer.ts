export type ToastCountdown = { pause(): void; resume(): void; cancel(): void };

/**
 * Run a transient message timer that keeps the time it has left while the reader
 * is looking at it. `pause` holds the remaining time, `resume` continues from it.
 */
export function startToastCountdown(durationMs: number, onElapsed: () => void, now: () => number = Date.now): ToastCountdown {
  let remaining = Math.max(0, durationMs);
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const clear = (): void => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
  const elapsed = (): void => { remaining = Math.max(0, remaining - (now() - startedAt)); };
  const arm = (): void => { startedAt = now(); timer = setTimeout(() => { timer = undefined; stopped = true; onElapsed(); }, remaining); };
  if (remaining <= 0) onElapsed(); else arm();
  return {
    pause() { if (stopped || timer === undefined) return; elapsed(); clear(); },
    resume() { if (stopped || timer !== undefined) return; if (remaining <= 0) { stopped = true; onElapsed(); return; } arm(); },
    cancel() { stopped = true; clear(); },
  };
}
