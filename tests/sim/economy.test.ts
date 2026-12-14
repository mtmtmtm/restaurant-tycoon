import { describe, expect, it } from 'vitest';
import { BALANCE, secondsToTicks } from '../../src/config/balance';
import { CATALOG } from '../../src/config/catalog';
import type { EmpireState } from '../../src/empire/types';
import {
  adjustReputation,
  canSpend,
  DEBT_BAILOUT_FLOOR,
  forecastGuests,
  levelForReputation,
  trySpend,
} from '../../src/sim/economy';
import { GameSim } from '../../src/sim/GameSim';
import { activeRestaurant } from '../../src/sim/service';
import type { LoadableSimState } from '../../src/sim/types';
import { liveOrOpenTasks, serviceSim, stepUntil } from './serviceFixture';

function empireWith(cash: number): EmpireState {
  return { cash, sharedReputation: 50, restaurantLevel: 1, restaurants: {}, activeRestaurantId: 'r' };
}

/** Starter game with a short day so a whole cycle runs quickly. */
function shortDay(seed = 1, closeSeconds = 60, openSeconds = 0): GameSim {
  const sim = GameSim.newGame({ seed });
  expect(sim.dispatch({ type: 'set_schedule', openTick: secondsToTicks(openSeconds), closeTick: secondsToTicks(closeSeconds) }))
    .toEqual({ ok: true });
  return sim;
}

function runToSummary(sim: GameSim): number {
  return stepUntil(sim, () => sim.phase === 'summary', 40_000);
}

describe('soft debt: trySpend', () => {
  it('fails closed at cash === DEBT_BAILOUT_FLOOR without clamping', () => {
    expect(DEBT_BAILOUT_FLOOR).toBe(-200);
    const e = empireWith(DEBT_BAILOUT_FLOOR);
    expect(trySpend(e, 1)).toBe(false);
    expect(e.cash).toBe(DEBT_BAILOUT_FLOOR);
    expect(trySpend(e, 0.01)).toBe(false);
    expect(e.cash).toBe(DEBT_BAILOUT_FLOOR);
  });

  it('allows a spend landing exactly on the floor, refuses one cent past it', () => {
    const e = empireWith(DEBT_BAILOUT_FLOOR + 10);
    expect(trySpend(e, 11)).toBe(false);
    expect(e.cash).toBe(DEBT_BAILOUT_FLOOR + 10);
    expect(trySpend(e, 10)).toBe(true);
    expect(e.cash).toBe(DEBT_BAILOUT_FLOOR);
  });

  it('may go into debt above the floor', () => {
    const e = empireWith(50);
    expect(trySpend(e, 200)).toBe(true);
    expect(e.cash).toBe(-150);
  });

  it('refuses bad amounts and bad cash', () => {
    for (const bad of [Number.NaN, -5, Number.POSITIVE_INFINITY]) {
      const e = empireWith(100);
      expect(trySpend(e, bad), String(bad)).toBe(false);
      expect(e.cash).toBe(100);
    }
    expect(canSpend(empireWith(Number.NaN), 1)).toBe(false);
  });

  it('buy_ingredients at the floor is refused and changes nothing', () => {
    const sim = GameSim.newGame({ seed: 1 });
    sim.empire.cash = DEBT_BAILOUT_FLOOR;
    const before = sim.serialize();
    const res = sim.dispatch({ type: 'buy_ingredients', portions: 1 });
    expect(res.ok).toBe(false);
    expect(sim.serialize()).toEqual(before);
  });

  it('buy_ingredients books cost and stock in prep only', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const inv = activeRestaurant(sim).inventory;
    const start = inv.ingredients;
    expect(sim.dispatch({ type: 'buy_ingredients', portions: 10 })).toEqual({ ok: true });
    expect(inv.ingredients).toBe(start + 10);
    expect(sim.empire.cash).toBe(BALANCE.startingCash - 10 * BALANCE.dishBuyPrice);
    expect(sim.ledger.costs.ingredients).toBe(10 * BALANCE.dishBuyPrice);
    expect(sim.dispatch({ type: 'buy_ingredients', portions: 0 }).ok).toBe(false);
    expect(sim.dispatch({ type: 'buy_ingredients', portions: 1.5 }).ok).toBe(false);
    expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });
    expect(sim.dispatch({ type: 'buy_ingredients', portions: 1 })).toEqual({ ok: false, reason: expect.stringMatching(/prep/) });
  });

  it('charges catalog cost on place_object, and places nothing it cannot pay for', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const placed = sim.dispatch({ type: 'place_object', kind: 'cooker', origin: { x: 2, y: 2 } });
    expect(placed.ok).toBe(true);
    expect(sim.empire.cash).toBe(BALANCE.startingCash - CATALOG.cooker.cost);
    expect(sim.ledger.costs.furniture).toBe(CATALOG.cooker.cost);

    sim.empire.cash = DEBT_BAILOUT_FLOOR + CATALOG.decor.cost - 1;
    const before = sim.serialize();
    const refused = sim.dispatch({ type: 'place_object', kind: 'decor', origin: { x: 1, y: 2 } });
    expect(refused).toEqual({ ok: false, reason: expect.stringMatching(/cash/) });
    expect(sim.serialize()).toEqual(before);

    // A placement the layout rejects is not charged.
    sim.empire.cash = 1000;
    const cash = sim.empire.cash;
    expect(sim.dispatch({ type: 'place_object', kind: 'decor', origin: { x: 2, y: 2 } }).ok).toBe(false);
    expect(sim.empire.cash).toBe(cash);
  });
});

