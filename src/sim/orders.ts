/**
 * Orders and the staff work pipeline.
 *
 * Order lifecycle: `ordered → preparing → ready → served | cancelled`.
 *
 *   chef    prep_order    fridge + prep slots. At start: reserve ingredients
 *                         and one clean plate (order → preparing).
 *   chef    cook_order    cooker slot AND a free pass slot, claimed together.
 *                         At end: ingredients consumed, food on the pass
 *                         (order → ready).
 *   waiter  seat_party, take_order (creates one order per guest),
 *           deliver_order (order lease; must match the pass slot's orderId
 *                         and the party's table).
 *   cleaner clear_table   plates to the dirty stack, table seatable again
 *                         (cleaner, so the lone waiter stays on the floor).
 *   cleaner wash_dishes   dishwasher + bin slots: scraps to the bin, dirty
 *                         plates back to clean stock.
 *
 * A job is a fixed timer that advances once the assigned staff member is at
 * the interaction tile, if the layout provides one. `planServiceTasks`
 * creates the next task for each order, party, table and the dish stack.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE, secondsToTicks } from '../config/balance';
import type { StationKind } from '../config/catalog';
import { DEFAULT_DISH, RECIPES, type RecipeDef, type RoleId } from '../config/recipes';
import { staffAtDestination } from './agents';
import { planGuestSeats, setGuestTiles } from './guestOccupancy';
import { nextId } from './ids';
import { entranceTiles } from './layout';
import { hasOwn, leaseKey, parseLeaseKey, type LeaseKey, type TaskId } from './leases';
import {
  activeRestaurant,
  compareIds,
  sortedValues,
  type Order,
  type OrderBlock,
  type Party,
  type ServiceHost,
  type ServiceTaskKind,
  type TableState,
  type WorkItem,
} from './service';
import { cancelTask, completeTask, createTask, getTask, isLive, releaseByTask, startTask, type Task } from './tasks';
import type { EntityId, Tile } from './types';
import { applyWear, isBroken, scaledDurationTicks, touchesBrokenStation } from './wear';

const PRIORITY: Readonly<Record<Exclude<ServiceTaskKind, 'occupy_table'>, number>> = {
  deliver_order: 3,
  cook_order: 2,
  take_order: 2,
  seat_party: 2,
  prep_order: 1,
  clear_table: 1,
  wash_dishes: 1,
};

const ROLE_OF: Readonly<Record<WorkItem['kind'], RoleId>> = {
  seat_party: 'waiter',
  take_order: 'waiter',
  deliver_order: 'waiter',
  clear_table: 'cleaner',
  prep_order: 'chef',
  cook_order: 'chef',
  wash_dishes: 'cleaner',
};

function recipeOf(order: Order): RecipeDef {
  return RECIPES[order.dish];
}

function stepSeconds(recipe: RecipeDef, stations: readonly StationKind[]): number {
  return recipe.steps.filter((s) => stations.includes(s.station)).reduce((sum, s) => sum + s.seconds, 0);
}

function getOrder(sim: ServiceHost, id: EntityId | undefined): Order | undefined {
  return id !== undefined && hasOwn(sim.service.orders, id) ? sim.service.orders[id] : undefined;
}

function getParty(sim: ServiceHost, id: EntityId | undefined): Party | undefined {
  return id !== undefined && hasOwn(sim.service.parties, id) ? sim.service.parties[id] : undefined;
}

function getTable(sim: ServiceHost, id: EntityId | null | undefined): TableState | undefined {
  const tables = activeRestaurant(sim).tables;
  return id != null && hasOwn(tables, id) ? tables[id] : undefined;
}

/** True while the task can still run (open, claimed, in progress). */
function isPending(sim: ServiceHost, taskId: TaskId | null): boolean {
  if (taskId === null) return false;
  const t = getTask(sim.board, taskId);
  return t !== undefined && (t.state === 'open' || isLive(t.state));
}

/** Slot keys that a live task holds or an open task will claim. */
function spokenFor(sim: ServiceHost): Set<string> {
  const out = new Set<string>(Object.keys(sim.board.leases));
  for (const t of Object.values(sim.board.tasks)) {
    if (t.state === 'open') for (const k of t.requiredLeaseKeys ?? []) out.add(k);
  }
  return out;
}

