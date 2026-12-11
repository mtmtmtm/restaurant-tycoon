/**
 * Task 11 fix-3 regressions: comparing the IndexedDB and fallback copies
 * never destroys a usable save. Presence checks and plain reads are
 * non-destructive; Continue validates before discarding, recovers a valid
 * fallback when the newer primary copy is corrupt, and never deletes a
 * fallback written while the primary read was pending.
 */
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import {
  createLocalStore,
  indexedDbBackend,
  localStorageBackend,
  memoryBackend,
  openSaveBackend,
  withFallback,
  type SaveBackend,
} from '../../src/persistence/localStore';
import { SaveRejectedError } from '../../src/persistence/migrate';
import { SAVE_KEY } from '../../src/persistence/schema';
import { GameSim } from '../../src/sim/GameSim';
import { MemoryStorage } from './persistFixture';

type Json = Record<string, any>;

function envelopeText(sim: GameSim, savedAt: number, corrupt?: (env: Json) => void): string {
  const env: Json = JSON.parse(JSON.stringify(createLocalStore(memoryBackend(), { now: () => savedAt }).envelopeFor(sim)));
  corrupt?.(env);
  return JSON.stringify(env);
}

const savedAtOf = (text: string | null): number => JSON.parse(text as string).savedAt;

/** Seeds IndexedDB (via a raw backend) and localStorage with the given texts. */
async function seed(real: IDBFactory, storage: MemoryStorage, idbText: string, lsText: string): Promise<void> {
  await indexedDbBackend(real).write(SAVE_KEY, idbText);
  storage.setItem(SAVE_KEY, lsText);
}

/** Wraps a backend so the next `read` waits at a gate the test opens. */
function gatedReads(inner: SaveBackend) {
  let entered!: () => void;
  let release!: () => void;
  const hasEntered = new Promise<void>((r) => { entered = r; });
  const gate = new Promise<void>((r) => { release = r; });
  let armed = true;
  const backend: SaveBackend = {
    kind: inner.kind,
    async read(key) {
      if (!armed) return inner.read(key);
      armed = false;
      const value = await inner.read(key);
      entered();
      await gate;
      return value;
    },
    write: (key, value) => inner.write(key, value),
    remove: (key) => inner.remove(key),
  };
  return { backend, hasEntered, release };
}

describe('task 11 fix-3: a corrupt newer IndexedDB copy does not cost the valid fallback', () => {
  const corruptParty = (env: Json) => { env.sim.ids.counters.party = 0.5; };

  it('hasSave and a plain backend read leave the valid fallback in place', async () => {
    const real = new IDBFactory();
    const storage = new MemoryStorage();
    const good = GameSim.newGame({ seed: 4 });
    const lsText = envelopeText(good, 100);
    await seed(real, storage, envelopeText(GameSim.newGame({ seed: 4 }), 200, corruptParty), lsText);

    const store = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }));
    expect(await store.hasSave()).toBe(true);
    expect(storage.getItem(SAVE_KEY)).toBe(lsText);
    await store.backend.read(SAVE_KEY);
    expect(storage.getItem(SAVE_KEY)).toBe(lsText);
  });

  it('Continue (loadInto / loadGame / readSave) uses the valid fallback and keeps it', async () => {
    const real = new IDBFactory();
    const storage = new MemoryStorage();
    const good = GameSim.newGame({ seed: 4 });
    good.dispatch({ type: 'open_day' });
    good.step(3);
    const lsText = envelopeText(good, 100);
    await seed(real, storage, envelopeText(GameSim.newGame({ seed: 4 }), 200, corruptParty), lsText);

    const store = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }));
    expect(await store.hasSave()).toBe(true);
    expect((await store.readSave())!.savedAt).toBe(100);
    expect(storage.getItem(SAVE_KEY)).toBe(lsText);

    const live = GameSim.newGame({ seed: 9 });
    expect(await store.loadInto(live)).toBe(true);
    expect(live.serialize()).toEqual(good.serialize());
    expect((await store.loadGame())!.serialize()).toEqual(good.serialize());
    expect(storage.getItem(SAVE_KEY)).toBe(lsText);

    // Still recoverable after reopening.
    const reopened = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }));
    expect((await reopened.loadGame())!.serialize()).toEqual(good.serialize());
  });

  it('when every copy is invalid Continue rejects and deletes nothing', async () => {
    const real = new IDBFactory();
    const storage = new MemoryStorage();
    const idbText = envelopeText(GameSim.newGame({ seed: 4 }), 200, corruptParty);
    const lsText = envelopeText(GameSim.newGame({ seed: 4 }), 100, corruptParty);
    await seed(real, storage, idbText, lsText);

    const store = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }));
    const live = GameSim.newGame({ seed: 9 });
    const before = JSON.stringify(live.serialize());
    await expect(store.loadInto(live)).rejects.toBeInstanceOf(SaveRejectedError);
    await expect(store.loadGame()).rejects.toBeInstanceOf(SaveRejectedError);
    expect(JSON.stringify(live.serialize())).toBe(before);
    expect(storage.getItem(SAVE_KEY)).toBe(lsText);
    expect(await indexedDbBackend(real).read(SAVE_KEY)).toBe(idbText);
  });

  it('a valid newer IndexedDB copy still wins and Continue keeps the older fallback (fix-4)', async () => {
    const real = new IDBFactory();
    const storage = new MemoryStorage();
    const newer = GameSim.newGame({ seed: 6 });
    await seed(real, storage, envelopeText(newer, 200), envelopeText(GameSim.newGame({ seed: 1 }), 100));

    const store = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }));
    expect(await store.hasSave()).toBe(true);
    expect(storage.getItem(SAVE_KEY)).not.toBeNull(); // presence check is non-destructive
    expect((await store.loadGame())!.serialize()).toEqual(newer.serialize());
    // Continue never deletes; the next successful IndexedDB save clears it.
    expect(storage.getItem(SAVE_KEY)).not.toBeNull();
  });
});

