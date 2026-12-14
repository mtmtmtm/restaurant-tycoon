/**
 * Polish P2 (mechanism traps): day-1 staffing, chair trap, furniture refund,
 * satisfaction pay, early first arrival, open-day warnings, cleaner clearing.
 */
import { describe, expect, it } from 'vitest';
import { BALANCE, secondsToTicks } from '../../src/config/balance';
import { CATALOG } from '../../src/config/catalog';
import { furnitureRefund } from '../../src/sim/economy';
import { GameSim } from '../../src/sim/GameSim';
import { partyPayment } from '../../src/sim/parties';
import { createRng } from '../../src/sim/rng';
import { planArrivals } from '../../src/sim/schedule';
import { activeRestaurant, type Order } from '../../src/sim/service';
import { openDayWarnings, staffCapacity } from '../../src/ui/floorModel';

function served(n: number): Record<string, Order> {
  const orders: Record<string, Order> = {};
  for (let i = 0; i < n; i++) {
    orders[`o${i}`] = {
      id: `o${i}`, partyId: 'p', tableId: 't', dish: 'house_special', status: 'served',
      createdTick: 0, reservedIngredients: 0, hasPlate: false, prepped: true, passSlot: null,
      taskId: null, blocked: null, servedTick: 1,
    };
  }
  return orders;
}

describe('day-1 staffing', () => {
  it('level 1 lets the starter trio hire a fourth, then reports the cap', () => {
    const sim = GameSim.newGame({ seed: 1 });
    expect(staffCapacity(sim.getSnapshot())).toEqual({ count: 3, max: 4, level: 1, atCap: false });
    expect(sim.dispatch({ type: 'hire_staff', role: 'chef' }).ok).toBe(true);
    expect(staffCapacity(sim.getSnapshot())).toMatchObject({ count: 4, max: 4, atCap: true });
    expect(sim.dispatch({ type: 'hire_staff', role: 'waiter' })).toMatchObject({ ok: false, reason: 'level 1 staff limit is 4' });
  });

  it('a second chef on day 1 serves the forecast happier than the trio alone', () => {
    const run = (hire: boolean) => {
      const sim = GameSim.newGame({ seed: 1 });
      if (hire) expect(sim.dispatch({ type: 'hire_staff', role: 'chef' }).ok).toBe(true);
      expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
      while (sim.phase !== 'summary') sim.step(20);
      return sim.getSnapshot().lastSummary!;
    };
    const trio = run(false);
    const four = run(true);
    expect(trio.servedGuests).toBe(trio.arrivedGuests);
    expect(four.servedGuests).toBe(four.arrivedGuests);
    expect(four.avgSatisfaction!).toBeGreaterThan(trio.avgSatisfaction!);
    expect(four.tips).toBeGreaterThan(trio.tips);
  });
});

describe('chair trap', () => {
  it('chairs cannot be placed until they grant seats', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const cash = sim.empire.cash;
    expect(CATALOG.chair.enabled).toBe(false);
    expect(sim.dispatch({ type: 'place_object', kind: 'chair', origin: { x: 2, y: 6 } })).toEqual({
      ok: false, reason: 'object kind is not placeable',
    });
    expect(sim.empire.cash).toBe(cash);
  });
});

