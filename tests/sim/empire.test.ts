import { describe, expect, it } from 'vitest';
import { BALANCE, secondsToTicks } from '../../src/config/balance';
import { recordRestaurantLevel } from '../../src/empire/empire';
import { canUnlockSecondLocation } from '../../src/empire/unlock';
import type { EmpireState } from '../../src/empire/types';
import { DEBT_BAILOUT_FLOOR } from '../../src/sim/economy';
import { GameSim } from '../../src/sim/GameSim';
import { advanceCounterPast, createIdState, IdExhaustedError, nextId } from '../../src/sim/ids';
import { activeRestaurant } from '../../src/sim/service';
import type { LoadableSimState } from '../../src/sim/types';
import { stepUntil } from './serviceFixture';

const GATE = BALANCE.secondLocation;

function empire(over: Partial<EmpireState> = {}): EmpireState {
  return {
    cash: 1000,
    sharedReputation: GATE.minSharedReputation,
    restaurantLevel: GATE.minRestaurantLevel,
    highestRestaurantLevel: GATE.minRestaurantLevel,
    restaurants: { r1: { id: 'r1', name: 'R1', inventory: { ingredients: 0, reservedIngredients: 0, cleanPlates: 0, dirtyPlates: 0 }, tables: {}, stations: {}, objects: {} } },
    activeRestaurantId: 'r1',
    ...over,
  };
}

/** Starter game meeting every unlock gate (level 3, rep 80, $1000). */
function qualifiedSim(seed = 1): GameSim {
  const sim = GameSim.newGame({ seed });
  sim.empire.sharedReputation = GATE.minSharedReputation;
  recordRestaurantLevel(sim.empire, GATE.minRestaurantLevel);
  return sim;
}

describe('canUnlockSecondLocation gates', () => {
  it('passes at level 3, rep 80 and enough cash', () => {
    expect(canUnlockSecondLocation(empire())).toEqual({ ok: true, reasons: [] });
  });

  it('fails below the level gate', () => {
    const res = canUnlockSecondLocation(empire({ restaurantLevel: 2, highestRestaurantLevel: 2 }));
    expect(res.ok).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/level/i);
  });

  it('fails below the reputation gate', () => {
    const res = canUnlockSecondLocation(empire({ sharedReputation: GATE.minSharedReputation - 1 }));
    expect(res.ok).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/reputation/i);
  });

  it('fails when the cost would take cash below the debt floor', () => {
    const res = canUnlockSecondLocation(empire({ cash: DEBT_BAILOUT_FLOOR + GATE.cost - 1 }));
    expect(res.ok).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/cash/i);
    // Landing exactly on the floor is allowed (soft debt).
    expect(canUnlockSecondLocation(empire({ cash: DEBT_BAILOUT_FLOOR + GATE.cost })).ok).toBe(true);
  });

  it('lists every failing gate', () => {
    const res = canUnlockSecondLocation(empire({ restaurantLevel: 1, highestRestaurantLevel: 1, sharedReputation: 10, cash: -200 }));
    expect(res.ok).toBe(false);
    expect(res.reasons).toHaveLength(3);
  });

  it('uses the highest level ever reached, not only the current level', () => {
    const res = canUnlockSecondLocation(empire({ restaurantLevel: 2, highestRestaurantLevel: 3 }));
    expect(res).toEqual({ ok: true, reasons: [] });
  });

  it('refuses once a second restaurant exists', () => {
    const e = empire();
    e.restaurants.r2 = { ...e.restaurants.r1!, id: 'r2', name: 'R2' };
    const res = canUnlockSecondLocation(e);
    expect(res.ok).toBe(false);
    expect(res.reasons.join(' ')).toMatch(/already/i);
  });
});

