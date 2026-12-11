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

/** Allocates `${prefix}_${n}` with n starting at 1. Mutates `ids`. */
export function nextId(ids: IdState, prefix: string): string {
  if (!PREFIX_RE.test(prefix)) throw new Error(`nextId: invalid prefix "${prefix}"`);
  const n = (ids.counters[prefix] ?? 0) + 1;
  ids.counters[prefix] = n;
  return `${prefix}_${n}`;
}

/**
 * Raises `ids.counters[prefix]` so the next `nextId(ids, prefix)` cannot
 * return any id in `existing` (`${prefix}_${n}` form; others are ignored).
 * A missing, non-integer or negative counter counts as 0. Mutates `ids`.
 */
export function advanceCounterPast(ids: IdState, prefix: string, existing: Iterable<string>): void {
  if (!PREFIX_RE.test(prefix)) throw new Error(`advanceCounterPast: invalid prefix "${prefix}"`);
  const raw = ids.counters[prefix];
  let n = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0;
  const re = new RegExp(`^${prefix}_([0-9]+)$`);
  for (const id of existing) {
    const m = re.exec(id);
    if (m) n = Math.max(n, Number(m[1]));
  }
  // Leave a valid counter, or an absent one with nothing to skip, untouched:
  // a clean save must round-trip unchanged.
  if (n !== raw && !(raw === undefined && n === 0)) ids.counters[prefix] = n;
}
