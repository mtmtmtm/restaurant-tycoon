import { describe, expect, it } from 'vitest';
import { BALANCE, secondsToTicks } from '../../src/config/balance';
import { CATALOG } from '../../src/config/catalog';
import { assignAvailableStaff } from '../../src/sim/agents';
import { DEBT_BAILOUT_FLOOR } from '../../src/sim/economy';
import { GameSim } from '../../src/sim/GameSim';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { leaseKey } from '../../src/sim/leases';
import { spawnParty } from '../../src/sim/parties';
import { activeRestaurant, assertServiceInvariants, registerStation } from '../../src/sim/service';
import { createTask, getTask, tryClaimTask } from '../../src/sim/tasks';
import { repairCostOf } from '../../src/sim/wear';
import { serviceSim, stepUntil } from './serviceFixture';

describe('equipment wear', () => {
  it('wears stations by catalog wearPerUse on each completed use', () => {
    const { sim, stations } = serviceSim();
    const r = activeRestaurant(sim);
    const partyId = spawnParty(sim, { size: 1 });
    stepUntil(sim, () => sim.service.parties[partyId]!.status === 'paid');
    const max = BALANCE.equipmentConditionMax;
    expect(r.stations[stations.fridge]!.condition).toBe(max - CATALOG.fridge.wearPerUse);
    expect(r.stations[stations.prep]!.condition).toBe(max - CATALOG.prep.wearPerUse);
    expect(r.stations[stations.cooker]!.condition).toBe(max - CATALOG.cooker.wearPerUse);
    expect(r.stations[stations.pass]!.condition).toBe(max);
  });

  it('wear to broken prevents cook claim; the order waits as broken_equipment', () => {
    const { sim, stations } = serviceSim({ tables: [2] });
    const r = activeRestaurant(sim);
    const cooker = r.stations[stations.cooker]!;
    cooker.condition = CATALOG.cooker.wearPerUse; // exactly one more cook
    const partyId = spawnParty(sim, { size: 2 });
    const party = () => sim.service.parties[partyId]!;
    const orders = () => party().orderIds.map((id) => sim.service.orders[id]!);

    stepUntil(sim, () => orders().some((o) => o.status === 'ready' || o.status === 'served'), 4000, () => {
      assertServiceInvariants(sim);
      assertLeaseInvariants(sim);
    });
    expect(cooker.condition).toBe(0);
    // Run on: the second order is prepped but can never be cooked.
    for (let i = 0; i < 400 && party().status !== 'left'; i++) {
      sim.step();
      assertServiceInvariants(sim);
      const cookTasks = Object.values(sim.board.tasks).filter((t) => t.kind === 'cook_order');
      expect(cookTasks.filter((t) => t.state === 'claimed' || t.state === 'in_progress')).toEqual([]);
      expect(cookTasks.filter((t) => t.state === 'open')).toEqual([]);
    }
    const stuck = orders().find((o) => o.status === 'preparing');
    expect(stuck?.prepped).toBe(true);
    expect(stuck?.blocked).toBe('broken_equipment');
    expect(Object.values(sim.board.tasks).filter((t) => t.kind === 'cook_order' && t.state === 'done')).toHaveLength(1);

    // Direct claim of a broken cooker slot fails, from any path.
    const chef = Object.values(sim.staff).find((s) => s.role === 'chef')!;
    const slot = leaseKey.stationSlot(cooker.id, 0);
    const taskId = createTask(sim, { kind: 'probe', createdTick: sim.tick, role: 'chef', requiredLeaseKeys: [slot] });
    expect(tryClaimTask(sim, taskId, chef.id, [slot])).toBe(false);
    assignAvailableStaff(sim);
    expect(getTask(sim.board, taskId)!.state).toBe('open');
    expect(sim.dispatch({ type: 'reassign_staff', staffId: chef.id, taskId }).ok).toBe(false);
    expect(sim.board.leases[slot]).toBeUndefined();
  });

  it('cancels an open cook task queued on a cooker that breaks, so it replans as blocked', () => {
    const { sim, stations } = serviceSim();
    const cooker = activeRestaurant(sim).stations[stations.cooker]!;
    const slot = leaseKey.stationSlot(cooker.id, 0);
    const taskId = createTask(sim, { kind: 'probe', createdTick: sim.tick, role: 'chef', requiredLeaseKeys: [slot] });
    sim.service.work[taskId] = { taskId, kind: 'cook_order', durationTicks: 1, elapsedTicks: 0, started: false };
    cooker.condition = 0;
    sim.step();
    expect(getTask(sim.board, taskId)!.state).toBe('cancelled');
    expect(sim.service.work[taskId]).toBeUndefined();
  });
});

