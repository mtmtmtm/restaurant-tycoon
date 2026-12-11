/**
 * Load-boundary checks for service state. `GameSim.load` runs these on the
 * candidate state before it replaces the live one, so a save whose service
 * records do not match its task board and restaurant (for example a mid-cook
 * save with `service` stripped) is rejected instead of stranding seat, stove
 * and pass leases or reserved stock that no timer or cascade can reach.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE } from '../config/balance';
import type { StationKind } from '../config/catalog';
import type { EmpireState, RestaurantState } from '../empire/types';
import { assertValidGrid, isTile } from './grid';
import { assertValidObjects } from './layout';
import { hasOwn, type TaskId } from './leases';
import type { Inventory, Party, PartyStatus, ServiceState, WorkItem } from './service';
import { startingInventory } from './service';
import { isLive, type Task, type TaskBoardState } from './tasks';

/** A restaurant as an earlier save may hold it: service fields optional. */
export type LoadableRestaurantState = Pick<RestaurantState, 'id' | 'name'> &
  Partial<Omit<RestaurantState, 'id' | 'name'>>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isIdOrNull = (v: unknown): boolean => v === null || typeof v === 'string';

const fail = (msg: string): never => {
  throw new Error(`GameSim.load: ${msg}`);
};

const WORK_KINDS: ReadonlySet<string> = new Set<WorkItem['kind']>([
  'seat_party',
  'take_order',
  'prep_order',
  'cook_order',
  'deliver_order',
  'clear_table',
  'wash_dishes',
]);
const STATION_KINDS: ReadonlySet<string> = new Set<StationKind>(['fridge', 'prep', 'cooker', 'pass', 'dishwasher', 'bin']);
const PARTY_STATUSES: ReadonlySet<string> = new Set<PartyStatus>([
  'queued',
  'seating',
  'ordering',
  'waiting_food',
  'eating',
  'paid',
  'left',
]);
/** Statuses in which the party holds its seats through a live occupy task. */
const SEATED: ReadonlySet<PartyStatus> = new Set<PartyStatus>(['seating', 'ordering', 'waiting_food', 'eating']);
/** Lease kinds only service work takes (station slots are shared with bare tasks). */
const SERVICE_LEASE_KINDS: ReadonlySet<string> = new Set(['seat', 'pass', 'order', 'plate']);
const ORDER_STATUSES: ReadonlySet<string> = new Set(['ordered', 'preparing', 'ready', 'served', 'cancelled']);

/**
 * Fills in the service fields an earlier save may lack (starting stock, empty
 * tables and stations) and checks the shape of those present. Mutates `r`.
 */
export function normalizeRestaurant(id: string, r: unknown): RestaurantState {
  if (!isRecord(r) || r.id !== id || typeof r.name !== 'string') return fail(`restaurant ${id} is invalid`);
  r.inventory ??= startingInventory();
  r.tables ??= {};
  r.stations ??= {};
  r.objects ??= {};
  if (r.grid !== undefined) assertValidGrid(r.grid, id);
  const inv = r.inventory;
  if (!isRecord(inv)) return fail(`restaurant ${id} inventory is invalid`);
  for (const k of ['ingredients', 'reservedIngredients', 'cleanPlates', 'dirtyPlates'] satisfies (keyof Inventory)[]) {
    if (!isCount(inv[k])) fail(`restaurant ${id} inventory.${k} is ${String(inv[k])}`);
  }
  if (!isRecord(r.tables)) return fail(`restaurant ${id} tables is not an object`);
  for (const [tid, t] of Object.entries(r.tables)) {
    if (
      !isRecord(t) ||
      t.id !== tid ||
      (t.interactionTile !== undefined && !isTile(t.interactionTile)) ||
      !Number.isInteger(t.seatCount) ||
      (t.seatCount as number) < 1 ||
      !isIdOrNull(t.partyId) ||
      typeof t.dirty !== 'boolean' ||
      !isCount(t.plates) ||
      !isIdOrNull(t.clearTaskId)
    ) {
      fail(`restaurant ${id} table ${tid} is invalid`);
    }
  }
  if (!isRecord(r.stations)) return fail(`restaurant ${id} stations is not an object`);
  for (const [sid, s] of Object.entries(r.stations)) {
    if (isRecord(s)) s.condition ??= BALANCE.equipmentConditionMax;
    if (
      !isRecord(s) || s.id !== sid || !STATION_KINDS.has(String(s.kind)) || !Number.isInteger(s.slots) || (s.slots as number) < 1
      || (s.interactionTile !== undefined && !isTile(s.interactionTile))
      || typeof s.condition !== 'number' || !Number.isFinite(s.condition)
      || s.condition < 0 || s.condition > BALANCE.equipmentConditionMax
    ) {
      fail(`restaurant ${id} station ${sid} is invalid`);
    }
  }
  assertValidObjects(id, r as unknown as RestaurantState);
  return r as unknown as RestaurantState;
}