describe('reputation, level and forecast', () => {
  it('clamps reputation to 0–100', () => {
    const e = empireWith(0);
    adjustReputation(e, 500);
    expect(e.sharedReputation).toBe(100);
    adjustReputation(e, -500);
    expect(e.sharedReputation).toBe(0);
  });

  it('derives level from the configured thresholds', () => {
    expect([0, 59, 60, 79, 80, 100, -5, 150].map(levelForReputation)).toEqual([1, 1, 2, 2, 3, 3, 1, 3]);
  });

  it('forecasts 12 guests at rep 50 over the default window, rising with rep and window', () => {
    expect(forecastGuests(50)).toBe(12);
    expect(forecastGuests(0)).toBeLessThan(12);
    expect(forecastGuests(100)).toBeGreaterThan(12);
    for (let r = 0; r < 100; r++) expect(forecastGuests(r + 1)).toBeGreaterThanOrEqual(forecastGuests(r));
    expect(forecastGuests(50, secondsToTicks(150))).toBe(6);
    expect(GameSim.newGame({ seed: 1 }).getSnapshot().forecastGuests).toBe(12);
  });
});

describe('player schedule and day phases', () => {
  it('defaults to the starter layout and a 300 s window', () => {
    const sim = GameSim.newGame({ seed: 1 });
    expect(Object.keys(activeRestaurant(sim).objects).length).toBeGreaterThan(0);
    expect(sim.getSnapshot().schedule).toEqual({ openTick: 0, closeTick: secondsToTicks(BALANCE.defaultOpenWindowSeconds) });
  });

  it('rejects bad schedules and schedule edits outside prep', () => {
    const sim = GameSim.newGame({ seed: 1 });
    for (const [openTick, closeTick] of [[-1, 10], [10, 10], [20, 10], [0, 1.5], [0, secondsToTicks(BALANCE.maxOpenWindowSeconds) + 1]]) {
      expect(sim.dispatch({ type: 'set_schedule', openTick: openTick!, closeTick: closeTick! }).ok, `${openTick}-${closeTick}`).toBe(false);
    }
    expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });
    expect(sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: 100 })).toEqual({
      ok: false,
      reason: expect.stringMatching(/prep/),
    });
  });

  it('spawns arrivals only inside the window and stops them after close', () => {
    const openSeconds = 10;
    const closeSeconds = 60;
    const sim = shortDay(3, closeSeconds, openSeconds);
    expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });
    const openedAt = sim.tick;
    const planned = sim.serialize().dayClock!.arrivals;
    expect(planned.reduce((n, a) => n + a.size, 0)).toBe(forecastGuests(50, secondsToTicks(closeSeconds - openSeconds)));

    stepUntil(sim, () => sim.phase === 'closing', secondsToTicks(closeSeconds) + 1);
    expect(sim.tick - openedAt).toBe(secondsToTicks(closeSeconds));
    const parties = () => Object.values(sim.service.parties);
    expect(parties().length).toBe(planned.length);
    for (const p of parties()) {
      expect(p.arrivedTick - openedAt).toBeGreaterThanOrEqual(secondsToTicks(openSeconds));
      expect(p.arrivedTick - openedAt).toBeLessThan(secondsToTicks(closeSeconds));
    }

    // Closing: guests drain, nobody new arrives.
    const countAtClose = parties().length;
    while (sim.phase === 'closing') {
      sim.step();
      if (sim.phase === 'closing') expect(parties().length).toBe(countAtClose);
    }
    expect(sim.phase).toBe('summary');
    expect(sim.getSnapshot().lastSummary!.arrivedParties).toBe(countAtClose);
  });

  it('close_day closes early: no planned arrival after it spawns', () => {
    const sim = shortDay(5, 120);
    sim.dispatch({ type: 'open_day' });
    sim.step(secondsToTicks(5));
    const before = Object.keys(sim.service.parties).length;
    expect(sim.dispatch({ type: 'close_day' })).toEqual({ ok: true });
    expect(sim.phase).toBe('closing');
    expect(sim.dispatch({ type: 'close_day' }).ok).toBe(false);
    stepUntil(sim, () => sim.phase === 'summary', 20_000, () => {
      if (sim.phase === 'closing') expect(Object.keys(sim.service.parties).length).toBe(before);
    });
  });

  it('runs service → closing → summary → prep and resets the day', () => {
    const sim = shortDay(2);
    const seen: string[] = [sim.phase];
    sim.dispatch({ type: 'open_day' });
    seen.push(sim.phase);
    stepUntil(sim, () => sim.phase === 'summary', 40_000, () => {
      if (seen[seen.length - 1] !== sim.phase) seen.push(sim.phase);
    });
    expect(seen).toEqual(['prep', 'service', 'closing', 'summary']);
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(false);
    // Summary clears the day's parties, orders and finished tasks.
    expect(sim.service.parties).toEqual({});
    expect(sim.service.orders).toEqual({});
    expect(Object.values(sim.board.tasks).filter((t) => t.state === 'done' || t.state === 'cancelled')).toEqual([]);
    expect(sim.board.leases).toEqual({});
    expect(sim.dispatch({ type: 'next_day' })).toEqual({ ok: true });
    expect(sim.phase).toBe('prep');
    expect(sim.getSnapshot().day).toBe(2);
    expect(sim.ledger.costs).toEqual({ wages: 0, ingredients: 0, repairs: 0, furniture: 0, expansion: 0 });
    expect(sim.getSnapshot().lastSummary?.day).toBe(1);
    expect(sim.dispatch({ type: 'next_day' }).ok).toBe(false);
    // And another day opens and closes.
    expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });
    runToSummary(sim);
    expect(sim.getSnapshot().lastSummary?.day).toBe(2);
  });

  it('does not run service in prep or summary', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const before = sim.serialize();
    sim.step(200);
    const after = sim.serialize();
    expect({ ...after, tick: 0 }).toEqual({ ...before, tick: 0 });
  });
});

