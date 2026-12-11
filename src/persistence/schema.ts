/**
 * Save file format.
 *
 * Two version numbers, on purpose:
 * - `SAVE_VERSION` versions the persistence envelope (this file): how a save
 *   is wrapped and stored. Bumped when the envelope changes.
 * - `SIM_STATE_VERSION` (sim/types.ts) versions the sim state inside it and
 *   is checked by `GameSim.load`, which also upgrades the earlier
 *   version-1 sim shapes described on `LoadableSimState`.
 *
 * History:
 * - v0 (legacy): the bare `GameSim.serialize()` JSON, no envelope.
 * - v1: `{ format, saveVersion: 1, savedAt, generation, sim }`, `sim` in the current,
 *   fully normalized shape (what `GameSim.serialize()` returns).
 *
 * Pure: no DOM, React or Three imports.
 */

import type { SimStateJSON } from '../sim/types';

export const SAVE_VERSION = 1;
export const LEGACY_SAVE_VERSION = 0;
/** Tag that marks a stored value as one of our saves. */
export const SAVE_FORMAT = 'restaurant-tycoon/save';
/** Storage key of the single MVP save slot. */
export const SAVE_KEY = 'restaurant-tycoon/save/slot-0';

export interface SaveEnvelope {
  format: typeof SAVE_FORMAT;
  saveVersion: typeof SAVE_VERSION;
  /** Wall-clock ms when written (0 when unknown, e.g. migrated from v0). Not used by the sim. */
  savedAt: number;
  /** Campaign generation. Earlier version-1 saves default to generation zero. */
  generation: number;
  sim: SimStateJSON;
}

export function createEnvelope(sim: SimStateJSON, savedAt: number, generation = 0): SaveEnvelope {
  return { format: SAVE_FORMAT, saveVersion: SAVE_VERSION, savedAt, generation, sim };
}
