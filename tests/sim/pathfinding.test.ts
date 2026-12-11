import { describe, expect, it } from 'vitest';
import { createGrid, placeFurniture, reserveActorTile } from '../../src/sim/grid';
import { findPath } from '../../src/sim/pathfinding';

describe('findPath', () => {
  it('finds the shortest route around a fridge with an open corridor', () => {
    const grid = createGrid(3, 2);
    expect(placeFurniture(grid, 'fridge', 'fridge', { x: 1, y: 0 })).toBe(true);

    expect(findPath(grid, { x: 0, y: 0 }, { x: 2, y: 0 })).toEqual([
      { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 0 },
    ]);
  });

  it('returns null when there is no four-connected path', () => {
    const grid = createGrid(2, 2, [{ x: 1, y: 0 }, { x: 0, y: 1 }]);
    expect(findPath(grid, { x: 0, y: 0 }, { x: 1, y: 1 })).toBeNull();
  });

  it('returns an empty path at the destination and null for invalid endpoints', () => {
    const grid = createGrid(3, 1, [{ x: 1, y: 0 }]);
    const from = { x: 0, y: 0 };

    expect(findPath(grid, from, from)).toEqual([]);
    expect(findPath(grid, from, { x: 3, y: 0 })).toBeNull();
    expect(findPath(grid, { x: 1, y: 0 }, { x: 2, y: 0 })).toBeNull();
  });

  it('avoids full tiles when a route has space and can plan through a congested corridor', () => {
    const from = { x: 0, y: 0 };
    const middle = { x: 1, y: 0 };
    const to = { x: 2, y: 0 };
    const openGrid = createGrid(3, 2);
    const narrowGrid = createGrid(3, 1);
    for (const grid of [openGrid, narrowGrid]) {
      reserveActorTile(grid, middle, 'chef');
      reserveActorTile(grid, middle, 'waiter');
    }

    expect(findPath(openGrid, from, to)).toEqual([
      { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }, to,
    ]);
    expect(findPath(openGrid, from, to, { ignoreActorId: 'chef' })).toEqual([middle, to]);
    expect(findPath(narrowGrid, from, to)).toEqual([middle, to]);
  });

  it('can ignore the moving actor when checking destination capacity', () => {
    const grid = createGrid(2, 1);
    const from = { x: 0, y: 0 };
    const to = { x: 1, y: 0 };
    reserveActorTile(grid, to, 'chef');
    reserveActorTile(grid, to, 'waiter');

    expect(findPath(grid, from, to)).toBeNull();
    expect(findPath(grid, from, to, { ignoreActorId: 'chef' })).toEqual([to]);
  });
});
