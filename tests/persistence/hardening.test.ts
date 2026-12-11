/**
 * Task 11 fix-1 regressions: corrupt-save rejection, same-session IndexedDB
 * recovery, clear vs queued autosave ordering, and a throwing `onError`.
 */
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { Autosaver } from '../../src/persistence/autosave';
import {
  createLocalStore,
  indexedDbBackend,
  localStorageBackend,
  memoryBackend,
  openSaveBackend,
  type SaveBackend,
} from '../../src/persistence/localStore';
import { parseSave, SaveRejectedError } from '../../src/persistence/migrate';
import { SAVE_KEY } from '../../src/persistence/schema';
import { GameSim } from '../../src/sim/GameSim';
import { MemoryStorage, midServiceSim } from './persistFixture';

type Json = Record<string, any>;

function validEnvelope(): Json {
  const store = createLocalStore(memoryBackend(), { now: () => 7 });
  return JSON.parse(JSON.stringify(store.envelopeFor(midServiceSim())));
}

const corruptions: [string, (sim: Json) => void][] = [
  ['tick is a string', (s) => { s.tick = 'oops'; }],
  ['tick is negative', (s) => { s.tick = -1; }],
  ['tick is fractional', (s) => { s.tick = 1.5; }],
  ['day is a string', (s) => { s.day = '2'; }],
  ['day is zero', (s) => { s.day = 0; }],
  ['phase is unknown', (s) => { s.phase = 'brunch'; }],
  ['phase is missing', (s) => { delete s.phase; }],
  ['seed is a string', (s) => { s.seed = '3'; }],
  ['cash is a string', (s) => { s.empire.cash = '100'; }],
  ['cash is null (NaN in JSON)', (s) => { s.empire.cash = null; }],
  ['reputation is a string', (s) => { s.empire.sharedReputation = 'high'; }],
  ['rngState is a string', (s) => { s.rngState = 'abc'; }],
  ['rngState is negative', (s) => { s.rngState = -5; }],
  ['rngState is past uint32', (s) => { s.rngState = 2 ** 32; }],
  ['rngState is fractional', (s) => { s.rngState = 0.5; }],
  ['activeRestaurantId is unknown', (s) => { s.empire.activeRestaurantId = 'restaurant_999'; }],
  ['activeRestaurantId is a number', (s) => { s.empire.activeRestaurantId = 1; }],
  ['an id counter is a string', (s) => { s.ids.counters.staff = '4'; }],
];

describe('structurally corrupt saves are rejected', () => {
  for (const [name, corrupt] of corruptions) {
    it(`${name}: parse rejects and loadInto leaves the live sim byte-identical`, async () => {
      const env = validEnvelope();
      corrupt(env.sim);
      const text = JSON.stringify(env);
      expect(() => parseSave(text)).toThrow(SaveRejectedError);

      const storage = new MemoryStorage();
      storage.setItem(SAVE_KEY, text);
      const store = createLocalStore(localStorageBackend(storage));
      const live = GameSim.newGame({ seed: 11 });
      live.dispatch({ type: 'open_day' });
      live.step(13);
      const before = JSON.stringify(live.serialize());
      await expect(store.loadInto(live)).rejects.toBeInstanceOf(SaveRejectedError);
      await expect(store.loadGame()).rejects.toBeInstanceOf(SaveRejectedError);
      expect(JSON.stringify(live.serialize())).toBe(before);
      // Still steps normally (tick stays numeric).
      live.step(1);
      expect(typeof live.tick).toBe('number');
    });
  }

  it('a prep-phase save (no day clock) with tick "oops" or a bad phase is rejected', async () => {
    const prep = createLocalStore(memoryBackend()).envelopeFor(GameSim.newGame({ seed: 4 }));
    for (const corrupt of [(s: Json) => { s.tick = 'oops'; }, (s: Json) => { s.phase = 'brunch'; }]) {
      const env: Json = JSON.parse(JSON.stringify(prep));
      corrupt(env.sim);
      const storage = new MemoryStorage();
      storage.setItem(SAVE_KEY, JSON.stringify(env));
      const live = GameSim.newGame({ seed: 11 });
      const before = JSON.stringify(live.serialize());
      await expect(createLocalStore(localStorageBackend(storage)).loadInto(live)).rejects.toBeInstanceOf(SaveRejectedError);
      expect(JSON.stringify(live.serialize())).toBe(before);
    }
  });

  it('GameSim.load itself fails closed on bad scalars', () => {
    const live = GameSim.newGame({ seed: 2 });
    const before = JSON.stringify(live.serialize());
    for (const [, corrupt] of corruptions) {
      const s = JSON.parse(before);
      corrupt(s);
      expect(() => live.load(s)).toThrow();
      expect(JSON.stringify(live.serialize())).toBe(before);
    }
  });

  it('a valid envelope still loads (control)', () => {
    const env = validEnvelope();
    expect(parseSave(JSON.stringify(env)).sim).toEqual(env.sim);
  });
});

