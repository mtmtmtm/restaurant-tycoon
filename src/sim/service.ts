/**
 * Service-day state shared by parties, orders and the kitchen pipeline.
 *
 * Where things live:
 * - Per-site, persistent across days (on `RestaurantState`): `inventory`
 *   (ingredients, plates), `tables` (with dirty flag and plates left on them)
 *   and `stations` (service-facing registry of fridge/prep/cooker/pass/
 *   dishwasher/bin; Task 8's layout will populate it).
 * - In-flight (on `SimStateJSON.service`): parties, orders, the queue, per-task
 *   work timers, and which pass slot holds which plated order.
 *
 * Plates are conserved: clean + dirty + plated orders (preparing/ready) +
 * plates left on tables is constant (`countPlates`).
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE } from '../config/balance';
import { CATALOG, type StationKind } from '../config/catalog';
import type { DishId } from '../config/recipes';
import type { EmpireState, RestaurantState } from '../empire/types';
import type { AgentHost } from './agents';
import { nextId, type IdState } from './ids';
import { hasOwn, type LeaseKey, type TaskId } from './leases';
import type { Rng } from './rng';
import type { EntityId, EntityMap, Tile } from './types';

export interface Inventory {
  /** Portions in the fridge, free to reserve. */
  ingredients: number;
  /** Portions taken at prep start and not yet plated or discarded. */
  reservedIngredients: number;
  cleanPlates: number;
  /** Plates waiting for the dishwasher. */
  dirtyPlates: number;
}

export interface TableState {
  id: EntityId;
  interactionTile?: Tile;
  seatCount: number;
  /** Party seated here (seat leases are held by that party's occupy task). */
  partyId: EntityId | null;
  /** Needs clearing before anyone else sits down. */
  dirty: boolean;
  /** Used plates still on the table. */
  plates: number;
  /** Open/live `clear_table` task, if any. */
  clearTaskId: TaskId | null;
}

export interface StationState {
  id: EntityId;
  interactionTile?: Tile;
  kind: StationKind;
  /** Concurrent use slots (pass: plated dishes it can hold). */
  slots: number;
  /** 0–`equipmentConditionMax`; 0 = broken (wear.ts). */
  condition: number;
}

export type PartyStatus =
  | 'queued'
  | 'seating'
  | 'ordering'
  | 'waiting_food'
  | 'eating'
  | 'paid'
  | 'left';

export interface Party {
  id: EntityId;
  size: number;
  status: PartyStatus;
  arrivedTick: number;
  tableId: EntityId | null;
  /** `occupy_table` task holding the seat leases, owned by the party. */
  occupyTaskId: TaskId | null;
  /** Open/live waiter task for the party (`seat_party` or `take_order`). */
  taskId: TaskId | null;
  orderIds: EntityId[];
  /** Tick the last order was served (patience stops here). */
  servedTick: number | null;
  eatUntilTick: number | null;
  /** 0–1 from service duration vs the config curve, set when food is served. */
  satisfaction: number | null;
  leftTick: number | null;
  /** Walkable reservations, one per guest currently on the floor. */
  guestTiles?: Tile[];
}

export type OrderStatus = 'ordered' | 'preparing' | 'ready' | 'served' | 'cancelled';

export type OrderBlock = 'no_stock' | 'no_plates' | 'no_station' | 'broken_equipment' | 'pass_full';

export interface Order {
  id: EntityId;
  partyId: EntityId;
  tableId: EntityId;
  dish: DishId;
  status: OrderStatus;
  createdTick: number;
  /** Portions this order holds in `inventory.reservedIngredients`. */
  reservedIngredients: number;
  /** A clean plate was taken for this order and is not yet on the table. */
  hasPlate: boolean;
  /** Prep finished; waiting for (or in) the cook step. */
  prepped: boolean;
  /** Pass slot the plated food sits in once ready. */
  passSlot: LeaseKey | null;
  /** Open/live task working on this order now. */
  taskId: TaskId | null;
  /** Why the next step cannot be scheduled, for UI. */
  blocked: OrderBlock | null;
  servedTick: number | null;
}

