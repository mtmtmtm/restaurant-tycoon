/**
 * Shared setup for service-pipeline tests: a sim with staff, the six kitchen
 * stations and the given tables registered on the active restaurant.
 */
import { BALANCE, secondsToTicks } from '../../src/config/balance';
import { ROLES, type RoleId } from '../../src/config/recipes';
import type { StationKind } from '../../src/config/catalog';
import { addStaff } from '../../src/sim/agents';
import { GameSim } from '../../src/sim/GameSim';
import { registerStation, registerTable } from '../../src/sim/service';
import type { EntityId } from '../../src/sim/types';

export interface ServiceFixture {
  sim: GameSim;
  stations: Record<StationKind, EntityId>;
  tables: EntityId[];
}

export function serviceSim(
  opts: { seed?: number; chefs?: number; waiters?: number; cleaners?: number; tables?: number[] } = {},
): ServiceFixture {
  const sim = GameSim.newGame({ seed: opts.seed ?? 1, layout: 'empty' });
  for (let i = 0; i < (opts.chefs ?? 1); i++) addStaff(sim, 'chef');
  for (let i = 0; i < (opts.waiters ?? 1); i++) addStaff(sim, 'waiter');
  for (let i = 0; i < (opts.cleaners ?? 1); i++) addStaff(sim, 'cleaner');
  const kinds: StationKind[] = ['fridge', 'prep', 'cooker', 'pass', 'dishwasher', 'bin'];
  const stations = Object.fromEntries(kinds.map((k) => [k, registerStation(sim, k)])) as Record<StationKind, EntityId>;
  const tables = (opts.tables ?? [2]).map((n) => registerTable(sim, n));
  enterUnscheduledService(sim);
  return { sim, stations, tables };
}

/**
 * Puts a prep sim into a service day with no planned arrivals and the longest
 * allowed window, without layout validation, so pipeline tests can drive
 * parties by hand on a gridless restaurant. The clock is valid, so the day
 * still closes on schedule. Goes through `load`, so the state is validated.
 */
export function enterUnscheduledService(sim: GameSim): GameSim {
  const state = sim.serialize();
  const schedule = { openTick: 0, closeTick: secondsToTicks(BALANCE.maxOpenWindowSeconds) };
  sim.load({
    ...state,
    phase: 'service',
    dayClock: { openedAtTick: state.tick, schedule, arrivals: [], nextArrival: 0, closingStartedTick: null },
  });
  return sim;
}

/** Steps one tick at a time until `done()` is true; throws after `max` ticks. */
export function stepUntil(sim: GameSim, done: () => boolean, max = 6000, onTick?: () => void): number {
  for (let i = 0; i < max; i++) {
    if (done()) return i;
    sim.step();
    onTick?.();
  }
  if (done()) return max;
  throw new Error(`stepUntil: condition not reached within ${max} ticks`);
}

export function liveOrOpenTasks(sim: GameSim): string[] {
  return Object.values(sim.board.tasks)
    .filter((t) => t.state === 'open' || t.state === 'claimed' || t.state === 'in_progress')
    .map((t) => `${t.id}:${t.kind}:${t.state}`);
}

/**
 * Makes every role walk one tile per tick (the pre-walkSpeed pace) so a test
 * can count movement in exact ticks. Returns a function that restores the
 * configured speeds; call it in `afterEach`.
 */
export function walkOneTilePerTick(): () => void {
  const roles = ROLES as Record<RoleId, { walkSpeed: number }>;
  const saved = Object.fromEntries(Object.entries(roles).map(([id, r]) => [id, r.walkSpeed])) as Record<RoleId, number>;
  for (const role of Object.values(roles)) role.walkSpeed = BALANCE.tickHz;
  return () => {
    for (const [id, speed] of Object.entries(saved)) roles[id as RoleId].walkSpeed = speed;
  };
}
