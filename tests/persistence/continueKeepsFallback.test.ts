/**
 * Task 11 fix-4 regressions: Continue never deletes the localStorage
 * fallback. Web Storage has no cross-agent lock, so a get-then-remove can
 * erase a newer save written (by another tab) between the final check and
 * the remove. Stale fallback cleanup happens only after a confirmed
 * IndexedDB write.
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
  type StorageLike,
} from '../../src/persistence/localStore';
import { SAVE_KEY } from '../../src/persistence/schema';
import { GameSim } from '../../src/sim/GameSim';
import { MemoryStorage } from './persistFixture';

function envelopeText(sim: GameSim, savedAt: number): string {
  return JSON.stringify(createLocalStore(memoryBackend(), { now: () => savedAt }).envelopeFor(sim));
}

const savedAtOf = (text: string | null): number => JSON.parse(text as string).savedAt;

async function seed(real: IDBFactory, storage: MemoryStorage, idbText: string, lsText: string): Promise<void> {
  await indexedDbBackend(real).write(SAVE_KEY, idbText);
  storage.setItem(SAVE_KEY, lsText);
}

function latestSim(): GameSim {
  const sim = GameSim.newGame({ seed: 3 });
  sim.dispatch({ type: 'open_day' });
  sim.step(2);
  return sim;
}

describe('task 11 fix-4: Continue never deletes the fallback', () => {
  it('a fallback written after the final check (paused second read) survives Continue', async () => {
    const real = new IDBFactory();
    const storage = new MemoryStorage();
    await seed(real, storage, envelopeText(GameSim.newGame({ seed: 2 }), 200), envelopeText(GameSim.newGame({ seed: 1 }), 100));

    // A fallback backend without removeIf: its second read (the final check
    // before any remove) captures 100, then pauses at a gate.
    const ls = localStorageBackend(storage);
    let reads = 0;
    let entered!: () => void;
    let release!: () => void;
    const hasEntered = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const secondary: SaveBackend = {
      kind: ls.kind,
      async read(key) {
        reads += 1;
        const value = await ls.read(key);
        if (reads === 2) {
          entered();
          await gate;
        }
        return value;
      },
      write: (key, value) => ls.write(key, value),
      remove: (key) => ls.remove(key),
    };

    const store = createLocalStore(withFallback(indexedDbBackend(real), secondary));
    const pending = store.readSave();
    // If Continue never makes a second read there is no check-then-remove gap
    // at all; otherwise write 300 inside that gap.
    await Promise.race([hasEntered, pending]);
    const latest = latestSim();
    await createLocalStore(localStorageBackend(storage), { now: () => 300 }).saveGame(latest);
    release();

    expect((await pending)!.savedAt).toBe(200);
    expect(savedAtOf(storage.getItem(SAVE_KEY))).toBe(300);

    // A fresh store still finds the newest valid save.
    const fresh = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }));
    expect((await fresh.loadGame())!.serialize()).toEqual(latest.serialize());
  });

  it('the built-in localStorage adapter does not lose a write landing between getItem and removeItem', async () => {
    const real = new IDBFactory();
    const inner = new MemoryStorage();
    const latestText = envelopeText(latestSim(), 300);
    await seed(real, inner, envelopeText(GameSim.newGame({ seed: 2 }), 200), envelopeText(GameSim.newGame({ seed: 1 }), 100));

    // Models another tab writing 300 right after any getItem past the first
    // (the compare step), i.e. before a following removeItem.
    let gets = 0;
    const probe: StorageLike = {
      getItem(key) {
        const value = inner.getItem(key);
        if (key === SAVE_KEY && ++gets === 2) inner.setItem(key, latestText);
        return value;
      },
      setItem: (key, value) => inner.setItem(key, value),
      removeItem: (key) => inner.removeItem(key),
    };

    const store = createLocalStore(withFallback(indexedDbBackend(real), localStorageBackend(probe)));
    const live = GameSim.newGame({ seed: 9 });
    expect(await store.loadInto(live)).toBe(true);
    expect(await store.loadGame()).not.toBeNull();
    if (gets < 2) inner.setItem(SAVE_KEY, latestText);
    expect(inner.getItem(SAVE_KEY)).toBe(latestText);
  });

  it('an older valid fallback is kept by Continue and cleared by the next successful IndexedDB save', async () => {
    const real = new IDBFactory();
    const storage = new MemoryStorage();
    const newer = GameSim.newGame({ seed: 6 });
    const lsText = envelopeText(GameSim.newGame({ seed: 1 }), 100);
    await seed(real, storage, envelopeText(newer, 200), lsText);

    const store = createLocalStore(await openSaveBackend({ indexedDB: real, localStorage: storage }), { now: () => 400 });
    expect((await store.loadGame())!.serialize()).toEqual(newer.serialize());
    expect(storage.getItem(SAVE_KEY)).toBe(lsText); // Continue deletes nothing

    await store.saveGame(newer);
    expect(storage.getItem(SAVE_KEY)).toBeNull(); // cleared after the confirmed primary write
    expect(savedAtOf(await indexedDbBackend(real).read(SAVE_KEY))).toBe(400);
  });
});