describe('end-of-day wages and summary', () => {
  it('applies wages exactly once in the summary, even across reload and extra ticks', () => {
    const sim = shortDay(4);
    sim.dispatch({ type: 'buy_ingredients', portions: 5 });
    const cashAtOpen = sim.empire.cash;
    const repAtOpen = sim.empire.sharedReputation;
    sim.dispatch({ type: 'open_day' });
    runToSummary(sim);

    const summary = sim.getSnapshot().lastSummary!;
    const wages = BALANCE.wages.chef + BALANCE.wages.waiter + BALANCE.wages.cleaner;
    expect(summary.costs.wages).toBe(wages);
    expect(summary.costs.ingredients).toBe(5 * BALANCE.dishBuyPrice);
    expect(summary.totalCosts).toBe(wages + 5 * BALANCE.dishBuyPrice);
    expect(summary.profit).toBe(summary.revenue + summary.tips - summary.totalCosts);
    expect(summary.tips).toBeGreaterThanOrEqual(0);
    expect(summary.revenue).toBe(summary.servedGuests * BALANCE.dishSellPrice);
    expect(summary.arrivedGuests).toBeGreaterThanOrEqual(summary.servedGuests + summary.lostGuests);
    expect(summary.servedGuests).toBeGreaterThan(0);
    expect(summary.avgSatisfaction).not.toBeNull();
    expect(summary.avgSatisfaction!).toBeGreaterThanOrEqual(0);
    expect(summary.avgSatisfaction!).toBeLessThanOrEqual(1);
    expect(summary.reputationStart).toBe(repAtOpen);
    expect(summary.reputationDelta).toBe(sim.empire.sharedReputation - repAtOpen);
    expect(summary.levelEnd).toBe(levelForReputation(sim.empire.sharedReputation));
    expect(sim.empire.cash).toBe(cashAtOpen + summary.revenue + summary.tips - wages);
    expect(summary.cashEnd).toBe(sim.empire.cash);

    const cash = sim.empire.cash;
    sim.step(500);
    expect(sim.empire.cash).toBe(cash);
    const resumed = GameSim.newGame({ seed: 99 });
    resumed.load(sim.serialize());
    resumed.step(500);
    expect(resumed.empire.cash).toBe(cash);
    expect(resumed.getSnapshot().lastSummary).toEqual(summary);
  });

  it('wages may push cash below the floor; then discretionary spends are refused', () => {
    const sim = shortDay(1, 5);
    sim.dispatch({ type: 'open_day' });
    sim.empire.cash = DEBT_BAILOUT_FLOOR + 10;
    stepUntil(sim, () => sim.phase === 'closing', 1000);
    // Close with nobody served so revenue cannot rescue the balance.
    for (const p of Object.values(sim.service.parties)) p.arrivedTick = -1_000_000;
    runToSummary(sim);
    const summary = sim.getSnapshot().lastSummary!;
    expect(summary.revenue).toBe(0);
    expect(sim.empire.cash).toBe(DEBT_BAILOUT_FLOOR + 10 - summary.costs.wages);
    expect(summary.belowBailoutFloor).toBe(true);
    sim.dispatch({ type: 'next_day' });
    const before = sim.serialize();
    expect(sim.dispatch({ type: 'buy_ingredients', portions: 1 }).ok).toBe(false);
    expect(sim.serialize()).toEqual(before);
  });

  it('a reload mid-service resumes the same day without re-planning or double charging', () => {
    const a = shortDay(8);
    a.dispatch({ type: 'open_day' });
    a.step(secondsToTicks(30));
    const b = GameSim.newGame({ seed: 1 });
    b.load(a.serialize());
    runToSummary(a);
    runToSummary(b);
    expect(b.serialize()).toEqual(a.serialize());
  });
});

