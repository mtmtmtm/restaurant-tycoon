/**
 * Deterministic id allocation: per-prefix counters stored in plain JSON so
 * they serialize with the sim and never collide after load.
 */

export interface IdState {
  /** Last issued number per prefix. */
  counters: Record<string, number>;
}

export function createIdState(): IdState {
  return { counters: {} };
}

const PREFIX_RE = /^[a-z][a-z0-9]*$/;

/** No new id can be minted for `prefix`: its counter is at (or past) the safe-integer limit. */
export class IdExhaustedError extends Error {
  constructor(readonly prefix: string) {
    super(`id space exhausted for "${prefix}"`);
    this.name = 'IdExhaustedError';
  }
}

/**
 * Allocates `${prefix}_${n}` with n starting at 1. Mutates `ids` only on
 * success: every call returns a new id or throws, so loops over it end.
 * Throws `IdExhaustedError` once n would pass `Number.MAX_SAFE_INTEGER`
 * (where `n + 1` stops producing distinct numbers), and a plain error on a
 * counter that is not a safe non-negative integer.
 */
export function nextId(ids: IdState, prefix: string): string {
  if (!PREFIX_RE.test(prefix)) throw new Error(`nextId: invalid prefix "${prefix}"`);
  const current = ids.counters[prefix] ?? 0;
  if (!Number.isSafeInteger(current) || current < 0) {
    if (typeof current === 'number' && current > Number.MAX_SAFE_INTEGER) throw new IdExhaustedError(prefix);
    throw new Error(`nextId: invalid counter for "${prefix}": ${String(current)}`);
  }
  if (current >= Number.MAX_SAFE_INTEGER) throw new IdExhaustedError(prefix);
  const n = current + 1;
  ids.counters[prefix] = n;
  return `${prefix}_${n}`;
}

/**
 * Raises `ids.counters[prefix]` so the next `nextId(ids, prefix)` cannot
 * return any id in `existing` (`${prefix}_${n}` form; others are ignored).
 * A missing, non-integer or negative counter counts as 0. A counter or id
 * suffix beyond `Number.MAX_SAFE_INTEGER` (where it no longer converts to a
 * distinct number) saturates the counter at that limit, so `nextId` fails
 * closed instead of reissuing. Mutates `ids`.
 */
export function advanceCounterPast(ids: IdState, prefix: string, existing: Iterable<string>): void {
  if (!PREFIX_RE.test(prefix)) throw new Error(`advanceCounterPast: invalid prefix "${prefix}"`);
  const raw = ids.counters[prefix];
  let n = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0;
  if (typeof raw === 'number' && raw > Number.MAX_SAFE_INTEGER) n = Number.MAX_SAFE_INTEGER;
  const re = new RegExp(`^${prefix}_([0-9]+)$`);
  for (const id of existing) {
    const m = re.exec(id);
    if (m) n = Math.max(n, suffixNumber(m[1]!));
  }
  // Leave a valid counter, or an absent one with nothing to skip, untouched:
  // a clean save must round-trip unchanged.
  if (n !== raw && !(raw === undefined && n === 0)) ids.counters[prefix] = n;
}

/** A digit suffix as a number, clamped to `Number.MAX_SAFE_INTEGER`. */
function suffixNumber(digits: string): number {
  const v = Number(digits);
  return Number.isSafeInteger(v) ? v : Number.MAX_SAFE_INTEGER;
}
