import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { ROLES } from '../../src/config/recipes';
import { addStaff, placeStaff, staffRenderPosition, walkCreditPerTick, walkProgress } from '../../src/sim/agents';
import { GameSim } from '../../src/sim/GameSim';
import { createGrid, releaseActorTile, reserveActorTile, tileKey } from '../../src/sim/grid';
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
  it('keeps the drawn position continuous when a stride blocks and resumes', () => {
    const sim = enterUnscheduledService(GameSim.newGame({ seed: 1, layout: 'empty' }));
    const grid = createGrid(4, 1);
    activeRestaurant(sim).grid = grid;
    const chef = addStaff(sim, 'chef');
    expect(placeStaff(sim, chef, { x: 0, y: 0 })).toBe(true);
    // Fill the only next tile of the corridor.
    const blockers = Array.from({ length: BALANCE.tileCapacity }, (_, i) => `blocker-${i}`);
    for (const id of blockers) expect(reserveActorTile(grid, { x: 1, y: 0 }, id)).toBe(true);
    createTask(sim, { kind: 'walk', role: 'chef', createdTick: sim.tick, destination: { x: 3, y: 0 } });

    // Longest legal move between consecutive frames: one tick of stride, sampled in quarters.
    const maxFrameStep = walkCreditPerTick('chef') / BALANCE.tickHz / 4 + 1e-9;
    const blockFor = BALANCE.repathEveryTicks * 2 + 5; // across at least two repaths
    // Sampling starts once the walk does (the claim tick has no stride yet).
    let last: { x: number; y: number } | undefined;
    let blockedSeen = 0;
    for (let t = 1; t <= 200 && !sameTileAs(sim.staff[chef]!.tile, { x: 3, y: 0 }); t++) {
      sim.step();
      const member = sim.staff[chef]!;
      if ((member.travel?.blockedTicks ?? 0) > 0) {
        blockedSeen += 1;
        // Occupancy stays valid while held at the edge.
        expect(member.tile).toEqual({ x: 0, y: 0 });
        expect(grid.actorsByTile[tileKey({ x: 0, y: 0 })]).toEqual([chef]);
        expect(grid.actorsByTile[tileKey({ x: 1, y: 0 })]).toEqual(blockers);
        if (blockedSeen === blockFor) for (const id of blockers) releaseActorTile(grid, { x: 1, y: 0 }, id);
      }
      for (const alpha of [0, 0.25, 0.5, 0.75]) {
        const at = staffRenderPosition(member, alpha)!;
        if (last) expect(Math.abs(at.x - last.x), `tick ${t} alpha ${alpha}`).toBeLessThanOrEqual(maxFrameStep);
        expect(at.y).toBe(0);
        if (member.travel) last = at;
      }
      assertLeaseInvariants(sim);
    }
    expect(blockedSeen).toBe(blockFor);
    expect(sim.staff[chef]!.tile).toEqual({ x: 3, y: 0 });
    expect(grid.actorsByTile[tileKey({ x: 3, y: 0 })]).toEqual([chef]);
    expect(grid.actorsByTile[tileKey({ x: 0, y: 0 })] ?? []).toEqual([]);
  });

  it('holds the drawn position at the blocked edge, then steps on from there', () => {
    const sim = enterUnscheduledService(GameSim.newGame({ seed: 1, layout: 'empty' }));
    const grid = createGrid(3, 1);
    activeRestaurant(sim).grid = grid;
    const chef = addStaff(sim, 'chef');
    expect(placeStaff(sim, chef, { x: 0, y: 0 })).toBe(true);
    createTask(sim, { kind: 'walk', role: 'chef', createdTick: sim.tick, destination: { x: 2, y: 0 } });
    sim.step();
    // The next tile fills mid-stride.
    const blockers = Array.from({ length: BALANCE.tileCapacity }, (_, i) => `blocker-${i}`);
    for (const id of blockers) expect(reserveActorTile(grid, { x: 1, y: 0 }, id)).toBe(true);
    while ((sim.staff[chef]!.travel?.blockedTicks ?? 0) === 0) {
      const before = staffRenderPosition(sim.staff[chef]!, 0.999)!;
      sim.step();
      if ((sim.staff[chef]!.travel?.blockedTicks ?? 0) > 0) {
        expect(before.x).toBeGreaterThan(0.99);
      }
    }
    const held = sim.staff[chef]!;
    expect(walkProgress(held)).toBe(1);
    expect(staffRenderPosition(held)!.x).toBeCloseTo(1, 9);
    expect(staffRenderPosition(held, 0.5)!.x).toBeCloseTo(1, 9);
    expect(held.tile).toEqual({ x: 0, y: 0 });
  });
});

function sameTileAs(a: { x: number; y: number } | undefined, b: { x: number; y: number }): boolean {
  return !!a && a.x === b.x && a.y === b.y;
}