describe('task 11 fix-3: a fallback written during a pending primary read survives', () => {
  it('Continue gets the newest valid save (300) and does not delete it', async () => {
    const real = new IDBFactory();
    const storage = new MemoryStorage();
    await seed(real, storage, envelopeText(GameSim.newGame({ seed: 2 }), 200), envelopeText(GameSim.newGame({ seed: 1 }), 100));

    const gated = gatedReads(indexedDbBackend(real));
    const store = createLocalStore(withFallback(gated.backend, localStorageBackend(storage)));
    const pending = store.readSave();
    await gated.hasEntered;

    // A second path (another tab on the fallback) saves while the primary read is paused.
    const latest = GameSim.newGame({ seed: 3 });
    latest.dispatch({ type: 'open_day' });
    latest.step(2);
    await createLocalStore(localStorageBackend(storage), { now: () => 300 }).saveGame(latest);
    expect(savedAtOf(storage.getItem(SAVE_KEY))).toBe(300);

    gated.release();
    expect((await pending)!.savedAt).toBe(300);
    expect(savedAtOf(storage.getItem(SAVE_KEY))).toBe(300);
    expect((await store.loadGame())!.serialize()).toEqual(latest.serialize());
    expect(savedAtOf(storage.getItem(SAVE_KEY))).toBe(300);
  });

  it('a fallback replaced after the comparison snapshot is not deleted by the stale cleanup', async () => {
    // The fallback is read, then replaced (by another tab) before cleanup runs:
    // cleanup must only remove the exact older snapshot it compared against.
    const real = new IDBFactory();
    const storage = new MemoryStorage();
    await seed(real, storage, envelopeText(GameSim.newGame({ seed: 2 }), 200), envelopeText(GameSim.newGame({ seed: 1 }), 100));
    const replacement = envelopeText(GameSim.newGame({ seed: 7 }), 150);
    const ls = localStorageBackend(storage);
    let swapped = false;
    const racingSecondary: SaveBackend = {
      kind: ls.kind,
      async read(key) {
        const value = await ls.read(key);
        if (!swapped) {
          swapped = true;
          storage.setItem(SAVE_KEY, replacement); // lands after this snapshot was taken
        }
        return value;
      },
      write: (key, value) => ls.write(key, value),
      remove: (key) => ls.remove(key),
    };
    const store = createLocalStore(withFallback(indexedDbBackend(real), racingSecondary));
    expect((await store.readSave())!.savedAt).toBe(200);
    expect(storage.getItem(SAVE_KEY)).toBe(replacement);
  });
});
