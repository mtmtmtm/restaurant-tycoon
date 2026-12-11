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
import { createEnvelope, SAVE_FORMAT, SAVE_KEY, type SaveEnvelope } from './schema';

export type BackendKind = 'indexeddb' | 'localStorage' | 'memory';

/** One stored copy of a save, as `SaveBackend.readCopies` returns it. */
export interface SaveCopy {
  readonly text: string;
  readonly from: 'primary' | 'secondary';
}

export interface SaveBackend {
  readonly kind: BackendKind;
  /** The current save text; never deletes anything. */
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  /** Read and conditionally replace a slot as a single storage operation. */
  update?(key: string, change: SaveChange): Promise<string | undefined>;
  /**
   * Every stored copy, preferred first (fallback-aware backends). Never
   * deletes anything: the caller validates them in order and uses the first
   * valid one.
   */
  readCopies?(key: string): Promise<SaveCopy[]>;
}

type SaveChange = (current: string | null) => string | undefined;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const DB_NAME = 'restaurant-tycoon';
const DB_STORE = 'saves';
const IDB_OPEN_TIMEOUT_MS = 3000;
const CLEARED_FORMAT = 'restaurant-tycoon/cleared';
const markerKey = (key: string) => `${key}/cleared`;
const clearMarker = (generation: number): string => JSON.stringify({ format: CLEARED_FORMAT, generation });

function storedMetadata(text: string | null): { format?: string; generation?: number; savedAt?: number } {
  if (text === null) return {};
  try {
    const raw = JSON.parse(text);
    return typeof raw === 'object' && raw !== null ? raw : {};
  } catch {
    return {};
  }
}

function storedGeneration(text: string | null): number {
  const { format, generation } = storedMetadata(text);
  return (format === SAVE_FORMAT || format === CLEARED_FORMAT)
    && typeof generation === 'number' && Number.isSafeInteger(generation) && generation >= 0 ? generation : 0;
}

function isClearMarker(text: string | null): boolean {
  return storedMetadata(text).format === CLEARED_FORMAT;
}

/** A later campaign wins regardless of wall clock. A save can follow its own clear marker. */
function compareCopies(a: string, b: string): number {
  const byGeneration = storedGeneration(a) - storedGeneration(b);
  if (byGeneration !== 0) return byGeneration;
  const byMarker = Number(isClearMarker(b)) - Number(isClearMarker(a));
  if (byMarker !== 0) return byMarker;
  const timeA = storedSaveTime(a);
  const timeB = storedSaveTime(b);
  return timeA === timeB ? 0 : timeA > timeB ? 1 : -1;
}

function preferred(a: string | null, b: string | null): string | null {
  if (a === null || (b !== null && compareCopies(b, a) >= 0)) return b;
  return a;
}

async function readRecord(backend: SaveBackend, key: string): Promise<string | null> {
  const value = await backend.read(key);
  if (backend.update) return value;
  return preferred(value, await backend.read(markerKey(key)));
}

async function updateRecord(backend: SaveBackend, key: string, change: SaveChange): Promise<string | undefined> {
  if (backend.update) return backend.update(key, change);
  const value = change(await readRecord(backend, key));
  if (value === undefined) return;
  if (isClearMarker(value)) {
    await backend.write(markerKey(key), value);
    await backend.remove(key);
  } else {
    await backend.write(key, value);
  }
  return value;
}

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
  const runOn = async <T,>(database: IDBDatabase, mode: IDBTransactionMode, op: (s: IDBObjectStore) => Promise<T>): Promise<T> => {
    const tx = database.transaction(DB_STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
    // Start the request immediately while the transaction is active.
    const operation = (async () => op(tx.objectStore(DB_STORE)))();
    const [value] = await Promise.all([operation, done]);
    return value;
  };
  const attempt = async <T,>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => Promise<T>): Promise<T> => {
    const current = conn();
    try {
      return await runOn(await current, mode, op);
    } catch (err) {
      drop(current);
      throw err;
    }
  };
  const run = async <T,>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => Promise<T>): Promise<T> => {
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
      const value = await run('readonly', (s) => request(s.get(key)));
      return typeof value === 'string' ? value : null;
    },
    async write(key, value) {
      await run('readwrite', (s) => request(s.put(value, key)));
    },
    async remove(key) {
      await run('readwrite', (s) => request(s.delete(key)));
    },
    update(key, change) {
      return run('readwrite', (store) => new Promise((resolve, reject) => {
        const read = store.get(key);
        read.onerror = () => reject(read.error ?? new Error('IndexedDB read failed'));
        read.onsuccess = () => {
          try {
            const value = change(typeof read.result === 'string' ? read.result : null);
            if (value === undefined) resolve(undefined);
            else request(store.put(value, key)).then(() => resolve(value), reject);
          } catch (err) {
            reject(err);
          }
        };
      }));
    },
  };
}

