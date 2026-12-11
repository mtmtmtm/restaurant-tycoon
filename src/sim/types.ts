/**
 * Core sim types. Pure TypeScript: no DOM, render, or UI imports.
 */

import type { RoleId } from '../config/recipes';
import type { EmpireState } from '../empire/types';
import type { IdState } from './ids';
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
}

/**
 * What `GameSim.load` accepts: the current state, or an earlier version-1
 * shape missing `board` and/or `staff` (each missing map is loaded empty).
 */
export type LoadableSimState = Omit<SimStateJSON, 'board' | 'staff'> & {
  board?: TaskBoardState;
  staff?: EntityMap<StaffMember>;
};

export interface NewGameOptions {
  seed: number;
}