/** Slots of every working (not broken) station of `kind`. */
function slotKeys(sim: ServiceHost, kind: StationKind): LeaseKey[] {
  const out: LeaseKey[] = [];
  for (const st of sortedValues(activeRestaurant(sim).stations)) {
    if (st.kind !== kind || isBroken(st)) continue;
    for (let i = 0; i < st.slots; i++) out.push(kind === 'pass' ? leaseKey.passSlot(st.id, i) : leaseKey.stationSlot(st.id, i));
  }
  return out;
}

/** No working station of `kind`: broken if one exists but is broken, else missing. */
function missingReason(sim: ServiceHost, kind: StationKind): OrderBlock {
  return Object.values(activeRestaurant(sim).stations).some((st) => st.kind === kind)
    ? 'broken_equipment'
    : 'no_station';
}

/**
 * A slot of `kind` nobody holds or has queued for; else the first slot (the
 * task waits for it), or undefined when the station does not exist.
 */
function pickSlot(sim: ServiceHost, kind: StationKind, busy: Set<string>): LeaseKey | undefined {
  const keys = slotKeys(sim, kind);
  return keys.find((k) => !busy.has(k)) ?? keys[0];
}

/** A pass slot with no food, no holder and no queued claim; never a fallback. */
function pickFreePassSlot(sim: ServiceHost, busy: Set<string>): LeaseKey | undefined {
  return slotKeys(sim, 'pass').find((k) => !busy.has(k) && sim.service.passContents[k] === undefined);
}

function stationTile(sim: ServiceHost, slot: LeaseKey): Tile | undefined {
  const { ownerId } = parseLeaseKey(slot);
  return activeRestaurant(sim).stations[ownerId]?.interactionTile;
}

function addWork(
  sim: ServiceHost,
  kind: WorkItem['kind'],
  seconds: number,
  requiredLeaseKeys: readonly LeaseKey[],
  refs: Omit<WorkItem, 'taskId' | 'kind' | 'durationTicks' | 'elapsedTicks' | 'started'>,
  destination?: Tile,
): TaskId {
  const taskId = createTask(sim, {
    kind,
    createdTick: sim.tick,
    priority: PRIORITY[kind],
    role: ROLE_OF[kind],
    requiredLeaseKeys,
    destination,
  });
  sim.service.work[taskId] = {
    taskId,
    kind,
    durationTicks: Math.max(1, secondsToTicks(seconds)),
    elapsedTicks: 0,
    started: false,
    ...refs,
  };
  return taskId;
}

/** Cancels a service task and drops its timer. Safe on null / finished ids. */
export function cancelServiceTask(sim: ServiceHost, taskId: TaskId | null): void {
  if (taskId === null) return;
  cancelTask(sim, taskId);
  delete sim.service.work[taskId];
}

/**
 * Puts an order back the way it was before its prep started: ingredients go
 * back to stock, the plate back to the clean stack, status back to `ordered`.
 * Only for a started prep that has not finished.
 */
function undoPrepStart(sim: ServiceHost, order: Order): void {
  if (order.status !== 'preparing' || order.prepped) return;
  const inv = activeRestaurant(sim).inventory;
  if (order.reservedIngredients > 0) {
    inv.reservedIngredients = Math.max(0, inv.reservedIngredients - order.reservedIngredients);
    inv.ingredients += order.reservedIngredients;
    order.reservedIngredients = 0;
  }
  if (order.hasPlate) {
    inv.cleanPlates += 1;
    order.hasPlate = false;
  }
  order.status = 'ordered';
}

/**
 * Cancels every unfinished service task (open, claimed or in progress) that
 * needs a slot of a broken station, and undoes start effects that would
 * otherwise strand its order (a started prep: reservations returned, order
 * back to `ordered`). The planner then replans each order on a working
 * station, or marks it `broken_equipment` until one exists. Cook and wash
 * starts reserve nothing, so cancelling them is enough.
 */
