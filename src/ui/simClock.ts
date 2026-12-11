/**
 * Real-time → sim-tick conversion for the render loop.
 * The loop stays in the React hook; this part is pure so it can be tested
 * without a DOM or a WebGL context.
 */

import { BALANCE } from '../config/balance';

export interface SimClock {
  /** Milliseconds accumulated toward the next sim tick, after speed scaling. */
  elapsedMs: number;
}

export interface ClockOptions {
  paused: boolean;
  /** 1× is real time at `tickHz`. Higher values spend the frame's time faster. */
  speed: number;
  /** Wall-clock milliseconds of one sim tick at 1×. */
  tickMs: number;
  /** Cap on ticks returned from a single call (spiral-of-death guard). */
  maxTicks: number;
}

export function advanceSimClock(
  clock: SimClock,
  dtMs: number,
  { paused, speed, tickMs, maxTicks }: ClockOptions,
): { ticks: number; alpha: number } {
  const alphaOf = (): number => (tickMs > 0 ? Math.min(1, Math.max(0, clock.elapsedMs / tickMs)) : 0);
  if (!(dtMs > 0) || paused || !(speed > 0) || !(tickMs > 0) || maxTicks < 1) return { ticks: 0, alpha: alphaOf() };
  const budget = tickMs * maxTicks;
  clock.elapsedMs = Math.min(clock.elapsedMs + dtMs * speed, budget);
  const ticks = Math.floor(clock.elapsedMs / tickMs);
  clock.elapsedMs -= ticks * tickMs;
  return { ticks, alpha: alphaOf() };
}

/** Nearest configured speed. A tie prefers the slower one. */
export function clampSpeed(speed: number): (typeof BALANCE.speeds)[number] {
  let best: (typeof BALANCE.speeds)[number] = BALANCE.speeds[0];
  for (const candidate of BALANCE.speeds) {
    if (Math.abs(candidate - speed) < Math.abs(best - speed)) best = candidate;
  }
  return best;
}
