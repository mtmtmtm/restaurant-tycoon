/**
 * Player opening schedule and the day's planned arrivals.
 *
 * `openTick` / `closeTick` count ticks from the moment service starts
 * (`open_day`). Parties arrive only in `[openTick, closeTick)`; at
 * `closeTick` the day moves to closing (no new arrivals, in-flight guests
 * drain). The arrival plan is drawn from the sim rng when the day opens, so
 * it is part of the save and replays deterministically.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE, secondsToTicks } from '../config/balance';
import { forecastGuests } from './economy';
import { spawnParty } from './parties';
import type { Rng } from './rng';
import type { ServiceHost } from './service';

export interface DaySchedule {
  /** First tick (after service starts) at which guests may arrive. */
  openTick: number;
  /** Tick (after service starts) when the doors close; exclusive. */
  closeTick: number;
}

export interface PlannedArrival {
  /** Ticks after service starts; always within `[openTick, closeTick)`. */
  atTick: number;
  size: number;
}

/** The running day's clock. Present only during service and closing. */
export interface DayClock {
  /** Sim tick at which `open_day` started service. */
  openedAtTick: number;
  /** Copy of the schedule this day opened with (edits apply to the next day). */
  schedule: DaySchedule;
  arrivals: PlannedArrival[];
  /** Index of the next arrival in `arrivals` not yet spawned. */
  nextArrival: number;
  /** Sim tick at which closing began, or null while open. */
  closingStartedTick: number | null;
}

export function defaultSchedule(): DaySchedule {
  return { openTick: 0, closeTick: secondsToTicks(BALANCE.defaultOpenWindowSeconds) };
}

/** Why a schedule is unacceptable, or null if it is fine. */
export function scheduleProblem(s: unknown): string | null {
  if (typeof s !== 'object' || s === null) return 'schedule is not an object';
  const { openTick, closeTick } = s as Partial<DaySchedule>;
  if (!Number.isSafeInteger(openTick) || (openTick as number) < 0) return 'openTick must be a non-negative integer';
  if (!Number.isSafeInteger(closeTick)) return 'closeTick must be an integer';
  if ((closeTick as number) <= (openTick as number)) return 'closeTick must be after openTick';
  if ((closeTick as number) > secondsToTicks(BALANCE.maxOpenWindowSeconds)) {
    return `closeTick must be at most ${secondsToTicks(BALANCE.maxOpenWindowSeconds)}`;
  }
  return null;
}

/**
 * Party sizes summing to the forecast guest count, spread over the window:
 * party i of n arrives at a random tick inside the i-th equal slice. The
 * first party's draw is squeezed into the slice's first
 * `firstArrivalMaxSeconds`, so the room is not empty for long after opening
 * (same rng draws as before, so a plan stays deterministic).
 */
export function planArrivals(rng: Rng, schedule: DaySchedule, reputation: number): PlannedArrival[] {
  const window = schedule.closeTick - schedule.openTick;
  let remaining = forecastGuests(reputation, window);
  const sizes: number[] = [];
  while (remaining > 0) {
    const size = rng.int(BALANCE.partySizeMin, Math.min(BALANCE.partySizeMax, remaining));
    sizes.push(size);
    remaining -= size;
  }
  const slice = window / Math.max(1, sizes.length);
  const firstSpan = Math.min(slice, secondsToTicks(BALANCE.firstArrivalMaxSeconds));
  return sizes.map((size, i) => ({
    atTick: Math.min(
      schedule.closeTick - 1,
      schedule.openTick + Math.floor(slice * i + rng.next() * (i === 0 ? firstSpan : slice)),
    ),
    size,
  }));
}

export function createDayClock(rng: Rng, tick: number, schedule: DaySchedule, reputation: number): DayClock {
  return {
    openedAtTick: tick,
    schedule: { ...schedule },
    arrivals: planArrivals(rng, schedule, reputation),
    nextArrival: 0,
    closingStartedTick: null,
  };
}

/** Ticks since service started. */
export function elapsedTicks(clock: DayClock, tick: number): number {
  return tick - clock.openedAtTick;
}

/** Spawns every planned party that is due, only while the doors are open. */
export function spawnDueArrivals(sim: ServiceHost, clock: DayClock): number {
  if (clock.closingStartedTick !== null) return 0;
  const t = elapsedTicks(clock, sim.tick);
  let spawned = 0;
  while (clock.nextArrival < clock.arrivals.length) {
    const a = clock.arrivals[clock.nextArrival]!;
    if (a.atTick > t) break;
    clock.nextArrival += 1;
    if (a.atTick < clock.schedule.openTick || a.atTick >= clock.schedule.closeTick || t >= clock.schedule.closeTick) continue;
    spawnParty(sim, { size: a.size });
    spawned += 1;
  }
  return spawned;
}

/**
 * Load-boundary check. Timestamps must not lie after the save's `tick`: a
 * future opening or closing start would keep the scheduled close and the
 * closing timeout from ever firing.
 */
export function dayClockProblem(c: unknown, tick: number): string | null {
  if (typeof c !== 'object' || c === null) return 'dayClock is not an object';
  const clock = c as Partial<DayClock>;
  if (!Number.isSafeInteger(clock.openedAtTick)) return 'dayClock.openedAtTick is invalid';
  const opened = clock.openedAtTick as number;
  if (!(opened <= tick)) return 'dayClock.openedAtTick is after the save tick';
  const sp = scheduleProblem(clock.schedule);
  if (sp) return `dayClock.${sp}`;
  if (!Array.isArray(clock.arrivals)) return 'dayClock.arrivals is not a list';
  for (const a of clock.arrivals) {
    if (
      typeof a !== 'object' || a === null || !Number.isSafeInteger(a.atTick) || !Number.isInteger(a.size) ||
      a.size < BALANCE.partySizeMin || a.size > BALANCE.partySizeMax
    ) {
      return 'dayClock.arrivals has an invalid entry';
    }
  }
  if (!Number.isInteger(clock.nextArrival) || (clock.nextArrival as number) < 0 || (clock.nextArrival as number) > clock.arrivals.length) {
    return 'dayClock.nextArrival is invalid';
  }
  if (clock.closingStartedTick !== null) {
    if (!Number.isSafeInteger(clock.closingStartedTick)) return 'dayClock.closingStartedTick is invalid';
    const closing = clock.closingStartedTick as number;
    if (!(closing <= tick)) return 'dayClock.closingStartedTick is after the save tick';
    if (closing < opened) return 'dayClock.closingStartedTick is before openedAtTick';
  }
  return null;
}
