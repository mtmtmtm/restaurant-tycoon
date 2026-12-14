import { describe, it, expect } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { CATALOG, PLACEABLE_KINDS } from '../../src/config/catalog';
import { RECIPES, ROLES, type DishId } from '../../src/config/recipes';
import { GameSim } from '../../src/sim/GameSim';
import type { SimCommand } from '../../src/sim/commands';
import type { SimStateJSON } from '../../src/sim/types';
import { createRng } from '../../src/sim/rng';
import { createIdState, nextId } from '../../src/sim/ids';

describe('BALANCE', () => {
  it('pins starting cash and tick rate from spec', () => {
    expect(BALANCE.startingCash).toBe(1000);
    expect(BALANCE.tickHz).toBe(20);
    expect(BALANCE.dishSellPrice).toBe(12);
    expect(BALANCE.tileCapacity).toBe(2);
  });
});

describe('config smoke', () => {
  it('pins remaining Global Constraints defaults', () => {
    expect(BALANCE.speeds).toEqual([1, 2, 4]);
    expect(BALANCE.startingReputation).toBe(50);
    expect(BALANCE.startingLevel).toBe(1);
    expect(BALANCE.startingPlates).toBe(20);
    expect(BALANCE.startingIngredientPortions).toBe(20);
    expect(BALANCE.dishBuyPrice).toBe(2);
    expect(BALANCE.wages).toMatchObject({ chef: 25, waiter: 20, cleaner: 15 });
    expect(BALANCE.patienceSeconds).toBe(90);
    expect(BALANCE.eatSeconds).toBe(10);
    expect(BALANCE.repOnSuccess).toBe(1);
    expect(BALANCE.repOnImpatientLeave).toBe(-2);
    expect([...BALANCE.levelBands]).toEqual([
      { level: 1, minReputation: 0, maxReputation: 59 },
      { level: 2, minReputation: 60, maxReputation: 79 },
      { level: 3, minReputation: 80, maxReputation: 100 },
    ]);
    expect(BALANCE.debtBailoutFloor).toBe(-200);
    expect(BALANCE.secondLocation).toEqual({ minRestaurantLevel: 3, minSharedReputation: 80, cost: 500 });
    expect(BALANCE.campaignWinLevel).toBe(3);
    expect(BALANCE.defaultOpenWindowSeconds).toBe(300);
    expect(BALANCE.forecastGuestsAtReferenceRep).toBe(12);
    expect(BALANCE.forecastReferenceReputation).toBe(50);
  });

  it('exposes catalog with disabled cashier/sushi hooks', () => {
    for (const kind of ['entrance', 'table', 'table_small', 'fridge', 'prep', 'cooker', 'pass', 'dishwasher', 'bin', 'decor'] as const) {
      expect(CATALOG[kind].enabled).toBe(true);
    }
    // P2 polish: chairs never granted seats, so they are off until they do.
    expect(CATALOG.chair.enabled).toBe(false);
    expect(PLACEABLE_KINDS).not.toContain('chair');
    expect(CATALOG.cashier_counter.enabled).toBe(false);
    expect(CATALOG.sushi_belt.enabled).toBe(false);
    expect(PLACEABLE_KINDS).not.toContain('cashier_counter');
    expect(PLACEABLE_KINDS).not.toContain('sushi_belt');
  });

  it('exposes the single MVP recipe and role wages', () => {
    const dish: DishId = 'house_special';
    expect(RECIPES[dish].sellPrice).toBe(12);
    expect(RECIPES[dish].buyPrice).toBe(2);
    expect(RECIPES[dish].steps.map((s) => s.station)).toEqual(['fridge', 'prep', 'cooker', 'pass']);
    expect(ROLES.chef.wage).toBe(25);
    expect(ROLES.cashier.enabled).toBe(false);
  });
});

// --- Task 2: GameSim shell, RNG, ids --------------------------------------