describe('repair_equipment', () => {
  it('restores full condition in prep for the scaled repair cost, by object or station id', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const r = activeRestaurant(sim);
    const obj = Object.values(r.objects).find((o) => o.kind === 'cooker')!;
    const station = r.stations[obj.serviceId!]!;
    station.condition = 0;
    expect(repairCostOf(station)).toBe(CATALOG.cooker.repairCost);
    expect(sim.dispatch({ type: 'repair_equipment', targetId: obj.id })).toEqual({ ok: true });
    expect(station.condition).toBe(BALANCE.equipmentConditionMax);
    expect(sim.empire.cash).toBe(BALANCE.startingCash - CATALOG.cooker.repairCost);
    expect(sim.ledger.costs.repairs).toBe(CATALOG.cooker.repairCost);

    station.condition = 50;
    const half = Math.ceil(CATALOG.cooker.repairCost / 2);
    expect(repairCostOf(station)).toBe(half);
    expect(sim.dispatch({ type: 'repair_equipment', targetId: station.id })).toEqual({ ok: true });
    expect(sim.ledger.costs.repairs).toBe(CATALOG.cooker.repairCost + half);

    expect(sim.dispatch({ type: 'repair_equipment', targetId: station.id })).toEqual({ ok: false, reason: 'already at full condition' });
    expect(sim.dispatch({ type: 'repair_equipment', targetId: 'nope' })).toEqual({ ok: false, reason: 'unknown equipment' });
  });

  it('is refused outside prep and when cash would cross the floor, changing nothing', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const r = activeRestaurant(sim);
    const station = Object.values(r.stations).find((s) => s.kind === 'cooker')!;
    station.condition = 0;
    sim.empire.cash = DEBT_BAILOUT_FLOOR;
    const before = sim.serialize();
    expect(sim.dispatch({ type: 'repair_equipment', targetId: station.id }).ok).toBe(false);
    expect(sim.serialize()).toEqual(before);

    sim.empire.cash = 1000;
    sim.dispatch({ type: 'open_day' });
    expect(sim.dispatch({ type: 'repair_equipment', targetId: station.id })).toEqual({
      ok: false,
      reason: expect.stringMatching(/prep/),
    });
    expect(station.condition).toBe(0);
  });

  it('loads legacy stations at full condition and rejects bad condition', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const save = sim.serialize();
    const rid = save.empire.activeRestaurantId;
    const legacy = structuredClone(save);
    for (const s of Object.values(legacy.empire.restaurants[rid]!.stations)) delete (s as { condition?: number }).condition;
    const resumed = GameSim.newGame({ seed: 2 });
    resumed.load(legacy);
    expect(resumed.serialize()).toEqual(save);

    const bad = structuredClone(save);
    Object.values(bad.empire.restaurants[rid]!.stations)[0]!.condition = 101;
    expect(() => resumed.load(bad)).toThrow(/station/);
  });
});

/** Ticks a cook task spends running (claimed at its station through done), at the given cooker condition. */
function cookWorkTicks(condition: number): number {
  const { sim, stations } = serviceSim();
  activeRestaurant(sim).stations[stations.cooker]!.condition = condition;
  const partyId = spawnParty(sim, { size: 1 });
  const cookTask = () => Object.values(sim.board.tasks).find((t) => t.kind === 'cook_order');
  stepUntil(sim, () => {
    const t = cookTask();
    return t !== undefined && sim.service.work[t.id]?.started === true;
  });
  const id = cookTask()!.id;
  // The first work tick ran in the step that started it.
  const ticks = 1 + stepUntil(sim, () => getTask(sim.board, id)!.state === 'done');
  stepUntil(sim, () => sim.service.parties[partyId]!.status === 'paid');
  return ticks;
}

describe('equipment condition slows work', () => {
  it('a worn but usable cooker takes longer, per equipmentMinSpeedFactor', () => {
    const max = BALANCE.equipmentConditionMax;
    const base = cookWorkTicks(max);
    for (const condition of [50, 25, 5]) {
      const speed = Math.max(BALANCE.equipmentMinSpeedFactor, condition / max);
      const expected = Math.max(1, Math.ceil(base / speed));
      const worn = cookWorkTicks(condition);
      expect(worn).toBeGreaterThan(base);
      expect(Math.abs(worn - expected)).toBeLessThanOrEqual(1);
    }
  });

  it('staff-only work (no station) keeps its base duration', () => {
    const { sim, stations } = serviceSim();
    const r = activeRestaurant(sim);
    for (const id of Object.values(stations)) r.stations[id]!.condition = 5;
    const partyId = spawnParty(sim, { size: 1 });
    const seat = () => Object.values(sim.board.tasks).find((t) => t.kind === 'seat_party');
    stepUntil(sim, () => seat() !== undefined && sim.service.work[seat()!.id]?.started === true);
    expect(sim.service.work[seat()!.id]!.durationTicks).toBe(secondsToTicks(BALANCE.serviceSeconds.seatParty));
    stepUntil(sim, () => sim.service.parties[partyId]!.status === 'paid');
  });
});

