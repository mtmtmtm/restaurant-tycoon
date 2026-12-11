/**
 * Read-only view of the sim for UI/render. Always a detached copy.
 */

import type { EmpireState } from '../empire/types';
import type { SimPhase, SimStateJSON } from './types';

export interface SimSnapshot {
  readonly tick: number;
  readonly tickHz: number;
  readonly day: number;
  readonly phase: SimPhase;
  readonly empire: Readonly<EmpireState>;
}

export function buildSnapshot(state: SimStateJSON, tickHz: number): SimSnapshot {
  return {
    tick: state.tick,
    tickHz,
    day: state.day,
    phase: state.phase,
    empire: cloneJSON(state.empire),
  };
}

/** Deep copy for plain JSON data (sim state contains no functions/Dates/Maps). */
export function cloneJSON<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
