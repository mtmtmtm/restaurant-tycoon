/**
 * Prep-phase editor commands: place / move / rotate / remove furniture and
 * hire / fire staff. Every command is refused unless `phase === 'prep'`, and
 * a refused command leaves the sim unchanged.
 *
 * - Furniture uses catalog footprints and interaction tiles, rotated in
 *   quarter turns; disabled catalog kinds (cashier, sushi belt) are refused.
 *   Tables and stations are registered with the service pipeline on place
 *   and dropped on remove.
 * - A table or station that service work still references (held or required
 *   lease, seated party, dirty table, pending order or work item) cannot be
 *   moved, rotated or removed.
 * - Hiring places the new employee on a free walkable tile reachable from
 *   the entrance (preferring tiles nobody needs to stand on), so movement
 *   always has a starting tile. Firing releases their task and tile.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { ROLES } from '../config/recipes';
import { levelLimits } from '../empire/empire';
import type { RestaurantState } from '../empire/types';
import { addStaff, placeStaff } from '../sim/agents';
import type { CommandResult, LayoutCommand } from '../sim/commands';
import { canEnter, isTile, releaseActorTile, tileKey } from '../sim/grid';
import {
  addObject,
  deleteObject,
  entranceTiles,
  getObject,
  interactionTilesOf,
  isRotation,
  isTableKind,
  relocateObject,
  sortedObjects,
  walkableFrom,
  type PlacedObject,
  type Rotation,
} from '../sim/layout';
import { hasOwn, parseLeaseKey, type LeaseKey } from '../sim/leases';
import { activeRestaurant, type ServiceHost } from '../sim/service';
import { activeTaskOf, isLive, releaseByTask } from '../sim/tasks';
import type { SimPhase, Tile } from '../sim/types';
import { validateLayoutEdit } from './validation';

export interface EditorHost extends ServiceHost {
  readonly phase: SimPhase;
}

export function applyLayoutCommand(sim: EditorHost, cmd: LayoutCommand): CommandResult {
  if (sim.phase !== 'prep') return { ok: false, reason: `${cmd.type} is only allowed in prep` };
  const r = activeRestaurant(sim);
  switch (cmd.type) {
    case 'place_object': {
      const limit = buildLimit(sim, cmd.origin);
      if (limit) return limit;
      return checkedEdit(sim, r, (restaurant, ids) => addObject(restaurant, ids, cmd.kind, cmd.origin, cmd.rotation ?? 0));
    }
    case 'move_object':
    case 'rotate_object': {
      const obj = getObject(r, cmd.objectId);
      if (!obj) return { ok: false, reason: 'unknown object' };
      if (objectInUse(sim, obj)) return { ok: false, reason: 'object is in use' };
      const origin = cmd.type === 'rotate_object' ? obj.origin : cmd.origin;
      const rotation = cmd.type === 'rotate_object' ? ((obj.rotation + 1) % 4) as Rotation : cmd.rotation ?? obj.rotation;
      const limit = cmd.type === 'move_object' ? buildLimit(sim, origin) : undefined;
      if (limit) return limit;
      if (!isRotation(rotation)) return { ok: false, reason: 'invalid rotation' };
      return checkedEdit(sim, r, (restaurant) => relocateObject(restaurant, obj.id, origin, rotation), obj.id);
    }
    case 'remove_object': {
      const obj = getObject(r, cmd.objectId);
      if (!obj) return { ok: false, reason: 'unknown object' };
      if (objectInUse(sim, obj)) return { ok: false, reason: 'object is in use' };
      deleteObject(r, obj.id);
      return { ok: true };
    }
    case 'hire_staff':
      return hire(sim, cmd.role);
    case 'fire_staff':
      return fire(sim, cmd.staffId);
    default: {
      const unknown: never = cmd;
      return { ok: false, reason: `unknown command: ${String((unknown as { type?: string }).type)}` };
    }
  }
}

function buildLimit(sim: ServiceHost, origin: unknown): CommandResult | undefined {
  const { restaurantLevel } = sim.empire;
  const { width, height } = levelLimits(restaurantLevel);
  if (isTile(origin) && (origin.x < 0 || origin.y < 0 || origin.x >= width || origin.y >= height)) {
    return { ok: false, reason: `out of bounds for level ${restaurantLevel} (${width} × ${height} buildable tiles)` };
  }
}

function checkedEdit(
  sim: ServiceHost, before: RestaurantState,
  edit: (restaurant: RestaurantState, ids: ServiceHost['ids']) => CommandResult, objectId?: string,
): CommandResult {
  const candidate = structuredClone(before);
  const result = edit(candidate, structuredClone(sim.ids));
  if (!result.ok) return result;
  const obj = candidate.objects[objectId ?? result.objectId!]!;
  const check = validateLayoutEdit(before, candidate, obj, sim.staff);
  if (!check.ok) return { ok: false, reason: check.reasons.join('; '), reasons: check.reasons };
  return edit(before, sim.ids);
}

function ownerOf(key: string): string | undefined {
  try {
    return parseLeaseKey(key as LeaseKey).ownerId;
  } catch {
    return undefined;
  }
}

/** Whether service state still points at this object's table / station. */
export function objectInUse(sim: ServiceHost, obj: PlacedObject): boolean {
  const sid = obj.serviceId;
  if (sid === undefined) return false;
  const r = activeRestaurant(sim);
  if (isTableKind(obj.kind)) {
    const t = hasOwn(r.tables, sid) ? r.tables[sid] : undefined;
    if (t && (t.partyId !== null || t.dirty || t.plates > 0 || t.clearTaskId !== null)) return true;
  }
  if (Object.keys(sim.board.leases).some((k) => ownerOf(k) === sid)) return true;
  for (const task of Object.values(sim.board.tasks)) {
    if (task.state !== 'open' && !isLive(task.state)) continue;
    if ([...(task.requiredLeaseKeys ?? []), ...task.leaseKeys].some((k) => ownerOf(k) === sid)) return true;
  }
  if (Object.values(sim.service.work).some((w) => w.tableId === sid)) return true;
  if (Object.values(sim.service.orders).some((o) => o.tableId === sid && o.status !== 'served' && o.status !== 'cancelled')) {
    return true;
  }
  return Object.keys(sim.service.passContents).some((k) => ownerOf(k) === sid);
}