export type ServiceTaskKind =
  | 'occupy_table'
  | 'seat_party'
  | 'take_order'
  | 'prep_order'
  | 'cook_order'
  | 'deliver_order'
  | 'clear_table'
  | 'wash_dishes';

/** Timer and references for one service task (keyed by task id). */
export interface WorkItem {
  taskId: TaskId;
  kind: Exclude<ServiceTaskKind, 'occupy_table'>;
  durationTicks: number;
  elapsedTicks: number;
  /** Start effects (reservations) ran; never run twice across reassignment. */
  started: boolean;
  partyId?: EntityId;
  orderId?: EntityId;
  tableId?: EntityId;
  passSlot?: LeaseKey;
  /** wash_dishes: plates taken into this wash at start. */
  batch?: number;
}

export interface ServiceState {
  parties: EntityMap<Party>;
  orders: EntityMap<Order>;
  /** Party ids waiting for a table, arrival order. */
  queue: EntityId[];
  work: Record<TaskId, WorkItem>;
  /** Pass slot → order whose plated food sits there. */
  passContents: Partial<Record<LeaseKey, EntityId>>;
  /** Open/live `wash_dishes` task, if any. */
  washTaskId: TaskId | null;
}

/** What the service systems need from the sim (`GameSim` implements it). */
export interface ServiceHost extends AgentHost {
  readonly service: ServiceState;
  readonly empire: EmpireState;
  readonly tick: number;
  readonly rng: Rng;
}

export function createServiceState(): ServiceState {
  return { parties: {}, orders: {}, queue: [], work: {}, passContents: {}, washTaskId: null };
}

export function startingInventory(): Inventory {
  return {
    ingredients: BALANCE.startingIngredientPortions,
    reservedIngredients: 0,
    cleanPlates: BALANCE.startingPlates,
    dirtyPlates: 0,
  };
}

export function activeRestaurant(sim: { readonly empire: EmpireState }): RestaurantState {
  const { restaurants, activeRestaurantId } = sim.empire;
  const r = hasOwn(restaurants, activeRestaurantId) ? restaurants[activeRestaurantId] : undefined;
  if (!r) throw new Error(`activeRestaurant: unknown restaurant ${activeRestaurantId}`);
  return r;
}

/** Adds a table to the active restaurant's service registry. */
export function registerTable(sim: ServiceHost, seatCount: number, interactionTile?: Tile): EntityId {
  return registerTableIn(activeRestaurant(sim), sim.ids, seatCount, interactionTile);
}

/** Adds a table to the given restaurant's registry (layout building). */
export function registerTableIn(r: RestaurantState, ids: IdState, seatCount: number, interactionTile?: Tile): EntityId {
  if (!Number.isInteger(seatCount) || seatCount < 1) throw new RangeError(`registerTable: bad seat count ${seatCount}`);
  const id = nextId(ids, 'table');
  const table: TableState = { id, seatCount, partyId: null, dirty: false, plates: 0, clearTaskId: null };
  if (interactionTile) table.interactionTile = { ...interactionTile };
  r.tables[id] = table;
  return id;
}

/** Adds a station to the active restaurant; slots come from the catalog. */
export function registerStation(sim: ServiceHost, kind: StationKind, interactionTile?: Tile): EntityId {
  return registerStationIn(activeRestaurant(sim), sim.ids, kind, interactionTile);
}

/** Adds a station to the given restaurant's registry (layout building). */
export function registerStationIn(r: RestaurantState, ids: IdState, kind: StationKind, interactionTile?: Tile): EntityId {
  const id = nextId(ids, kind);
  const station: StationState = { id, kind, slots: CATALOG[kind].slots, condition: BALANCE.equipmentConditionMax };
  if (interactionTile) station.interactionTile = { ...interactionTile };
  r.stations[id] = station;
  return id;
}