describe('unlock_restaurant command', () => {
  it('fails closed under the gate and changes nothing', () => {
    const sim = GameSim.newGame({ seed: 1 }); // level 1, rep 50
    const before = sim.serialize();
    const res = sim.dispatch({ type: 'unlock_restaurant' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reasons?.length).toBeGreaterThanOrEqual(2);
      expect(res.reason).toMatch(/level/i);
      expect(res.reason).toMatch(/reputation/i);
    }
    expect(sim.serialize()).toEqual(before);
  });

  it('fails on cash vs floor even when level and rep qualify', () => {
    const sim = qualifiedSim();
    sim.empire.cash = DEBT_BAILOUT_FLOOR + GATE.cost - 1;
    const res = sim.dispatch({ type: 'unlock_restaurant' });
    expect(res.ok).toBe(false);
    expect(Object.keys(sim.empire.restaurants)).toHaveLength(1);
    expect(sim.empire.cash).toBe(DEBT_BAILOUT_FLOOR + GATE.cost - 1);
  });

  it('succeeds at level 3 + rep 80 + cash: pays the cost, appends a starter, keeps the first', () => {
    const sim = qualifiedSim();
    const firstId = sim.empire.activeRestaurantId;
    const first = JSON.stringify(sim.empire.restaurants[firstId]);
    const cash = sim.empire.cash;
    const staffBefore = JSON.stringify(sim.staff);

    const res = sim.dispatch({ type: 'unlock_restaurant' });
    expect(res).toMatchObject({ ok: true });
    const newId = res.ok ? res.restaurantId : undefined;
    expect(typeof newId).toBe('string');
    expect(newId).not.toBe(firstId);

    const ids = Object.keys(sim.empire.restaurants);
    expect(ids).toHaveLength(2);
    expect(JSON.stringify(sim.empire.restaurants[firstId])).toBe(first);
    expect(sim.empire.activeRestaurantId).toBe(firstId);
    expect(sim.empire.cash).toBe(cash - GATE.cost);
    expect(sim.ledger.costs.expansion).toBe(GATE.cost);
    expect(JSON.stringify(sim.staff)).toBe(staffBefore);

    const second = sim.empire.restaurants[newId!]!;
    expect(second.name).not.toBe(sim.empire.restaurants[firstId]!.name);
    expect(second.grid).toBeDefined();
    expect(Object.keys(second.tables).length).toBeGreaterThan(0);
    expect(Object.keys(second.parkedStaff ?? {})).toHaveLength(3);
  });

  it('refuses a third unlock with a clear reason', () => {
    const sim = qualifiedSim();
    expect(sim.dispatch({ type: 'unlock_restaurant' }).ok).toBe(true);
    const cash = sim.empire.cash;
    const res = sim.dispatch({ type: 'unlock_restaurant' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/already/i);
    expect(Object.keys(sim.empire.restaurants)).toHaveLength(2);
    expect(sim.empire.cash).toBe(cash);
  });

  it('high-water: unlock still allowed after the current level drops below 3', () => {
    const sim = qualifiedSim();
    sim.empire.restaurantLevel = 2; // dropped at a summary; high-water stays 3
    expect(sim.empire.highestRestaurantLevel).toBe(3);
    expect(sim.dispatch({ type: 'unlock_restaurant' }).ok).toBe(true);
  });

  it('is prep only', () => {
    const sim = qualifiedSim();
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    const res = sim.dispatch({ type: 'unlock_restaurant' });
    expect(res.ok).toBe(false);
    expect(Object.keys(sim.empire.restaurants)).toHaveLength(1);
  });
});

describe('set_active_restaurant command', () => {
  function unlocked(): { sim: GameSim; firstId: string; secondId: string } {
    const sim = qualifiedSim();
    const firstId = sim.empire.activeRestaurantId;
    const res = sim.dispatch({ type: 'unlock_restaurant' });
    if (!res.ok || !res.restaurantId) throw new Error('unlock failed');
    return { sim, firstId, secondId: res.restaurantId };
  }

  it('switches the active site in prep and swaps the on-duty staff', () => {
    const { sim, firstId, secondId } = unlocked();
    const firstStaff = Object.keys(sim.staff).sort();
    const secondStaff = Object.keys(sim.empire.restaurants[secondId]!.parkedStaff!).sort();

    expect(sim.dispatch({ type: 'set_active_restaurant', restaurantId: secondId })).toEqual({ ok: true });
    expect(sim.empire.activeRestaurantId).toBe(secondId);
    expect(activeRestaurant(sim).id).toBe(secondId);
    expect(Object.keys(sim.staff).sort()).toEqual(secondStaff);
    expect(Object.keys(sim.empire.restaurants[firstId]!.parkedStaff!).sort()).toEqual(firstStaff);
    expect(sim.empire.restaurants[secondId]!.parkedStaff).toBeUndefined();

    // The switched-to site opens and runs a day.
    expect(sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(30) }).ok).toBe(true);
    expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });
    stepUntil(sim, () => sim.phase === 'summary', 40_000);

    // ...and switching back restores the first site's trio.
    expect(sim.dispatch({ type: 'next_day' }).ok).toBe(true);
    expect(sim.dispatch({ type: 'set_active_restaurant', restaurantId: firstId })).toEqual({ ok: true });
    expect(Object.keys(sim.staff).sort()).toEqual(firstStaff);
  });

  it('survives save/load after a switch', () => {
    const { sim, secondId } = unlocked();
    expect(sim.dispatch({ type: 'set_active_restaurant', restaurantId: secondId }).ok).toBe(true);
    const saved = sim.serialize();
    const other = GameSim.newGame({ seed: 9 });
    other.load(saved);
    expect(other.serialize()).toEqual(saved);
  });

  it('is blocked in service and closing (and summary)', () => {
    const { sim, firstId, secondId } = unlocked();
    expect(sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(30) }).ok).toBe(true);
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    expect(sim.dispatch({ type: 'set_active_restaurant', restaurantId: secondId }).ok).toBe(false);
    expect(sim.dispatch({ type: 'close_day' }).ok).toBe(true);
    if (sim.phase === 'closing') {
      expect(sim.dispatch({ type: 'set_active_restaurant', restaurantId: secondId }).ok).toBe(false);
    }
    stepUntil(sim, () => sim.phase === 'summary', 40_000);
    expect(sim.dispatch({ type: 'set_active_restaurant', restaurantId: secondId }).ok).toBe(false);
    expect(sim.empire.activeRestaurantId).toBe(firstId);
  });

  it('rejects an unknown restaurant', () => {
    const { sim, firstId } = unlocked();
    expect(sim.dispatch({ type: 'set_active_restaurant', restaurantId: 'nope' }).ok).toBe(false);
    expect(sim.empire.activeRestaurantId).toBe(firstId);
  });

  it('selecting the already-active site is a no-op success', () => {
    const { sim, firstId } = unlocked();
    const before = sim.serialize();
    expect(sim.dispatch({ type: 'set_active_restaurant', restaurantId: firstId })).toEqual({ ok: true });
    expect(sim.serialize()).toEqual(before);
  });
});

