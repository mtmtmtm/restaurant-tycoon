import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { Autosaver } from '../../src/persistence/autosave';
import { NoopCloudSync } from '../../src/persistence/cloudSyncStub';
import {
  createLocalStore,
  indexedDbBackend,
  localStorageBackend,
  memoryBackend,
  openSaveBackend,
  type SaveBackend,
} from '../../src/persistence/localStore';
import { SaveRejectedError } from '../../src/persistence/migrate';
import { SAVE_FORMAT, SAVE_KEY, SAVE_VERSION } from '../../src/persistence/schema';
import { GameSim } from '../../src/sim/GameSim';
import { stepUntil } from '../sim/serviceFixture';
import { MemoryStorage, midServiceSim } from './persistFixture';

const N = 600;

function economySlice(sim: GameSim) {
  const s = sim.serialize();
  return {
    cash: s.empire.cash,
    rep: s.empire.sharedReputation,
    orders: s.service.orders,
    parties: s.service.parties,
    ledger: s.ledger,
    inventory: Object.values(s.empire.restaurants).map((r) => r.inventory),
  };
}

describe('mid-service save/load parity', () => {
  for (const kind of ['indexeddb', 'localStorage'] as const) {
    it(`loads a mid-service save (${kind}) and continues identically to an uninterrupted twin`, async () => {
      const backend: SaveBackend = kind === 'indexeddb'
        ? indexedDbBackend(new IDBFactory())
        : localStorageBackend(new MemoryStorage());
      const store = createLocalStore(backend, { now: () => 1234 });

      const saved = midServiceSim();
      const twin = midServiceSim();
      expect(saved.serialize()).toEqual(twin.serialize());
      const cashAtSave = saved.empire.cash;
      const ordersAtSave = Object.keys(saved.service.orders).sort();

      await store.saveGame(saved);
      const loaded = await store.loadGame();
      expect(loaded).not.toBeNull();
      // Loading books nothing: same cash, same orders, no extra effects.
      expect(loaded!.empire.cash).toBe(cashAtSave);
      expect(Object.keys(loaded!.service.orders).sort()).toEqual(ordersAtSave);
      expect(loaded!.serialize()).toEqual(twin.serialize());

      loaded!.step(N);
      twin.step(N);
      expect(economySlice(loaded!)).toEqual(economySlice(twin));
      expect(loaded!.serialize()).toEqual(twin.serialize());

      // Through the end of the day: wages charged once, same summary.
      stepUntil(loaded!, () => loaded!.phase === 'summary', 40_000);
      stepUntil(twin, () => twin.phase === 'summary', 40_000);
      expect(loaded!.serialize().lastSummary).toEqual(twin.serialize().lastSummary);
      expect(loaded!.empire.cash).toBe(twin.empire.cash);
      expect(loaded!.serialize()).toEqual(twin.serialize());
    });
  }

  it('saving does not perturb the sim that was saved', async () => {
    const store = createLocalStore(memoryBackend());
    const a = midServiceSim();
    const b = midServiceSim();
    for (let i = 0; i < 5; i++) {
      await store.saveGame(a);
      a.step(50);
      b.step(50);
    }
    expect(a.serialize()).toEqual(b.serialize());
  });

  it('accepts a raw state as well as a sim', async () => {
    const store = createLocalStore(memoryBackend());
    const sim = midServiceSim();
    await store.saveGame(sim.serialize());
    expect((await store.loadGame())!.serialize()).toEqual(sim.serialize());
  });
});

