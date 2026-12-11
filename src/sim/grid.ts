import { BALANCE } from '../config/balance';
import { CATALOG, type ObjectKind } from '../config/catalog';
import { hasOwn } from './leases';
import type { Tile } from './types';

interface FurnitureOccupant {
  readonly id: string;
  readonly blocksPath: boolean;
}

/** Sparse, serializable occupancy for a rectangular floor. */
export interface GridState {
  readonly width: number;
  readonly height: number;
  readonly blockedTerrain: Partial<Record<string, true>>;
  readonly furnitureByTile: Partial<Record<string, FurnitureOccupant>>;
  readonly actorsByTile: Partial<Record<string, string[]>>;
}

export function tileKey({ x, y }: Tile): string {
  return `${x},${y}`;
}

export function isTile(value: unknown): value is Tile {
  return typeof value === 'object' && value !== null
    && 'x' in value && Number.isSafeInteger(value.x)
    && 'y' in value && Number.isSafeInteger(value.y);
}

export function sameTile(a: Tile, b: Tile): boolean {
  return a.x === b.x && a.y === b.y;
}

export function createGrid(width: number, height: number, blockedTiles: readonly Tile[] = []): GridState {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 0 || height < 0) {
    throw new RangeError('Grid dimensions must be non-negative integers');
  }

  const grid: GridState = { width, height, blockedTerrain: {}, furnitureByTile: {}, actorsByTile: {} };
  for (const tile of blockedTiles) {
    if (!isInBounds(grid, tile)) throw new RangeError(`Blocked tile outside the grid: ${tileKey(tile)}`);
    grid.blockedTerrain[tileKey(tile)] = true;
  }
  return grid;
}

function isInBounds(grid: GridState, { x, y }: Tile): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < grid.width && y >= 0 && y < grid.height;
}

/** Checks the sparse maps and their tile keys at the save boundary. */
export function assertValidGrid(value: unknown, restaurantId: string): asserts value is GridState {
  const invalid = (): never => { throw new Error(`GameSim.load: restaurant ${restaurantId} has an invalid grid`); };
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  if (!isRecord(value)) return invalid();
  const { width, height, blockedTerrain, furnitureByTile, actorsByTile } = value;
  if (!isSize(width) || !isSize(height) || !isRecord(blockedTerrain) || !isRecord(furnitureByTile) || !isRecord(actorsByTile)) {
    return invalid();
  }
  const validKey = (key: string): boolean => {
    const [x, y] = key.split(',').map(Number);
    return isSize(x) && isSize(y) && x < width && y < height && tileKey({ x, y }) === key;
  };
  for (const [key, blocked] of Object.entries(blockedTerrain)) {
    if (!validKey(key) || blocked !== true) invalid();
  }
  for (const [key, item] of Object.entries(furnitureByTile)) {
    if (!validKey(key) || !isRecord(item) || typeof item.id !== 'string' || typeof item.blocksPath !== 'boolean') invalid();
  }
  for (const [key, actors] of Object.entries(actorsByTile)) {
    const furniture = furnitureByTile[key];
    if (
      !validKey(key) || hasOwn(blockedTerrain, key) || (isRecord(furniture) && furniture.blocksPath)
      || !Array.isArray(actors) || actors.length > BALANCE.tileCapacity
      || !actors.every((actor) => typeof actor === 'string') || new Set(actors).size !== actors.length
    ) invalid();
  }
}

export function isWalkable(grid: GridState, tile: Tile): boolean {
  if (!isInBounds(grid, tile)) return false;
  const key = tileKey(tile);
  return !grid.blockedTerrain[key] && !grid.furnitureByTile[key]?.blocksPath;
}

/** Pass undefined to count every actor on the tile. */
export function canEnter(grid: GridState, tile: Tile, actorId: string | undefined): boolean {
  if (!isWalkable(grid, tile)) return false;
  const actors = grid.actorsByTile[tileKey(tile)];
  const self = actorId !== undefined && actors?.includes(actorId) ? 1 : 0;
  return (actors?.length ?? 0) - self < BALANCE.tileCapacity;
}

/** Adds a tile reservation if there is room. An existing reservation is reused. */
export function reserveActorTile(grid: GridState, tile: Tile, actorId: string): boolean {
  if (!canEnter(grid, tile, actorId)) return false;
  const actors = grid.actorsByTile[tileKey(tile)] ??= [];
  if (!actors.includes(actorId)) actors.push(actorId);
  return true;
}

export function releaseActorTile(grid: GridState, tile: Tile, actorId: string): void {
  const key = tileKey(tile);
  const actors = grid.actorsByTile[key];
  if (!actors) return;

  const index = actors.indexOf(actorId);
  if (index === -1) return;
  actors.splice(index, 1);
  if (actors.length === 0) delete grid.actorsByTile[key];
}

/**
 * Records the catalog footprint with the given tile as its top-left. Odd
 * quarter-turn rotations swap the footprint's width and height.
 */
export function placeFurniture(grid: GridState, id: string, kind: ObjectKind, origin: Tile, rotation = 0): boolean {
  const { footprint, blocksPath } = CATALOG[kind];
  if (!isInBounds(grid, origin) || Object.values(grid.furnitureByTile).some((item) => item?.id === id)) {
    return false;
  }

  const odd = rotation % 2 !== 0;
  const w = odd ? footprint.h : footprint.w;
  const h = odd ? footprint.w : footprint.h;
  const keys: string[] = [];
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const tile = { x: origin.x + dx, y: origin.y + dy };
      const key = tileKey(tile);
      if (!isInBounds(grid, tile) || grid.blockedTerrain[key] || grid.furnitureByTile[key]) return false;
      if (blocksPath && grid.actorsByTile[key]?.length) return false;
      keys.push(key);
    }
  }

  const occupant: FurnitureOccupant = { id, blocksPath };
  for (const key of keys) grid.furnitureByTile[key] = occupant;
  return true;
}

export function removeFurniture(grid: GridState, id: string): void {
  for (const [key, occupant] of Object.entries(grid.furnitureByTile)) {
    if (occupant?.id === id) delete grid.furnitureByTile[key];
  }
}
