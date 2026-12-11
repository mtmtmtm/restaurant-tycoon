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
  SaveSupersededError,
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
  it('keeps a replacement campaign across separate IndexedDB connections', async () => {
    const { factory, dbs } = trackingFactory();
    const originalStore = createLocalStore(indexedDbBackend(factory));
    const replacementStore = createLocalStore(indexedDbBackend(factory));
    const original = GameSim.newGame({ seed: 7 });
    const errors: unknown[] = [];
    const stale = new Autosaver(original, originalStore, { onError: (err) => errors.push(err) });
    expect(stale.dispatch({ type: 'open_day' }).ok).toBe(true);
    await stale.flush();

    await replacementStore.clearSave();
    expect(await originalStore.hasSave()).toBe(false);
    await originalStore.saveGame(original);
    expect(await originalStore.hasSave()).toBe(false);
    const replacement = GameSim.newGame({ seed: 42 });
    await replacementStore.saveGame(replacement);
    expect(dbs).toHaveLength(2);

    stale.step(200);
    await stale.flush();
    expect(await replacementStore.readSave()).toMatchObject({ generation: 1, sim: { seed: 42 } });
    expect(stale.lastError).toBeInstanceOf(SaveSupersededError);
    stale.step(200);
    await stale.flush();
    expect(errors).toHaveLength(1);
    await originalStore.saveGame(original);
    expect((await replacementStore.readSave())?.sim.seed).toBe(42);
  });

  it('orders simultaneous New Game commits across connections', async () => {
    const factory = new IDBFactory();
    const first = createLocalStore(indexedDbBackend(factory));
    const second = createLocalStore(indexedDbBackend(factory));
    const a = GameSim.newGame({ seed: 42 });
    const b = GameSim.newGame({ seed: 99 });
    await Promise.all([first.replaceGame(a), second.replaceGame(b)]);
    const latest = (await first.readSave())!;
    expect(latest.generation).toBe(2);
    await Promise.all([first.saveGame(a), second.saveGame(b)]);
    expect((await first.readSave())?.sim.seed).toBe(latest.sim.seed);
  });

  it('checks the shared generation when a tab only has localStorage', async () => {
    const factory = new IDBFactory();
    const storage = new MemoryStorage();
    const primary = createLocalStore(await openSaveBackend({ indexedDB: factory, localStorage: storage }), { now: () => 50 });
    const fallback = createLocalStore(localStorageBackend(storage), { now: () => 100 });
    const old = GameSim.newGame({ seed: 7 });
    await fallback.replaceGame(old);
    await primary.replaceGame(GameSim.newGame({ seed: 42 }));
    await fallback.saveGame(old);
    expect(await fallback.hasSave()).toBe(false);
    expect(await primary.readSave()).toMatchObject({ generation: 2, sim: { seed: 42 } });

    await fallback.replaceGame(GameSim.newGame({ seed: 99 }));
    await primary.saveGame(GameSim.newGame({ seed: 42 }));
    expect(await primary.readSave()).toMatchObject({ generation: 3, sim: { seed: 99 } });
  });

  it('a queued autosave does not recreate a cleared save', async () => {
    const store = createLocalStore(memoryBackend());
    const sim = GameSim.newGame({ seed: 3 });
    const saver = new Autosaver(sim, store);
    saver.dispatch({ type: 'open_day' }); // queues a save
    await store.clearSave();
    await saver.flush();
    expect(await store.hasSave()).toBe(false);
  });

  it('an in-flight write (already inside the backend) lands before the clear', async () => {
    const inner = memoryBackend();
    const order: string[] = [];
    let entered!: () => void;
    const writeStarted = new Promise<void>((r) => { entered = r; });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let gated = true;
    const slow: SaveBackend = {
      kind: 'memory',
      read: (k) => inner.read(k),
      write: async (k, v) => {
        order.push('write-start');
        if (gated) {
          gated = false;
          entered();
          await gate;
        }
        await inner.write(k, v);
        order.push('write-finish');
      },
      remove: async (k) => { order.push('remove'); await inner.remove(k); },
    };
    const store = createLocalStore(slow);
    const sim = GameSim.newGame({ seed: 3 });
    const saver = new Autosaver(sim, store);
    saver.dispatch({ type: 'open_day' });
    saver.step(1);
    saver.saveNow();
    await writeStarted; // the write is now running inside the backend
    expect(order).toEqual(['write-start']);
    const cleared = store.clearSave();
    release();
    await saver.flush();
    await cleared;
    expect(order.slice(0, 2)).toEqual(['write-start', 'write-finish']);
    expect(order.at(-1)).toBe('remove');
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

describe('task 11 fix-2: fractional id counters', () => {
  it('a starter envelope whose only change is ids.counters.party = 0.5 is rejected; live sim unchanged', async () => {
    const env: Json = JSON.parse(JSON.stringify(createLocalStore(memoryBackend(), { now: () => 5 }).envelopeFor(GameSim.newGame({ seed: 3 }))));
    env.sim.ids.counters.party = 0.5;
    const text = JSON.stringify(env);
    expect(() => parseSave(text)).toThrow(SaveRejectedError);

    const storage = new MemoryStorage();
    storage.setItem(SAVE_KEY, text);
    const store = createLocalStore(localStorageBackend(storage));
    const live = GameSim.newGame({ seed: 1 });
    const before = JSON.stringify(live.serialize());
    await expect(store.loadInto(live)).rejects.toBeInstanceOf(SaveRejectedError);
    await expect(store.loadGame()).rejects.toBeInstanceOf(SaveRejectedError);
    expect(JSON.stringify(live.serialize())).toBe(before);
    expect(() => live.load(env.sim)).toThrow(/ids\.counters\.party/);
    expect(JSON.stringify(live.serialize())).toBe(before);
  });

  it('rejects other non-integer counters (fraction on any prefix, negative fraction)', () => {
    const live = GameSim.newGame({ seed: 2 });
    const before = JSON.stringify(live.serialize());
    for (const [prefix, n] of [['staff', 4.25], ['order', 1e-9], ['restaurant', 1.5], ['party', -0.5]] as const) {
      const s = JSON.parse(before);
      s.ids.counters[prefix] = n;
      expect(() => live.load(s)).toThrow(/ids\.counters/);
      expect(JSON.stringify(live.serialize())).toBe(before);
    }
  });

  it('missing optional counters still load', () => {
    const s: Json = GameSim.newGame({ seed: 2 }).serialize();
    delete s.ids.counters.party;
    const sim = GameSim.newGame({ seed: 9 });
    sim.load(s as any);
    expect(sim.ids.counters.party).toBeUndefined();
  });

  it('oversized integer counters still load and saturate (fail closed on mint, not on load)', () => {
    const s: Json = GameSim.newGame({ seed: 2 }).serialize();
    s.ids.counters.party = 2 ** 60;
    s.ids.counters.staff = 2 ** 60;
    const sim = GameSim.newGame({ seed: 9 });
    sim.load(s as any);
    expect(sim.ids.counters.party).toBe(Number.MAX_SAFE_INTEGER);
    expect(sim.ids.counters.staff).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('a mid-service save with a fractional party counter cannot reach play (no throw on arrival)', async () => {
    const env = validEnvelope();
    env.sim.ids.counters.party = 0.5;
    const storage = new MemoryStorage();
    storage.setItem(SAVE_KEY, JSON.stringify(env));
    const live = GameSim.newGame({ seed: 1 });
    await expect(createLocalStore(localStorageBackend(storage)).loadInto(live)).rejects.toBeInstanceOf(SaveRejectedError);
    live.dispatch({ type: 'open_day' });
    expect(() => live.step(2000)).not.toThrow();
  });
});

/** localStorage stand-in whose removeItem can be made to throw. */
class FlakyRemoveStorage extends MemoryStorage {
  failRemove = false;
  override removeItem(key: string): void {
    if (this.failRemove) throw new Error('removeItem failed');
    super.removeItem(key);
  }
}

describe('task 11 fix-2: newer IndexedDB save wins over a stale fallback copy', () => {
  it('cleanup failure after a successful IndexedDB write: loads the newer save now and after reopening', async () => {
    const real = new IDBFactory();
    const storage = new FlakyRemoveStorage();
    const older = GameSim.newGame({ seed: 1 });
    await createLocalStore(localStorageBackend(storage), { now: () => 100 }).saveGame(older);

    const newer = GameSim.newGame({ seed: 1 });
    newer.dispatch({ type: 'open_day' });
    newer.step(4);
    const store = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }), { now: () => 200 });
    storage.failRemove = true;
    await store.saveGame(newer);
    storage.failRemove = false;
    expect(store.backend.kind).toBe('indexeddb');
    expect(JSON.parse(await indexedDbBackend(real).read(SAVE_KEY) as string).savedAt).toBe(200);

    expect((await store.readSave())!.savedAt).toBe(200);
    expect((await store.loadGame())!.serialize()).toEqual(newer.serialize());

    const reopened = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }));
    expect((await reopened.readSave())!.savedAt).toBe(200);
    expect((await reopened.loadGame())!.serialize()).toEqual(newer.serialize());
  });

  it('the newer save still wins while the stale copy cannot be removed at all', async () => {
    const real = new IDBFactory();
    const storage = new FlakyRemoveStorage();
    await createLocalStore(localStorageBackend(storage), { now: () => 100 }).saveGame(GameSim.newGame({ seed: 1 }));
    storage.failRemove = true;
    const store = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }), { now: () => 200 });
    const newer = GameSim.newGame({ seed: 5 });
    await store.saveGame(newer);
    expect((await store.readSave())!.savedAt).toBe(200);
    const reopened = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }));
    expect((await reopened.loadGame())!.serialize()).toEqual(newer.serialize());
  });

  it('a stale fallback copy is kept on read and cleaned up by the next successful primary save (fix-4)', async () => {
    const real = new IDBFactory();
    const storage = new FlakyRemoveStorage();
    await createLocalStore(localStorageBackend(storage), { now: () => 100 }).saveGame(GameSim.newGame({ seed: 1 }));
    let clock = 200;
    const store = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }), { now: () => clock });
    storage.failRemove = true;
    await store.saveGame(GameSim.newGame({ seed: 5 }));
    storage.failRemove = false;
    expect(storage.getItem(SAVE_KEY)).not.toBeNull();
    expect((await store.readSave())!.savedAt).toBe(200);
    expect(storage.getItem(SAVE_KEY)).not.toBeNull(); // reads never delete
    clock = 300;
    await store.saveGame(GameSim.newGame({ seed: 5 }));
    expect(storage.getItem(SAVE_KEY)).toBeNull();
    expect((await store.readSave())!.savedAt).toBe(300);
  });

  it('a strictly newer fallback copy still wins over an older IndexedDB save', async () => {
    const real = new IDBFactory();
    const storage = new MemoryStorage();
    await createLocalStore(indexedDbBackend(real), { now: () => 100 }).saveGame(GameSim.newGame({ seed: 1 }));
    const newer = GameSim.newGame({ seed: 1 });
    newer.dispatch({ type: 'open_day' });
    await createLocalStore(localStorageBackend(storage), { now: () => 300 }).saveGame(newer);
    const store = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }));
    expect((await store.readSave())!.savedAt).toBe(300);
    expect((await store.loadGame())!.serialize()).toEqual(newer.serialize());
  });
});