describe('local store', () => {
  it('writes a versioned envelope', async () => {
    const storage = new MemoryStorage();
    const store = createLocalStore(localStorageBackend(storage), { now: () => 42 });
    const sim = GameSim.newGame({ seed: 1 });
    await store.saveGame(sim);
    const raw = JSON.parse(storage.getItem(SAVE_KEY)!);
    expect(raw.format).toBe(SAVE_FORMAT);
    expect(raw.saveVersion).toBe(SAVE_VERSION);
    expect(raw.savedAt).toBe(42);
    expect(raw.sim).toEqual(sim.serialize());
  });

  it('returns null with no save; clearSave removes it (indexeddb and localStorage)', async () => {
    for (const backend of [indexedDbBackend(new IDBFactory()), localStorageBackend(new MemoryStorage())]) {
      const store = createLocalStore(backend);
      expect(await store.hasSave()).toBe(false);
      expect(await store.loadGame()).toBeNull();
      await store.saveGame(GameSim.newGame({ seed: 1 }));
      expect(await store.hasSave()).toBe(true);
      await store.clearSave();
      expect(await store.hasSave()).toBe(false);
      expect(await store.loadGame()).toBeNull();
    }
  });

  it('a later save replaces the earlier one', async () => {
    const store = createLocalStore(indexedDbBackend(new IDBFactory()));
    const sim = midServiceSim();
    await store.saveGame(sim);
    sim.step(20);
    await store.saveGame(sim);
    expect((await store.loadGame())!.tick).toBe(sim.tick);
  });

  it('IndexedDB data survives a new connection on the same factory', async () => {
    const factory = new IDBFactory();
    const sim = midServiceSim();
    await createLocalStore(indexedDbBackend(factory)).saveGame(sim);
    const reopened = await createLocalStore(indexedDbBackend(factory)).loadGame();
    expect(reopened!.serialize()).toEqual(sim.serialize());
  });

  it('loadInto fails closed on a corrupt save and leaves the live game alone', async () => {
    const storage = new MemoryStorage();
    const store = createLocalStore(localStorageBackend(storage));
    const live = midServiceSim();
    const before = live.serialize();
    storage.setItem(SAVE_KEY, '{not json');
    await expect(store.loadInto(live)).rejects.toBeInstanceOf(SaveRejectedError);
    await expect(store.loadGame()).rejects.toBeInstanceOf(SaveRejectedError);
    expect(live.serialize()).toEqual(before);
    // Rejecting does not delete the player's data.
    expect(storage.getItem(SAVE_KEY)).toBe('{not json');
  });

  it('loadInto replaces the live game with the saved one', async () => {
    const store = createLocalStore(memoryBackend());
    const saved = midServiceSim();
    await store.saveGame(saved);
    const live = GameSim.newGame({ seed: 99 });
    expect(await store.loadInto(live)).toBe(true);
    expect(live.serialize()).toEqual(saved.serialize());
  });
});

describe('backend selection', () => {
  it('prefers IndexedDB when it opens', async () => {
    const backend = await openSaveBackend({ indexedDB: new IDBFactory(), localStorage: new MemoryStorage() });
    expect(backend.kind).toBe('indexeddb');
  });

  it('falls back to localStorage when IndexedDB is missing or fails to open', async () => {
    const storage = new MemoryStorage();
    expect((await openSaveBackend({ localStorage: storage })).kind).toBe('localStorage');
    const broken = { open: () => { throw new Error('SecurityError'); } } as unknown as IDBFactory;
    const backend = await openSaveBackend({ indexedDB: broken, localStorage: storage });
    expect(backend.kind).toBe('localStorage');
    const store = createLocalStore(backend);
    const sim = GameSim.newGame({ seed: 5 });
    await store.saveGame(sim);
    expect(storage.writes).toBe(1);
    expect((await store.loadGame())!.serialize()).toEqual(sim.serialize());
  });

  it('falls back to memory when nothing is available', async () => {
    expect((await openSaveBackend({})).kind).toBe('memory');
  });
});

