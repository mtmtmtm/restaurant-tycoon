import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { GameSim } from '../../src/sim/GameSim';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { holderOf, leaseKey } from '../../src/sim/leases';
import { cancelForPartyLeave, spawnParty } from '../../src/sim/parties';
import { createRng } from '../../src/sim/rng';
import { activeRestaurant, assertServiceInvariants, createServiceState, startingInventory } from '../../src/sim/service';
import type { LoadableSimState, SimStateJSON } from '../../src/sim/types';
import { liveOrOpenTasks, serviceSim, stepUntil } from './serviceFixture';

/** A save taken while a cook task holds the stove and a pass slot. */
function midCookSave(): SimStateJSON {
  const { sim, stations } = serviceSim();
  spawnParty(sim, { size: 1 });
  const cookerKey = leaseKey.stationSlot(stations.cooker, 0);
  stepUntil(sim, () => {
    const holder = holderOf(sim.board, cookerKey);
    return holder !== undefined && sim.board.tasks[holder]?.state === 'in_progress';
  });
  const saved = sim.serialize();
  expect(Object.keys(saved.board.leases).some((k) => k.startsWith('seat:'))).toBe(true);
  expect(activeRestaurant({ empire: saved.empire }).inventory.reservedIngredients).toBe(1);
  return saved;
}

/** A sim with its own service in progress, to prove a failed load leaves it alone. */
function busyTarget(): GameSim {
  const { sim } = serviceSim({ seed: 3, tables: [2, 4] });
  spawnParty(sim, { size: 2 });
  sim.step(200);
  return sim;
}

function expectRejected(bad: LoadableSimState, pattern?: RegExp): void {
  const target = busyTarget();
  const before = target.serialize();
  expect(() => target.load(bad)).toThrow(pattern ?? /GameSim\.load/);
  expect(target.serialize()).toEqual(before);
  // Still runs normally.
  target.step(50);
  assertLeaseInvariants(target);
  assertServiceInvariants(target);
}