describe('highest restaurant level (high-water)', () => {
  it('raises the hire and build limits at summary, preserving the floor and crew after a drop', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const restaurant = activeRestaurant(sim);
    const originalObjects = structuredClone(restaurant.objects);
    const place = { type: 'place_object', kind: 'decor', origin: { x: 12, y: 10 } } as const;
    const hire = { type: 'hire_staff', role: 'waiter' } as const;
    // Level 1 allows a fourth hand (P2 polish), then the limit holds.
    expect(sim.dispatch(hire).ok).toBe(true);
    expect(sim.dispatch(hire)).toMatchObject({ ok: false, reason: expect.stringMatching(/staff limit/i) });
    expect(sim.dispatch(place).ok).toBe(false);

    expect(sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(10) }).ok).toBe(true);
    sim.empire.sharedReputation = 70;
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    stepUntil(sim, () => sim.phase === 'summary', 40_000);
    expect(sim.empire.restaurantLevel).toBe(2);
    expect(restaurant.grid).toMatchObject({ width: 14, height: 12 });
    expect(restaurant.objects).toEqual(originalObjects);
    expect(sim.dispatch({ type: 'next_day' }).ok).toBe(true);
    expect(sim.dispatch(place).ok).toBe(true);
    expect(sim.dispatch(hire).ok).toBe(true);
    expect(sim.dispatch(hire).ok).toBe(false);

    recordRestaurantLevel(sim.empire, 1);
    expect(Object.keys(sim.staff)).toHaveLength(5);
    expect(restaurant.grid).toMatchObject({ width: 14, height: 12 });
    expect(sim.dispatch(hire).ok).toBe(false);
    expect(sim.dispatch({ ...place, origin: { x: 13, y: 10 } }).ok).toBe(false);
  });

  it('starts at the starting level and only rises', () => {
    const sim = GameSim.newGame({ seed: 1 });
    expect(sim.empire.highestRestaurantLevel).toBe(BALANCE.startingLevel);
    recordRestaurantLevel(sim.empire, 3);
    recordRestaurantLevel(sim.empire, 1);
    expect(sim.empire.restaurantLevel).toBe(1);
    expect(sim.empire.highestRestaurantLevel).toBe(3);
  });

  it('is updated when the summary recomputes the level, and kept after a drop', () => {
    const sim = GameSim.newGame({ seed: 1 });
    expect(sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(10) }).ok).toBe(true);
    sim.empire.sharedReputation = 90;
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    stepUntil(sim, () => sim.phase === 'summary', 40_000);
    expect(sim.empire.restaurantLevel).toBe(3);
    expect(sim.empire.highestRestaurantLevel).toBe(3);

    expect(sim.dispatch({ type: 'next_day' }).ok).toBe(true);
    sim.empire.sharedReputation = 10;
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    stepUntil(sim, () => sim.phase === 'summary', 40_000);
    expect(sim.empire.restaurantLevel).toBe(1);
    expect(sim.empire.highestRestaurantLevel).toBe(3);
  });

  it('defaults on load from a save without it to max(level, starting level)', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const saved = sim.serialize() as LoadableSimState;
    delete (saved.empire as { highestRestaurantLevel?: number }).highestRestaurantLevel;
    saved.empire.restaurantLevel = 2;
    const target = GameSim.newGame({ seed: 2 });
    target.load(saved);
    expect(target.empire.highestRestaurantLevel).toBe(2);
    expect(activeRestaurant(target).grid).toMatchObject({ width: 14, height: 12 });
  });

  it('rejects a save with an invalid high-water value', () => {
    const saved = GameSim.newGame({ seed: 1 }).serialize();
    (saved.empire as { highestRestaurantLevel?: unknown }).highestRestaurantLevel = 'x';
    expect(() => GameSim.newGame({ seed: 2 }).load(saved)).toThrow(/highestRestaurantLevel/);
  });

  it('loads a legacy ledger without the expansion cost as zero', () => {
    const saved = GameSim.newGame({ seed: 1 }).serialize();
    delete (saved.ledger.costs as { expansion?: number }).expansion;
    const target = GameSim.newGame({ seed: 2 });
    target.load(saved);
    expect(target.ledger.costs.expansion).toBe(0);
  });
});

