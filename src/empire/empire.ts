/**
 * Empire helpers: level high-water mark and restaurant bookkeeping.
 *
 * Cash and reputation are shared by every site; only the active site runs a
 * day. The current level is recomputed from reputation at each summary and
 * can drop, but `highestRestaurantLevel` only rises: unlock gates read it.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE } from '../config/balance';
import type { EmpireState, RestaurantState } from './types';

export function levelLimits(level: number) {
  const levels = BALANCE.levelProgression;
  return levels[Math.min(levels.length, Math.max(1, level)) - 1]!;
}

/** Keep the existing sparse floor, objects and reservations when adding tiles. */
export function growRestaurantFloor(restaurant: Pick<RestaurantState, 'grid'>, level: number): void {
  const grid = restaurant.grid;
  if (!grid) return;
  const limits = levelLimits(level);
  const width = Math.max(grid.width, limits.width);
  const height = Math.max(grid.height, limits.height);
  if (width !== grid.width || height !== grid.height) restaurant.grid = { ...grid, width, height };
}

/** Highest level ever reached (falls back to the current level for old data). */
export function highestRestaurantLevel(empire: Pick<EmpireState, 'restaurantLevel' | 'highestRestaurantLevel'>): number {
  const hw = empire.highestRestaurantLevel;
  const current = Number.isFinite(empire.restaurantLevel) ? empire.restaurantLevel : BALANCE.startingLevel;
  return typeof hw === 'number' && Number.isFinite(hw) ? Math.max(hw, current) : current;
}

/** Sets the current level and raises the high-water mark if it was beaten. */
export function recordRestaurantLevel(empire: EmpireState, level: number): void {
  if (!Number.isInteger(level)) throw new RangeError(`recordRestaurantLevel: bad level ${level}`);
  // Read the prior peak first: with a missing or lagging high-water field it
  // falls back to the current level, which is about to be overwritten.
  const prior = highestRestaurantLevel(empire);
  const increased = level > empire.restaurantLevel;
  empire.restaurantLevel = level;
  empire.highestRestaurantLevel = Math.max(prior, level);
  if (increased) {
    for (const restaurant of Object.values(empire.restaurants)) growRestaurantFloor(restaurant, empire.highestRestaurantLevel);
  }
}

/**
 * Load-time normalisation: a missing high-water defaults to
 * max(restaurantLevel, starting level); a present one must be an integer and
 * is raised to the current level if it lags behind. Throws on bad values.
 */
export function normalizeEmpireLevels(empire: EmpireState): void {
  if (!Number.isInteger(empire.restaurantLevel)) {
    throw new Error(`GameSim.load: empire.restaurantLevel is ${String(empire.restaurantLevel)}`);
  }
  const hw: unknown = empire.highestRestaurantLevel;
  if (hw === undefined) {
    empire.highestRestaurantLevel = Math.max(empire.restaurantLevel, BALANCE.startingLevel);
    return;
  }
  if (typeof hw !== 'number' || !Number.isInteger(hw)) {
    throw new Error(`GameSim.load: empire.highestRestaurantLevel is ${String(hw)}`);
  }
  empire.highestRestaurantLevel = Math.max(hw, empire.restaurantLevel);
}

export function restaurantCount(empire: EmpireState): number {
  return Object.keys(empire.restaurants).length;
}
