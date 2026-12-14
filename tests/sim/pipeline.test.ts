import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { holderOf, leaseKey } from '../../src/sim/leases';
import { partyPayment, spawnParty } from '../../src/sim/parties';
import { activeRestaurant, assertServiceInvariants, countPlates, type OrderStatus, type PartyStatus } from '../../src/sim/service';
import { liveOrOpenTasks, serviceSim, stepUntil } from './serviceFixture';

describe('golden path: party of 2', () => {
  it('seat → order → cook → serve → eat → pay → clean: cash +24 + tip, rep +2 + delight, stock restored', () => {
    const { sim, stations, tables } = serviceSim();
    const restaurant = activeRestaurant(sim);
    const partyId = spawnParty(sim, { size: 2 });

    const orderStatuses = new Set<OrderStatus>();
    const partyStatuses = new Set<PartyStatus>();
    let sawCookHoldingStoveAndPass = false;
    const cookerKey = leaseKey.stationSlot(stations.cooker, 0);

    const party = () => sim.service.parties[partyId]!;
    stepUntil(
      sim,
      () =>
        party().status === 'paid' &&
        liveOrOpenTasks(sim).length === 0 &&
        restaurant.inventory.cleanPlates === BALANCE.startingPlates,
      6000,
      () => {
        partyStatuses.add(party().status);
        for (const o of Object.values(sim.service.orders)) orderStatuses.add(o.status);
        const holder = holderOf(sim.board, cookerKey);
        const task = holder !== undefined ? sim.board.tasks[holder] : undefined;
        if (task?.kind === 'cook_order' && task.state === 'in_progress') {
          if (task.leaseKeys.some((k) => k.startsWith(`pass:${stations.pass}#`))) sawCookHoldingStoveAndPass = true;
        }
        assertLeaseInvariants(sim);
        assertServiceInvariants(sim);
        expect(countPlates(sim)).toBe(BALANCE.startingPlates);
      },
    );

    // A fast single party is (nearly) fully satisfied: ~25% tip and the delight bonus.
    expect(party().satisfaction!).toBeGreaterThanOrEqual(BALANCE.satisfactionDelightThreshold);
    expect(sim.empire.cash).toBe(BALANCE.startingCash + 24 + 6);
    expect(sim.empire.sharedReputation).toBe(BALANCE.startingReputation + 2 + BALANCE.repBonusDelighted);

    expect([...orderStatuses]).toEqual(expect.arrayContaining(['ordered', 'preparing', 'ready', 'served']));
    expect(orderStatuses.has('cancelled')).toBe(false);
    expect([...partyStatuses]).toEqual(expect.arrayContaining(['seating', 'ordering', 'waiting_food', 'eating', 'paid']));
    expect(sawCookHoldingStoveAndPass).toBe(true);

    const orders = party().orderIds.map((id) => sim.service.orders[id]!);
    expect(orders).toHaveLength(2);
    for (const o of orders) {
      expect(o.status).toBe('served');
      expect(o.partyId).toBe(partyId);
      expect(o.tableId).toBe(tables[0]);
    }

    expect(restaurant.inventory).toEqual({
      ingredients: BALANCE.startingIngredientPortions - 2,
      reservedIngredients: 0,
      cleanPlates: BALANCE.startingPlates,
      dirtyPlates: 0,
    });
    expect(restaurant.tables[tables[0]!]).toMatchObject({ partyId: null, dirty: false, plates: 0 });
    expect(sim.board.leases).toEqual({});
    expect(sim.service.passContents).toEqual({});
    expect(sim.service.work).toEqual({});

    const kinds = Object.values(sim.board.tasks).map((t) => `${t.kind}:${t.state}`).sort();
    expect(kinds).toEqual(
      [
        'clear_table:done',
        'cook_order:done',
        'cook_order:done',
        'deliver_order:done',
        'deliver_order:done',
        'occupy_table:done',
        'prep_order:done',
        'prep_order:done',
        'seat_party:done',
        'take_order:done',
        'wash_dishes:done',
      ].sort(),
    );

    const s = party().satisfaction;
    expect(s).not.toBeNull();
    expect(s!).toBeGreaterThan(0);
    expect(s!).toBeLessThanOrEqual(1);
  });

  it('delivers each order to the table of the party that placed it', () => {
    const { sim, tables } = serviceSim({ tables: [2, 2] });
    const a = spawnParty(sim, { size: 1 });
    const b = spawnParty(sim, { size: 1 });

    // Right after the first delivery, each plate sits on the table of the party that ordered it.
    const served = () => Object.values(sim.service.orders).filter((o) => o.status === 'served');
    stepUntil(sim, () => served().length > 0);
    const restaurant = activeRestaurant(sim);
    for (const o of served()) {
      expect(sim.service.parties[o.partyId]!.tableId).toBe(o.tableId);
      expect(restaurant.tables[o.tableId]!.partyId).toBe(o.partyId);
    }
    for (const t of Object.values(restaurant.tables)) {
      const onTable = served().filter((o) => o.tableId === t.id).length;
      expect(t.plates).toBe(onTable);
      if (onTable > 0) expect(t.partyId).toBe(served().find((o) => o.tableId === t.id)!.partyId);
    }

    stepUntil(sim, () => sim.service.parties[a]!.status === 'paid' && sim.service.parties[b]!.status === 'paid');

    const pa = sim.service.parties[a]!;
    const pb = sim.service.parties[b]!;
    expect(new Set([pa.tableId, pb.tableId])).toEqual(new Set(tables));
    for (const p of [pa, pb]) {
      for (const id of p.orderIds) {
        const o = sim.service.orders[id]!;
        expect(o.partyId).toBe(p.id);
        expect(o.tableId).toBe(p.tableId);
        expect(o.status).toBe('served');
      }
    }
    const pay = [pa, pb].map((p) => partyPayment(p, sim.service.orders));
    expect(pay.map((p) => p.revenue)).toEqual([12, 12]);
    expect(sim.empire.cash).toBe(BALANCE.startingCash + 24 + pay[0]!.tip + pay[1]!.tip);
    expect(sim.empire.sharedReputation).toBe(BALANCE.startingReputation + pay[0]!.rep + pay[1]!.rep);
  });

  it('runs the same way after save/load mid-service', () => {
    const { sim } = serviceSim({ seed: 7, tables: [4, 2] });
    spawnParty(sim);
    spawnParty(sim);
    sim.step(300);
    const saved = sim.serialize();
    const { sim: other } = serviceSim({ seed: 999 });
    other.load(saved);
    sim.step(1500);
    other.step(1500);
    expect(other.serialize()).toEqual(sim.serialize());
  });
});