export function cancelServiceTasksOnBrokenStations(sim: ServiceHost): TaskId[] {
  const out: TaskId[] = [];
  // Filter before sorting: the board keeps finished tasks, and this runs twice a tick.
  const pending = Object.values(sim.board.tasks)
    .filter((t) => t.state === 'open' || isLive(t.state))
    .sort(taskOrder);
  for (const task of pending) {
    const keys = [...(task.requiredLeaseKeys ?? []), ...task.leaseKeys];
    if (keys.length === 0 || !touchesBrokenStation(sim.empire, keys)) continue;
    const w = hasOwn(sim.service.work, task.id) ? sim.service.work[task.id] : undefined;
    if (w === undefined) {
      // Not service work: only drop it while still unclaimed.
      if (task.state === 'open') {
        cancelTask(sim, task.id);
        out.push(task.id);
      }
      continue;
    }
    cancelServiceTask(sim, task.id);
    if (w.started && w.kind === 'prep_order') {
      const order = getOrder(sim, w.orderId);
      if (order) undoPrepStart(sim, order);
    }
    const order = getOrder(sim, w.orderId);
    if (order?.taskId === task.id) order.taskId = null;
    if (sim.service.washTaskId === task.id) sim.service.washTaskId = null;
    out.push(task.id);
  }
  return out;
}

/** Reopens owned work while retaining its timer, start effects and reservations. */
export function requeueServiceWork(sim: ServiceHost, taskId: TaskId): boolean {
  if (!hasOwn(sim.service.work, taskId)) return false;
  releaseByTask(sim, taskId);
  return true;
}

/** One order per guest, all `ordered`. */
export function createOrdersForParty(sim: ServiceHost, party: Party): void {
  if (party.tableId === null) throw new Error(`createOrdersForParty: party ${party.id} has no table`);
  for (let i = 0; i < party.size; i++) {
    const id = nextId(sim.ids, 'order');
    sim.service.orders[id] = {
      id,
      partyId: party.id,
      tableId: party.tableId,
      dish: DEFAULT_DISH,
      status: 'ordered',
      createdTick: sim.tick,
      reservedIngredients: 0,
      hasPlate: false,
      prepped: false,
      passSlot: null,
      taskId: null,
      blocked: null,
      servedTick: null,
    };
    party.orderIds.push(id);
  }
}

/**
 * Cancels an unserved order: its task is cancelled (leases released), reserved
 * ingredients are written off, food on the pass is discarded and its plate
 * goes to the dirty stack. Served and cancelled orders are left alone.
 */
export function discardOrder(sim: ServiceHost, order: Order): void {
  if (order.status === 'served' || order.status === 'cancelled') return;
  const inv = activeRestaurant(sim).inventory;
  cancelServiceTask(sim, order.taskId);
  order.taskId = null;
  if (order.reservedIngredients > 0) {
    inv.reservedIngredients = Math.max(0, inv.reservedIngredients - order.reservedIngredients);
    order.reservedIngredients = 0;
  }
  if (order.passSlot !== null) {
    if (sim.service.passContents[order.passSlot] === order.id) delete sim.service.passContents[order.passSlot];
    order.passSlot = null;
  }
  if (order.hasPlate) {
    inv.dirtyPlates += 1;
    order.hasPlate = false;
  }
  order.blocked = null;
  order.status = 'cancelled';
}

// --- Planning ---------------------------------------------------------------

function planOrder(sim: ServiceHost, order: Order, busy: Set<string>): void {
  if (isPending(sim, order.taskId)) return;
  order.taskId = null;
  const recipe = recipeOf(order);
  const inv = activeRestaurant(sim).inventory;
  const block = (reason: OrderBlock): void => {
    order.blocked = reason;
  };

  if (order.status === 'ordered') {
    if (inv.ingredients < recipe.ingredientPortions) return block('no_stock');
    if (inv.cleanPlates < 1) return block('no_plates');
    const fridge = pickSlot(sim, 'fridge', busy);
    const prep = pickSlot(sim, 'prep', busy);
    if (!fridge) return block(missingReason(sim, 'fridge'));
    if (!prep) return block(missingReason(sim, 'prep'));
    order.blocked = null;
    order.taskId = addWork(sim, 'prep_order', stepSeconds(recipe, ['fridge', 'prep']), [fridge, prep], {
      orderId: order.id,
    }, stationTile(sim, prep));
    busy.add(fridge).add(prep);
  } else if (order.status === 'preparing' && order.prepped) {
    const cooker = pickSlot(sim, 'cooker', busy);
    if (!cooker) return block(missingReason(sim, 'cooker'));
    const pass = pickFreePassSlot(sim, busy);
    if (!pass) return block(slotKeys(sim, 'pass').length === 0 ? missingReason(sim, 'pass') : 'pass_full');
    order.blocked = null;
    order.taskId = addWork(sim, 'cook_order', stepSeconds(recipe, ['cooker', 'pass']), [cooker, pass], {
      orderId: order.id,
      passSlot: pass,
    }, stationTile(sim, cooker));
    busy.add(cooker).add(pass);
  } else if (order.status === 'ready') {
    order.blocked = null;
    order.taskId = addWork(sim, 'deliver_order', BALANCE.serviceSeconds.deliver, [leaseKey.order(order.id)], {
      orderId: order.id,
    }, getTable(sim, order.tableId)?.interactionTile);
  }
}