/** A real fake-indexeddb factory that records every connection it opens. */
function trackingFactory(opts: { failOpensAfter?: number } = {}) {
  const real = new IDBFactory();
  const dbs: IDBDatabase[] = [];
  let opens = 0;
  const factory = {
    open(name: string, version?: number) {
      opens += 1;
      if (opts.failOpensAfter !== undefined && opens > opts.failOpensAfter) {
        throw new Error('SecurityError: storage disabled');
      }
      const req = real.open(name, version);
      req.addEventListener('success', () => dbs.push(req.result));
      return req;
    },
  } as unknown as IDBFactory;
  return { factory, dbs, opens: () => opens };
}

describe('IndexedDB failure after startup', () => {
  it('the IndexedDB backend reopens a closed connection', async () => {
    const t = trackingFactory();
    const store = createLocalStore(indexedDbBackend(t.factory));
    const sim = GameSim.newGame({ seed: 1 });
    await store.saveGame(sim);
    expect(t.dbs).toHaveLength(1);
    t.dbs[0]!.close();

    sim.dispatch({ type: 'open_day' });
    await store.saveGame(sim);
    expect((await store.loadGame())!.serialize()).toEqual(sim.serialize());
    t.dbs.at(-1)!.close();
    await store.clearSave();
    expect(await store.hasSave()).toBe(false);
  });

  it('the selected store falls back to localStorage when IndexedDB stays broken', async () => {
    const t = trackingFactory({ failOpensAfter: 1 });
    const storage = new MemoryStorage();
    const backend = await openSaveBackend({ indexedDB: t.factory, localStorage: storage });
    expect(backend.kind).toBe('indexeddb');
    const store = createLocalStore(backend);
    const sim = GameSim.newGame({ seed: 1 });
    await store.saveGame(sim);
    expect(storage.getItem(SAVE_KEY)).toBeNull();

    t.dbs[0]!.close(); // reopen also fails → localStorage
    sim.dispatch({ type: 'open_day' });
    sim.step(5);
    await store.saveGame(sim);
    expect(storage.getItem(SAVE_KEY)).not.toBeNull();
    expect(store.backend.kind).toBe('localStorage');
    expect((await store.loadGame())!.serialize()).toEqual(sim.serialize());
    await store.clearSave();
    expect(await store.hasSave()).toBe(false);
    expect(storage.getItem(SAVE_KEY)).toBeNull();
  });

  it('a newer localStorage fallback copy wins over an older IndexedDB save next session', async () => {
    const real = new IDBFactory();
    const storage = new MemoryStorage();
    const older = GameSim.newGame({ seed: 1 });
    await createLocalStore(indexedDbBackend(real)).saveGame(older);
    // A session where IndexedDB was unavailable wrote to localStorage.
    const newer = GameSim.newGame({ seed: 1 });
    newer.dispatch({ type: 'open_day' });
    await createLocalStore(localStorageBackend(storage)).saveGame(newer);

    const store = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }));
    expect((await store.loadGame())!.serialize()).toEqual(newer.serialize());
    // Writing to IndexedDB again retires the fallback copy.
    newer.step(3);
    await store.saveGame(newer);
    expect(storage.getItem(SAVE_KEY)).toBeNull();
    expect((await store.loadGame())!.serialize()).toEqual(newer.serialize());
  });
});

describe('clearSave vs queued autosave', () => {
  it('a queued autosave does not recreate a cleared save', async () => {
    const store = createLocalStore(memoryBackend());
    const sim = GameSim.newGame({ seed: 3 });
    const saver = new Autosaver(sim, store);
    saver.dispatch({ type: 'open_day' }); // queues a save
    await store.clearSave();
    await saver.flush();
    expect(await store.hasSave()).toBe(false);
  });

  it('with a slow backend, an in-flight write lands before the clear', async () => {
    const inner = memoryBackend();
    const slow: SaveBackend = {
      kind: 'memory',
      read: (k) => inner.read(k),
      write: async (k, v) => { await new Promise((r) => setTimeout(r, 5)); await inner.write(k, v); },
      remove: (k) => inner.remove(k),
    };
    const store = createLocalStore(slow);
    const sim = GameSim.newGame({ seed: 3 });
    const saver = new Autosaver(sim, store);
    saver.dispatch({ type: 'open_day' });
    saver.step(1);
    saver.saveNow();
    const cleared = store.clearSave();
    await saver.flush();
    await cleared;
    expect(await store.hasSave()).toBe(false);

    // Saves after the clear still work.
    saver.saveNow();
    await saver.flush();
    expect((await store.loadGame())!.tick).toBe(sim.tick);
  });
});

describe('autosave onError', () => {
  it('a throwing onError does not stall later saves', async () => {
    let calls = 0;
    const inner = memoryBackend();
    const flaky: SaveBackend = {
      kind: 'memory',
      read: (k) => inner.read(k),
      write: async (k, v) => {
        calls += 1;
        if (calls === 1) throw new Error('QuotaExceededError');
        await inner.write(k, v);
      },
      remove: (k) => inner.remove(k),
    };
    const store = createLocalStore(flaky);
    const sim = GameSim.newGame({ seed: 1 });
    const saver = new Autosaver(sim, store, { onError: () => { throw new Error('observer blew up'); } });
    saver.dispatch({ type: 'open_day' });
    await expect(saver.flush()).resolves.toBeUndefined();
    saver.step(1);
    saver.saveNow();
    await expect(saver.flush()).resolves.toBeUndefined();
    expect(calls).toBe(2);
    expect((await store.loadGame())!.tick).toBe(sim.tick);
  });
});
