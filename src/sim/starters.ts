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
 * Staff live on the sim, not the restaurant: `buildStarterRestaurant`
 * returns the floor, registries and stock; `hireStarterStaff` adds and
 * places the chef / waiter / cleaner trio (`GameSim.newGame` with
 * `layout: 'starter'` does both).
 *
 * Pure: no DOM, render, or UI imports.
 */

import type { ObjectKind } from '../config/catalog';
import type { RoleId } from '../config/recipes';
import type { RestaurantState } from '../empire/types';
import { addStaff, placeStaff } from './agents';
import { createGrid } from './grid';
import { createIdState, nextId, type IdState } from './ids';
import { addObject, type Rotation } from './layout';
import { startingInventory, type ServiceHost } from './service';
import type { EntityId, Tile } from './types';

export const STARTER_SIZE = { width: 12, height: 11 } as const;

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

/**
 * Starter floor with registered tables / stations and BALANCE starting stock.
 * Pass the sim's `ids` (and the restaurant id) so minted ids never collide;
 * with no options a fresh id space is used, which matches a new game.
 */
export function buildStarterRestaurant(opts: { ids?: IdState; id?: EntityId; name?: string } = {}): RestaurantState {
  const ids = opts.ids ?? createIdState();
  const id = opts.id ?? nextId(ids, 'restaurant');
  const r: RestaurantState = {
    id,
    name: opts.name ?? 'Restaurant 1',
    grid: createGrid(STARTER_SIZE.width, STARTER_SIZE.height, STARTER_WALLS),
    inventory: startingInventory(),
    tables: {},
    stations: {},
    objects: {},
  };
  for (const o of STARTER_OBJECTS) {
    const res = addObject(r, ids, o.kind, o.origin, o.rotation);
    if (!res.ok) throw new Error(`buildStarterRestaurant: ${o.kind} at ${o.origin.x},${o.origin.y}: ${res.reason}`);
  }
  return r;
}

/** Hires the starter trio onto the active restaurant's floor. */
export function hireStarterStaff(sim: ServiceHost): EntityId[] {
  return STARTER_STAFF.map(({ role, tile }) => {
    const staffId = addStaff(sim, role);
    if (!placeStaff(sim, staffId, tile)) throw new Error(`hireStarterStaff: cannot place ${role} at ${tile.x},${tile.y}`);
    return staffId;
  });
}