describe('GameSim.load: service state must match board and restaurant', () => {
  it('rejects a mid-cook save whose service field was removed, keeping the current sim', () => {
    const saved: LoadableSimState = midCookSave();
    delete saved.service;
    expectRejected(saved, /occupy_table|no service work record|reservedIngredients|unseated party/);
  });

  it('rejects a present service that is missing in-flight records', () => {
    const good = midCookSave();
    const cookTask = Object.values(good.board.tasks).find((t) => t.kind === 'cook_order' && t.state === 'in_progress')!;
    const mutations: Array<[string, (s: SimStateJSON) => void]> = [
      ['empty service', (s) => (s.service = createServiceState())],
      ['cook work record dropped', (s) => delete s.service.work[cookTask.id]],
      ['parties dropped', (s) => (s.service.parties = {})],
      ['orders dropped', (s) => (s.service.orders = {})],
      ['work points at another order', (s) => (s.service.work[cookTask.id]!.orderId = 'order_999')],
      ['reserved stock drifted', (s) => (activeRestaurant({ empire: s.empire }).inventory.reservedIngredients = 0)],
      ['work kind does not match task', (s) => (s.service.work[cookTask.id]!.kind = 'prep_order')],
      ['work record for unknown task', (s) => (s.service.work.task_999 = { ...s.service.work[cookTask.id]!, taskId: 'task_999' })],
    ];
    for (const [name, mutate] of mutations) {
      const s = structuredClone(good);
      mutate(s);
      try {
        expectRejected(s);
      } catch (e) {
        throw new Error(`${name}: ${(e as Error).message}`);
      }
    }
  });

  it('accepts the untouched mid-cook save and resumes it identically', () => {
    const { sim, stations } = serviceSim();
    spawnParty(sim, { size: 1 });
    const cookerKey = leaseKey.stationSlot(stations.cooker, 0);
    stepUntil(sim, () => holderOf(sim.board, cookerKey) !== undefined);
    const other = busyTarget();
    other.load(sim.serialize());
    sim.step(1500);
    other.step(1500);
    expect(other.serialize()).toEqual(sim.serialize());
    expect(sim.service.parties.party_1?.status).toBe('paid');
  });

  it('loads a legacy save without service as empty when nothing is in flight', () => {
    const { sim } = serviceSim();
    spawnParty(sim, { size: 2 });
    stepUntil(
      sim,
      () =>
        sim.service.parties.party_1?.status === 'paid' &&
        liveOrOpenTasks(sim).length === 0 &&
        activeRestaurant(sim).inventory.cleanPlates === BALANCE.startingPlates,
    );
    const saved: LoadableSimState = sim.serialize();
    delete saved.service;
    const other = GameSim.newGame({ seed: 5 });
    other.load(saved);
    expect(other.service).toEqual(createServiceState());
    expect(activeRestaurant(other).inventory.cleanPlates).toBe(BALANCE.startingPlates);
    // A new party still gets served after the legacy load.
    spawnParty(other, { size: 1 });
    stepUntil(other, () => other.service.parties[Object.keys(other.service.parties)[0]!]?.status === 'paid');
  });

  it('every save taken during random arrivals and leaves loads and replays identically', () => {
    for (const seed of [11, 12]) {
      const { sim } = serviceSim({ seed, chefs: 2, waiters: 2, tables: [2, 2, 4] });
      const chaos = createRng(seed * 31);
      for (let t = 0; t < 2400; t++) {
        if (chaos.int(0, 99) < 4) spawnParty(sim);
        if (chaos.int(0, 99) < 2) {
          const live = Object.values(sim.service.parties).filter((p) => p.status !== 'paid' && p.status !== 'left');
          const victim = live[chaos.int(0, Math.max(0, live.length - 1))];
          if (victim) cancelForPartyLeave(sim, victim.id);
        }
        if (t % 97 === 0) {
          const copy = GameSim.newGame({ seed: 1 });
          copy.load(sim.serialize());
          expect(copy.serialize()).toEqual(sim.serialize());
        }
        sim.step();
      }
    }
  });
});

describe('GameSim.load: legacy restaurant records', () => {
  it('accepts restaurants with only id and name (no cast) and fills in defaults', () => {
    const base = GameSim.newGame({ seed: 6 }).serialize();
    const rid = base.empire.activeRestaurantId;
    const legacy: LoadableSimState = {
      version: base.version,
      seed: base.seed,
      tick: base.tick,
      day: base.day,
      phase: base.phase,
      rngState: base.rngState,
      ids: base.ids,
      empire: {
        cash: 123,
        sharedReputation: base.empire.sharedReputation,
        restaurantLevel: base.empire.restaurantLevel,
        restaurants: { [rid]: { id: rid, name: 'Old Place' } },
        activeRestaurantId: rid,
      },
    };
    const sim = GameSim.newGame({ seed: 9 });
    sim.load(legacy);
    const r = activeRestaurant(sim);
    expect(r).toEqual({ id: rid, name: 'Old Place', inventory: startingInventory(), tables: {}, stations: {} });
    expect(sim.empire.cash).toBe(123);
    expect(sim.board.tasks).toEqual({});
    expect(sim.staff).toEqual({});
    expect(sim.service).toEqual(createServiceState());
    // The defaulted shape round-trips as current state.
    const again = GameSim.newGame({ seed: 1 });
    again.load(sim.serialize());
    expect(again.serialize()).toEqual(sim.serialize());
  });

  it('rejects a restaurant with a malformed inventory, keeping the current sim', () => {
    const base = GameSim.newGame({ seed: 6 }).serialize();
    const rid = base.empire.activeRestaurantId;
    const bad = structuredClone(base);
    (bad.empire.restaurants[rid]!.inventory as unknown as Record<string, unknown>).cleanPlates = -1;
    expectRejected(bad, /inventory\.cleanPlates/);
  });
});