function planParty(sim: ServiceHost, party: Party): void {
  if (isPending(sim, party.taskId)) return;
  party.taskId = null;
  const table = getTable(sim, party.tableId);
  if (party.status === 'seating') {
    // Waiter walks to the entrance queue to collect the party, not an empty table.
    const door = entranceTiles(activeRestaurant(sim))[0] ?? party.guestTiles?.[0] ?? table?.interactionTile;
    party.taskId = addWork(sim, 'seat_party', BALANCE.serviceSeconds.seatParty, [], { partyId: party.id }, door);
  } else if (party.status === 'ordering') {
    party.taskId = addWork(sim, 'take_order', BALANCE.serviceSeconds.takeOrder, [], { partyId: party.id }, table?.interactionTile);
  }
}

/** Creates the next task for every order, party, dirty table and the dish stack. */
export function planServiceTasks(sim: ServiceHost): void {
  const busy = spokenFor(sim);
  for (const party of sortedValues(sim.service.parties)) planParty(sim, party);
  for (const order of sortedValues(sim.service.orders)) planOrder(sim, order, busy);

  const restaurant = activeRestaurant(sim);
  for (const table of sortedValues(restaurant.tables)) {
    if (!table.dirty || isPending(sim, table.clearTaskId)) continue;
    table.clearTaskId = addWork(sim, 'clear_table', BALANCE.serviceSeconds.clearTable, [], {
      tableId: table.id,
    }, table.interactionTile);
  }

  if (restaurant.inventory.dirtyPlates > 0 && !isPending(sim, sim.service.washTaskId)) {
    sim.service.washTaskId = null;
    const washer = pickSlot(sim, 'dishwasher', busy);
    const bin = pickSlot(sim, 'bin', busy);
    if (washer && bin) {
      sim.service.washTaskId = addWork(
        sim, 'wash_dishes', BALANCE.serviceSeconds.washDishes, [washer, bin], {}, stationTile(sim, washer),
      );
    }
  }
}

// --- Work execution -----------------------------------------------------------

/** Start effects. Returns false when the task was cancelled instead. */
function onStart(sim: ServiceHost, w: WorkItem): boolean {
  const inv = activeRestaurant(sim).inventory;
  if (w.kind === 'prep_order') {
    const order = getOrder(sim, w.orderId);
    if (!order || order.status !== 'ordered') {
      cancelServiceTask(sim, w.taskId);
      return false;
    }
    const portions = recipeOf(order).ingredientPortions;
    const reason: OrderBlock | null = inv.ingredients < portions ? 'no_stock' : inv.cleanPlates < 1 ? 'no_plates' : null;
    if (reason !== null) {
      cancelServiceTask(sim, w.taskId);
      order.taskId = null;
      order.blocked = reason;
      return false;
    }
    inv.ingredients -= portions;
    inv.reservedIngredients += portions;
    inv.cleanPlates -= 1;
    order.reservedIngredients = portions;
    order.hasPlate = true;
    order.status = 'preparing';
    order.blocked = null;
  } else if (w.kind === 'wash_dishes') {
    w.batch = inv.dirtyPlates;
  }
  return true;
}

