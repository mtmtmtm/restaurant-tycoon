import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { GameSim } from '../../src/sim/GameSim';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { holderOf, leaseKey } from '../../src/sim/leases';
import { cancelForPartyLeave, spawnParty } from '../../src/sim/parties';
import { createRng } from '../../src/sim/rng';
import { createTask, tryClaimTask } from '../../src/sim/tasks';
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
    const other = GameSim.newGame({ seed: 5, layout: 'empty' });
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
          const copy = GameSim.newGame({ seed: 1, layout: 'empty' });
          copy.load(sim.serialize());
          expect(copy.serialize()).toEqual(sim.serialize());
        }
        sim.step();
      }
    }
  });
});

describe('GameSim.load: service task kind is not proof of service ownership', () => {
  /** An idle game whose board holds bare (role-less) tasks named like service work. */
  function bareServiceNamedTasks(): SimStateJSON {
    const sim = GameSim.newGame({ seed: 4, layout: 'empty' });
    createTask(sim, { kind: 'cook_order', createdTick: 0 });
    createTask(sim, { kind: 'wash_dishes', createdTick: 0, priority: 2 });
    return sim.serialize();
  }

  it('loads a legacy save (no service) with a pending bare cook_order task', () => {
    const saved: LoadableSimState = bareServiceNamedTasks();
    delete saved.service;
    const sim = busyTarget();
    sim.load(saved);
    expect(sim.service).toEqual(createServiceState());
    expect(Object.values(sim.board.tasks).map((t) => [t.kind, t.state])).toEqual([
      ['cook_order', 'open'],
      ['wash_dishes', 'open'],
    ]);
    sim.step(50);
    assertLeaseInvariants(sim);
    assertServiceInvariants(sim);
    // The bare tasks are left alone, and service still works around them.
    expect(Object.values(sim.board.tasks).every((t) => t.state === 'open')).toBe(true);
  });

  it('loads such a task in a legacy {id, name} restaurant save and in a current save', () => {
    const base = bareServiceNamedTasks();
    const rid = base.empire.activeRestaurantId;
    const legacy: LoadableSimState = {
      ...base,
      empire: { ...base.empire, restaurants: { [rid]: { id: rid, name: 'Old Place' } } },
    };
    delete legacy.service;
    delete legacy.staff;
    GameSim.newGame({ seed: 1, layout: 'empty' }).load(legacy);
    const current = GameSim.newGame({ seed: 1, layout: 'empty' });
    current.load(base);
    expect(current.serialize()).toEqual(base);
  });

  it('loads a claimed bare cook_order task that holds only a station slot', () => {
    const { sim, stations } = serviceSim();
    const id = createTask(sim, { kind: 'cook_order', createdTick: 0 });
    expect(tryClaimTask(sim, id, Object.keys(sim.staff)[0]!, [leaseKey.stationSlot(stations.cooker, 0)])).toBe(true);
    const saved: LoadableSimState = sim.serialize();
    delete saved.service;
    GameSim.newGame({ seed: 1, layout: 'empty' }).load(saved);
  });

  it('still rejects a service-named task without a record when service owns it', () => {
    // Requires a pass slot: only service work leases pass, seat, order or plate keys.
    const { sim, stations } = serviceSim();
    createTask(sim, { kind: 'cook_order', createdTick: 0, role: 'chef', requiredLeaseKeys: [leaseKey.passSlot(stations.pass, 0)] });
    expectRejected(sim.serialize(), /no service work record/);

    // Stripped after the party paid, while the table clear / dish wash is pending.
    const { sim: drained } = serviceSim();
    spawnParty(drained, { size: 1 });
    stepUntil(
      drained,
      () =>
        drained.service.parties.party_1?.status === 'paid' &&
        liveOrOpenTasks(drained).some((t) => /:(clear_table|wash_dishes):/.test(t)),
    );
    const stripped: LoadableSimState = drained.serialize();
    delete stripped.service;
    expectRejected(stripped, /no service work record/);
  });
});

describe('GameSim.load: orders must stay listed by their party', () => {
  it('rejects a mid-cook save whose party orderIds was cleared, keeping the current sim', () => {
    const s = midCookSave();
    const party = Object.values(s.service.parties)[0]!;
    expect(party.orderIds.length).toBe(1);
    party.orderIds = [];
    expectRejected(s, /not listed by its party/);
  });

  it('rejects a party that lists the same order twice', () => {
    const s = midCookSave();
    const party = Object.values(s.service.parties)[0]!;
    party.orderIds = [party.orderIds[0]!, party.orderIds[0]!];
    expectRejected(s, /party party_1 is invalid/);
  });
});

describe('GameSim.load: legacy restaurant records', () => {
  it('accepts restaurants with only id and name (no cast) and fills in defaults', () => {
    const base = GameSim.newGame({ seed: 6, layout: 'empty' }).serialize();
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
    const sim = GameSim.newGame({ seed: 9, layout: 'empty' });
    sim.load(legacy);
    const r = activeRestaurant(sim);
    expect(r).toEqual({ id: rid, name: 'Old Place', inventory: startingInventory(), tables: {}, stations: {}, objects: {} });
    expect(sim.empire.cash).toBe(123);
    expect(sim.board.tasks).toEqual({});
    expect(sim.staff).toEqual({});
    expect(sim.service).toEqual(createServiceState());
    // The defaulted shape round-trips as current state.
    const again = GameSim.newGame({ seed: 1, layout: 'empty' });
    again.load(sim.serialize());
    expect(again.serialize()).toEqual(sim.serialize());
  });

  it('rejects a restaurant with a malformed inventory, keeping the current sim', () => {
    const base = GameSim.newGame({ seed: 6, layout: 'empty' }).serialize();
    const rid = base.empire.activeRestaurantId;
    const bad = structuredClone(base);
    (bad.empire.restaurants[rid]!.inventory as unknown as Record<string, unknown>).cleanPlates = -1;
    expectRejected(bad, /inventory\.cleanPlates/);
  });
});
