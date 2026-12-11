import { describe, expect, it } from 'vitest';
import {
  canEnter,
  createGrid,
  placeFurniture,
  releaseActorTile,
  removeFurniture,
  reserveActorTile,
} from '../../src/sim/grid';

describe('grid occupancy', () => {
  it('blocks a third actor and excludes an actor already on the tile', () => {
    const grid = createGrid(1, 1);
    const tile = { x: 0, y: 0 };

    expect(reserveActorTile(grid, tile, 'chef')).toBe(true);
    expect(reserveActorTile(grid, tile, 'waiter')).toBe(true);
    expect(canEnter(grid, tile, 'cleaner')).toBe(false);
    expect(reserveActorTile(grid, tile, 'cleaner')).toBe(false);
    expect(canEnter(grid, tile, 'chef')).toBe(true);

    releaseActorTile(grid, tile, 'chef');
    expect(reserveActorTile(grid, tile, 'cleaner')).toBe(true);
    expect(canEnter(grid, tile, 'chef')).toBe(false);
  });

  it('treats repeated reservations and releases as idempotent', () => {
    const grid = createGrid(1, 1);
    const tile = { x: 0, y: 0 };

    expect(reserveActorTile(grid, tile, 'chef')).toBe(true);
    expect(reserveActorTile(grid, tile, 'chef')).toBe(true);
    expect(reserveActorTile(grid, tile, 'waiter')).toBe(true);
    releaseActorTile(grid, tile, 'chef');
    releaseActorTile(grid, tile, 'chef');
    expect(reserveActorTile(grid, tile, 'cleaner')).toBe(true);
    expect(canEnter(grid, tile, 'guest')).toBe(false);
  });

  it('rejects reservations on blocked terrain and outside the grid', () => {
    const wall = { x: 0, y: 0 };
    const grid = createGrid(1, 1, [wall]);

    expect(reserveActorTile(grid, wall, 'chef')).toBe(false);
    expect(reserveActorTile(grid, { x: 1, y: 0 }, 'chef')).toBe(false);
    expect(reserveActorTile(grid, { x: 0.5, y: 0 }, 'chef')).toBe(false);
  });

  it('tracks the whole catalog footprint and keeps chairs walkable', () => {
    const grid = createGrid(3, 1);
    const left = { x: 0, y: 0 };
    const middle = { x: 1, y: 0 };
    const right = { x: 2, y: 0 };

    expect(placeFurniture(grid, 'table', 'table', left)).toBe(true);
    expect(placeFurniture(grid, 'chair', 'chair', middle)).toBe(false);
    expect(placeFurniture(grid, 'chair', 'chair', right)).toBe(true);
    expect(canEnter(grid, left, 'guest')).toBe(false);
    expect(canEnter(grid, middle, 'guest')).toBe(false);
    expect(canEnter(grid, right, 'guest')).toBe(true);

    removeFurniture(grid, 'table');
    expect(canEnter(grid, left, 'guest')).toBe(true);
    expect(canEnter(grid, middle, 'guest')).toBe(true);
    expect(placeFurniture(grid, 'other-chair', 'chair', right)).toBe(false);
  });

  it('leaves the grid unchanged when part of a footprint cannot be placed', () => {
    const grid = createGrid(2, 1);
    const left = { x: 0, y: 0 };
    const right = { x: 1, y: 0 };
    reserveActorTile(grid, right, 'guest');

    expect(placeFurniture(grid, 'table', 'table', left)).toBe(false);
    expect(placeFurniture(grid, 'table', 'table', right)).toBe(false);
    expect(canEnter(grid, left, 'waiter')).toBe(true);
    expect(canEnter(grid, right, 'waiter')).toBe(true);
  });
});