describe('furniture refund on remove', () => {
  it('refunds a same-prep purchase in full and takes it off the ledger', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const cash = sim.empire.cash;
    const placed = sim.dispatch({ type: 'place_object', kind: 'decor', origin: { x: 11, y: 6 } });
    expect(placed.ok).toBe(true);
    expect(sim.ledger.costs.furniture).toBe(CATALOG.decor.cost);
    const objectId = (placed as { objectId: string }).objectId;
    expect(sim.dispatch({ type: 'remove_object', objectId })).toEqual({ ok: true, refund: CATALOG.decor.cost });
    expect(sim.empire.cash).toBe(cash);
    expect(sim.ledger.costs.furniture).toBe(0);
  });

  it('refunds half of a starter piece (resale) without touching the ledger', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const cash = sim.empire.cash;
    const plant = Object.values(activeRestaurant(sim).objects).find((o) => o.kind === 'decor')!;
    const resale = Math.floor(CATALOG.decor.cost * BALANCE.removeResaleFraction);
    expect(sim.dispatch({ type: 'remove_object', objectId: plant.id })).toEqual({ ok: true, refund: resale });
    expect(sim.empire.cash).toBe(cash + resale);
    expect(sim.ledger.costs.furniture).toBe(0);
  });

  it('buying a cooker then removing the starter cooker refunds only half the starter', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const cash = sim.empire.cash;
    const cost = CATALOG.cooker.cost;
    const starter = Object.values(activeRestaurant(sim).objects).find((o) => o.kind === 'cooker')!;
    const placed = sim.dispatch({ type: 'place_object', kind: 'cooker', origin: { x: 11, y: 6 } });
    expect(placed.ok).toBe(true);
    const boughtId = (placed as { objectId: string }).objectId;
    expect(sim.empire.cash).toBe(cash - cost);
    expect(sim.ledger.costs.furniture).toBe(cost);

    const resale = Math.floor(cost * BALANCE.removeResaleFraction);
    expect(sim.dispatch({ type: 'remove_object', objectId: starter.id })).toEqual({ ok: true, refund: resale });
    expect(sim.empire.cash).toBe(cash - cost + resale);
    expect(sim.empire.cash).not.toBe(cash);
    expect(sim.ledger.costs.furniture).toBe(cost); // the purchase stays on the ledger
    expect(activeRestaurant(sim).objects[boughtId]?.kind).toBe('cooker'); // new cooker kept

    // Undoing the purchase itself is still a full refund.
    expect(sim.dispatch({ type: 'remove_object', objectId: boughtId })).toEqual({ ok: true, refund: cost });
    expect(sim.ledger.costs.furniture).toBe(0);
    expect(sim.empire.cash).toBe(cash + resale);
  });

  it('a piece bought on an earlier day resells at half', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const placed = sim.dispatch({ type: 'place_object', kind: 'decor', origin: { x: 11, y: 6 } });
    const objectId = (placed as { objectId: string }).objectId;
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    while (sim.phase !== 'summary') sim.step(20);
    expect(sim.dispatch({ type: 'next_day' }).ok).toBe(true);
    expect(sim.ledger.boughtThisPrep).toEqual([]);
    const cash = sim.empire.cash;
    const resale = Math.floor(CATALOG.decor.cost * BALANCE.removeResaleFraction);
    expect(sim.dispatch({ type: 'remove_object', objectId })).toEqual({ ok: true, refund: resale });
    expect(sim.empire.cash).toBe(cash + resale);
    expect(sim.ledger.costs.furniture).toBe(0);
  });

  it('same-prep purchases survive save/load; old ledgers load with none', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const placed = sim.dispatch({ type: 'place_object', kind: 'decor', origin: { x: 11, y: 6 } });
    const objectId = (placed as { objectId: string }).objectId;
    const saved = sim.serialize();
    const reloaded = GameSim.newGame({ seed: 2 });
    reloaded.load(saved);
    expect(reloaded.dispatch({ type: 'remove_object', objectId })).toEqual({ ok: true, refund: CATALOG.decor.cost });

    const { boughtThisPrep: _dropped, ...oldLedger } = saved.ledger;
    const legacy = GameSim.newGame({ seed: 2 });
    legacy.load({ ...saved, ledger: oldLedger });
    expect(legacy.ledger.boughtThisPrep).toEqual([]);
    const resale = Math.floor(CATALOG.decor.cost * BALANCE.removeResaleFraction);
    expect(legacy.dispatch({ type: 'remove_object', objectId })).toEqual({ ok: true, refund: resale });
  });

  it('refunds per piece: full if bought this prep, else resale', () => {
    expect(furnitureRefund(100, false)).toEqual({ total: 50, undone: 0 });
    expect(furnitureRefund(100, true)).toEqual({ total: 100, undone: 100 });
    expect(furnitureRefund(25, false)).toEqual({ total: 12, undone: 0 });
    expect(furnitureRefund(25, true)).toEqual({ total: 25, undone: 25 });
  });

  it('a refused remove refunds nothing', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const cash = sim.empire.cash;
    expect(sim.dispatch({ type: 'remove_object', objectId: 'nope' }).ok).toBe(false);
    expect(sim.empire.cash).toBe(cash);
  });
});