describe('autosave', () => {
  it('saves on phase change and every autosaveEveryTicks during service', async () => {
    const storage = new MemoryStorage();
    const store = createLocalStore(localStorageBackend(storage));
    const sim = GameSim.newGame({ seed: 3 });
    const saver = new Autosaver(sim, store);

    // Prep command: meaningful change → save.
    expect(saver.dispatch({ type: 'set_schedule', openTick: 0, closeTick: BALANCE.tickHz * 90 })).toEqual({ ok: true });
    await saver.flush();
    expect(storage.writes).toBe(1);

    // A rejected command saves nothing.
    expect(saver.dispatch({ type: 'close_day' }).ok).toBe(false);
    await saver.flush();
    expect(storage.writes).toBe(1);

    // Phase change prep → service.
    saver.dispatch({ type: 'open_day' });
    await saver.flush();
    expect(storage.writes).toBe(2);
    expect((await store.loadGame())!.phase).toBe('service');

    saver.step(BALANCE.autosaveEveryTicks - 1);
    await saver.flush();
    expect(storage.writes).toBe(2);
    saver.step(1);
    await saver.flush();
    expect(storage.writes).toBe(3);
    expect((await store.loadGame())!.tick).toBe(sim.tick);
    saver.step(BALANCE.autosaveEveryTicks * 2);
    await saver.flush();
    expect(storage.writes).toBe(5);

  });

  it('saves on the exact tick the phase changes', async () => {
    const store = createLocalStore(memoryBackend());
    const sim = GameSim.newGame({ seed: 3 });
    const saver = new Autosaver(sim, store);
    saver.dispatch({ type: 'set_schedule', openTick: 0, closeTick: BALANCE.tickHz * 30 });
    saver.dispatch({ type: 'open_day' });
    const seen: string[] = [];
    for (let i = 0; i < 40_000 && sim.phase !== 'summary'; i++) {
      const before = sim.phase;
      saver.step();
      if (sim.phase !== before) {
        await saver.flush();
        const saved = (await store.loadGame())!;
        expect(saved.phase).toBe(sim.phase);
        expect(saved.tick).toBe(sim.tick);
        seen.push(sim.phase);
      }
    }
    expect(seen).toEqual(['closing', 'summary']);
  });

  it('an autosaved run matches an un-saved twin, and the last autosave resumes identically', async () => {
    const store = createLocalStore(indexedDbBackend(new IDBFactory()));
    const sim = GameSim.newGame({ seed: 4 });
    const twin = GameSim.newGame({ seed: 4 });
    const saver = new Autosaver(sim, store);
    const schedule = { type: 'set_schedule', openTick: 0, closeTick: BALANCE.tickHz * 90 } as const;
    saver.dispatch(schedule);
    twin.dispatch(schedule);
    saver.dispatch({ type: 'open_day' });
    twin.dispatch({ type: 'open_day' });
    saver.step(BALANCE.autosaveEveryTicks * 3 + 17);
    twin.step(BALANCE.autosaveEveryTicks * 3 + 17);
    await saver.flush();
    expect(sim.serialize()).toEqual(twin.serialize());

    const resumed = (await store.loadGame())!;
    expect(resumed.tick).toBe(BALANCE.autosaveEveryTicks * 3); // last cadence save
    const fresh = GameSim.newGame({ seed: 4 });
    fresh.dispatch({ type: 'set_schedule', openTick: 0, closeTick: BALANCE.tickHz * 90 });
    fresh.dispatch({ type: 'open_day' });
    fresh.step(resumed.tick - fresh.tick);
    expect(resumed.serialize()).toEqual(fresh.serialize());
  });

  it('storage failures are reported, not thrown into the game loop', async () => {
    const failing: SaveBackend = {
      kind: 'memory',
      read: async () => null,
      write: async () => { throw new Error('QuotaExceededError'); },
      remove: async () => {},
    };
    const errors: unknown[] = [];
    const sim = GameSim.newGame({ seed: 1 });
    const saver = new Autosaver(sim, createLocalStore(failing), { onError: (e) => errors.push(e) });
    expect(() => saver.dispatch({ type: 'open_day' })).not.toThrow();
    await saver.flush();
    expect(errors).toHaveLength(1);
    expect(saver.lastError).toBeInstanceOf(Error);
  });
});

describe('cloud sync stub', () => {
  it('is a disabled no-op', async () => {
    const cloud = new NoopCloudSync();
    expect(cloud.enabled).toBe(false);
    expect(await cloud.status()).toEqual({ state: 'disabled' });
    expect(await cloud.pull()).toBeNull();
    expect(await cloud.push({ format: SAVE_FORMAT, saveVersion: SAVE_VERSION, savedAt: 0, generation: 0, sim: GameSim.newGame({ seed: 1 }).serialize() }))
      .toEqual({ ok: false, reason: 'cloud sync is not available' });
  });
});
