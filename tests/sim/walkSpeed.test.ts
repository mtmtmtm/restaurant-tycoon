import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { ROLES } from '../../src/config/recipes';
import { addStaff, placeStaff, walkCreditPerTick, walkProgress } from '../../src/sim/agents';
import { GameSim } from '../../src/sim/GameSim';
import { createGrid } from '../../src/sim/grid';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { activeRestaurant } from '../../src/sim/service';
import { createTask } from '../../src/sim/tasks';
import { enterUnscheduledService } from './serviceFixture';

/** Tick indices (1-based, after the task exists) on which the staff member changed tile. */
function stepTicks(role: 'chef' | 'waiter' | 'cleaner', tiles: number): { sim: GameSim; staffId: string; moves: number[] } {
  const sim = enterUnscheduledService(GameSim.newGame({ seed: 1, layout: 'empty' }));
  activeRestaurant(sim).grid = createGrid(tiles + 1, 1);
  const staffId = addStaff(sim, role);
  expect(placeStaff(sim, staffId, { x: 0, y: 0 })).toBe(true);
  createTask(sim, { kind: 'walk', role, createdTick: sim.tick, destination: { x: tiles, y: 0 } });
  const moves: number[] = [];
  let x = 0;
  for (let t = 1; t <= 200 && x < tiles; t++) {
    sim.step();
    const now = sim.staff[staffId]!.tile!.x;
    if (now !== x) {
      expect(Math.abs(now - x)).toBe(1);
      moves.push(t);
      x = now;
    }
    assertLeaseInvariants(sim);
  }
  return { sim, staffId, moves };
}

describe('staff walk speed', () => {
  it('keeps every role between zero and one tile per tick', () => {
    for (const role of Object.values(ROLES)) {
      expect(role.walkSpeed).toBeGreaterThan(0);
      expect(role.walkSpeed).toBeLessThanOrEqual(BALANCE.tickHz);
    }
  });

  it.each(['chef', 'waiter', 'cleaner'] as const)('walks a %s at its role walkSpeed, not one tile per tick', (role) => {
    const ticksPerTile = BALANCE.tickHz / ROLES[role].walkSpeed;
    expect(ticksPerTile).toBeGreaterThan(1);
    const { moves } = stepTicks(role, 4);

    expect(moves).toHaveLength(4);
    // Claimed on the first tick, then one full stride per tile.
    const gaps = moves.slice(1).map((t, i) => t - moves[i]!);
    expect(gaps).toEqual([ticksPerTile, ticksPerTile, ticksPerTile]);
    expect(moves[0]).toBeLessThanOrEqual(ticksPerTile + 1);
    expect(moves[0]).toBeGreaterThanOrEqual(ticksPerTile);
  });

  it('crosses tiles at tiles-per-second in sim time', () => {
    const { moves } = stepTicks('waiter', 5);
    const seconds = (moves.at(-1)! - moves[0]!) / BALANCE.tickHz;
    expect(seconds).toBeCloseTo(4 / ROLES.waiter.walkSpeed, 5);
  });

  it('resumes mid-stride from a save with the same pace', () => {
    const sim = enterUnscheduledService(GameSim.newGame({ seed: 1, layout: 'empty' }));
    activeRestaurant(sim).grid = createGrid(6, 1);
    const chef = addStaff(sim, 'chef');
    expect(placeStaff(sim, chef, { x: 0, y: 0 })).toBe(true);
    createTask(sim, { kind: 'walk', role: 'chef', createdTick: sim.tick, destination: { x: 5, y: 0 } });
    sim.step(4);
    const credit = sim.staff[chef]!.travel?.stepCredit;
    expect(credit).toBeGreaterThan(0);
    expect(credit).toBeLessThan(BALANCE.tickHz);

    const saved = sim.serialize();
    const resumed = GameSim.newGame({ seed: 2, layout: 'empty' });
    resumed.load(saved);
    for (let i = 0; i < 60; i++) {
      sim.step();
      resumed.step();
      expect(resumed.serialize()).toEqual(sim.serialize());
    }
    expect(sim.staff[chef]!.tile).toEqual({ x: 5, y: 0 });
  });

  it('rejects a save with an out-of-range stride', () => {
    const sim = enterUnscheduledService(GameSim.newGame({ seed: 1, layout: 'empty' }));
    activeRestaurant(sim).grid = createGrid(6, 1);
    const chef = addStaff(sim, 'chef');
    expect(placeStaff(sim, chef, { x: 0, y: 0 })).toBe(true);
    createTask(sim, { kind: 'walk', role: 'chef', createdTick: sim.tick, destination: { x: 5, y: 0 } });
    sim.step(4);
    for (const bad of [-1, BALANCE.tickHz + 1, Number.NaN, '3']) {
      const state = sim.serialize();
      (state.staff[chef]!.travel as { stepCredit: unknown }).stepCredit = bad;
      expect(() => GameSim.newGame({ seed: 2, layout: 'empty' }).load(state)).toThrow(/invalid travel/);
    }
    const legacy = sim.serialize();
    delete legacy.staff[chef]!.travel!.stepCredit;
    expect(() => GameSim.newGame({ seed: 2, layout: 'empty' }).load(legacy)).not.toThrow();
  });

  it('reports stride progress for render interpolation', () => {
    const perTick = walkCreditPerTick('waiter');
    expect(perTick).toBe(ROLES.waiter.walkSpeed);
    expect(walkProgress({ role: 'waiter' })).toBe(0);
    expect(walkProgress({ role: 'waiter', travel: { taskId: 't', destination: { x: 1, y: 0 }, path: [], blockedTicks: 0, stepCredit: 10 } }))
      .toBeCloseTo(10 / BALANCE.tickHz);
    expect(walkProgress({ role: 'waiter', travel: { taskId: 't', destination: { x: 1, y: 0 }, path: [], blockedTicks: 0, stepCredit: 10 } }, 1))
      .toBeCloseTo((10 + perTick) / BALANCE.tickHz);
    expect(walkProgress({ role: 'waiter', travel: { taskId: 't', destination: { x: 1, y: 0 }, path: [], blockedTicks: 0, stepCredit: 20 } }, 1))
      .toBe(1);
  });
});
