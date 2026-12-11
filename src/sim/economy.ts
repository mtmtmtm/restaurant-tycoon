/**
 * Economy stub for the service loop: sales and reputation deltas on the
 * shared empire. Debt floor, wages, purchases and level recalculation are
 * Task 9.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE } from '../config/balance';
import type { EmpireState } from '../empire/types';

export function recordSale(empire: EmpireState, amount: number): void {
  if (!Number.isFinite(amount) || amount < 0) throw new RangeError(`recordSale: bad amount ${amount}`);
  empire.cash += amount;
}

/** Applies a reputation change, clamped to the configured 0–100 range. */
export function adjustReputation(empire: EmpireState, delta: number): void {
  if (!Number.isFinite(delta)) throw new RangeError(`adjustReputation: bad delta ${delta}`);
  const next = empire.sharedReputation + delta;
  empire.sharedReputation = Math.min(BALANCE.reputationMax, Math.max(BALANCE.reputationMin, next));
}
