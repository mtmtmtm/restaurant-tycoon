/**
 * Can the active restaurant open? Everything service walks to must be
 * reachable on foot inside one walkable area, the one connected to the
 * entrance (`entranceReach`):
 * - at least one entrance with a walkable tile, and every walkable entrance
 *   tile in that same area (a floor split into parts, each with its own
 *   entrance, is refused: a cooker on one side and the pass or tables on the
 *   other would otherwise both look reachable);
 * - at least one table, and every interaction tile of every table reachable
 *   (seats on a blocked side are refused even when another side is open);
 * - at least one of each station kind (fridge, prep, cooker, pass,
 *   dishwasher, bin), and every placed station has a reachable interaction
 *   tile;
 * - every table / station's registry `interactionTile` (where service
 *   actually walks) is one of that object's interaction tiles and reachable;
 * - every employee stands on the floor in the reachable area.
 *
 * Reasons name the object and the failing tile as `(x,y)`.
 * Reachability ignores actor congestion (prep has no guests; staff move).
 *
 * Pure: no DOM, render, or UI imports.
 */

import { CATALOG, type StationKind } from '../config/catalog';
import type { EmpireState } from '../empire/types';
import { tileKey } from '../sim/grid';
import { entranceReach, entranceTiles, interactionTilesOf, isTableKind, linkedEntry, sortedObjects } from '../sim/layout';
import { activeRestaurant, sortedValues } from '../sim/service';
import type { EntityMap, StaffMember, Tile } from '../sim/types';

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
    const { reach, cutOff } = entranceReach(r);
    const ok = (t: Tile): boolean => reach.has(tileKey(t));
    for (const t of cutOff) reasons.push(`entrance tile ${at(t)} is cut off from entrance tile ${at(starts[0]!)}`);
    for (const obj of objects) {
      const isTable = isTableKind(obj.kind);
      if (!isTable && CATALOG[obj.kind].station === undefined) continue;
      const tiles = interactionTilesOf(obj);
      if (isTable) {
        for (const t of tiles) if (!ok(t)) reasons.push(`${obj.kind} ${obj.id} interaction tile ${at(t)} is unreachable`);
      } else if (!tiles.some(ok)) {
        reasons.push(`${obj.kind} ${obj.id} is unreachable`);
      }
      const entry = linkedEntry(r, obj);
      const target = entry?.interactionTile;
      if (!target) {
        if (tiles.some(ok)) reasons.push(`${obj.kind} ${obj.id} has no service tile`);
      } else if (!tiles.some((t) => t.x === target.x && t.y === target.y)) {
        reasons.push(`${obj.kind} ${obj.id} service tile ${at(target)} is not one of its interaction tiles`);
      } else if (!ok(target)) {
        reasons.push(`${obj.kind} ${obj.id} service tile ${at(target)} is unreachable`);
      }
    }
    for (const member of sortedValues(sim.staff)) {
      if (member.tile && !ok(member.tile)) reasons.push(`${member.role} ${member.id} is cut off`);
    }
  }
  for (const member of sortedValues(sim.staff)) {
    if (!member.tile) reasons.push(`${member.role} ${member.id} is not on the floor`);
  }

  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

function at(t: Tile): string {
  return `(${t.x},${t.y})`;
}
