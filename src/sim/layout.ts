/**
 * Placed furniture on a restaurant floor: rotation geometry, placement and
 * removal against the grid, the service registry link (tables / stations),
 * and walkable reachability from the entrance.
 *
 * Rotation is in clockwise quarter turns (screen coordinates, y down). The
 * origin is always the top-left tile of the rotated footprint, so odd turns
 * swap the catalog footprint's width and height. Interaction tiles rotate
 * with the object about the same box.
 *
 * Every table / station object owns one registry entry (`serviceId`), so the
 * service pipeline finds it. Its registry `interactionTile` is refreshed after
 * each edit: the first interaction tile reachable from the entrance area
 * (`entranceReach`), else the first walkable one, else none. Load rejects a
 * registry tile that is not one of the object's interaction tiles.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { CATALOG, type ObjectKind, type TileOffset } from '../config/catalog';
import type { RestaurantState } from '../empire/types';
import { isTile, isWalkable, placeFurniture, removeFurniture, tileKey, type GridState } from './grid';
import { nextId, type IdState } from './ids';
import { hasOwn } from './leases';
import { compareIds, registerStationIn, registerTableIn } from './service';
import type { EntityId, EntityMap, Tile } from './types';

export type Rotation = 0 | 1 | 2 | 3;

export interface PlacedObject {
  id: EntityId;
  kind: ObjectKind;
  /** Top-left tile of the rotated footprint. */
  origin: Tile;
  rotation: Rotation;
  /** Table or station id in the restaurant's service registry. */
  serviceId?: EntityId;
}

export type LayoutResult = { ok: true; objectId: EntityId } | { ok: false; reason: string };

const TABLE_KINDS: ReadonlySet<ObjectKind> = new Set<ObjectKind>(['table', 'table_small']);

export function isTableKind(kind: ObjectKind): boolean {
  return TABLE_KINDS.has(kind);
}

export function isRotation(value: unknown): value is Rotation {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

export function isObjectKind(value: unknown): value is ObjectKind {
  return typeof value === 'string' && hasOwn(CATALOG, value);
}

/** Rotated footprint size. */
export function footprintSize(kind: ObjectKind, rotation: Rotation): { w: number; h: number } {
  const { w, h } = CATALOG[kind].footprint;
  return rotation % 2 === 0 ? { w, h } : { w: h, h: w };
}

/** Maps a rotation-0 offset into the rotated box (top-left stays the origin). */
export function rotateOffset(kind: ObjectKind, rotation: Rotation, { dx, dy }: TileOffset): TileOffset {
  const { w, h } = CATALOG[kind].footprint;
  switch (rotation) {
    case 0:
      return { dx, dy };
    case 1:
      return { dx: h - 1 - dy, dy: dx };
    case 2:
      return { dx: w - 1 - dx, dy: h - 1 - dy };
    case 3:
      return { dx: dy, dy: w - 1 - dx };
  }
}

type Placement = Pick<PlacedObject, 'kind' | 'origin' | 'rotation'>;

export function footprintTilesOf({ kind, origin, rotation }: Placement): Tile[] {
  const { w, h } = footprintSize(kind, rotation);
  const out: Tile[] = [];
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) out.push({ x: origin.x + dx, y: origin.y + dy });
  return out;
}

/** Interaction tiles in catalog order, rotated with the object. May fall outside the grid. */
export function interactionTilesOf({ kind, origin, rotation }: Placement): Tile[] {
  return CATALOG[kind].interactionTiles.map((offset) => {
    const { dx, dy } = rotateOffset(kind, rotation, offset);
    return { x: origin.x + dx, y: origin.y + dy };
  });
}

/** Why the footprint cannot go here (ignoring furniture `ignoreId`), or undefined. */
export function placementBlocker(grid: GridState, placement: Placement, ignoreId?: EntityId): string | undefined {
  const { blocksPath } = CATALOG[placement.kind];
  for (const tile of footprintTilesOf(placement)) {
    if (tile.x < 0 || tile.y < 0 || tile.x >= grid.width || tile.y >= grid.height) return 'out of bounds';
    const key = tileKey(tile);
    const furniture = grid.furnitureByTile[key];
    if (grid.blockedTerrain[key] || (furniture && furniture.id !== ignoreId)) return 'tile is occupied';
    if (blocksPath && grid.actorsByTile[key]?.length) return 'someone is standing there';
  }
  return undefined;
}