/** Key-sorted JSON so hashing never depends on property insertion order. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/** FNV-1a 32-bit over the stable JSON form. */
function stableHash(value: unknown): string {
  const s = stableStringify(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

describe('GameSim determinism', () => {
  it('is deterministic for identical seeds', () => {
    const a = GameSim.newGame({ seed: 42, layout: 'empty' });
    const b = GameSim.newGame({ seed: 42, layout: 'empty' });
    a.step(100); b.step(100);
    expect(stableHash(a.serialize())).toBe(stableHash(b.serialize()));
  });

  it('stays deterministic when noop commands are interleaved', () => {
    const run = () => {
      const sim = GameSim.newGame({ seed: 7, layout: 'empty' });
      for (let i = 0; i < 50; i++) {
        expect(sim.dispatch({ type: 'noop' })).toEqual({ ok: true });
        sim.step(2);
      }
      return stableHash(sim.serialize());
    };
    expect(run()).toBe(run());
  });

  it('records different seeds in serialized state', () => {
    const a = GameSim.newGame({ seed: 1, layout: 'empty' });
    const b = GameSim.newGame({ seed: 2, layout: 'empty' });
    expect(stableHash(a.serialize())).not.toBe(stableHash(b.serialize()));
  });
});

describe('GameSim shell', () => {
  it('starts in prep with empire cash/rep/level from BALANCE', () => {
    const snap = GameSim.newGame({ seed: 42, layout: 'empty' }).getSnapshot();
    expect(snap.tick).toBe(0);
    expect(snap.day).toBe(1);
    expect(snap.phase).toBe('prep');
    expect(snap.empire.cash).toBe(BALANCE.startingCash);
    expect(snap.empire.sharedReputation).toBe(BALANCE.startingReputation);
    expect(snap.empire.restaurantLevel).toBe(BALANCE.startingLevel);
    expect(snap.tickHz).toBe(BALANCE.tickHz);
    const ids = Object.keys(snap.empire.restaurants);
    expect(ids).toEqual([snap.empire.activeRestaurantId]);
  });

  it('step advances only the tick counter', () => {
    const sim = GameSim.newGame({ seed: 42, layout: 'empty' });
    const before = sim.serialize();
    sim.step();
    sim.step(9);
    const after = sim.serialize();
    expect(after.tick).toBe(10);
    expect({ ...after, tick: 0 }).toEqual({ ...before, tick: 0 });
  });

  it('rejects invalid tick counts', () => {
    const sim = GameSim.newGame({ seed: 42, layout: 'empty' });
    expect(() => sim.step(-1)).toThrow();
    expect(() => sim.step(1.5)).toThrow();
    sim.step(0);
    expect(sim.getSnapshot().tick).toBe(0);
  });

  it('rejects unknown commands with a reason', () => {
    const sim = GameSim.newGame({ seed: 42, layout: 'empty' });
    const res = sim.dispatch({ type: 'bogus' } as unknown as SimCommand);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/bogus/);
  });

  it('serialize returns a detached copy and load round-trips', () => {
    const a = GameSim.newGame({ seed: 99, layout: 'empty' });
    a.step(25);
    const saved = a.serialize();
    saved.empire.cash = -1; // mutating the copy must not affect the sim
    expect(a.getSnapshot().empire.cash).toBe(BALANCE.startingCash);

    const clean = a.serialize();
    const b = GameSim.newGame({ seed: 1, layout: 'empty' });
    b.load(clean);
    expect(stableHash(b.serialize())).toBe(stableHash(clean));
    a.step(40); b.step(40);
    expect(stableHash(b.serialize())).toBe(stableHash(a.serialize()));
  });

  it('load rejects an unsupported version', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    const bad = { ...sim.serialize(), version: 999 } as unknown as SimStateJSON;
    expect(() => sim.load(bad)).toThrow(/version/);
  });

  it('snapshot is detached from sim state', () => {
    const sim = GameSim.newGame({ seed: 3, layout: 'empty' });
    const snap = sim.getSnapshot();
    sim.step(5);
    expect(snap.tick).toBe(0);
    expect(sim.getSnapshot().tick).toBe(5);
  });
});

describe('rng', () => {
  it('produces the same sequence for the same seed', () => {
    const a = createRng(123);
    const b = createRng(123);
    const seqA = Array.from({ length: 20 }, () => a.next());
    const seqB = Array.from({ length: 20 }, () => b.next());
    expect(seqA).toEqual(seqB);
    for (const x of seqA) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
    expect(Array.from({ length: 20 }, () => createRng(124).next())[0]).not.toBe(seqA[0]);
  });

  it('int is inclusive and in range', () => {
    const r = createRng(5);
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) {
      const v = r.int(1, 4);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(4);
      seen.add(v);
    }
    expect([...seen].sort()).toEqual([1, 2, 3, 4]);
    expect(r.int(3, 3)).toBe(3);
    expect(() => r.int(4, 1)).toThrow();
  });

  it('getState/setState replays the sequence', () => {
    const r = createRng(77);
    r.next();
    const s = r.getState();
    const first = [r.next(), r.int(0, 100)];
    r.setState(s);
    expect([r.next(), r.int(0, 100)]).toEqual(first);
  });

  it('fork is deterministic and independent of later parent draws', () => {
    const a = createRng(9);
    const b = createRng(9);
    const fa = a.fork();
    const fb = b.fork();
    a.next(); a.next(); // parent draws must not perturb the child
    expect([fa.next(), fa.next()]).toEqual([fb.next(), fb.next()]);
    expect(a.getState()).not.toBe(fa.getState());
  });
});

describe('ids', () => {
  it('allocates sequential, prefixed ids and round-trips its state', () => {
    const ids = createIdState();
    expect(nextId(ids, 'staff')).toBe('staff_1');
    expect(nextId(ids, 'staff')).toBe('staff_2');
    expect(nextId(ids, 'party')).toBe('party_1');
    const copy = JSON.parse(JSON.stringify(ids)) as typeof ids;
    expect(nextId(copy, 'staff')).toBe('staff_3');
    expect(() => nextId(ids, 'bad id')).toThrow();
  });
});
