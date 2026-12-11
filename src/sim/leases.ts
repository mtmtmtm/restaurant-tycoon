/**
 * Exclusive resource leases. A lease maps one `LeaseKey` to the id of the
 * task that holds it. The map is plain JSON so it serializes with the sim.
 *
 * `LeaseKey` is a branded string (`kind:ownerId` or `kind:ownerId#slot`) so it
 * can be used directly as a record key. Build keys only through `leaseKey.*`.
 *
 * Pure: no DOM, render, or UI imports.
 */

import type { EntityId } from './types';

export type LeaseKind = 'station' | 'seat' | 'pass' | 'order' | 'plate';

export type LeaseKey = string & { readonly __brand: 'LeaseKey' };

export type TaskId = EntityId;

/** Lease key → holding task id. */
export type LeaseMap = Partial<Record<LeaseKey, TaskId>>;

export interface ParsedLeaseKey {
  kind: LeaseKind;
  ownerId: EntityId;
  slot?: number;
}

const ID_RE = /^[^:#\s]+$/;
const KINDS: readonly LeaseKind[] = ['station', 'seat', 'pass', 'order', 'plate'];
/** Slot must be canonical decimal: `0` or no leading zero (so `#01` never aliases `#1`). */
const KEY_RE = /^([a-z]+):([^:#\s]+)(?:#(0|[1-9]\d*))?$/;
/** Kinds whose keys carry a slot; `order` keys never do. */
const SLOTTED: Readonly<Record<LeaseKind, boolean>> = {
  station: true,
  seat: true,
  pass: true,
  order: false,
  plate: true,
};

/** Own-property check, so lookups never hit `Object.prototype` (`constructor`, ...). */
export const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

function make(kind: LeaseKind, ownerId: EntityId, slot?: number): LeaseKey {
  if (!ID_RE.test(ownerId)) throw new Error(`leaseKey: invalid id "${ownerId}"`);
  if (slot === undefined) return `${kind}:${ownerId}` as LeaseKey;
  if (!Number.isSafeInteger(slot) || slot < 0) throw new RangeError(`leaseKey: invalid slot ${slot}`);
  return `${kind}:${ownerId}#${slot}` as LeaseKey;
}

export const leaseKey = {
  /** One usable slot on a station (fridge, prep, cooker, dishwasher...). */
  stationSlot: (stationId: EntityId, slot: number) => make('station', stationId, slot),
  /** One seat at a table. */
  tableSeat: (tableId: EntityId, seat: number) => make('seat', tableId, seat),
  /** One plate position on a pass counter. */
  passSlot: (passId: EntityId, slot: number) => make('pass', passId, slot),
  /** An order as a whole (so two waiters never serve the same one). */
  order: (orderId: EntityId) => make('order', orderId),
  /** One clean plate from a restaurant's stock, by index. */
  plate: (restaurantId: EntityId, index: number) => make('plate', restaurantId, index),
} as const;

/**
 * Parses a key in the exact form the `leaseKey.*` builders emit, and throws on
 * anything else: unknown kind, wrong slot arity for the kind, or a slot that is
 * not a safe integer in canonical decimal form. One resource has one key.
 */
export function parseLeaseKey(key: LeaseKey): ParsedLeaseKey {
  const bad = (): never => {
    throw new Error(`parseLeaseKey: malformed key "${String(key)}"`);
  };
  if (typeof key !== 'string') bad();
  const m = KEY_RE.exec(key);
  if (!m || !m[2]) return bad();
  const kind = m[1] as LeaseKind;
  if (!KINDS.includes(kind)) bad();
  if (SLOTTED[kind] !== (m[3] !== undefined)) bad();
  if (m[3] === undefined) return { kind, ownerId: m[2] };
  const slot = Number(m[3]);
  if (!Number.isSafeInteger(slot)) bad();
  return { kind, ownerId: m[2], slot };
}

/** True when `key` is exactly what a `leaseKey.*` builder would emit. */
export function isCanonicalLeaseKey(key: string): key is LeaseKey {
  try {
    parseLeaseKey(key as LeaseKey);
    return true;
  } catch {
    return false;
  }
}

export function holderOf(board: { readonly leases: LeaseMap }, key: LeaseKey): TaskId | undefined {
  return hasOwn(board.leases, key) ? board.leases[key] : undefined;
}

/** True when no task holds any of the keys. */
export function areAllFree(leases: LeaseMap, keys: readonly LeaseKey[]): boolean {
  return keys.every((k) => holderOf({ leases }, k) === undefined);
}

/** Takes every key for `taskId`. Callers check `areAllFree` first. */
export function acquireAll(leases: LeaseMap, keys: readonly LeaseKey[], taskId: TaskId): void {
  for (const k of keys) leases[k] = taskId;
}

/** Drops the keys only where `taskId` is the holder. */
export function releaseAll(leases: LeaseMap, keys: readonly LeaseKey[], taskId: TaskId): void {
  for (const k of keys) if (holderOf({ leases }, k) === taskId) delete leases[k];
}