describe('legacy saves without day-cycle fields', () => {
  it('load with default schedule, ledger and no summary; a running day still closes', () => {
    const sim = GameSim.newGame({ seed: 1 });
    sim.dispatch({ type: 'open_day' });
    sim.step(10);
    const legacy = sim.serialize() as Partial<LoadableSimState>;
    delete legacy.schedule;
    delete legacy.dayClock;
    delete legacy.ledger;
    delete legacy.lastSummary;
    const resumed = GameSim.newGame({ seed: 2 });
    resumed.load(legacy as LoadableSimState);
    const s = resumed.serialize();
    expect(s.schedule).toEqual({ openTick: 0, closeTick: secondsToTicks(BALANCE.defaultOpenWindowSeconds) });
    expect(s.dayClock?.openedAtTick).toBe(s.tick);
    expect(s.dayClock?.arrivals).toEqual([]);
    expect(s.lastSummary).toBeNull();
    runToSummary(resumed);
    expect(resumed.phase).toBe('summary');
  });

  it('rejects a bad ledger or a day clock outside service', () => {
    const base = GameSim.newGame({ seed: 1 }).serialize();
    const target = GameSim.newGame({ seed: 3 });
    const before = target.serialize();
    expect(() => target.load({ ...base, ledger: { costs: { wages: -1 } } as never })).toThrow(/ledger/);
    expect(() =>
      target.load({
        ...base,
        dayClock: { openedAtTick: 0, schedule: base.schedule, arrivals: [], nextArrival: 0, closingStartedTick: null },
      }),
    ).toThrow(/dayClock/);
    expect(() => target.load({ ...base, schedule: { openTick: 5, closeTick: 1 } })).toThrow(/closeTick/);
    expect(target.serialize()).toEqual(before);
  });

  it('rejects a running day without a clock and repairs a closing clock with no start', () => {
    const sim = GameSim.newGame({ seed: 1 });
    sim.dispatch({ type: 'open_day' });
    sim.step(10);
    const running = sim.serialize();
    const target = GameSim.newGame({ seed: 3 });
    const before = target.serialize();
    expect(() => target.load({ ...running, dayClock: null })).toThrow(/dayClock missing/);
    expect(() => target.load({ ...running, phase: 'closing', dayClock: null })).toThrow(/dayClock missing/);
    expect(() =>
      target.load({ ...running, dayClock: { ...running.dayClock!, closingStartedTick: running.tick } }),
    ).toThrow(/closingStartedTick/);
    expect(target.serialize()).toEqual(before);

    // Closing without a start time: closing starts at load, so the timeout still fires.
    target.load({ ...running, phase: 'closing', dayClock: { ...running.dayClock!, closingStartedTick: null } });
    expect(target.serialize().dayClock!.closingStartedTick).toBe(running.tick);
    target.step(secondsToTicks(BALANCE.closingMaxSeconds) + 1);
    expect(target.phase).toBe('summary');
  });
});

