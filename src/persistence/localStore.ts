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

/** IndexedDB backend. The database opens on first use (or via `openSaveBackend`). */
export function indexedDbBackend(factory: IDBFactory, dbName = DB_NAME): SaveBackend & { ready(): Promise<void> } {
  let db: Promise<IDBDatabase> | null = null;
  const conn = (): Promise<IDBDatabase> => {
    db ??= openDb(factory, dbName).catch((err: unknown) => {
      db = null; // allow a retry later
      throw err;
    });
    return db;
  };
  const run = async (mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<unknown> => {
    const tx = (await conn()).transaction(DB_STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
    // Both awaited together, so a failed request cannot leave an unhandled rejection.
    const [value] = await Promise.all([request(op(tx.objectStore(DB_STORE))), done]);
    return value;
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

/** IndexedDB if it opens, else localStorage, else memory. */
export async function openSaveBackend(env: StorageEnv = browserStorageEnv()): Promise<SaveBackend> {
  if (env.indexedDB) {
    const idb = indexedDbBackend(env.indexedDB);
    try {
      await idb.ready();
      return idb;
    } catch { /* fall through */ }
  }
  if (env.localStorage) return localStorageBackend(env.localStorage);
  return memoryBackend();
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
  /** Writes an already-built envelope (autosave captures one per tick boundary). */
  writeEnvelope(env: SaveEnvelope): Promise<void>;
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
  /** New Game: deletes the save. */
  clearSave(): Promise<void>;
  /** Builds the envelope for `source` now (synchronous snapshot). */
  envelopeFor(source: GameSim | SimStateJSON): SaveEnvelope;
}

export function createLocalStore(backend: SaveBackend, options: LocalStoreOptions = {}): LocalStore {
  const now = options.now ?? Date.now;
  const key = options.key ?? SAVE_KEY;
  const envelopeFor = (source: GameSim | SimStateJSON): SaveEnvelope =>
    createEnvelope(source instanceof GameSim ? source.serialize() : structuredClone(source), now());
  const writeEnvelope = (env: SaveEnvelope) => backend.write(key, JSON.stringify(env));
  const readSave = async (): Promise<SaveEnvelope | null> => {
    const text = await backend.read(key);
    return text === null ? null : parseSave(text);
  };
  return {
    backend,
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
      return (await backend.read(key)) !== null;
    },
    clearSave: () => backend.remove(key),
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
