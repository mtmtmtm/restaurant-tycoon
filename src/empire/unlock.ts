/**
 * Second-location unlock gates (BALANCE.secondLocation):
 * - highest restaurant level ever reached ≥ minRestaurantLevel (the current
 *   level can drop after a bad day; the gate keeps what was earned),
 * - current shared reputation ≥ minSharedReputation,
 * - paying `cost` keeps cash at or above the debt floor (soft-debt rules),
 * - MVP: at most two restaurants, so only one unlock ever succeeds.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE } from '../config/balance';
import { canSpend } from '../sim/economy';
import { highestRestaurantLevel, restaurantCount } from './empire';
import type { EmpireState } from './types';

/** MVP cap: the starter plus one unlocked location. */
export const MAX_RESTAURANTS = 2;

export interface UnlockCheck {
  ok: boolean;
  reasons: string[];
}

export function canUnlockSecondLocation(empire: EmpireState): UnlockCheck {
  const gate = BALANCE.secondLocation;
  const reasons: string[] = [];
  if (restaurantCount(empire) >= MAX_RESTAURANTS) {
    reasons.push(`already have ${MAX_RESTAURANTS} restaurants (the MVP maximum)`);
  }
  const level = highestRestaurantLevel(empire);
  if (level < gate.minRestaurantLevel) {
    reasons.push(`restaurant level ${gate.minRestaurantLevel} required (highest reached: ${level})`);
  }
  if (!(empire.sharedReputation >= gate.minSharedReputation)) {
    reasons.push(`reputation ${gate.minSharedReputation} required (now ${empire.sharedReputation})`);
  }
  if (!canSpend(empire, gate.cost)) {
    reasons.push(`not enough cash (costs $${gate.cost}; cash may not go below $${BALANCE.debtBailoutFloor})`);
  }
  return { ok: reasons.length === 0, reasons };
}
