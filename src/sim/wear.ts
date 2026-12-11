/**
 * Equipment condition. Each station has a condition (0–100, catalog
 * `wearPerUse` per completed use). At 0 it is broken:
 * - planning skips its slots (orders show `broken_equipment`);
 * - open tasks still queued on it are cancelled so they replan
 *   (`cancelOpenTasksOnBrokenStations` in orders.ts);
 * - `tryClaimTask` refuses any claim that includes one of its slots.
 * Wear lands when a use completes, so a live task never holds a slot of a
 * station that is broken. Repair is a paid prep command that restores full
 * condition; its price is the catalog `repairCost` scaled by missing condition.
 *
 * Low condition does not slow work in MVP (spec says it may; tune later).
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE } from '../config/balance';
import { CATALOG } from '../config/catalog';
import type { EmpireState, RestaurantState } from '../empire/types';
import type { CommandResult } from './commands';
import { spendFor, type LedgerHost } from './economy';
import { hasOwn, parseLeaseKey, type LeaseKey } from './leases';
import type { StationState } from './service';
import type { EntityId } from './types';

export function isBroken(station: StationState): boolean {
  return station.condition <= 0;
}

function stationOf(r: RestaurantState, key: string): StationState | undefined {
  let parsed;
  try {
    parsed = parseLeaseKey(key as LeaseKey);
  } catch {
    return undefined;
  }
  if (parsed.kind !== 'station' && parsed.kind !== 'pass') return undefined;
  return hasOwn(r.stations, parsed.ownerId) ? r.stations[parsed.ownerId] : undefined;
}

function activeOf(empire: EmpireState): RestaurantState | undefined {
  return hasOwn(empire.restaurants, empire.activeRestaurantId) ? empire.restaurants[empire.activeRestaurantId] : undefined;
}

/** True when any key is a slot of a broken station on the active restaurant. */
export function touchesBrokenStation(empire: EmpireState, keys: readonly string[]): boolean {
  const r = activeOf(empire);
  if (!r) return false;
  return keys.some((k) => {
    const st = stationOf(r, k);
    return st !== undefined && isBroken(st);
  });
}

/** Wears each distinct station used by a finished task (`keys` = the leases it held). */
export function applyWear(sim: { readonly empire: EmpireState }, keys: readonly string[]): void {
  const r = activeOf(sim.empire);
  if (!r) return;
  const seen = new Set<EntityId>();
  for (const k of keys) {
    const st = stationOf(r, k);
    if (!st || seen.has(st.id)) continue;
    seen.add(st.id);
    const wear = CATALOG[st.kind].wearPerUse;
    if (wear > 0) st.condition = Math.max(0, st.condition - wear);
  }
}

/** Price to bring a station back to full condition (0 when already full). */
export function repairCostOf(station: StationState): number {
  const max = BALANCE.equipmentConditionMax;
  const missing = Math.max(0, max - station.condition);
  return Math.ceil((CATALOG[station.kind].repairCost * missing) / max);
}

/**
 * Restores a station to full condition for `repairCostOf`. `targetId` is a
 * station id or the id of the placed object linked to it. Caller enforces
 * the prep-only rule.
 */
export function repairStation(sim: LedgerHost, targetId: unknown): CommandResult {
  const r = activeOf(sim.empire);
  if (!r || typeof targetId !== 'string') return { ok: false, reason: 'unknown equipment' };
  const obj = hasOwn(r.objects, targetId) ? r.objects[targetId] : undefined;
  const stationId = obj ? obj.serviceId : targetId;
  const station = stationId !== undefined && hasOwn(r.stations, stationId) ? r.stations[stationId] : undefined;
  if (!station) return { ok: false, reason: 'unknown equipment' };
  if (station.condition >= BALANCE.equipmentConditionMax) return { ok: false, reason: 'already at full condition' };
  const cost = repairCostOf(station);
  if (!spendFor(sim, cost, 'repairs')) return { ok: false, reason: `not enough cash (repair costs $${cost})` };
  station.condition = BALANCE.equipmentConditionMax;
  return { ok: true };
}
