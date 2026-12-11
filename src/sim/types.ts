/**
 * Core sim types. Pure TypeScript: no DOM, render, or UI imports.
 */

import type { RoleId } from '../config/recipes';
import type { EmpireState } from '../empire/types';
import type { DayLedger, DaySummary, LoadableDayLedger, LoadableDaySummary } from './economy';
import type { DayClock, DaySchedule } from './schedule';
import type { IdState } from './ids';
import type { ServiceState } from './service';
import type { LoadableRestaurantState } from './serviceLoad';
import type { TaskBoardState } from './tasks';

export type SimPhase = 'prep' | 'service' | 'closing' | 'summary';

export type EntityId = string;

export interface Tile {
  x: number;
  y: number;
}

/** Entities are stored as plain records keyed by string id (JSON-friendly). */
export type EntityMap<T> = Record<EntityId, T>;

/**
 * One employee. `cashier` is a legal role for saves and data hooks, but MVP
 * hiring refuses to create one and auto-assign skips them.
 */
export interface StaffMember {
  id: EntityId;
  role: RoleId;
  /** Position on the active restaurant's grid, when placed. */
  tile?: Tile;
  travel?: {
    taskId: EntityId;
    destination: Tile;
    path: Tile[];
    blockedTicks: number;
    /**
     * Progress toward the next tile, in role `walkSpeed` units: each tick adds
     * the role's walkSpeed, and a step lands at `BALANCE.tickHz`. Absent = 0
     * (older saves).
     */
    stepCredit?: number;
  };
}

export const SIM_STATE_VERSION = 1;

/** Full serializable sim state. Everything needed to resume deterministically. */
export interface SimStateJSON {
  version: typeof SIM_STATE_VERSION;
  seed: number;
  tick: number;
  day: number;
  phase: SimPhase;
  rngState: number;
  ids: IdState;
  empire: EmpireState;
  /** Tasks and their resource leases (in-flight sim state). */
  board: TaskBoardState;
  /** Hired staff. Empty until someone calls `addStaff` (starter trio is a later task). */
  staff: EntityMap<StaffMember>;
  /** In-flight parties, orders, work timers and pass contents. */
  service: ServiceState;
  /** Player's opening hours for the next day opened (set in prep). */
  schedule: DaySchedule;
  /**
   * Running day's clock and arrival plan: set by `open_day`, cleared at
   * summary. `null` during prep / summary. A service phase with `null` is an
   * unscheduled day (no arrivals, never closes on its own; tests and
   * `close_day`).
   */
  dayClock: DayClock | null;
  /** Costs booked since this day's prep began. */
  ledger: DayLedger;
  /** The most recent end-of-day report (kept through the next prep). */
  lastSummary: DaySummary | null;
}

/** Empire as an earlier save may hold it: restaurants may lack service fields. */
export type LoadableEmpireState = Omit<EmpireState, 'restaurants'> & {
  restaurants: EntityMap<LoadableRestaurantState>;
};

/**
 * What `GameSim.load` accepts: the current state, or an earlier version-1
 * shape missing `board`, `staff` and/or `service`, whose restaurants may lack
 * `inventory` (starting stock), `tables` or `stations` (empty). A missing
 * `service` loads empty only when the save has no in-flight service work
 * (no seated or dirty tables, reserved stock, dirty plates, or pending tasks
 * holding service leases); otherwise the load is rejected. Bare board tasks
 * merely named like service work (e.g. `cook_order`) still load.
 */
export type LoadableSimState = Omit<
  SimStateJSON,
  'board' | 'staff' | 'service' | 'empire' | 'schedule' | 'dayClock' | 'ledger' | 'lastSummary'
> & {
  empire: LoadableEmpireState;
  board?: TaskBoardState;
  staff?: EntityMap<StaffMember>;
  service?: ServiceState;
  /** Missing → default schedule. */
  schedule?: DaySchedule;
  /**
   * Missing → none in prep / summary; during service / closing, a clock that
   * started at the save's tick with no further arrivals (so the day still
   * closes). Explicit `null` keeps an unscheduled day.
   */
  dayClock?: DayClock | null;
  /** Missing → a fresh ledger. Cost categories added later (`expansion`) may be missing → 0. */
  ledger?: LoadableDayLedger;
  /** Missing → null. Cost categories added later (`expansion`) may be missing → 0. */
  lastSummary?: LoadableDaySummary | null;
};

export interface NewGameOptions {
  seed: number;
  /**
   * `starter` (default): the prebuilt starter floor plus the chef / waiter /
   * cleaner trio, so a new game is playable straight away.
   * `empty`: no floor, no staff (tests register what they need).
   */
  layout?: 'empty' | 'starter';
}
