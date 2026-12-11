/**
 * Read-only view of the sim for UI/render. Always a detached copy.
 */

import type { EmpireState } from '../empire/types';
import type { DayLedger, DaySummary } from './economy';
import type { DaySchedule } from './schedule';
import type { ServiceState } from './service';
import type { MovementWarning, TaskId } from './tasks';
import type { EntityMap, SimPhase, SimStateJSON, StaffMember } from './types';

export interface SimSnapshot {
  readonly tick: number;
  readonly tickHz: number;
  readonly day: number;
  readonly phase: SimPhase;
  readonly empire: Readonly<EmpireState>;
  /** Parties, orders, pass contents (detached). */
  readonly service: Readonly<ServiceState>;
  readonly staff: Readonly<EntityMap<StaffMember>>;
  readonly movementWarnings: readonly { taskId: TaskId; reason: MovementWarning }[];
  /** Opening hours the next `open_day` will use. */
  readonly schedule: Readonly<DaySchedule>;
  /** During service / closing: ticks since doors opened and the day's close tick. */
  readonly serviceClock: { readonly elapsedTicks: number; readonly closeTick: number; readonly closing: boolean } | null;
  /** Pre-open forecast for the current schedule and reputation. */
  readonly forecastGuests: number;
  readonly ledger: Readonly<DayLedger>;
  readonly lastSummary: Readonly<DaySummary> | null;
}

export function buildSnapshot(state: SimStateJSON, tickHz: number, forecastGuests = 0): SimSnapshot {
  const clock = state.dayClock;
  return {
    tick: state.tick,
    tickHz,
    day: state.day,
    phase: state.phase,
    empire: cloneJSON(state.empire),
    service: cloneJSON(state.service),
    staff: cloneJSON(state.staff),
    movementWarnings: Object.values(state.board.tasks).flatMap((task) =>
      task.movementWarning === undefined ? [] : [{ taskId: task.id, reason: task.movementWarning }],
    ),
    schedule: { ...state.schedule },
    serviceClock: clock
      ? { elapsedTicks: state.tick - clock.openedAtTick, closeTick: clock.schedule.closeTick, closing: state.phase === 'closing' }
      : null,
    forecastGuests,
    ledger: cloneJSON(state.ledger),
    lastSummary: state.lastSummary === null ? null : cloneJSON(state.lastSummary),
  };
}

/** Deep copy for plain JSON data (sim state contains no functions/Dates/Maps). */
export function cloneJSON<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