function onComplete(sim: ServiceHost, w: WorkItem): void {
  const inv = activeRestaurant(sim).inventory;
  switch (w.kind) {
    case 'seat_party': {
      const party = getParty(sim, w.partyId);
      if (party?.status === 'seating') {
        const site = activeRestaurant(sim);
        const table = party.tableId ? site.tables[party.tableId] : undefined;
        if (table) {
          const seats = planGuestSeats(site, party, table) ?? [];
          if (seats.length === party.size) setGuestTiles(site.grid, party, seats);
        }
        party.status = 'ordering';
      }
      if (party) party.taskId = null;
      return;
    }
    case 'take_order': {
      const party = getParty(sim, w.partyId);
      if (!party) return;
      party.taskId = null;
      if (party.status !== 'ordering') return;
      createOrdersForParty(sim, party);
      party.status = 'waiting_food';
      return;
    }
    case 'prep_order': {
      const order = getOrder(sim, w.orderId);
      if (!order) return;
      order.taskId = null;
      order.prepped = true;
      return;
    }
    case 'cook_order': {
      const order = getOrder(sim, w.orderId);
      if (!order || w.passSlot === undefined) return;
      order.taskId = null;
      inv.reservedIngredients = Math.max(0, inv.reservedIngredients - order.reservedIngredients);
      order.reservedIngredients = 0;
      sim.service.passContents[w.passSlot] = order.id;
      order.passSlot = w.passSlot;
      order.status = 'ready';
      return;
    }
    case 'deliver_order': {
      const order = getOrder(sim, w.orderId);
      if (!order) return;
      order.taskId = null;
      const party = getParty(sim, order.partyId);
      const table = getTable(sim, order.tableId);
      const slot = order.passSlot;
      // Deliver only the dish that matches this orderId to its own party's table.
      if (order.status !== 'ready' || slot === null || sim.service.passContents[slot] !== order.id) return;
      if (!party || !table || party.tableId !== order.tableId || table.partyId !== party.id) return;
      delete sim.service.passContents[slot];
      order.passSlot = null;
      order.hasPlate = false;
      table.plates += 1;
      order.status = 'served';
      order.servedTick = sim.tick;
      return;
    }
    case 'clear_table': {
      const table = getTable(sim, w.tableId);
      if (!table) return;
      table.clearTaskId = null;
      inv.dirtyPlates += table.plates;
      table.plates = 0;
      table.dirty = false;
      return;
    }
    case 'wash_dishes': {
      sim.service.washTaskId = null;
      const batch = Math.min(w.batch ?? 0, inv.dirtyPlates);
      inv.dirtyPlates -= batch;
      inv.cleanPlates += batch;
      return;
    }
    default: {
      const unknown: never = w.kind;
      throw new Error(`onComplete: unknown work ${String(unknown)}`);
    }
  }
}

function taskOrder(a: Task, b: Task): number {
  return compareIds(a.id, b.id);
}

/**
 * Advances claimed / in-progress service tasks at their destinations. Start
 * effects run once, even if the work was requeued. Completion applies end
 * effects and removes the timer, as does cancelling the task.
 */
export function runServiceWork(sim: ServiceHost): void {
  const tasks = Object.keys(sim.service.work)
    .map((id) => getTask(sim.board, id))
    .filter((t): t is Task => t !== undefined)
    .sort(taskOrder);
  for (const id of Object.keys(sim.service.work)) {
    const t = getTask(sim.board, id);
    if (!t || t.state === 'done' || t.state === 'cancelled') delete sim.service.work[id];
  }
  for (const task of tasks) {
    const w = sim.service.work[task.id];
    if (!w || !isLive(task.state) || !staffAtDestination(sim, task)) continue;
    delete task.movementWarning;
    if (task.state === 'claimed') startTask(sim, task.id);
    if (!w.started) {
      if (!onStart(sim, w)) continue;
      w.started = true;
      // Worn stations stretch the job; fixed once, when it starts.
      w.durationTicks = scaledDurationTicks(sim, w.durationTicks, task.leaseKeys);
    }
    w.elapsedTicks += 1;
    if (w.elapsedTicks < w.durationTicks) continue;
    const used = [...task.leaseKeys];
    completeTask(sim, task.id);
    delete sim.service.work[task.id];
    applyWear(sim, used);
    onComplete(sim, w);
  }
}