export function localStorageBackend(storage: StorageLike): SaveBackend {
  const read = (key: string) => preferred(storage.getItem(key), storage.getItem(markerKey(key)));
  return {
    kind: 'localStorage',
    async read(key) {
      return read(key);
    },
    async write(key, value) {
      storage.setItem(key, value);
    },
    async remove(key) {
      storage.removeItem(key);
      storage.removeItem(markerKey(key));
    },
    async update(key, change) {
      const value = change(read(key));
      if (value === undefined) return;
      if (isClearMarker(value)) {
        storage.setItem(markerKey(key), value);
        storage.removeItem(key);
      } else {
        storage.setItem(key, value);
      }
      return value;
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
    async update(key, change) {
      const value = change(map.get(key) ?? null);
      if (value !== undefined) map.set(key, value);
      return value;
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
 * Write time of a stored save, for choosing between two copies: the
 * envelope's `savedAt`, 0 for a legacy (v0) save or a missing/invalid
 * `savedAt`, and -Infinity for text that is not JSON at all.
 */
export function storedSaveTime(text: string): number {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return Number.NEGATIVE_INFINITY;
  }
  if (typeof raw !== 'object' || raw === null) return Number.NEGATIVE_INFINITY;
  const savedAt = (raw as { savedAt?: unknown }).savedAt;
  return typeof savedAt === 'number' && Number.isFinite(savedAt) ? savedAt : 0;
}

/**
 * `primary` with a same-session fallback. Once a primary operation fails
 * (after the primary's own retry) every later operation uses `secondary`, and
 * `kind` reports it.
 *
 * Reads compare generation first, then save time, preferring the secondary
 * on a tie. They leave both copies in place for validation. A successful
 * primary update retires the unchanged secondary copy and mirrors the
 * committed generation so a tab using only fallback can reject stale writes.
 */
export function withFallback(primary: SaveBackend, secondary: SaveBackend): SaveBackend {
  let failed = false;
  const readCopies = async (key: string): Promise<SaveCopy[]> => {
    if (failed) {
      const text = await readRecord(secondary, key);
      return text === null ? [] : [{ text, from: 'secondary' }];
    }
    let main: string | null;
    try {
      main = await readRecord(primary, key);
    } catch {
      failed = true;
      const text = await readRecord(secondary, key);
      return text === null ? [] : [{ text, from: 'secondary' }];
    }
    // Read after the primary, so a fallback written meanwhile is seen.
    const spare = await readRecord(secondary, key).catch(() => null);
    const copies: SaveCopy[] = [];
    if (main !== null) copies.push({ text: main, from: 'primary' });
    if (spare !== null) copies.push({ text: spare, from: 'secondary' });
    if (main !== null && spare !== null && preferred(main, spare) === spare) copies.reverse();
    return copies;
  };
  return {
    get kind() {
      return failed ? secondary.kind : primary.kind;
    },
    readCopies,
    async read(key) {
      const [best] = await readCopies(key);
      return best ? best.text : null;
    },
    async write(key, value) {
      if (!failed) {
        try {
          await primary.write(key, value);
          // Only after a confirmed primary write (never on read/Continue).
          // Best-effort: if this fails, reads still prefer the newer primary copy.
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
    async update(key, change) {
      if (!failed) {
        const before = await readRecord(secondary, key).catch(() => null);
        let value: string | undefined;
        try {
          value = await updateRecord(primary, key, (current) => change(preferred(current, before)));
        } catch {
          failed = true;
        }
        if (!failed) {
          if (value !== undefined) {
            const generation = storedGeneration(value);
            // Mirror the generation for tabs running on fallback alone. Never
            // retire a fallback which changed since the primary comparison.
            await updateRecord(secondary, key, (current) =>
              current === before ? clearMarker(generation) : undefined).catch(() => {});
          }
          return value;
        }
      }
      return updateRecord(secondary, key, change);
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
  /** Starts a new generation and commits its initial save in one operation. */
  replaceGame(source: GameSim | SimStateJSON): Promise<void>;
  /**
   * Bumped by a clear, replacement, or successful load. This drops writes
   * queued by the local session before the change.
   */
  readonly epoch: number;
  /**
   * Writes an already-built envelope (autosave captures one per tick
   * boundary). `epoch` is the store's epoch when the snapshot was taken
   * (default: now). Rejects with SaveSupersededError when another tab has
   * advanced the stored generation.
   */
  writeEnvelope(env: SaveEnvelope, epoch?: number): Promise<void>;
  /**
   * Stored save, migrated to the current version; null if none. With two
   * stored copies the newest valid one in the current generation wins. Never deletes anything (an
   * older fallback copy goes on the next successful primary write). Throws
   * `SaveRejectedError` if no copy is valid.
   */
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
   * Clears the save and advances its durable generation, invalidating writes
   * from earlier sessions even before a replacement is written.
   */
  clearSave(): Promise<void>;
  /** Builds the envelope for `source` now (synchronous snapshot). */
  envelopeFor(source: GameSim | SimStateJSON): SaveEnvelope;
}

export class SaveSupersededError extends Error {
  constructor() {
    super('A newer game was started in another tab. Reload and choose Continue to load that save.');
    this.name = 'SaveSupersededError';
  }
}

export function createLocalStore(backend: SaveBackend, options: LocalStoreOptions = {}): LocalStore {
  const now = options.now ?? Date.now;
  const key = options.key ?? SAVE_KEY;
  const envelopeFor = (source: GameSim | SimStateJSON): SaveEnvelope =>
    createEnvelope(source instanceof GameSim ? source.serialize() : structuredClone(source), now());
  // Every backend operation runs in call order, so a clear cannot overtake
  // (or be overtaken by) a write that is already queued or running.
  let epoch = 0;
  let generation: number | undefined;
  let ops: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = ops.then(fn, fn);
    ops = result.catch(() => {});
    return result;
  };
  // IndexedDB updates are transactional. The browser lock also serializes the
  // fallback comparison/cleanup and localStorage-only writes across tabs.
  const update = (change: SaveChange): Promise<string | undefined> => {
    const edit = () => updateRecord(backend, key, change);
    const locks = globalThis.navigator?.locks;
    return locks ? locks.request(key, edit) : edit();
  };
  const writeEnvelope = (env: SaveEnvelope, capturedAt: number = epoch): Promise<void> =>
    serial(async () => {
      if (capturedAt !== epoch) return; // superseded by a later clear or load
      const value = await update((current) => {
        const observed = storedGeneration(current);
        if (generation !== undefined && generation !== observed) return;
        return JSON.stringify({ ...env, generation: observed });
      });
      if (value === undefined) throw new SaveSupersededError();
      generation = storedGeneration(value);
    });
  const readCurrent = async (): Promise<SaveEnvelope | null> => {
    const copies: SaveCopy[] = backend.readCopies
      ? await backend.readCopies(key)
      : await readRecord(backend, key).then((text) => (text === null ? [] : [{ text, from: 'primary' as const }]));
    const latest = Math.max(0, ...copies.map(({ text }) => storedGeneration(text)));
    let firstError: unknown = null;
    for (const { text } of copies) {
      if (storedGeneration(text) !== latest || isClearMarker(text)) continue;
      try {
        return parseSave(text); // validates by loading into a scratch sim
      } catch (err) {
        firstError ??= err; // keep it; try the next copy in this generation
      }
    }
    if (firstError !== null) throw firstError;
    return null;
  };
  const replace = (env?: SaveEnvelope): Promise<void> => {
    epoch += 1;
    return serial(async () => {
      const value = await update((current) => {
        const next = storedGeneration(current) + 1;
        if (!Number.isSafeInteger(next)) throw new Error('Save generation exhausted');
        return env ? JSON.stringify({ ...env, generation: next }) : clearMarker(next);
      });
      generation = storedGeneration(value ?? null);
    });
  };
  const loadInto = (sim: GameSim): Promise<boolean> => serial(async () => {
    const env = await readCurrent();
    if (env === null) return false;
    sim.load(env.sim);
    generation = env.generation;
    epoch += 1;
    return true;
  });
  return {
    backend,
    get epoch() {
      return epoch;
    },
    envelopeFor,
    writeEnvelope,
    readSave: () => serial(readCurrent),
    async saveGame(source) {
      try {
        await writeEnvelope(envelopeFor(source));
      } catch (err) {
        if (!(err instanceof SaveSupersededError)) throw err;
      }
    },
    replaceGame: (source) => replace(envelopeFor(source)),
    async loadGame() {
      const sim = GameSim.newGame({ seed: 0, layout: 'empty' });
      return await loadInto(sim) ? sim : null;
    },
    loadInto,
    async hasSave() {
      const value = await serial(() => readRecord(backend, key));
      return value !== null && !isClearMarker(value);
    },
    clearSave: () => replace(),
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
