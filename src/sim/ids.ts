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