describe('load validation of parked staff', () => {
  it('rejects parked staff on the active restaurant', () => {
    const sim = qualifiedSim();
    expect(sim.dispatch({ type: 'unlock_restaurant' }).ok).toBe(true);
    const saved = sim.serialize();
    const active = saved.empire.restaurants[saved.empire.activeRestaurantId]!;
    active.parkedStaff = {};
    expect(() => GameSim.newGame({ seed: 2 }).load(saved)).toThrow(/parked/);
  });

  it('rejects parked staff whose tile is not reserved on their own grid', () => {
    const sim = qualifiedSim();
    const res = sim.dispatch({ type: 'unlock_restaurant' });
    if (!res.ok || !res.restaurantId) throw new Error('unlock failed');
    const saved = sim.serialize();
    const parked = saved.empire.restaurants[res.restaurantId]!.parkedStaff!;
    const first = Object.values(parked)[0]!;
    first.tile = { x: 0, y: 10 };
    expect(() => GameSim.newGame({ seed: 2 }).load(saved)).toThrow(/staff/);
  });

  it('rejects a staff id that is both on duty and parked', () => {
    const sim = qualifiedSim();
    const res = sim.dispatch({ type: 'unlock_restaurant' });
    if (!res.ok || !res.restaurantId) throw new Error('unlock failed');
    const saved = sim.serialize();
    const parked = saved.empire.restaurants[res.restaurantId]!.parkedStaff!;
    const [pid, member] = Object.entries(parked)[0]!;
    const onDutyId = Object.keys(saved.staff)[0]!;
    delete parked[pid];
    parked[onDutyId] = { ...member, id: onDutyId };
    const grid = saved.empire.restaurants[res.restaurantId]!.grid!;
    for (const k of Object.keys(grid.actorsByTile)) {
      grid.actorsByTile[k] = (grid.actorsByTile[k] ?? []).map((a) => (a === pid ? onDutyId : a));
    }
    expect(() => GameSim.newGame({ seed: 2 }).load(saved)).toThrow(/staff/);
  });
});

