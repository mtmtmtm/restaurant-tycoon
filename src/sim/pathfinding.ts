import { canEnter, isWalkable, tileKey, type GridState } from './grid';
import type { Tile } from './types';

const NEIGHBORS: readonly Tile[] = [
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
  { x: 0, y: -1 },
];

interface SearchNode {
  tile: Tile;
  cost: number;
  score: number;
  previous: SearchNode | null;
}

function distance(a: Tile, b: Tile): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/** Returns steps after `from` through `to`, or null if the goal is full or unreachable. */
export function findPath(
  grid: GridState,
  from: Tile,
  to: Tile,
  opts?: { ignoreActorId?: string; allowCongestion?: boolean },
): Tile[] | null {
  if (!isWalkable(grid, from)) return null;
  if (distance(from, to) === 0) return [];

  const actorId = opts?.ignoreActorId;
  if (!canEnter(grid, to, actorId)) return null;

  // Prefer a route with space now. A fallback through congestion can become
  // usable as actors move; execution still needs to check canEnter per step.
  const clearPath = search(from, to, (tile) => canEnter(grid, tile, actorId));
  return clearPath ?? (opts?.allowCongestion === false ? null : search(from, to, (tile) => isWalkable(grid, tile)));
}

function search(from: Tile, to: Tile, canTraverse: (tile: Tile) => boolean): Tile[] | null {
  const open = new Map<string, SearchNode>([
    [tileKey(from), { tile: from, cost: 0, score: distance(from, to), previous: null }],
  ]);
  const closed = new Set<string>();
  const goal = tileKey(to);

  while (true) {
    let current: SearchNode | undefined;
    for (const node of open.values()) {
      // With equal scores, prefer the tile nearer the destination. Map order
      // and the fixed neighbor order break any remaining ties deterministically.
      if (!current || node.score < current.score || (node.score === current.score && node.cost > current.cost)) {
        current = node;
      }
    }
    if (!current) return null;

    const currentKey = tileKey(current.tile);
    if (currentKey === goal) {
      const path: Tile[] = [];
      for (let node = current; node.previous; node = node.previous) path.push(node.tile);
      return path.reverse();
    }

    open.delete(currentKey);
    closed.add(currentKey);
    for (const offset of NEIGHBORS) {
      const tile = { x: current.tile.x + offset.x, y: current.tile.y + offset.y };
      const key = tileKey(tile);
      if (closed.has(key) || !canTraverse(tile)) continue;

      const cost = current.cost + 1;
      const existing = open.get(key);
      if (existing && existing.cost <= cost) continue;
      open.set(key, { tile, cost, score: cost + distance(tile, to), previous: current });
    }
  }
}