/**
 * Cross-checks the candidate service state against its board and active
 * restaurant: every pending service-owned task has its work record and the
 * record points back at it; every order is listed by its party; seated
 * parties hold a live occupy task and their table; reserved stock matches the
 * orders; pass contents match ready orders. Work records of already finished
 * tasks are tolerated (the next tick drops them). A bare board task that only
 * shares a service kind name is left alone when nothing ties it to service.
 */
export function assertLoadableService(candidate: {
  service: ServiceState;
  board: TaskBoardState;
  empire: EmpireState;
}): void {
  const { service, board, empire } = candidate;
  const restaurant = hasOwn(empire.restaurants, empire.activeRestaurantId)
    ? empire.restaurants[empire.activeRestaurantId]
    : undefined;
  if (!restaurant) return fail(`active restaurant ${empire.activeRestaurantId} is missing`);
  const { tables, inventory } = restaurant;
  const task = (id: TaskId | null): Task | undefined => (id !== null && hasOwn(board.tasks, id) ? board.tasks[id] : undefined);
  const pending = (id: TaskId | null): Task | undefined => {
    const t = task(id);
    return t && (t.state === 'open' || isLive(t.state)) ? t : undefined;
  };
  const refFail = (id: TaskId | null, what: string): void => {
    if (id !== null && !task(id)) fail(`service ${what} references unknown task ${id}`);
  };

  // Parties.
  for (const p of Object.values(service.parties) as Party[]) {
    const raw = p as unknown as Record<string, unknown>;
    if (
      !PARTY_STATUSES.has(String(raw.status)) ||
      !isIdOrNull(raw.tableId) ||
      !isIdOrNull(raw.occupyTaskId) ||
      !isIdOrNull(raw.taskId) ||
      !Array.isArray(raw.orderIds) ||
      !raw.orderIds.every((o) => typeof o === 'string' && hasOwn(service.orders, o) && service.orders[o]!.partyId === p.id) ||
      new Set(raw.orderIds).size !== raw.orderIds.length
    ) {
      fail(`service party ${p.id} is invalid`);
    }
    refFail(p.occupyTaskId, `party ${p.id}`);
    refFail(p.taskId, `party ${p.id}`);
    if (SEATED.has(p.status)) {
      const occ = pending(p.occupyTaskId);
      if (!occ || occ.kind !== 'occupy_table') fail(`service party ${p.id} is ${p.status} without a live occupy task`);
      const t = p.tableId !== null && hasOwn(tables, p.tableId) ? tables[p.tableId] : undefined;
      if (!t || t.partyId !== p.id) fail(`service party ${p.id} is ${p.status} but does not hold its table`);
    }
  }
  for (const id of service.queue) {
    if (!hasOwn(service.parties, id) || service.parties[id]!.status !== 'queued') fail(`service queue holds ${id}, not a queued party`);
  }
  for (const t of Object.values(tables)) {
    refFail(t.clearTaskId, `table ${t.id}`);
    if (t.partyId === null) continue;
    const p = hasOwn(service.parties, t.partyId) ? service.parties[t.partyId] : undefined;
    if (!p || p.tableId !== t.id || !SEATED.has(p.status)) fail(`table ${t.id} is held by missing or unseated party ${t.partyId}`);
  }
  refFail(service.washTaskId, 'washTaskId');

  // Orders, reservations and the pass.
  let reserved = 0;
  for (const o of Object.values(service.orders)) {
    const raw = o as unknown as Record<string, unknown>;
    if (
      !ORDER_STATUSES.has(String(raw.status)) ||
      typeof raw.tableId !== 'string' ||
      !isCount(raw.reservedIngredients) ||
      typeof raw.hasPlate !== 'boolean' ||
      typeof raw.prepped !== 'boolean' ||
      !isIdOrNull(raw.passSlot) ||
      !isIdOrNull(raw.taskId) ||
      !hasOwn(service.parties, o.partyId)
    ) {
      fail(`service order ${o.id} is invalid`);
    }
    // `orderIds` is append-only, so every order is listed by its party; one
    // that is not is out of reach of the party's cancellation cascade.
    if (!service.parties[o.partyId]!.orderIds.includes(o.id)) fail(`service order ${o.id} is not listed by its party ${o.partyId}`);
    refFail(o.taskId, `order ${o.id}`);
    reserved += o.reservedIngredients;
    if (o.status === 'ready') {
      if (o.passSlot === null || service.passContents[o.passSlot] !== o.id) fail(`service ready order ${o.id} is not on the pass`);
    } else if (o.passSlot !== null) fail(`service ${o.status} order ${o.id} still has a pass slot`);
    if ((o.status === 'served' || o.status === 'cancelled') && (o.hasPlate || o.taskId !== null || o.reservedIngredients > 0)) {
      fail(`service ${o.status} order ${o.id} still holds a plate, task or stock`);
    }
  }
  if (reserved !== inventory.reservedIngredients) {
    fail(`inventory.reservedIngredients ${inventory.reservedIngredients} does not match orders (${reserved})`);
  }
  for (const [slot, orderId] of Object.entries(service.passContents)) {
    const o = typeof orderId === 'string' && hasOwn(service.orders, orderId) ? service.orders[orderId] : undefined;
    if (!o || o.status !== 'ready' || o.passSlot !== slot) fail(`service pass ${slot} holds stale ${String(orderId)}`);
  }

  // Work records ↔ board tasks.
  for (const [id, w] of Object.entries(service.work)) {
    const raw = w as unknown as Record<string, unknown>;
    if (
      !isRecord(w) ||
      w.taskId !== id ||
      !WORK_KINDS.has(String(raw.kind)) ||
      !Number.isInteger(raw.durationTicks) ||
      !isCount(raw.elapsedTicks) ||
      typeof raw.started !== 'boolean'
    ) {
      fail(`service work ${id} is invalid`);
    }
    const t = task(id);
    if (!t) return fail(`service work ${id} has no task on the board`);
    if (t.state === 'done' || t.state === 'cancelled') continue;
    if (t.kind !== w.kind) fail(`service work ${id} is ${w.kind} but its task is ${t.kind}`);
    const backRef = (ok: boolean, what: string): void => {
      if (!ok) fail(`service work ${id} (${w.kind}) does not match its ${what}`);
    };
    switch (w.kind) {
      case 'seat_party':
      case 'take_order': {
        const p = w.partyId !== undefined && hasOwn(service.parties, w.partyId) ? service.parties[w.partyId] : undefined;
        backRef(p !== undefined && p.taskId === id, 'party');
        break;
      }
      case 'prep_order':
      case 'cook_order':
      case 'deliver_order': {
        const o = w.orderId !== undefined && hasOwn(service.orders, w.orderId) ? service.orders[w.orderId] : undefined;
        backRef(o !== undefined && o.taskId === id, 'order');
        if (w.kind === 'cook_order') backRef(typeof w.passSlot === 'string', 'pass slot');
        break;
      }
      case 'clear_table': {
        const tb = w.tableId !== undefined && hasOwn(tables, w.tableId) ? tables[w.tableId] : undefined;
        backRef(tb !== undefined && tb.clearTaskId === id, 'table');
        break;
      }
      case 'wash_dishes':
        backRef(service.washTaskId === id && isCount(w.batch ?? 0), 'wash task');
        break;
    }
  }

  // Every pending service task on the board is reachable from service state.
  // A task's kind alone does not make it a service task: an earlier save may
  // hold a bare board task that happens to be named `cook_order`. A pending
  // task of a service kind with no work record is rejected only when there is
  // evidence that service owns it (see `serviceOwns`).
  const referenced = new Set<TaskId>();
  for (const p of Object.values(service.parties)) if (p.taskId !== null) referenced.add(p.taskId);
  for (const o of Object.values(service.orders)) if (o.taskId !== null) referenced.add(o.taskId);
  for (const t of Object.values(tables)) if (t.clearTaskId !== null) referenced.add(t.clearTaskId);
  if (service.washTaskId !== null) referenced.add(service.washTaskId);
  const serviceActive =
    Object.keys(service.work).length > 0 ||
    Object.keys(service.passContents).length > 0 ||
    Object.values(service.parties).some((p) => p.status !== 'paid' && p.status !== 'left') ||
    Object.values(service.orders).some((o) => o.status !== 'served' && o.status !== 'cancelled') ||
    inventory.reservedIngredients > 0 ||
    inventory.dirtyPlates > 0 ||
    Object.values(tables).some((t) => t.partyId !== null || t.dirty || t.plates > 0 || t.clearTaskId !== null);
  const serviceOwns = (t: Task): boolean =>
    serviceActive ||
    referenced.has(t.id) ||
    [...t.leaseKeys, ...(t.requiredLeaseKeys ?? [])].some((k) => SERVICE_LEASE_KINDS.has(k.slice(0, k.indexOf(':'))));
  for (const t of Object.values(board.tasks)) {
    if (t.state !== 'open' && !isLive(t.state)) continue;
    if (WORK_KINDS.has(t.kind) && !hasOwn(service.work, t.id) && serviceOwns(t)) {
      fail(`pending ${t.kind} task ${t.id} has no service work record`);
    }
    if (t.kind === 'occupy_table') {
      const owner = Object.values(service.parties).find((p) => p.occupyTaskId === t.id);
      if (!owner || !SEATED.has(owner.status)) fail(`pending occupy_table task ${t.id} has no seated party`);
    }
  }
}
