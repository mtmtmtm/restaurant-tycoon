/**
 * Guest parties: arrival, seating, patience, eating, paying and leaving.
 *
 *   queued ─seat claim─▶ seating ─seat_party─▶ ordering ─take_order─▶
 *   waiting_food ─all served─▶ eating ─eat timer─▶ paid
 *   any of queued…waiting_food ─patience─▶ left (cancelForPartyLeave)
 *
 * Seating is atomic: a party claims seats 0…size-1 at one free, clean table
 * through an `occupy_table` task owned by the party itself (no role, so staff
 * never pick it up), or stays queued. Smallest fitting table first; a party
 * that fits nowhere does not block smaller parties behind it.
 *
 * Patience runs from arrival until the last order is served. Success pays the
 * dish price per served guest plus a satisfaction-scaled tip, and earns
 * reputation by satisfaction (see `partyPayment`); an impatient leave costs
 * `repOnImpatientLeave` once per party.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE, secondsToTicks } from '../config/balance';
import { RECIPES } from '../config/recipes';
import { adjustReputation, recordSale } from './economy';
import { placeGuestQueue, planGuestSeats, setGuestTiles } from './guestOccupancy';
import { nextId } from './ids';
import { areAllFree, hasOwn, leaseKey, type LeaseKey } from './leases';
import { cancelServiceTask, discardOrder } from './orders';
import { activeRestaurant, compareIds, sortedValues, type Order, type Party, type ServiceHost, type TableState } from './service';
import { completeTask, createTask, startTask, tryClaimTask } from './tasks';
import type { EntityId } from './types';

const ACTIVE: ReadonlySet<Party['status']> = new Set(['queued', 'seating', 'ordering', 'waiting_food']);

/** Adds a party to the queue. Size is drawn from the sim rng (1–4) unless given. */
export function spawnParty(sim: ServiceHost, opts: { size?: number } = {}): EntityId {
  const { partySizeMin, partySizeMax } = BALANCE;
  const size = opts.size ?? sim.rng.int(partySizeMin, partySizeMax);
  if (!Number.isInteger(size) || size < partySizeMin || size > partySizeMax) {
    throw new RangeError(`spawnParty: size must be ${partySizeMin}–${partySizeMax}, got ${size}`);
  }
  const id = nextId(sim.ids, 'party');
  sim.service.parties[id] = {
    id,
    size,
    status: 'queued',
    arrivedTick: sim.tick,
    tableId: null,
    occupyTaskId: null,
    taskId: null,
    orderIds: [],
    servedTick: null,
    eatUntilTick: null,
    satisfaction: null,
    leftTick: null,
    guestTiles: [],
  };
  sim.service.queue.push(id);
  return id;
}

function seatKeys(table: TableState, size: number): LeaseKey[] {
  return Array.from({ length: size }, (_, i) => leaseKey.tableSeat(table.id, i));
}

function tableFor(sim: ServiceHost, party: Party) {
  const site = activeRestaurant(sim);
  const { size } = party;
  const candidates = Object.values(site.tables).filter(
    (t) =>
      t.seatCount >= size &&
      t.partyId === null &&
      !t.dirty &&
      t.plates === 0 &&
      areAllFree(sim.board.leases, seatKeys(t, t.seatCount)),
  );
  candidates.sort((a, b) => a.seatCount - b.seatCount || compareIds(a.id, b.id));
  for (const table of candidates) {
    const tiles = planGuestSeats(site, party, table);
    if (!tiles || tiles.length === size) return { table, tiles };
  }
}

/** Seats queued parties in arrival order wherever a whole table is free. */
export function seatQueuedParties(sim: ServiceHost): void {
  const stillQueued: EntityId[] = [];
  for (const partyId of sim.service.queue) {
    const party = hasOwn(sim.service.parties, partyId) ? sim.service.parties[partyId] : undefined;
    if (!party || party.status !== 'queued') continue;
    const seating = tableFor(sim, party);
    if (!seating) {
      stillQueued.push(partyId);
      continue;
    }
    const { table } = seating;
    const keys = seatKeys(table, party.size);
    const taskId = createTask(sim, { kind: 'occupy_table', createdTick: sim.tick });
    if (!tryClaimTask(sim, taskId, party.id, keys)) {
      // Unreachable after the free check; never leave a half-claimed table.
      cancelServiceTask(sim, taskId);
      stillQueued.push(partyId);
      continue;
    }
    startTask(sim, taskId);
    // Leave the walkable queue so staff can reach the door. Guests stay visually
    // lined up via render until seat_party finishes, then take their table seats.
    setGuestTiles(activeRestaurant(sim).grid, party, []);
    table.partyId = party.id;
    party.tableId = table.id;
    party.occupyTaskId = taskId;
    party.status = 'seating';
  }
  sim.service.queue = stillQueued;
  placeGuestQueue(activeRestaurant(sim), sim.service);
}

function satisfactionFor(waitTicks: number): number {
  const full = BALANCE.satisfactionFullSeconds;
  const span = BALANCE.patienceSeconds - full;
  const waited = waitTicks / BALANCE.tickHz;
  if (span <= 0) return waited <= full ? 1 : 0;
  return Math.min(1, Math.max(0, 1 - (waited - full) / span));
}

