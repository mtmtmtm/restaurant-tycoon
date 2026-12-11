import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { createLocalStore, localStorageBackend } from '../../src/persistence/localStore';
import { detectSaveVersion, migrateSave, parseSave, SaveRejectedError } from '../../src/persistence/migrate';
import { LEGACY_SAVE_VERSION, SAVE_FORMAT, SAVE_KEY, SAVE_VERSION } from '../../src/persistence/schema';
import { GameSim } from '../../src/sim/GameSim';
import { SIM_STATE_VERSION } from '../../src/sim/types';
import { stepUntil } from '../sim/serviceFixture';
import { MemoryStorage, midServiceSim } from './persistFixture';

/**
 * Legacy "v0" save: the bare `GameSim.serialize()` JSON written with no
 * envelope (what a pre-persistence build would have stored).
 */
function legacyMidService(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(midServiceSim().serialize()));
}

/** Legacy v0 from an even earlier sim shape: prep, missing the later optional fields. */
function legacyEarlyShape(): Record<string, unknown> {
  const s = JSON.parse(JSON.stringify(GameSim.newGame({ seed: 1, layout: 'empty' }).serialize()));
  for (const k of ['board', 'staff', 'service', 'schedule', 'dayClock', 'ledger', 'lastSummary']) delete s[k];
  for (const r of Object.values(s.empire.restaurants) as Record<string, unknown>[]) {
    delete r.inventory;
    delete r.tables;
    delete r.stations;
  }
  return s;
}

function envelopeOf(sim: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { format: SAVE_FORMAT, saveVersion: SAVE_VERSION, savedAt: 1, sim, ...extra };
}

describe('save versions', () => {
  it('SAVE_VERSION is the envelope version; the sim keeps its own', () => {
    expect(SAVE_VERSION).toBe(1);
    expect(LEGACY_SAVE_VERSION).toBe(0);
    expect(SIM_STATE_VERSION).toBe(1);
    expect(detectSaveVersion(legacyMidService())).toBe(0);
    expect(detectSaveVersion(envelopeOf(legacyMidService()))).toBe(1);
  });
});

describe('migrate v0 → v1', () => {
  it('wraps a bare mid-service sim without changing cash, orders or ledger', () => {
    const raw = legacyMidService();
    const frozen = JSON.stringify(raw);
    const env = migrateSave(raw);
    expect(JSON.stringify(raw)).toBe(frozen); // input untouched
    expect(env.format).toBe(SAVE_FORMAT);
    expect(env.saveVersion).toBe(SAVE_VERSION);
    expect(env.savedAt).toBe(0);
    expect(env.sim).toEqual(raw);
  });

  it('a migrated legacy save continues like an uninterrupted twin (no double wages / sales / stock)', async () => {
    const storage = new MemoryStorage();
    storage.setItem(SAVE_KEY, JSON.stringify(legacyMidService()));
    const store = createLocalStore(localStorageBackend(storage));
    const loaded = (await store.loadGame())!;
    const twin = midServiceSim();
    expect(loaded.serialize()).toEqual(twin.serialize());
    stepUntil(loaded, () => loaded.phase === 'summary', 40_000);
    stepUntil(twin, () => twin.phase === 'summary', 40_000);
    expect(loaded.empire.cash).toBe(twin.empire.cash);
    expect(loaded.serialize().lastSummary).toEqual(twin.serialize().lastSummary);
    expect(loaded.serialize()).toEqual(twin.serialize());
  });

  it('upgrades an early sim shape to the full current shape', () => {
    const env = migrateSave(legacyEarlyShape());
    expect(env.sim.version).toBe(SIM_STATE_VERSION);
    expect(env.sim.empire.cash).toBe(BALANCE.startingCash);
    expect(env.sim.board).toBeDefined();
    expect(env.sim.staff).toEqual({});
    expect(env.sim.service.orders).toEqual({});
    expect(env.sim.schedule).toBeDefined();
    expect(env.sim.dayClock).toBeNull();
    expect(env.sim.ledger.costs.wages).toBe(0);
    expect(env.sim.lastSummary).toBeNull();
    for (const r of Object.values(env.sim.empire.restaurants)) {
      expect(r.inventory).toBeDefined();
      expect(r.tables).toEqual({});
    }
    // Upgraded form is already canonical: migrating again is a no-op.
    expect(migrateSave(env)).toEqual(env);
  });

  it('a v1 envelope round-trips unchanged', () => {
    const env = envelopeOf(legacyMidService(), { savedAt: 77, generation: 3 });
    expect(migrateSave(env)).toEqual(env);
    expect(parseSave(JSON.stringify(env))).toEqual(env);
  });

  it('defaults older v1 envelopes to generation zero', () => {
    const legacy = envelopeOf(legacyMidService());
    expect(migrateSave(legacy)).toEqual({ ...legacy, generation: 0 });
  });
});

describe('reject invalid saves', () => {
  const sim = () => legacyMidService();
  const cases: [string, unknown][] = [
    ['null', null],
    ['a number', 7],
    ['an array', [sim()]],
    ['a future envelope version', envelopeOf(sim(), { saveVersion: SAVE_VERSION + 1 })],
    ['a string envelope version', envelopeOf(sim(), { saveVersion: '1' })],
    ['a fractional envelope version', envelopeOf(sim(), { saveVersion: 0.5 })],
    ['a foreign format', envelopeOf(sim(), { format: 'other-game' })],
    ['a missing sim', envelopeOf(undefined)],
    ['a bad savedAt', envelopeOf(sim(), { savedAt: 'yesterday' })],
    ['an unsupported sim version (envelope)', envelopeOf({ ...sim(), version: 2 })],
    ['an unsupported sim version (legacy)', { ...sim(), version: 2 }],
    ['an object that is not a sim', { hello: 'world' }],
    ['a sim GameSim.load rejects', { ...sim(), dayClock: null }],
  ];
  for (const [name, raw] of cases) {
    it(`rejects ${name}`, () => {
      expect(() => migrateSave(raw)).toThrow(SaveRejectedError);
    });
  }

  it('rejects text that is not JSON', () => {
    expect(() => parseSave('{"format":')).toThrow(SaveRejectedError);
    expect(() => parseSave('')).toThrow(SaveRejectedError);
  });

  it('a rejected save does not touch the live game; clearSave removes it', async () => {
    const storage = new MemoryStorage();
    const store = createLocalStore(localStorageBackend(storage));
    storage.setItem(SAVE_KEY, JSON.stringify(envelopeOf(sim(), { saveVersion: 99 })));
    const live = midServiceSim();
    const before = live.serialize();
    await expect(store.loadInto(live)).rejects.toThrow(/version 99/);
    expect(live.serialize()).toEqual(before);
    await store.clearSave();
    expect(storage.getItem(SAVE_KEY)).toBeNull();
    expect(await store.loadGame()).toBeNull();
  });
});