/** Places a new object, registering tables and stations for service. */
export function addObject(
  r: RestaurantState, ids: IdState, kind: unknown, origin: unknown, rotation: unknown = 0,
): LayoutResult {
  if (!isObjectKind(kind) || !CATALOG[kind].enabled) return { ok: false, reason: 'object kind is not placeable' };
  if (!isRotation(rotation)) return { ok: false, reason: 'invalid rotation' };
  if (!isTile(origin)) return { ok: false, reason: 'invalid origin' };
  const grid = r.grid;
  if (!grid) return { ok: false, reason: 'restaurant has no floor' };
  const placement: Placement = { kind, origin: { x: origin.x, y: origin.y }, rotation };
  const blocker = placementBlocker(grid, placement);
  if (blocker) return { ok: false, reason: blocker };

  const id = nextId(ids, 'obj');
  if (!placeFurniture(grid, id, kind, placement.origin, rotation)) throw new Error(`addObject: placement of ${id} failed after check`);
  const obj: PlacedObject = { id, ...placement };
  const def = CATALOG[kind];
  if (isTableKind(kind)) obj.serviceId = registerTableIn(r, ids, def.seatCount);
  else if (def.station) obj.serviceId = registerStationIn(r, ids, def.station);
  r.objects[id] = obj;
  refreshInteractionTiles(r);
  return { ok: true, objectId: id };
}

export function getObject(r: RestaurantState, objectId: unknown): PlacedObject | undefined {
  return typeof objectId === 'string' && hasOwn(r.objects, objectId) ? r.objects[objectId] : undefined;
}

/** Moves and/or rotates an object; the floor is left unchanged on failure. */
export function relocateObject(
  r: RestaurantState, objectId: EntityId, origin: unknown, rotation: unknown,
): { ok: true } | { ok: false; reason: string } {
  const obj = getObject(r, objectId);
  if (!obj) return { ok: false, reason: 'unknown object' };
  if (!isRotation(rotation)) return { ok: false, reason: 'invalid rotation' };
  if (!isTile(origin)) return { ok: false, reason: 'invalid origin' };
  const grid = r.grid;
  if (!grid) return { ok: false, reason: 'restaurant has no floor' };
  const next: Placement = { kind: obj.kind, origin: { x: origin.x, y: origin.y }, rotation };
  const blocker = placementBlocker(grid, next, obj.id);
  if (blocker) return { ok: false, reason: blocker };

  removeFurniture(grid, obj.id);
  if (!placeFurniture(grid, obj.id, obj.kind, next.origin, rotation)) {
    throw new Error(`relocateObject: placement of ${obj.id} failed after check`);
  }
  obj.origin = next.origin;
  obj.rotation = rotation;
  refreshInteractionTiles(r);
  return { ok: true };
}

/** Removes an object and its registry entry. Callers check it is unused first. */
export function deleteObject(r: RestaurantState, objectId: EntityId): boolean {
  const obj = getObject(r, objectId);
  if (!obj) return false;
  if (r.grid) removeFurniture(r.grid, obj.id);
  if (obj.serviceId !== undefined) {
    if (isTableKind(obj.kind)) delete r.tables[obj.serviceId];
    else delete r.stations[obj.serviceId];
  }
  delete r.objects[obj.id];
  refreshInteractionTiles(r);
  return true;
}

export function sortedObjects(r: RestaurantState): PlacedObject[] {
  return Object.values(r.objects).sort((a, b) => compareIds(a.id, b.id));
}

/** Walkable entrance tiles, object order. */
export function entranceTiles(r: RestaurantState): Tile[] {
  const grid = r.grid;
  if (!grid) return [];
  return sortedObjects(r)
    .filter((o) => o.kind === 'entrance')
    .flatMap((o) => interactionTilesOf(o))
    .filter((t) => isWalkable(grid, t));
}

const STEPS: readonly Tile[] = [
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
  { x: 0, y: -1 },
];

/** Breadth-first walkable tiles from `starts` (ignores actor congestion), in visit order. */
export function walkableFrom(grid: GridState, starts: readonly Tile[]): Tile[] {
  const seen = new Set<string>();
  const order: Tile[] = [];
  for (const s of starts) {
    if (isWalkable(grid, s) && !seen.has(tileKey(s))) {
      seen.add(tileKey(s));
      order.push(s);
    }
  }
  for (let i = 0; i < order.length; i++) {
    const at = order[i]!;
    for (const step of STEPS) {
      const next = { x: at.x + step.x, y: at.y + step.y };
      const key = tileKey(next);
      if (seen.has(key) || !isWalkable(grid, next)) continue;
      seen.add(key);
      order.push(next);
    }
  }
  return order;
}

