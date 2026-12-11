/**
 * Reads any stored save into the current `SaveEnvelope`, or rejects it.
 *
 * Migrations only re-wrap or fill in data; they never replay sim effects, so
 * cash, sales, wages, orders and stock are exactly what was saved. Every
 * accepted save is validated by loading it into a scratch `GameSim` (the same
 * checks a live load runs), and the envelope carries that sim's normalized
 * state. Anything else throws `SaveRejectedError` and nothing is mutated.
 *
 * Pure: no DOM, React or Three imports.
 */

import { GameSim } from '../sim/GameSim';
import { SIM_STATE_VERSION, type LoadableSimState } from '../sim/types';
import { createEnvelope, LEGACY_SAVE_VERSION, SAVE_FORMAT, SAVE_VERSION, type SaveEnvelope } from './schema';

export class SaveRejectedError extends Error {
  constructor(reason: string, options?: { cause?: unknown }) {
    super(`save rejected: ${reason}`, options);
    this.name = 'SaveRejectedError';
  }
}

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The envelope version of `raw`: `SAVE_VERSION`-style number for an envelope,
 * `LEGACY_SAVE_VERSION` for a bare sim state. Throws when it is neither.
 */
export function detectSaveVersion(raw: unknown): number {
  if (!isObject(raw)) throw new SaveRejectedError('not an object');
  if ('format' in raw || 'saveVersion' in raw) {
    if (raw.format !== SAVE_FORMAT) throw new SaveRejectedError(`unknown format ${JSON.stringify(raw.format)}`);
    const v = raw.saveVersion;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
      throw new SaveRejectedError(`invalid save version ${JSON.stringify(v)}`);
    }
    return v;
  }
  if ('version' in raw && 'empire' in raw && 'tick' in raw) return LEGACY_SAVE_VERSION;
  throw new SaveRejectedError('not a save');
}

/** Validates a sim state by loading it into a scratch sim; returns the normalized state. */
function normalizeSim(sim: unknown): SaveEnvelope['sim'] {
  if (!isObject(sim)) throw new SaveRejectedError('sim state missing');
  if (sim.version !== SIM_STATE_VERSION) {
    throw new SaveRejectedError(`unsupported sim state version ${JSON.stringify(sim.version)}`);
  }
  const scratch = GameSim.newGame({ seed: 0, layout: 'empty' });
  try {
    scratch.load(sim as unknown as LoadableSimState);
  } catch (err) {
    throw new SaveRejectedError(err instanceof Error ? err.message : String(err), { cause: err });
  }
  return scratch.serialize();
}

/** v0 → v1: wrap the bare sim. `savedAt` unknown → 0. */
function fromV0(raw: Json): Json {
  return { format: SAVE_FORMAT, saveVersion: 1, savedAt: 0, sim: raw };
}

/** Any supported stored value → the current envelope. Does not mutate `raw`. */
export function migrateSave(raw: unknown): SaveEnvelope {
  let version = detectSaveVersion(raw);
  if (version > SAVE_VERSION) {
    throw new SaveRejectedError(`save version ${version} is newer than this build supports (${SAVE_VERSION})`);
  }
  let current = raw as Json;
  if (version === LEGACY_SAVE_VERSION) {
    current = fromV0(current);
    version = 1;
  }
  // (future: if (version === 1) { current = fromV1(current); version = 2; } ...)
  const { savedAt, generation = 0 } = current;
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) {
    throw new SaveRejectedError(`invalid savedAt ${JSON.stringify(savedAt)}`);
  }
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) {
    throw new SaveRejectedError(`invalid save generation ${JSON.stringify(generation)}`);
  }
  return createEnvelope(normalizeSim(current.sim), savedAt, generation);
}

/** Stored text → the current envelope, or `SaveRejectedError`. */
export function parseSave(text: string): SaveEnvelope {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new SaveRejectedError('not valid JSON', { cause: err });
  }
  return migrateSave(raw);
}
