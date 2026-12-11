import { describe, expect, it } from 'vitest';
import { BALANCE, secondsToTicks } from '../../src/config/balance';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { holderOf, leaseKey } from '../../src/sim/leases';
import { cancelForPartyLeave, spawnParty } from '../../src/sim/parties';
import { createRng } from '../../src/sim/rng';
import { activeRestaurant, assertServiceInvariants, countPlates } from '../../src/sim/service';
import { liveOrOpenTasks, serviceSim, stepUntil } from './serviceFixture';

describe('cancelForPartyLeave', () => {
  it('leave during preparing releases stove + pass and never leaves negative reserved ingredients', () => {
    const { sim, stations, tables } = serviceSim();
    const inv = activeRestaurant(sim).inventory;
    const partyId = spawnParty(sim, { size: 1 });
    const cookerKey = leaseKey.stationSlot(stations.cooker, 0);

    stepUntil(sim, () => {
      const holder = holderOf(sim.board, cookerKey);
      return holder !== undefined && sim.board.tasks[holder]?.state === 'in_progress';
    });
    const cookTask = sim.board.tasks[holderOf(sim.board, cookerKey)!]!;
    expect(cookTask.kind).toBe('cook_order');
    const passKey = cookTask.leaseKeys.find((k) => k.startsWith('pass:'));
    expect(passKey).toBeDefined();
    const order = sim.service.orders[sim.service.parties[partyId]!.orderIds[0]!]!;
    expect(order.status).toBe('preparing');
    expect(inv.reservedIngredients).toBe(1);
    expect(inv.ingredients).toBe(BALANCE.startingIngredientPortions - 1);

    cancelForPartyLeave(sim, partyId);

    expect(holderOf(sim.board, cookerKey)).toBeUndefined();
    expect(holderOf(sim.board, passKey!)).toBeUndefined();
    expect(cookTask.state).toBe('cancelled');
    expect(order.status).toBe('cancelled');
    expect(sim.service.parties[partyId]!.status).toBe('left');
    expect(sim.empire.sharedReputation).toBe(BALANCE.startingReputation - 2);
    expect(sim.empire.cash).toBe(BALANCE.startingCash);
    expect(inv.reservedIngredients).toBe(0);
    expect(inv.ingredients).toBe(BALANCE.startingIngredientPortions - 1); // started food is wasted, not refunded
    expect(sim.service.passContents).toEqual({});
    expect(sim.service.work[cookTask.id]).toBeUndefined();
    expect(activeRestaurant(sim).tables[tables[0]!]).toMatchObject({ partyId: null });
    expect(Object.keys(sim.board.leases).filter((k) => k.startsWith('seat:'))).toEqual([]);
    assertLeaseInvariants(sim);
    assertServiceInvariants(sim);

    // Idempotent: a second call changes nothing.
    cancelForPartyLeave(sim, partyId);
    expect(sim.empire.sharedReputation).toBe(BALANCE.startingReputation - 2);

    // Cleanup: the discarded plate is washed back into stock and nothing is left running.
    stepUntil(
      sim,
      () => liveOrOpenTasks(sim).length === 0 && inv.cleanPlates === BALANCE.startingPlates,
      2000,
      () => {
        expect(inv.reservedIngredients).toBeGreaterThanOrEqual(0);
        expect(countPlates(sim)).toBe(BALANCE.startingPlates);
      },
    );
    expect(sim.board.leases).toEqual({});
    expect(inv.dirtyPlates).toBe(0);
  });

  it('a seated party nobody serves (no waiter) leaves after patience with nothing reserved', () => {
    const { sim } = serviceSim({ waiters: 0 });
    const inv = activeRestaurant(sim).inventory;
    const partyId = spawnParty(sim, { size: 1 });
    expect(sim.service.parties[partyId]!.status).toBe('queued');
    sim.step(1);
    expect(sim.service.parties[partyId]!.status).toBe('seating');
    // Seats are claimed, but no waiter ever finishes seating them.
    sim.step(secondsToTicks(BALANCE.patienceSeconds));
    expect(sim.service.parties[partyId]!.status).toBe('left');
    expect(sim.empire.sharedReputation).toBe(BALANCE.startingReputation - 2);
    expect(inv.reservedIngredients).toBe(0);
    expect(liveOrOpenTasks(sim)).toEqual([]);
    expect(sim.board.leases).toEqual({});
    assertLeaseInvariants(sim);
  });

  it('discards ready food on the pass when the party leaves', () => {
    const { sim } = serviceSim();
    const inv = activeRestaurant(sim).inventory;
    const partyId = spawnParty(sim, { size: 1 });
    stepUntil(sim, () => Object.keys(sim.service.passContents).length > 0);
    const order = sim.service.orders[sim.service.parties[partyId]!.orderIds[0]!]!;
    expect(order.status).toBe('ready');
    expect(inv.reservedIngredients).toBe(0); // consumed when plated

    cancelForPartyLeave(sim, partyId);
    expect(order.status).toBe('cancelled');
    expect(sim.service.passContents).toEqual({});
    expect(Object.keys(sim.board.leases).filter((k) => k.startsWith('order:'))).toEqual([]);
    expect(liveOrOpenTasks(sim).some((t) => t.includes('deliver_order'))).toBe(false);
    assertLeaseInvariants(sim);
    assertServiceInvariants(sim);

    stepUntil(sim, () => liveOrOpenTasks(sim).length === 0 && inv.cleanPlates === BALANCE.startingPlates, 2000);
    expect(inv.ingredients).toBe(BALANCE.startingIngredientPortions - 1);
  });

  it('patience expiry runs the cascade automatically when no chef can cook', () => {
    const { sim, tables } = serviceSim({ chefs: 0 });
    const partyId = spawnParty(sim, { size: 2 });
    stepUntil(sim, () => sim.service.parties[partyId]!.status === 'waiting_food');
    const left = stepUntil(sim, () => sim.service.parties[partyId]!.status === 'left', secondsToTicks(BALANCE.patienceSeconds) + 5);
    expect(left).toBeGreaterThan(0);
    const party = sim.service.parties[partyId]!;
    expect(sim.tick - party.arrivedTick).toBe(secondsToTicks(BALANCE.patienceSeconds));
    expect(sim.empire.sharedReputation).toBe(BALANCE.startingReputation - 2);
    for (const id of party.orderIds) expect(sim.service.orders[id]!.status).toBe('cancelled');
    expect(liveOrOpenTasks(sim)).toEqual([]);
    expect(sim.board.leases).toEqual({});
    expect(activeRestaurant(sim).tables[tables[0]!]).toMatchObject({ partyId: null, dirty: false, plates: 0 });
    expect(activeRestaurant(sim).inventory.ingredients).toBe(BALANCE.startingIngredientPortions);
  });

  it('a queued party with no table leaves after patience and never holds a seat', () => {
    const { sim } = serviceSim({ tables: [2] });
    const big = spawnParty(sim, { size: 4 });
    sim.step(secondsToTicks(BALANCE.patienceSeconds) - 1);
    expect(sim.service.parties[big]!.status).toBe('queued');
    expect(sim.board.leases).toEqual({});
    sim.step(1);
    expect(sim.service.parties[big]!.status).toBe('left');
    expect(sim.service.queue).toEqual([]);
    expect(sim.empire.sharedReputation).toBe(BALANCE.startingReputation - 2);
  });

  it('out of ingredients: orders wait with a reason, stock never goes negative', () => {
    const { sim } = serviceSim();
    const inv = activeRestaurant(sim).inventory;
    inv.ingredients = 1;
    const partyId = spawnParty(sim, { size: 2 });
    let sawNoStock = false;
    stepUntil(
      sim,
      () => sim.service.parties[partyId]!.status === 'left',
      secondsToTicks(BALANCE.patienceSeconds) + 5,
      () => {
        expect(inv.ingredients).toBeGreaterThanOrEqual(0);
        expect(inv.reservedIngredients).toBeGreaterThanOrEqual(0);
        expect(inv.cleanPlates).toBeGreaterThanOrEqual(0);
        for (const id of sim.service.parties[partyId]!.orderIds) {
          if (sim.service.orders[id]!.blocked === 'no_stock') sawNoStock = true;
        }
      },
    );
    expect(sawNoStock).toBe(true);
    expect(inv.ingredients).toBe(0);
    expect(sim.empire.sharedReputation).toBe(BALANCE.startingReputation - 2);
    stepUntil(sim, () => liveOrOpenTasks(sim).length === 0 && inv.cleanPlates === BALANCE.startingPlates, 2000);
    assertLeaseInvariants(sim);
  });

  it('random arrivals and random leaves never leak leases, stock or plates', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { sim } = serviceSim({ seed, chefs: 2, waiters: 2, tables: [2, 2, 4, 4] });
      const inv = activeRestaurant(sim).inventory;
      const chaos = createRng(seed * 7919);
      for (let t = 0; t < 4000; t++) {
        if (t < 2500 && chaos.int(0, 99) < 3) spawnParty(sim);
        if (chaos.int(0, 99) < 2) {
          const live = Object.values(sim.service.parties).filter((p) => p.status !== 'paid' && p.status !== 'left');
          const victim = live[chaos.int(0, Math.max(0, live.length - 1))];
          if (victim) cancelForPartyLeave(sim, victim.id);
        }
        sim.step();
        assertLeaseInvariants(sim);
        assertServiceInvariants(sim);
        expect(countPlates(sim)).toBe(BALANCE.startingPlates);
      }
      stepUntil(sim, () => liveOrOpenTasks(sim).length === 0, 6000);
      expect(sim.board.leases).toEqual({});
      expect(inv.reservedIngredients).toBe(0);
      expect(inv.dirtyPlates).toBe(0);
      expect(inv.cleanPlates).toBe(BALANCE.startingPlates);
      expect(sim.service.passContents).toEqual({});
      expect(sim.service.queue).toEqual([]);
      const parties = Object.values(sim.service.parties);
      expect(parties.every((p) => p.status === 'paid' || p.status === 'left')).toBe(true);
      const used = BALANCE.startingIngredientPortions - inv.ingredients;
      const served = Object.values(sim.service.orders).filter((o) => o.status === 'served').length;
      expect(used).toBeGreaterThanOrEqual(served);
    }
    // 5 seeds × ~4k ticks with full invariant checks every tick; finished tasks
    // stay on the board until summary, so this runs near 5s under suite load.
  }, 30_000);
});
