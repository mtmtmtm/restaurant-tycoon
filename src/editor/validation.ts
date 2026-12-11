/**
 * Can the active restaurant open? Everything service walks to must be
 * reachable on foot from an entrance:
 * - at least one entrance with a walkable tile;
 * - at least one table, and every table has a reachable interaction tile;
 * - at least one of each station kind (fridge, prep, cooker, pass,
 *   dishwasher, bin), and every placed station has a reachable interaction
 *   tile (the pipeline may pick any of them);
 * - every employee stands on the floor in the reachable area.
 *
 * Reachability ignores actor congestion (prep has no guests; staff move).
 *
 * Pure: no DOM, render, or UI imports.
 */

import { CATALOG, type StationKind } from '../config/catalog';
import type { EmpireState } from '../empire/types';
import { tileKey } from '../sim/grid';
import { entranceTiles, interactionTilesOf, isTableKind, reachableKeys, sortedObjects } from '../sim/layout';
import { activeRestaurant, sortedValues } from '../sim/service';
import type { EntityMap, StaffMember } from '../sim/types';

export type LayoutValidation = { ok: true } | { ok: false; reasons: string[] };

export const REQUIRED_STATIONS: readonly StationKind[] = ['fridge', 'prep', 'cooker', 'pass', 'dishwasher', 'bin'];

export function validateLayout(sim: { readonly empire: EmpireState; readonly staff: EntityMap<StaffMember> }): LayoutValidation {
  const r = activeRestaurant(sim);
  if (!r.grid) return { ok: false, reasons: ['restaurant has no floor'] };
  const reasons: string[] = [];
  const objects = sortedObjects(r);

  const entrances = objects.filter((o) => o.kind === 'entrance');
  const starts = entranceTiles(r);
  if (entrances.length === 0) reasons.push('no entrance');
  else if (starts.length === 0) reasons.push('entrance is blocked');

  if (!objects.some((o) => isTableKind(o.kind))) reasons.push('no tables');
  for (const kind of REQUIRED_STATIONS) {
    if (!objects.some((o) => CATALOG[o.kind].station === kind)) reasons.push(`no ${kind}`);
  }

  if (starts.length > 0) {
    const reach = reachableKeys(r);
    for (const obj of objects) {
      if (!isTableKind(obj.kind) && CATALOG[obj.kind].station === undefined) continue;
      if (!interactionTilesOf(obj).some((t) => reach.has(tileKey(t)))) reasons.push(`${obj.kind} ${obj.id} is unreachable`);
    }
    for (const member of sortedValues(sim.staff)) {
      if (member.tile && !reach.has(tileKey(member.tile))) reasons.push(`${member.role} ${member.id} is cut off`);
    }
  }
  for (const member of sortedValues(sim.staff)) {
    if (!member.tile) reasons.push(`${member.role} ${member.id} is not on the floor`);
  }

  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