/** Frees the seats; the table is dirty if any plates were left on it. */
function vacateTable(sim: ServiceHost, party: Party, done: boolean): void {
  setGuestTiles(activeRestaurant(sim).grid, party, []);
  if (party.occupyTaskId !== null) {
    if (done) completeTask(sim, party.occupyTaskId);
    else cancelServiceTask(sim, party.occupyTaskId);
  }
  const tables = activeRestaurant(sim).tables;
  const table = party.tableId !== null && hasOwn(tables, party.tableId) ? tables[party.tableId] : undefined;
  if (table && table.partyId === party.id) {
    table.partyId = null;
    if (table.plates > 0) table.dirty = true;
  }
}

export interface PartyPayment {
  /** Served guests (one dish each). */
  served: number;
  /** Dish sales: sell price of every served order. */
  revenue: number;
  /** Satisfaction tip on top of `revenue` (whole dollars). */
  tip: number;
  /** Reputation change on pay (never negative). */
  rep: number;
}

/**
 * What a paying party hands over. Pure, so the day summary and the floor's
 * `+$` / `★` popups agree with the sim:
 * - revenue: `sellPrice` per served order;
 * - tip: `round(revenue × tipFractionAtFullSatisfaction × satisfaction)`;
 * - rep: `repOnSuccess` per served guest when satisfaction is at least
 *   `satisfactionRepFloor` (none below it), plus `repBonusDelighted` once
 *   when it reaches `satisfactionDelightThreshold`.
 * A party with no satisfaction recorded (older saves) tips nothing and earns
 * the base reputation, as before satisfaction paid.
 */
export function partyPayment(
  party: Pick<Party, 'orderIds' | 'satisfaction'>, orders: Readonly<Record<string, Order | undefined>>,
): PartyPayment {
  let served = 0;
  let revenue = 0;
  for (const id of party.orderIds) {
    const order = hasOwn(orders, id) ? orders[id] : undefined;
    if (order?.status !== 'served') continue;
    served += 1;
    revenue += RECIPES[order.dish].sellPrice;
  }
  const satisfaction = party.satisfaction;
  if (served === 0) return { served, revenue, tip: 0, rep: 0 };
  if (satisfaction === null || !Number.isFinite(satisfaction)) {
    return { served, revenue, tip: 0, rep: BALANCE.repOnSuccess * served };
  }
  const s = Math.min(1, Math.max(0, satisfaction));
  const tip = Math.round(revenue * BALANCE.tipFractionAtFullSatisfaction * s);
  let rep = s >= BALANCE.satisfactionRepFloor ? BALANCE.repOnSuccess * served : 0;
  if (s >= BALANCE.satisfactionDelightThreshold) rep += BALANCE.repBonusDelighted;
  return { served, revenue, tip, rep };
}

/** Eating party pays for every served order (plus tip) and leaves (table left dirty if plates remain). */
export function payAndLeave(sim: ServiceHost, party: Party): void {
  const { revenue, tip, rep } = partyPayment(party, sim.service.orders);
  recordSale(sim.empire, revenue + tip);
  adjustReputation(sim.empire, rep);
  vacateTable(sim, party, true);
  party.status = 'paid';
  party.leftTick = sim.tick;
}

/**
 * Party leaves without paying: reputation −2 (once), every unserved order is
 * discarded (tasks cancelled so stove/pass/order leases free, reserved
 * ingredients written off, pass food binned, plates to the dish stack), the
 * party's waiter task and seats are released, and a table with plates on it is
 * left dirty for clearing. Paid or already-left parties are a no-op.
 */
export function cancelForPartyLeave(sim: ServiceHost, partyId: EntityId): void {
  const party = hasOwn(sim.service.parties, partyId) ? sim.service.parties[partyId] : undefined;
  if (!party || party.status === 'paid' || party.status === 'left') return;
  adjustReputation(sim.empire, BALANCE.repOnImpatientLeave);
  sim.service.queue = sim.service.queue.filter((id) => id !== partyId);
  cancelServiceTask(sim, party.taskId);
  party.taskId = null;
  for (const id of party.orderIds) {
    const order = sim.service.orders[id];
    if (order) discardOrder(sim, order);
  }
  vacateTable(sim, party, false);
  party.status = 'left';
  party.leftTick = sim.tick;
}

/** Patience, served → eating, and eating → pay; then seats the queue. */
export function updateParties(sim: ServiceHost): void {
  const patienceTicks = secondsToTicks(BALANCE.patienceSeconds);
  for (const party of sortedValues(sim.service.parties)) {
    if (party.status === 'waiting_food') {
      const orders = party.orderIds.map((id) => sim.service.orders[id]);
      if (orders.length > 0 && orders.every((o) => o?.status === 'served')) {
        party.servedTick = sim.tick;
        party.satisfaction = satisfactionFor(sim.tick - party.arrivedTick);
        party.eatUntilTick = sim.tick + secondsToTicks(BALANCE.eatSeconds);
        party.status = 'eating';
        continue;
      }
    }
    if (ACTIVE.has(party.status) && sim.tick - party.arrivedTick >= patienceTicks) {
      cancelForPartyLeave(sim, party.id);
    } else if (party.status === 'eating' && party.eatUntilTick !== null && sim.tick >= party.eatUntilTick) {
      payAndLeave(sim, party);
    }
  }
  seatQueuedParties(sim);
}