describe('day clock timestamps on load (fix-2 minor 1)', () => {
  function runningSave() {
    const sim = GameSim.newGame({ seed: 1 });
    sim.dispatch({ type: 'open_day' });
    sim.step(10);
    return sim.serialize();
  }

  it('rejects a service save whose openedAtTick is after the save tick', () => {
    const running = runningSave();
    const target = GameSim.newGame({ seed: 3 });
    const before = target.serialize();
    for (const openedAtTick of [Number.MAX_SAFE_INTEGER, running.tick + 1]) {
      expect(() => target.load({ ...running, dayClock: { ...running.dayClock!, openedAtTick } })).toThrow(/openedAtTick/);
    }
    expect(target.serialize()).toEqual(before);
    // openedAtTick === tick is fine (a day opened this tick).
    target.load({ ...running, dayClock: { ...running.dayClock!, openedAtTick: running.tick } });
    expect(target.phase).toBe('service');
  });

  it('rejects a closing save whose closingStartedTick is in the future or before opening', () => {
    const running = runningSave();
    const opened = running.dayClock!.openedAtTick;
    const target = GameSim.newGame({ seed: 3 });
    const before = target.serialize();
    for (const closingStartedTick of [Number.MAX_SAFE_INTEGER, running.tick + 1, opened - 1]) {
      expect(() =>
        target.load({ ...running, phase: 'closing', dayClock: { ...running.dayClock!, closingStartedTick } }),
      ).toThrow(/closingStartedTick/);
    }
    expect(target.serialize()).toEqual(before);
  });

  it('a valid closing save with pending wash work reaches summary through the timeout', () => {
    const { sim } = serviceSim({ cleaners: 0 });
    activeRestaurant(sim).inventory.dirtyPlates = 3;
    const s = sim.serialize();
    sim.load({ ...s, phase: 'closing', dayClock: { ...s.dayClock!, closingStartedTick: s.tick } });
    const timeout = secondsToTicks(BALANCE.closingMaxSeconds);
    sim.step(timeout - 1);
    expect(sim.phase).toBe('closing');
    expect(liveOrOpenTasks(sim).some((t) => t.includes(':wash'))).toBe(true);
    sim.step(1);
    expect(sim.phase).toBe('summary');
  });
});