/**
 * The one walkable area service works in: tiles connected to the first
 * walkable entrance tile (object order). Entrance tiles outside it are
 * returned as `cutOff`; they mean the floor is split into separate parts
 * (for example a sealed doorway with an entrance on each side), and
 * validation refuses that instead of treating the union of parts as one.
 */
export function entranceReach(r: RestaurantState): { reach: Set<string>; cutOff: Tile[] } {
  const starts = entranceTiles(r);
  if (!r.grid || starts.length === 0) return { reach: new Set(), cutOff: [] };
  const reach = new Set(walkableFrom(r.grid, [starts[0]!]).map(tileKey));
  return { reach, cutOff: starts.filter((t) => !reach.has(tileKey(t))) };
}

export function reachableKeys(r: RestaurantState): Set<string> {
  return entranceReach(r).reach;
}

/** Registry entry (table or station) linked to a placed object, if any. */
export function linkedEntry(r: RestaurantState, obj: PlacedObject): { interactionTile?: Tile } | undefined {
  if (obj.serviceId === undefined) return undefined;
  const map: EntityMap<{ interactionTile?: Tile }> = isTableKind(obj.kind) ? r.tables : r.stations;
  return hasOwn(map, obj.serviceId) ? map[obj.serviceId] : undefined;
}

/** Re-picks each table / station's registry interaction tile for the current floor. */
export function refreshInteractionTiles(r: RestaurantState): void {
  const grid = r.grid;
  const reach = reachableKeys(r);
  for (const obj of sortedObjects(r)) {
    const entry = linkedEntry(r, obj);
    if (!entry) continue;
    const tiles = interactionTilesOf(obj);
    const pick = tiles.find((t) => reach.has(tileKey(t))) ?? (grid ? tiles.find((t) => isWalkable(grid, t)) : undefined);
    if (pick) entry.interactionTile = { ...pick };
    else delete entry.interactionTile;
  }
}

/** Load-boundary check: object records, registry links and grid footprints agree. */
export function assertValidObjects(restaurantId: string, r: RestaurantState): void {
  const fail = (msg: string): never => {
    throw new Error(`GameSim.load: restaurant ${restaurantId} ${msg}`);
  };
  const objects = r.objects as unknown;
  if (typeof objects !== 'object' || objects === null || Array.isArray(objects)) return fail('objects is not an object');
  const linked = new Set<string>();
  for (const [id, raw] of Object.entries(objects as EntityMap<unknown>)) {
    const o = raw as Partial<PlacedObject> | null;
    if (
      typeof o !== 'object' || o === null || o.id !== id || !isObjectKind(o.kind) || !isTile(o.origin) || !isRotation(o.rotation)
    ) {
      fail(`object ${id} is invalid`);
    }
    const obj = o as PlacedObject;
    const wantsLink = isTableKind(obj.kind) || CATALOG[obj.kind].station !== undefined;
    if (wantsLink) {
      const sid = obj.serviceId;
      const entry = typeof sid !== 'string' ? undefined
        : isTableKind(obj.kind) ? (hasOwn(r.tables, sid) ? r.tables[sid] : undefined)
          : (hasOwn(r.stations, sid) && r.stations[sid]!.kind === CATALOG[obj.kind].station ? r.stations[sid] : undefined);
      if (!entry || linked.has(sid!)) fail(`object ${id} has an invalid service link`);
      linked.add(sid!);
      // Service walks to the registry tile, so it must be one of the object's
      // own approaches (absent is allowed: refresh clears it when none is walkable).
      const at = entry!.interactionTile;
      if (at !== undefined && !interactionTilesOf(obj).some((t) => t.x === at.x && t.y === at.y)) {
        fail(`object ${id} service tile ${at.x},${at.y} is not one of its interaction tiles`);
      }
    } else if (obj.serviceId !== undefined) {
      fail(`object ${id} has an unexpected service link`);
    }
    if (r.grid) {
      for (const t of footprintTilesOf(obj)) {
        if (r.grid.furnitureByTile[tileKey(t)]?.id !== id) fail(`object ${id} does not match the grid`);
      }
    }
  }
}
