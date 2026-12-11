/**
 * Deterministic seeded RNG (mulberry32). The full state is one uint32, so it
 * serializes exactly and replays identically after load.
 *
 * Pure: no DOM, render, or Math.random.
 */

export interface Rng {
  /** Uniform float in [0, 1). */
  next(): number;
  /** Uniform integer in [min, max], both inclusive. */
  int(min: number, max: number): number;
  /** New independent stream seeded from one draw of this stream. */
  fork(): Rng;
  getState(): number;
  setState(s: number): void;
}

export function createRng(seed: number): Rng {
  let state = seed >>> 0;

  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };

  const rng: Rng = {
    next: () => nextUint32() / 4294967296,
    int(min, max) {
      if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
        throw new RangeError(`rng.int: invalid range [${min}, ${max}]`);
      }
      const span = max - min + 1;
      if (span > 4294967296) throw new RangeError(`rng.int: span ${span} exceeds 2^32`);
      // Rejection sampling: drop draws from the uneven tail so every value is equally likely.
      const limit = 4294967296 - (4294967296 % span);
      let x = nextUint32();
      while (x >= limit) x = nextUint32();
      return min + (x % span);
    },
    fork: () => createRng(nextUint32()),
    getState: () => state,
    setState(s) {
      state = s >>> 0;
    },
  };
  return rng;
}