/** First free tile reachable from the entrance, avoiding entrance and interaction tiles if possible. */
export function spawnTile(sim: ServiceHost): Tile | undefined {
  const r = activeRestaurant(sim);
  const grid = r.grid;
  if (!grid) return undefined;
  const avoid = new Set<string>(entranceTiles(r).map(tileKey));
  for (const obj of sortedObjects(r)) for (const t of interactionTilesOf(obj)) avoid.add(tileKey(t));
  const order = walkableFrom(grid, entranceTiles(r)).filter((t) => canEnter(grid, t, undefined));
  return order.find((t) => !avoid.has(tileKey(t))) ?? order[0];
}

function hire(sim: ServiceHost, role: unknown): CommandResult {
  if (role !== 'chef' && role !== 'waiter' && role !== 'cleaner') return { ok: false, reason: `${String(role)} is not hireable` };
  if (!ROLES[role].enabled) return { ok: false, reason: `${role} is not hireable` };
  const { restaurantLevel } = sim.empire;
  const { maxStaff } = levelLimits(restaurantLevel);
  if (Object.keys(sim.staff).length >= maxStaff) {
    return { ok: false, reason: `level ${restaurantLevel} staff limit is ${maxStaff}` };
  }
  const tile = spawnTile(sim);
  if (!tile) return { ok: false, reason: 'no free tile to place new staff' };
  const staffId = addStaff(sim, role);
  if (!placeStaff(sim, staffId, tile)) {
    delete sim.staff[staffId];
    throw new Error(`hire: could not place ${staffId} on a checked tile`);
  }
  return { ok: true, staffId };
}

function fire(sim: ServiceHost, staffId: unknown): CommandResult {
  const member = typeof staffId === 'string' && hasOwn(sim.staff, staffId) ? sim.staff[staffId] : undefined;
  if (!member) return { ok: false, reason: 'unknown staff' };
  const taskId = activeTaskOf(sim.board, member.id);
  if (taskId !== undefined) releaseByTask(sim, taskId);
  const grid = activeRestaurant(sim).grid;
  if (grid && member.tile) releaseActorTile(grid, member.tile, member.id);
  delete sim.staff[member.id];
  return { ok: true };
}