/** Numeric order for ids minted by `nextId` (`x_2` before `x_10`). */
export function compareIds(a: string, b: string): number {
  const na = Number(/_(\d+)$/.exec(a)?.[1] ?? Number.NaN);
  const nb = Number(/_(\d+)$/.exec(b)?.[1] ?? Number.NaN);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortedValues<T extends { id: string }>(map: EntityMap<T>): T[] {
  return Object.values(map).sort((a, b) => compareIds(a.id, b.id));
}

/** Every plate the active restaurant owns, wherever it is. */
export function countPlates(sim: ServiceHost): number {
  const r = activeRestaurant(sim);
  let n = r.inventory.cleanPlates + r.inventory.dirtyPlates;
  for (const t of Object.values(r.tables)) n += t.plates;
  for (const o of Object.values(sim.service.orders)) if (o.hasPlate) n += 1;
  return n;
}

/**
 * Stock never negative, reservations match orders, pass contents match ready
 * orders, and work items only exist for live/open tasks. Throws on the first
 * violation.
 */
export function assertServiceInvariants(sim: ServiceHost): void {
  const fail = (msg: string): never => {
    throw new Error(`service invariant: ${msg}`);
  };
  const r = activeRestaurant(sim);
  for (const [k, v] of Object.entries(r.inventory)) {
    if (!Number.isInteger(v) || v < 0) fail(`inventory.${k} is ${v}`);
  }
  let reserved = 0;
  for (const o of Object.values(sim.service.orders)) {
    if (o.reservedIngredients < 0) fail(`order ${o.id} reserves ${o.reservedIngredients}`);
    reserved += o.reservedIngredients;
    if (o.status === 'ready') {
      if (o.passSlot === null || sim.service.passContents[o.passSlot] !== o.id) fail(`ready order ${o.id} not on pass`);
    } else if (o.passSlot !== null) fail(`${o.status} order ${o.id} still has pass slot`);
    if ((o.status === 'served' || o.status === 'cancelled') && (o.hasPlate || o.taskId !== null)) {
      fail(`${o.status} order ${o.id} still holds a plate or task`);
    }
  }
  if (reserved !== r.inventory.reservedIngredients) {
    fail(`reservedIngredients ${r.inventory.reservedIngredients} != orders ${reserved}`);
  }
  for (const [slot, orderId] of Object.entries(sim.service.passContents)) {
    const o = orderId !== undefined && hasOwn(sim.service.orders, orderId) ? sim.service.orders[orderId] : undefined;
    if (!o || o.status !== 'ready' || o.passSlot !== slot) fail(`pass ${slot} holds stale ${String(orderId)}`);
  }
  for (const taskId of Object.keys(sim.service.work)) {
    const t = hasOwn(sim.board.tasks, taskId) ? sim.board.tasks[taskId] : undefined;
    if (!t || t.state === 'done' || t.state === 'cancelled') fail(`work item for finished task ${taskId}`);
  }
}

/** Load-boundary shape check for `SimStateJSON.service`. */
export function assertValidService(service: unknown): asserts service is ServiceState {
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const fail = (msg: string): never => {
    throw new Error(`GameSim.load: service ${msg}`);
  };
  if (!isRecord(service)) return fail('is not an object');
  for (const key of ['parties', 'orders', 'work', 'passContents'] as const) {
    if (!isRecord(service[key])) fail(`.${key} is not an object`);
  }
  if (!Array.isArray(service.queue) || !service.queue.every((id) => typeof id === 'string')) fail('.queue is not a list of ids');
  if (service.washTaskId !== null && typeof service.washTaskId !== 'string') fail('.washTaskId is invalid');
  for (const [id, p] of Object.entries(service.parties as Record<string, unknown>)) {
    if (!isRecord(p) || p.id !== id || !Number.isInteger(p.size)) fail(`party ${id} is invalid`);
  }
  for (const [id, o] of Object.entries(service.orders as Record<string, unknown>)) {
    if (!isRecord(o) || o.id !== id || typeof o.partyId !== 'string') fail(`order ${id} is invalid`);
  }
}
