/**
 * Core sim types. Pure TypeScript: no DOM, render, or UI imports.
 */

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
}

/**
 * What `GameSim.load` accepts: the current state, or the version-1 shape from
 * before the task board existed (no `board`; loaded with an empty board).
 */
export type LoadableSimState = Omit<SimStateJSON, 'board'> & { board?: TaskBoardState };

export interface NewGameOptions {
  seed: number;
}