describe('breakdown after reassignment', () => {
  it('a started prep reopened by reassignment replans on a spare station when its station breaks', () => {
    const { sim, stations } = serviceSim({ chefs: 1, tables: [2] });
    const r = activeRestaurant(sim);
    const inv = r.inventory;
    const partyId = spawnParty(sim, { size: 2 });
    const party = () => sim.service.parties[partyId]!;
    const prepTasks = () => Object.values(sim.board.tasks).filter((t) => t.kind === 'prep_order');

    // Both prep tasks queue on the only prep station; the chef starts the first.
    stepUntil(sim, () => prepTasks().length === 2 && prepTasks().some((t) => sim.service.work[t.id]?.started));
    const [first, second] = prepTasks().sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(sim.service.work[first!.id]!.started).toBe(true);
    const stranded = sim.service.orders[sim.service.work[first!.id]!.orderId!]!;
    expect(stranded.status).toBe('preparing');
    const chef = Object.values(sim.staff).find((s) => s.role === 'chef')!;

    // Reassign: the first task reopens with its reservations kept.
    expect(sim.dispatch({ type: 'reassign_staff', staffId: chef.id, taskId: second!.id })).toEqual({ ok: true });
    expect(getTask(sim.board, first!.id)!.state).toBe('open');

    // The second task's finish breaks the prep station; a healthy spare exists.
    const prep = r.stations[stations.prep]!;
    prep.condition = CATALOG.prep.wearPerUse;
    const spare = registerStation(sim, 'prep');
    stepUntil(sim, () => getTask(sim.board, second!.id)!.state === 'done', 2000, () => {
      assertServiceInvariants(sim);
      assertLeaseInvariants(sim);
    });
    expect(prep.condition).toBe(0);
    expect(r.stations[spare]!.condition).toBe(BALANCE.equipmentConditionMax);

    // Same tick: the stranded order is replannable and has a new task on the spare.
    expect(getTask(sim.board, first!.id)!.state).toBe('cancelled');
    expect(stranded.taskId).not.toBeNull();
    expect(stranded.taskId).not.toBe(first!.id);
    expect(getTask(sim.board, stranded.taskId!)!.requiredLeaseKeys).toContain(leaseKey.stationSlot(spare, 0));
    expect(inv.reservedIngredients).toBe(
      Object.values(sim.service.orders).reduce((n, o) => n + o.reservedIngredients, 0),
    );

    stepUntil(sim, () => party().status === 'eating' || party().status === 'paid', 4000, () => {
      assertServiceInvariants(sim);
      assertLeaseInvariants(sim);
    });
    expect(party().orderIds.map((id) => sim.service.orders[id]!.status)).toEqual(['served', 'served']);
  });
});

describe('loaded live task on broken equipment (fix-2 minor 2)', () => {
  it('a cook task one tick from done does not finish on a cooker broken in the save; it replans on the spare', () => {
    const { sim, stations } = serviceSim({ tables: [1] });
    const r = activeRestaurant(sim);
    const spareId = registerStation(sim, 'cooker');
    const partyId = spawnParty(sim, { size: 1 });
    const cook = () => Object.values(sim.board.tasks).find((t) => t.kind === 'cook_order' && t.state !== 'cancelled');
    stepUntil(sim, () => {
      const t = cook();
      const w = t && sim.service.work[t.id];
      return w !== undefined && w.started && w.elapsedTicks === w.durationTicks - 1;
    });
    const task = cook()!;
    const usedId = [stations.cooker, spareId].find((id) => task.leaseKeys.includes(leaseKey.stationSlot(id, 0)))!;
    const otherId = usedId === stations.cooker ? spareId : stations.cooker;
    const orderId = sim.service.work[task.id]!.orderId!;
    expect(r.stations[otherId]!.condition).toBe(BALANCE.equipmentConditionMax);

    // The save says the leased cooker is broken.
    const save = sim.serialize();
    save.empire.restaurants[save.empire.activeRestaurantId]!.stations[usedId]!.condition = 0;
    const loaded = GameSim.newGame({ seed: 9 });
    loaded.load(save);
    loaded.step();
    assertServiceInvariants(loaded);
    assertLeaseInvariants(loaded);

    expect(getTask(loaded.board, task.id)!.state).toBe('cancelled');
    const order = loaded.service.orders[orderId]!;
    expect(order.status).not.toBe('ready');
    expect(order.taskId).not.toBeNull();
    expect(getTask(loaded.board, order.taskId!)!.requiredLeaseKeys).toContain(leaseKey.stationSlot(otherId, 0));

    stepUntil(loaded, () => loaded.service.parties[partyId]!.status === 'paid', 6000, () => {
      assertServiceInvariants(loaded);
      assertLeaseInvariants(loaded);
    });
    const lr = activeRestaurant(loaded);
    expect(lr.stations[usedId]!.condition).toBe(0);
    expect(lr.stations[otherId]!.condition).toBe(BALANCE.equipmentConditionMax - CATALOG.cooker.wearPerUse);
  });
});
