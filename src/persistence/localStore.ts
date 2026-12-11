/**
 * Local save storage: IndexedDB first, `localStorage` fallback, memory last.
 *
 * A backend stores opaque strings (the JSON of a `SaveEnvelope`) by key, so
 * every backend holds byte-identical saves and the format lives in one place
 * (`schema.ts` / `migrate.ts`). Backends take their `IDBFactory` / `Storage`
 * as arguments, so tests run in Node with `fake-indexeddb` or a stub.
 *
 * No React or Three imports; touches `indexedDB` / `localStorage` only here.
 */

import { GameSim } from '../sim/GameSim';
import type { SimStateJSON } from '../sim/types';
import { parseSave } from './migrate';
import { createEnvelope, SAVE_KEY, type SaveEnvelope } from './schema';

export type BackendKind = 'indexeddb' | 'localStorage' | 'memory';

export interface SaveBackend {
  readonly kind: BackendKind;
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const DB_NAME = 'restaurant-tycoon';
const DB_STORE = 'saves';
const IDB_OPEN_TIMEOUT_MS = 3000;

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function openDb(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    // A blocked or never-answering open must not hang Continue forever.
    const timer = setTimeout(() => finish(() => reject(new Error('IndexedDB open timed out'))), IDB_OPEN_TIMEOUT_MS);
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(name, 1);
    } catch (err) {
      finish(() => reject(err));
      return;
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      if (settled) {
        db.close();
        return;
      }
      finish(() => resolve(db));
    };
    req.onerror = () => finish(() => reject(req.error ?? new Error('IndexedDB open failed')));
    req.onblocked = () => finish(() => reject(new Error('IndexedDB open blocked')));
  });
}

/**
 * IndexedDB backend. The database opens on first use (or via
 * `openSaveBackend`). A connection that closes or fails later (browser
 * closed it, version change, storage evicted) is dropped and each operation
 * retries once on a fresh connection; if that also fails the error reaches
 * the caller (`openSaveBackend` then switches to its fallback).
 */