describe('task 10 fix-1 regressions', () => {
  function qualifiedSave(mutate: (s: LoadableSimState) => void): GameSim {
    const saved = qualifiedSim().serialize() as LoadableSimState;
    mutate(saved);
    const target = GameSim.newGame({ seed: 2 });
    target.load(saved);
    return target;
  }

  for (const [label, mutate] of [
    ['missing', (s: LoadableSimState) => { delete s.ids.counters.restaurant; }],
    ['stale', (s: LoadableSimState) => { s.ids.counters.restaurant = 0; }],
    ['missing restaurant and staff', (s: LoadableSimState) => { delete s.ids.counters.restaurant; delete s.ids.counters.staff; }],
  ] as const) {
    it(`unlock with a ${label} id counter appends a new site and keeps the original`, () => {
      const sim = qualifiedSave(mutate);
      const firstId = sim.empire.activeRestaurantId;
      const first = structuredClone(sim.empire.restaurants[firstId]);
      const onDuty = Object.keys(sim.staff);
      const cash = sim.empire.cash;
      const res = sim.dispatch({ type: 'unlock_restaurant' });
      expect(res.ok).toBe(true);
      if (!res.ok || !res.restaurantId) throw new Error('unlock failed');
      expect(res.restaurantId).not.toBe(firstId);
      expect(Object.keys(sim.empire.restaurants)).toHaveLength(2);
      expect(sim.empire.restaurants[firstId]).toEqual(first);
      expect(sim.empire.cash).toBe(cash - GATE.cost);
      const parked = Object.keys(sim.empire.restaurants[res.restaurantId]!.parkedStaff ?? {});
      expect(parked.some((id) => onDuty.includes(id))).toBe(false);
      // The result reloads cleanly.
      expect(() => GameSim.newGame({ seed: 3 }).load(sim.serialize())).not.toThrow();
    });
  }

  it('load repairs a restaurant counter that lags behind existing ids', () => {
    const sim = qualifiedSave((s) => { delete s.ids.counters.restaurant; });
    const existing = Object.keys(sim.empire.restaurants).map((id) => Number(id.split('_')[1]));
    expect(sim.ids.counters.restaurant).toBeGreaterThanOrEqual(Math.max(...existing));
  });

  it('normalizes a legacy summary and ledger without expansion costs to zero', () => {
    const sim = GameSim.newGame({ seed: 1 });
    expect(sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(10) }).ok).toBe(true);
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    stepUntil(sim, () => sim.phase === 'summary', 40_000);
    const saved = sim.serialize();
    expect(saved.lastSummary).not.toBeNull();
    delete (saved.lastSummary!.costs as { expansion?: number }).expansion;
    delete (saved.ledger.costs as { expansion?: number }).expansion;
    const target = GameSim.newGame({ seed: 2 });
    target.load(saved);
    expect(target.ledger.costs.expansion).toBe(0);
    expect(target.serialize().lastSummary!.costs.expansion).toBe(0);
  });

  it('rejects a summary whose costs are not a record of finite amounts', () => {
    const sim = GameSim.newGame({ seed: 1 });
    expect(sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(10) }).ok).toBe(true);
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    stepUntil(sim, () => sim.phase === 'summary', 40_000);
    const saved = sim.serialize();
    (saved.lastSummary!.costs as { wages: unknown }).wages = 'x';
    expect(() => GameSim.newGame({ seed: 2 }).load(saved)).toThrow(/lastSummary/);
  });

  it('recordRestaurantLevel keeps the prior peak when the high-water field is missing', () => {
    const e = empire({ restaurantLevel: 3, highestRestaurantLevel: undefined });
    recordRestaurantLevel(e, 2);
    expect(e.restaurantLevel).toBe(2);
    expect(e.highestRestaurantLevel).toBeGreaterThanOrEqual(3);
  });

  it('recordRestaurantLevel keeps the prior peak when the high-water field lags', () => {
    const e = empire({ restaurantLevel: 3, highestRestaurantLevel: 1 });
    recordRestaurantLevel(e, 2);
    expect(e.highestRestaurantLevel).toBe(3);
  });
});

