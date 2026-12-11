/**
 * The prebuilt starter restaurant (12 × 11 tiles, y down):
 *
 *        x: 0 1 2 3 4 5 6 7 8 9 10 11
 *   y 0     . F . P . C . . D . B  .     kitchen: stations face down (y+1)
 *   y 1-3   . . . . . . . . . . .  .     three open rows of kitchen floor
 *   y 4     # # # # S S # # . . #  #     divider: pass (S) + 2-wide door
 *   y 5-6   . . . . . . . . . . .  .
 *   y 7     . T T . . t . . T T .  .     T = 4-seat table, t = 2-seat table
 *   y 8     . . . . . . . . . . .  .
 *   y 9     . . . . . t . . . . .  d     d = plant
 *   y 10    . . . . . . E . . . .  .     E = entrance
 *
 * Corridors are at least two tiles wide (the door too), so staff heading
 * opposite ways have a side lane instead of meeting head-on in a
 * one-tile approach. The kitchen reaches the dining room through
 * the door; the pass has a chef side (y 3) and a waiter side (y 5).
 *
 * `buildStarterRestaurant()` returns the whole starter: floor, registries,
 * BALANCE stock, and the chef / waiter / cleaner trio already placed (their
 * records in `staff`, their tiles reserved on the grid). Staff are owned by
 * the sim, not the restaurant record, so `GameSim.newGame({ layout:
 * 'starter' })` moves `staff` into the sim (`splitStarter`) and stores the
 * rest as the restaurant. Callers that keep a `StarterRestaurant` as a plain
 * `RestaurantState` should do the same split first.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE } from '../config/balance';
import type { ObjectKind } from '../config/catalog';
import type { RoleId } from '../config/recipes';
import type { RestaurantState } from '../empire/types';
import { createGrid, reserveActorTile } from './grid';
import { createIdState, nextId, type IdState } from './ids';
import { addObject, type Rotation } from './layout';
import { startingInventory } from './service';
import type { EntityId, EntityMap, StaffMember, Tile } from './types';

const { width, height } = BALANCE.levelProgression[0];
export const STARTER_SIZE = { width, height } as const;

/** Divider wall between kitchen and dining, minus the pass and the door. */
export const STARTER_WALLS: readonly Tile[] = [0, 1, 2, 3, 6, 7, 10, 11].map((x) => ({ x, y: 4 }));

export const STARTER_OBJECTS: readonly { kind: ObjectKind; origin: Tile; rotation: Rotation }[] = [
  { kind: 'entrance', origin: { x: 6, y: 10 }, rotation: 0 },
  { kind: 'fridge', origin: { x: 1, y: 0 }, rotation: 0 },
  { kind: 'prep', origin: { x: 3, y: 0 }, rotation: 0 },
  { kind: 'cooker', origin: { x: 5, y: 0 }, rotation: 0 },
  { kind: 'dishwasher', origin: { x: 8, y: 0 }, rotation: 0 },
  { kind: 'bin', origin: { x: 10, y: 0 }, rotation: 0 },
  { kind: 'pass', origin: { x: 4, y: 4 }, rotation: 0 },
  { kind: 'table', origin: { x: 1, y: 7 }, rotation: 0 },
  { kind: 'table_small', origin: { x: 5, y: 7 }, rotation: 0 },
  { kind: 'table', origin: { x: 8, y: 7 }, rotation: 0 },
  { kind: 'table_small', origin: { x: 5, y: 9 }, rotation: 0 },
  { kind: 'decor', origin: { x: 11, y: 9 }, rotation: 0 },
];

/** Where the trio stands at a new game: off every interaction tile. */
export const STARTER_STAFF: readonly { role: RoleId; tile: Tile }[] = [
  { role: 'chef', tile: { x: 7, y: 2 } },
  { role: 'waiter', tile: { x: 6, y: 6 } },
  { role: 'cleaner', tile: { x: 10, y: 2 } },
];

/** A starter restaurant plus its placed trio (staff records the sim will own). */
export type StarterRestaurant = RestaurantState & { staff: EntityMap<StaffMember> };

/**
 * Starter floor with registered tables / stations, BALANCE starting stock,
 * and the trio placed on `STARTER_STAFF` tiles (grid reservations included).
 * Pass the sim's `ids` (and the restaurant id) so minted ids never collide;
 * with no options a fresh id space is used, which matches a new game.
 */
export function buildStarterRestaurant(opts: { ids?: IdState; id?: EntityId; name?: string } = {}): StarterRestaurant {
  const ids = opts.ids ?? createIdState();
  const id = opts.id ?? nextId(ids, 'restaurant');
  const grid = createGrid(STARTER_SIZE.width, STARTER_SIZE.height, STARTER_WALLS);
  const r: RestaurantState = {
    id,
    name: opts.name ?? 'Restaurant 1',
    grid,
    inventory: startingInventory(),
    tables: {},
    stations: {},
    objects: {},
  };
  for (const o of STARTER_OBJECTS) {
    const res = addObject(r, ids, o.kind, o.origin, o.rotation);
    if (!res.ok) throw new Error(`buildStarterRestaurant: ${o.kind} at ${o.origin.x},${o.origin.y}: ${res.reason}`);
  }
  const staff: EntityMap<StaffMember> = {};
  for (const { role, tile } of STARTER_STAFF) {
    const staffId = nextId(ids, 'staff');
    if (hasOwnStaff(staff, staffId)) throw new Error(`buildStarterRestaurant: duplicate staff id ${staffId}`);
    if (!reserveActorTile(grid, tile, staffId)) throw new Error(`buildStarterRestaurant: cannot place ${role} at ${tile.x},${tile.y}`);
    staff[staffId] = { id: staffId, role, tile: { ...tile } };
  }
  return { ...r, staff };
}

function hasOwnStaff(staff: EntityMap<StaffMember>, id: EntityId): boolean {
  return Object.prototype.hasOwnProperty.call(staff, id);
}

/** Separates the trio (for the sim) from the restaurant record (for the empire). */
export function splitStarter(starter: StarterRestaurant): { restaurant: RestaurantState; staff: EntityMap<StaffMember> } {
  const { staff, ...restaurant } = starter;
  return { restaurant, staff };
}