export function indexedDbBackend(factory: IDBFactory, dbName = DB_NAME): SaveBackend & { ready(): Promise<void> } {
  let db: Promise<IDBDatabase> | null = null;
  const drop = (stale: Promise<IDBDatabase>) => {
    if (db !== stale) return;
    db = null;
    stale.then((d) => d.close(), () => {});
  };
  const conn = (): Promise<IDBDatabase> => {
    if (db) return db;
    const opening: Promise<IDBDatabase> = openDb(factory, dbName).then(
      (d) => {
        d.onclose = () => drop(opening);
        d.onversionchange = () => drop(opening);
        return d;
      },
      (err: unknown) => {
        if (db === opening) db = null; // allow a retry later
        throw err;
      },
    );
    db = opening;
    return opening;
  };
  const runOn = async (database: IDBDatabase, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<unknown> => {
    const tx = database.transaction(DB_STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
    // Both awaited together, so a failed request cannot leave an unhandled rejection.
    const [value] = await Promise.all([request(op(tx.objectStore(DB_STORE))), done]);
    return value;
  };
  const attempt = async (mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<unknown> => {
    const current = conn();
    try {
      return await runOn(await current, mode, op);
    } catch (err) {
      drop(current);
      throw err;
    }
  };
  const run = async (mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<unknown> => {
    try {
      return await attempt(mode, op);
    } catch {
      return attempt(mode, op); // once more on a fresh connection
    }
  };
  return {
    kind: 'indexeddb',
    async ready() {
      await conn();
    },
    async read(key) {
      const value = await run('readonly', (s) => s.get(key));
      return typeof value === 'string' ? value : null;
    },
    async write(key, value) {
      await run('readwrite', (s) => s.put(value, key));
    },
    async remove(key) {
      await run('readwrite', (s) => s.delete(key));
    },
  };
}

export function localStorageBackend(storage: StorageLike): SaveBackend {
  return {
    kind: 'localStorage',
    async read(key) {
      return storage.getItem(key);
    },
    async write(key, value) {
      storage.setItem(key, value);
    },
    async remove(key) {
      storage.removeItem(key);
    },
  };
}

/** Lost on reload: only when neither IndexedDB nor localStorage is usable. */
export function memoryBackend(): SaveBackend {
  const map = new Map<string, string>();
  return {
    kind: 'memory',
    async read(key) {
      return map.get(key) ?? null;
    },
    async write(key, value) {
      map.set(key, value);
    },
    async remove(key) {
      map.delete(key);
    },
  };
}

export interface StorageEnv {
  indexedDB?: IDBFactory;
  localStorage?: StorageLike;
}

/** The browser's storage; any property access that throws (privacy modes) counts as absent. */
export function browserStorageEnv(): StorageEnv {
  const env: StorageEnv = {};
  const g = globalThis as { indexedDB?: IDBFactory; localStorage?: StorageLike };
  try {
    if (g.indexedDB) env.indexedDB = g.indexedDB;
  } catch { /* unavailable */ }
  try {
    if (g.localStorage) env.localStorage = g.localStorage;
  } catch { /* unavailable */ }
  return env;
}

/**
 * `primary` with a same-session fallback. Once a primary operation fails
 * (after the primary's own retry) every later operation uses `secondary`, and
 * `kind` reports it.
 *
 * Invariant: `secondary` holds a value for a key only when it is newer than
 * the primary's (written while the primary was failing, possibly in an
 * earlier session), so a read prefers it and a successful primary write
 * deletes it. `remove` clears both.
 */
export function withFallback(primary: SaveBackend, secondary: SaveBackend): SaveBackend {
  let failed = false;
  return {
    get kind() {
      return failed ? secondary.kind : primary.kind;
    },
    async read(key) {
      if (!failed) {
        const newer = await secondary.read(key).catch(() => null);
        if (newer !== null) return newer;
        try {
          return await primary.read(key);
        } catch {
          failed = true;
        }
      }
      return secondary.read(key);
    },
    async write(key, value) {
      if (!failed) {
        try {
          await primary.write(key, value);
          await secondary.remove(key).catch(() => {});
          return;
        } catch {
          failed = true;
        }
      }
      await secondary.write(key, value);
    },
    async remove(key) {
      if (!failed) {
        try {
          await primary.remove(key);
        } catch {
          failed = true;
        }
      }
      await secondary.remove(key);
    },
  };
}

/**
 * IndexedDB if it opens (falling back to localStorage, else memory, if it
 * fails later in the session), else localStorage, else memory.
 */
export async function openSaveBackend(env: StorageEnv = browserStorageEnv()): Promise<SaveBackend> {
  const spare = (): SaveBackend => (env.localStorage ? localStorageBackend(env.localStorage) : memoryBackend());
  if (env.indexedDB) {
    const idb = indexedDbBackend(env.indexedDB);
    try {
      await idb.ready();
      return withFallback(idb, spare());
    } catch { /* fall through */ }
  }
  return spare();
}

export interface LocalStoreOptions {
  /** Wall clock for `savedAt` (default `Date.now`). */
  now?: () => number;
  key?: string;
}

export interface LocalStore {
  readonly backend: SaveBackend;
  /** Writes the sim (or a state from `serialize()`) as a versioned save. */
  saveGame(source: GameSim | SimStateJSON): Promise<void>;
  /**
   * Bumped by every `clearSave`. A write captured under an older epoch is
   * dropped instead of recreating a cleared save.
   */
  readonly epoch: number;
  /**
   * Writes an already-built envelope (autosave captures one per tick
   * boundary). `epoch` is the store's epoch when the snapshot was taken
   * (default: now); if a `clearSave` came after it, the write is skipped.
   */
  writeEnvelope(env: SaveEnvelope, epoch?: number): Promise<void>;
  /** Stored save, migrated to the current version; null if none. Throws `SaveRejectedError` if invalid. */
  readSave(): Promise<SaveEnvelope | null>;
  /** A new sim from the save; null if none. Throws `SaveRejectedError` if invalid. */
  loadGame(): Promise<GameSim | null>;
  /**
   * Loads the save into a live sim (Continue). False if there is none; on an
   * invalid save throws and leaves `sim` unchanged.
   */
  loadInto(sim: GameSim): Promise<boolean>;
  hasSave(): Promise<boolean>;
  /**
   * New Game: deletes the save. Ordered after writes already in progress,
   * and supersedes every write captured before it (see `epoch`).
   */
  clearSave(): Promise<void>;
  /** Builds the envelope for `source` now (synchronous snapshot). */
  envelopeFor(source: GameSim | SimStateJSON): SaveEnvelope;
}

export function createLocalStore(backend: SaveBackend, options: LocalStoreOptions = {}): LocalStore {
  const now = options.now ?? Date.now;
  const key = options.key ?? SAVE_KEY;
  const envelopeFor = (source: GameSim | SimStateJSON): SaveEnvelope =>
    createEnvelope(source instanceof GameSim ? source.serialize() : structuredClone(source), now());
  // Every backend operation runs in call order, so a clear cannot overtake
  // (or be overtaken by) a write that is already queued or running.
  let epoch = 0;
  let ops: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = ops.then(fn, fn);
    ops = result.catch(() => {});
    return result;
  };
  const writeEnvelope = (env: SaveEnvelope, capturedAt: number = epoch): Promise<void> => {
    const text = JSON.stringify(env);
    return serial(async () => {
      if (capturedAt !== epoch) return; // superseded by a later clearSave
      await backend.write(key, text);
    });
  };
  const readSave = async (): Promise<SaveEnvelope | null> => {
    const text = await serial(() => backend.read(key));
    return text === null ? null : parseSave(text);
  };
  return {
    backend,
    get epoch() {
      return epoch;
    },
    envelopeFor,
    writeEnvelope,
    readSave,
    saveGame: (source) => writeEnvelope(envelopeFor(source)),
    async loadGame() {
      const env = await readSave();
      if (env === null) return null;
      const sim = GameSim.newGame({ seed: 0, layout: 'empty' });
      sim.load(env.sim);
      return sim;
    },
    async loadInto(sim) {
      const env = await readSave();
      if (env === null) return false;
      sim.load(env.sim); // validated already by migrate; load itself is fail-closed
      return true;
    },
    async hasSave() {
      return (await serial(() => backend.read(key))) !== null;
    },
    clearSave() {
      epoch += 1;
      return serial(() => backend.remove(key));
    },
  };
}

let defaultStore: Promise<LocalStore> | null = null;

/** The app's store on the browser's storage (opened once). */
export function getDefaultStore(): Promise<LocalStore> {
  defaultStore ??= openSaveBackend().then((b) => createLocalStore(b));
  return defaultStore;
}

export async function saveGame(source: GameSim | SimStateJSON): Promise<void> {
  await (await getDefaultStore()).saveGame(source);
}

export async function loadGame(): Promise<GameSim | null> {
  return (await getDefaultStore()).loadGame();
}

export async function clearSave(): Promise<void> {
  await (await getDefaultStore()).clearSave();
}