describe('satisfaction pays', () => {
  const orders = served(2);
  const pay = (satisfaction: number | null) => partyPayment({ orderIds: ['o0', 'o1'], satisfaction }, orders);

  it('tips scale with satisfaction', () => {
    expect(pay(1)).toEqual({ served: 2, revenue: 24, tip: 6, rep: 2 + BALANCE.repBonusDelighted });
    expect(pay(0.5)).toEqual({ served: 2, revenue: 24, tip: 3, rep: 2 });
    expect(pay(0)).toEqual({ served: 2, revenue: 24, tip: 0, rep: 0 });
  });

  it('below the rep floor a party pays but earns no reputation; old saves keep base rep', () => {
    expect(pay(BALANCE.satisfactionRepFloor - 0.01).rep).toBe(0);
    expect(pay(BALANCE.satisfactionRepFloor).rep).toBe(2);
    expect(pay(null)).toEqual({ served: 2, revenue: 24, tip: 0, rep: 2 });
  });

  it('a party with nothing served pays and earns nothing', () => {
    expect(partyPayment({ orderIds: ['missing'], satisfaction: 1 }, orders)).toEqual({ served: 0, revenue: 0, tip: 0, rep: 0 });
  });

  it('loads a pre-tips summary with tips 0', () => {
    const sim = GameSim.newGame({ seed: 1 });
    sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(10) });
    sim.dispatch({ type: 'open_day' });
    while (sim.phase !== 'summary') sim.step(20);
    const state = sim.serialize();
    delete (state.lastSummary as { tips?: number }).tips;
    const other = GameSim.newGame({ seed: 2 });
    other.load(state);
    expect(other.getSnapshot().lastSummary!.tips).toBe(0);
  });
});

describe('arrivals', () => {
  it('the first party arrives within firstArrivalMaxSeconds of opening', () => {
    const limit = secondsToTicks(BALANCE.firstArrivalMaxSeconds);
    for (let seed = 1; seed <= 50; seed++) {
      const plan = planArrivals(createRng(seed), { openTick: 0, closeTick: secondsToTicks(300) }, 50);
      expect(plan[0]!.atTick).toBeLessThan(limit);
      for (let i = 1; i < plan.length; i++) expect(plan[i]!.atTick).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('open-day warnings', () => {
  it('a fresh starter opens without warnings', () => {
    expect(openDayWarnings(GameSim.newGame({ seed: 1 }).getSnapshot())).toEqual([]);
  });

  it('warns about stock under the forecast, a broken station and a missing role', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const site = activeRestaurant(sim);
    site.inventory.ingredients = 5;
    site.inventory.cleanPlates = 3;
    site.inventory.dirtyPlates = 4;
    const cooker = Object.values(site.stations).find((s) => s.kind === 'cooker')!;
    cooker.condition = 0;
    const cleaner = Object.values(sim.staff).find((m) => m.role === 'cleaner')!;
    expect(sim.dispatch({ type: 'fire_staff', staffId: cleaner.id }).ok).toBe(true);
    const guests = sim.getSnapshot().forecastGuests;
    expect(openDayWarnings(sim.getSnapshot())).toEqual([
      `Only 5 ingredients for about ${guests} guests: buy ${guests - 5} more.`,
      `Only 3 clean plates for about ${guests} guests (4 dirty wait for washing).`,
      'Cooker is broken: repair it or its orders will stall.',
      'No cleaner on staff.',
    ]);
    // Warnings never block the command itself.
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    expect(openDayWarnings(sim.getSnapshot())).toEqual([]);
  });
});

describe('cleaner clears tables', () => {
  it('clear_table is cleaner work, leaving the waiter on seating and service', () => {
    const sim = GameSim.newGame({ seed: 3 });
    sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(60) });
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    const roles = new Map(Object.values(sim.staff).map((m) => [m.id, m.role]));
    const clearers = new Set<string>();
    while (sim.phase !== 'summary') {
      sim.step(1);
      for (const task of Object.values(sim.board.tasks)) {
        if (task.kind !== 'clear_table') continue;
        expect(task.role).toBe('cleaner');
        if (task.claimedBy) clearers.add(roles.get(task.claimedBy)!);
      }
    }
    expect([...clearers]).toEqual(['cleaner']);
    const summary = sim.getSnapshot().lastSummary!;
    expect(summary.servedGuests).toBe(summary.arrivedGuests);
  });
});