describe('task 10 fix-2 regressions', () => {
  const MAX = Number.MAX_SAFE_INTEGER;

  function loadQualified(mutate: (s: LoadableSimState) => void): GameSim {
    const saved = qualifiedSim().serialize() as LoadableSimState;
    mutate(saved);
    const target = GameSim.newGame({ seed: 2 });
    target.load(saved);
    return target;
  }

  /** Renames the active site (key, record id and empire pointer). */
  function renameActive(s: LoadableSimState, to: string): void {
    const from = s.empire.activeRestaurantId;
    const r = s.empire.restaurants[from]!;
    delete s.empire.restaurants[from];
    s.empire.restaurants[to] = { ...r, id: to };
    s.empire.activeRestaurantId = to;
  }

  function expectUnlockFailsClosed(sim: GameSim): void {
    const before = structuredClone({ empire: sim.empire, staff: sim.staff, ids: sim.ids });
    const t0 = performance.now();
    const res = sim.dispatch({ type: 'unlock_restaurant' });
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error('unlock should fail');
    expect(res.reason).toMatch(/id/i);
    expect(sim.empire).toEqual(before.empire);
    expect(sim.staff).toEqual(before.staff);
    expect(sim.ids).toEqual(before.ids);
    expect(() => GameSim.newGame({ seed: 3 }).load(sim.serialize())).not.toThrow();
  }

  it('nextId throws at the safe-integer limit and leaves the counter alone', () => {
    const ids = createIdState();
    ids.counters.staff = MAX - 1;
    expect(nextId(ids, 'staff')).toBe(`staff_${MAX}`);
    expect(() => nextId(ids, 'staff')).toThrow(IdExhaustedError);
    expect(ids.counters.staff).toBe(MAX);
  });

  it('nextId rejects a counter that is not a safe non-negative integer', () => {
    for (const bad of [2 ** 53, 1e300, Infinity, -1, 1.5, Number.NaN]) {
      const ids = createIdState();
      ids.counters.x = bad;
      expect(() => nextId(ids, 'x')).toThrow();
      expect(ids.counters.x).toBe(bad);
    }
  });

  it('advanceCounterPast saturates on suffixes beyond the safe-integer range', () => {
    for (const suffix of ['9007199254740992', '9007199254740993', '9'.repeat(400)]) {
      const ids = createIdState();
      advanceCounterPast(ids, 'restaurant', [`restaurant_${suffix}`]);
      expect(ids.counters.restaurant).toBe(MAX);
      expect(() => nextId(ids, 'restaurant')).toThrow(IdExhaustedError);
    }
    const ids = createIdState();
    ids.counters.staff = 2 ** 60;
    advanceCounterPast(ids, 'staff', []);
    expect(ids.counters.staff).toBe(MAX);
  });

  it('unlock fails closed when an existing restaurant id is past the safe-integer limit', () => {
    const sim = loadQualified((s) => {
      renameActive(s, 'restaurant_9007199254740992');
      delete s.ids.counters.restaurant;
    });
    expectUnlockFailsClosed(sim);
    expect(Object.keys(sim.empire.restaurants)).toEqual(['restaurant_9007199254740992']);
  });

  it('unlock fails closed when the restaurant counter is at the safe-integer limit', () => {
    const sim = loadQualified((s) => { s.ids.counters.restaurant = MAX; });
    expectUnlockFailsClosed(sim);
  });

  it('unlock fails closed when the staff counter is at the safe-integer limit', () => {
    const sim = loadQualified((s) => { s.ids.counters.staff = MAX; });
    expectUnlockFailsClosed(sim);
  });

  it('unlock fails closed when only one or two staff ids remain', () => {
    for (const left of [1, 2]) {
      const sim = loadQualified((s) => { s.ids.counters.staff = MAX - left; });
      expectUnlockFailsClosed(sim);
    }
  });

  it('unlock still succeeds when exactly three staff ids remain', () => {
    const sim = loadQualified((s) => { s.ids.counters.staff = MAX - 3; });
    const res = sim.dispatch({ type: 'unlock_restaurant' });
    expect(res.ok).toBe(true);
    if (!res.ok || !res.restaurantId) throw new Error('unlock failed');
    expect(Object.keys(sim.empire.restaurants[res.restaurantId]!.parkedStaff!)).toHaveLength(3);
    expect(() => GameSim.newGame({ seed: 3 }).load(sim.serialize())).not.toThrow();
  });

  function summarySave() {
    const sim = GameSim.newGame({ seed: 1 });
    expect(sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(10) }).ok).toBe(true);
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    stepUntil(sim, () => sim.phase === 'summary', 40_000);
    return sim.serialize();
  }

  it('rejects an array-valued ledger cost record', () => {
    const saved = summarySave();
    (saved.ledger as { costs: unknown }).costs = [];
    expect(() => GameSim.newGame({ seed: 2 }).load(saved)).toThrow(/ledger/);
  });

  it('rejects an array-valued summary cost record', () => {
    const saved = summarySave();
    (saved.lastSummary as { costs: unknown }).costs = [];
    expect(() => GameSim.newGame({ seed: 2 }).load(saved)).toThrow(/lastSummary/);
  });
});
