/**
 * Deterministic fixed-step simulation shell. `step` advances the tick and
 * runs the day loop, which advances service and staff. `dispatch` applies
 * player commands.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE } from '../config/balance';
import { applyLayoutCommand } from '../editor/layoutCommands';
import { validateLayout } from '../editor/validation';
import { assertValidStaff, reassignStaff, setTaskPriority } from './agents';
import type { CommandResult, SimCommand } from './commands';
import { advanceDayCycle, beginClosing, beginService, startNextDay } from './dayLoop';
import {
  canSpend, createLedger, forecastGuests, furnitureRefund, isValidCosts, isValidLedger, normalizeLedgerCosts, recordSale, spendFor,
  type DayLedger,
} from './economy';
import { getObject } from './layout';
import { restoreGuestOccupancy } from './guestOccupancy';
import { dayClockProblem, defaultSchedule, scheduleProblem, type DaySchedule } from './schedule';
import { repairStation } from './wear';
import { advanceCounterPast, createIdState, IdExhaustedError, nextId, type IdState } from './ids';
import { assertValidTaskBoard } from './invariants';
import { createRng, type Rng } from './rng';
import { activeRestaurant, assertValidService, createServiceState, startingInventory, type ServiceState } from './service';
import { growRestaurantFloor, highestRestaurantLevel, normalizeEmpireLevels } from '../empire/empire';
import type { EmpireState } from '../empire/types';
import { canUnlockSecondLocation } from '../empire/unlock';
import { CATALOG } from '../config/catalog';
import { hasOwn } from './leases';
import { assertLoadableService, normalizeRestaurant } from './serviceLoad';
import { buildSnapshot, cloneJSON, type SimSnapshot } from './snapshot';
import { buildStarterRestaurant, splitStarter } from './starters';
import { createTaskBoard, type TaskBoardState } from './tasks';
import {
  SIM_STATE_VERSION,
  type EntityMap,
  type LoadableSimState,
  type NewGameOptions,
  type SimPhase,
  type SimStateJSON,
  type StaffMember,
} from './types';

export class GameSim {
  private state: SimStateJSON;
  private stream: Rng;

  private constructor(state: SimStateJSON) {
    this.state = state;
    this.stream = createRng(0);
    this.stream.setState(state.rngState);
  }

  static newGame({ seed, layout = 'starter' }: NewGameOptions): GameSim {
    const normalizedSeed = seed >>> 0;
    const ids = createIdState();
    const restaurantId = nextId(ids, 'restaurant');
    const { restaurant, staff } = layout === 'starter'
      ? splitStarter(buildStarterRestaurant({ ids, id: restaurantId, name: 'Restaurant 1' }))
      : {
        restaurant: {
          id: restaurantId,
          name: 'Restaurant 1',
          inventory: startingInventory(),
          tables: {},
          stations: {},
          objects: {},
        },
        staff: {},
      };
    const empire: EmpireState = {
      cash: BALANCE.startingCash,
      sharedReputation: BALANCE.startingReputation,
      restaurantLevel: BALANCE.startingLevel,
      highestRestaurantLevel: BALANCE.startingLevel,
      restaurants: { [restaurantId]: restaurant },
      activeRestaurantId: restaurantId,
    };
    return new GameSim({
      version: SIM_STATE_VERSION,
      seed: normalizedSeed,
      tick: 0,
      day: 1,
      phase: 'prep',
      rngState: createRng(normalizedSeed).getState(),
      ids,
      empire,
      board: createTaskBoard(),
      staff,
      service: createServiceState(),
      schedule: defaultSchedule(),
      dayClock: null,
      ledger: createLedger(empire),
      lastSummary: null,
    });
  }

  /**
   * Live task board, for sim-internal systems (`tryClaimTask(sim, ...)`).
   * UI must read `getSnapshot()` instead; this is not a detached copy.
   */
  get board(): TaskBoardState {
    return this.state.board;
  }

  /**
   * Live staff map, for sim-internal systems (`addStaff`, `assignAvailableStaff`).
   * UI must read a snapshot instead; this is not a detached copy.
   */
  get staff(): EntityMap<StaffMember> {
    return this.state.staff;
  }

  /** Live service state (parties, orders, work timers). Sim-internal. */
  get service(): ServiceState {
    return this.state.service;
  }

  /** Live empire (cash, reputation, restaurants). Sim-internal; UI reads snapshots. */
  get empire(): EmpireState {
    return this.state.empire;
  }

  get phase(): SimPhase {
    return this.state.phase;
  }

  /** Live day ledger (costs booked since prep began). Sim-internal. */
  get ledger(): DayLedger {
    return this.state.ledger;
  }

  get tick(): number {
    return this.state.tick;
  }

  /** Seeded stream; its state is written back into the save on `serialize`. */
  get rng(): Rng {
    return this.stream;
  }

  /** Id counters, so sim systems can mint ids that survive save/load. */
  get ids(): IdState {
    return this.state.ids;
  }

  step(nTicks = 1): void {
    if (!Number.isInteger(nTicks) || nTicks < 0) {
      throw new RangeError(`GameSim.step: nTicks must be a non-negative integer, got ${nTicks}`);
    }
    for (let i = 0; i < nTicks; i++) this.advanceOneTick();
  }

  private advanceOneTick(): void {
    this.state.tick += 1;
    advanceDayCycle(this, this.state);
  }

  dispatch(cmd: SimCommand): CommandResult {
    switch (cmd.type) {
      case 'noop':
        return { ok: true };
      case 'reassign_staff':
        return reassignStaff(this, cmd.staffId, cmd.taskId);
      case 'set_task_priority':
        return setTaskPriority(this, cmd.taskId, cmd.priority);
      case 'place_object':
        return this.placeObject(cmd);
      case 'remove_object':
        return this.removeObject(cmd);
      case 'move_object':
      case 'rotate_object':
      case 'hire_staff':
      case 'fire_staff':
        return applyLayoutCommand(this, cmd);
      case 'open_day':
        return this.openDay();
      case 'close_day':
        if (this.state.phase !== 'service') return { ok: false, reason: 'close_day is only allowed in service' };
        beginClosing(this, this.state);
        return { ok: true };
      case 'next_day':
        if (this.state.phase !== 'summary') return { ok: false, reason: 'next_day is only allowed in summary' };
        startNextDay(this, this.state);
        return { ok: true };
      case 'set_schedule':
        return this.setSchedule({ openTick: cmd.openTick, closeTick: cmd.closeTick });
      case 'buy_ingredients':
        return this.buyIngredients(cmd.portions);
      case 'repair_equipment':
        if (this.state.phase !== 'prep') return { ok: false, reason: 'repair_equipment is only allowed in prep' };
        return repairStation(this, cmd.targetId);
      case 'unlock_restaurant':
        return this.unlockRestaurant();
      case 'set_active_restaurant':
        return this.setActiveRestaurant(cmd.restaurantId);
      default: {
        const unknown: never = cmd;
        return { ok: false, reason: `unknown command: ${String((unknown as { type?: string }).type)}` };
      }
    }
  }

  /** prep → service, only when the active layout validates. */
  private openDay(): CommandResult {
    if (this.state.phase !== 'prep') return { ok: false, reason: 'open_day is only allowed in prep' };
    const check = validateLayout(this);
    if (!check.ok) return { ok: false, reason: check.reasons.join('; '), reasons: check.reasons };
    beginService(this, this.state);
    return { ok: true };
  }

  /** Charges the catalog cost; nothing is placed or charged unless both succeed. */
  private placeObject(cmd: Extract<SimCommand, { type: 'place_object' }>): CommandResult {
    if (this.state.phase !== 'prep') return { ok: false, reason: 'place_object is only allowed in prep' };
    const def = typeof cmd.kind === 'string' && hasOwn(CATALOG, cmd.kind) ? CATALOG[cmd.kind] : undefined;
    const cost = def?.cost ?? 0;
    if (!canSpend(this.empire, cost)) return { ok: false, reason: `not enough cash (costs $${cost})` };
    const placed = applyLayoutCommand(this, cmd);
    if (placed.ok && !spendFor(this, cost, 'furniture')) throw new Error('placeObject: spend failed after check');
    if (placed.ok && placed.objectId !== undefined) this.ledger.boughtThisPrep.push(placed.objectId);
    return placed;
  }

  /**
   * Removes furniture and refunds it (`furnitureRefund`): a piece placed this
   * prep (`ledger.boughtThisPrep`) refunds its catalog cost in full and comes
   * off the ledger's furniture spend; any other piece is resold at
   * `removeResaleFraction` and the ledger is left alone.
   */
  private removeObject(cmd: Extract<SimCommand, { type: 'remove_object' }>): CommandResult {
    const obj = this.state.phase === 'prep' ? getObject(activeRestaurant(this), cmd.objectId) : undefined;
    const removed = applyLayoutCommand(this, cmd);
    if (!removed.ok || !obj) return removed;
    const bought = this.ledger.boughtThisPrep;
    const boughtAt = bought.indexOf(obj.id);
    if (boughtAt !== -1) bought.splice(boughtAt, 1);
    const refund = furnitureRefund(CATALOG[obj.kind].cost, boughtAt !== -1);
    this.ledger.costs.furniture = Math.max(0, this.ledger.costs.furniture - refund.undone);
    recordSale(this.empire, refund.total);
    return { ...removed, refund: refund.total };
  }

  private setSchedule(schedule: DaySchedule): CommandResult {
    if (this.state.phase !== 'prep') return { ok: false, reason: 'set_schedule is only allowed in prep' };
    const problem = scheduleProblem(schedule);
    if (problem) return { ok: false, reason: problem };
    this.state.schedule = { openTick: schedule.openTick, closeTick: schedule.closeTick };
    return { ok: true };
  }

  private buyIngredients(portions: unknown): CommandResult {
    if (this.state.phase !== 'prep') return { ok: false, reason: 'buy_ingredients is only allowed in prep' };
    if (!Number.isInteger(portions) || (portions as number) < 1 || (portions as number) > BALANCE.maxIngredientPurchase) {
      return { ok: false, reason: `portions must be an integer from 1 to ${BALANCE.maxIngredientPurchase}` };
    }
    const n = portions as number;
    const cost = n * BALANCE.dishBuyPrice;
    if (!spendFor(this, cost, 'ingredients')) return { ok: false, reason: `not enough cash (costs $${cost})` };
    activeRestaurant(this).inventory.ingredients += n;
    return { ok: true };
  }

  /**
   * Buys the second location: gates from `canUnlockSecondLocation`, cost via
   * `spendFor` (debt floor applies, booked as `expansion`). The new site is a
   * fresh starter whose trio waits on its own floor as `parkedStaff`.
   */
  private unlockRestaurant(): CommandResult {
    if (this.state.phase !== 'prep') return { ok: false, reason: 'unlock_restaurant is only allowed in prep' };
    const check = canUnlockSecondLocation(this.empire);
    if (!check.ok) return { ok: false, reason: check.reasons.join('; '), reasons: check.reasons };
    const ids = this.state.ids;
    // A stale counter (an older or hand-edited save) must never hand out an id
    // already in use: that would overwrite a site, or clash with its crew.
    advanceEmpireCounters(this.state);
    const n = Object.keys(this.empire.restaurants).length + 1;
    const taken = new Set(Object.values(this.empire.restaurants).map((r) => r.name));
    let name = `Restaurant ${n}`;
    for (let k = n + 1; taken.has(name); k++) name = `Restaurant ${k}`;
    // Allocate and build before paying: running out of ids must not cost
    // anything or leave counters moved. `nextId` strictly advances or throws,
    // so the collision loop ends.
    const counters = { ...ids.counters };
    let built: ReturnType<typeof splitStarter>;
    let id: string;
    try {
      id = nextId(ids, 'restaurant');
      while (hasOwn(this.empire.restaurants, id)) id = nextId(ids, 'restaurant');
      built = splitStarter(buildStarterRestaurant({ ids, id, name }));
    } catch (err) {
      if (!(err instanceof IdExhaustedError)) throw err;
      ids.counters = counters;
      return { ok: false, reason: `cannot open another restaurant: ${err.message}` };
    }
    const { restaurant, staff } = built;
    if (!spendFor(this, BALANCE.secondLocation.cost, 'expansion')) throw new Error('unlockRestaurant: spend failed after check');
    growRestaurantFloor(restaurant, highestRestaurantLevel(this.empire));
    this.empire.restaurants[id] = { ...restaurant, parkedStaff: staff };
    return { ok: true, restaurantId: id };
  }

  /**
   * Prep only: makes `restaurantId` the site that runs the next day. The
   * outgoing site's staff are parked on its floor and the incoming site's
   * staff come on duty; the shared board and service must be idle.
   */
  private setActiveRestaurant(restaurantId: unknown): CommandResult {
    if (this.state.phase !== 'prep') return { ok: false, reason: 'set_active_restaurant is only allowed in prep' };
    const { restaurants } = this.empire;
    if (typeof restaurantId !== 'string' || !hasOwn(restaurants, restaurantId)) {
      return { ok: false, reason: `unknown restaurant ${String(restaurantId)}` };
    }
    if (restaurantId === this.empire.activeRestaurantId) return { ok: true };
    const busy = Object.values(this.board.tasks).some((t) => t.state !== 'done' && t.state !== 'cancelled');
    const service = this.service;
    if (
      busy || Object.keys(this.board.leases).length > 0 || service.queue.length > 0
      || Object.keys(service.parties).length > 0 || Object.keys(service.orders).length > 0
      || Object.keys(service.work).length > 0
    ) {
      return { ok: false, reason: 'cannot switch restaurant while staff or service work is pending' };
    }
    const outgoing = activeRestaurant(this);
    const incoming = restaurants[restaurantId]!;
    for (const member of Object.values(this.state.staff)) delete member.travel;
    outgoing.parkedStaff = this.state.staff;
    this.state.staff = incoming.parkedStaff ?? {};
    delete incoming.parkedStaff;
    this.empire.activeRestaurantId = restaurantId;
    return { ok: true };
  }

  /** Guests expected if the day opened now with the current schedule. */
  forecastGuests(): number {
    return forecastGuests(this.empire.sharedReputation, this.state.schedule.closeTick - this.state.schedule.openTick);
  }

  getSnapshot(): SimSnapshot {
    return buildSnapshot(this.state, BALANCE.tickHz, this.forecastGuests());
  }

  serialize(): SimStateJSON {
    this.state.rngState = this.stream.getState();
    return cloneJSON(this.state);
  }

  /**
   * Replaces the state. Accepts the current shape and the earlier version-1
   * shapes described on `LoadableSimState`. The whole candidate (board, staff,
   * restaurants, and service cross-checked against board and restaurant) is
   * validated first; a bad one throws and leaves the current state alone.
   */
  load(state: LoadableSimState): void {
    if (state.version !== SIM_STATE_VERSION) {
      throw new Error(`GameSim.load: unsupported state version ${String(state.version)}`);
    }
    const next = cloneJSON(state);
    const scalar = scalarProblem(next);
    if (scalar) throw new Error(`GameSim.load: ${scalar}`);
    saturateIdCounters(next.ids.counters);
    if (next.board === undefined) next.board = createTaskBoard();
    else assertValidTaskBoard(next.board);
    if (next.staff === undefined) next.staff = {};
    if (next.service === undefined) next.service = createServiceState();
    else assertValidService(next.service);
    if (next.schedule === undefined) next.schedule = defaultSchedule();
    else {
      const problem = scheduleProblem(next.schedule);
      if (problem) throw new Error(`GameSim.load: ${problem}`);
    }
    const running = next.phase === 'service' || next.phase === 'closing';
    if (next.dayClock === undefined) {
      next.dayClock = running
        ? {
          openedAtTick: next.tick,
          schedule: { ...next.schedule },
          arrivals: [],
          nextArrival: 0,
          closingStartedTick: next.phase === 'closing' ? next.tick : null,
        }
        : null;
    } else if (next.dayClock === null) {
      // A running day without a clock would never close or time out.
      if (running) throw new Error(`GameSim.load: dayClock missing in ${String(next.phase)}`);
    } else {
      if (!running) throw new Error(`GameSim.load: dayClock present in ${String(next.phase)}`);
      const problem = dayClockProblem(next.dayClock, next.tick);
      if (problem) throw new Error(`GameSim.load: ${problem}`);
      if (next.phase === 'service' && next.dayClock.closingStartedTick !== null) {
        throw new Error('GameSim.load: dayClock.closingStartedTick set during service');
      }
      // Closing with no start time could never time out: closing starts now.
      if (next.phase === 'closing' && next.dayClock.closingStartedTick === null) {
        next.dayClock.closingStartedTick = next.tick;
      }
    }
    if (typeof next.empire !== 'object' || next.empire === null) throw new Error('GameSim.load: empire is invalid');
    normalizeEmpireLevels(next.empire as EmpireState);
    if (next.ledger === undefined) next.ledger = createLedger(next.empire as EmpireState);
    else {
      normalizeLedgerCosts(next.ledger);
      // Ledgers saved before per-piece refunds: nothing counts as bought this prep (resale only).
      next.ledger.boughtThisPrep ??= [];
      if (!isValidLedger(next.ledger)) throw new Error('GameSim.load: ledger is invalid');
    }
    next.lastSummary ??= null;
    if (next.lastSummary !== null) {
      if (typeof next.lastSummary !== 'object') throw new Error('GameSim.load: lastSummary is invalid');
      normalizeLedgerCosts(next.lastSummary);
      if (!isValidCosts(next.lastSummary.costs)) throw new Error('GameSim.load: lastSummary.costs is invalid');
      // Summaries written before tips existed.
      if (next.lastSummary.tips === undefined) next.lastSummary.tips = 0;
    }
    if (typeof next.empire !== 'object' || next.empire === null || typeof next.empire.restaurants !== 'object' || next.empire.restaurants === null) {
      throw new Error('GameSim.load: empire.restaurants is invalid');
    }
    const peakLevel = highestRestaurantLevel(next.empire);
    for (const [id, r] of Object.entries(next.empire.restaurants)) {
      normalizeRestaurant(id, r);
      // Earlier saves kept the starter dimensions even after earning a larger floor.
      if (peakLevel > BALANCE.startingLevel) growRestaurantFloor(r, peakLevel);
    }
    const candidate = next as SimStateJSON;
    if (typeof candidate.ids !== 'object' || candidate.ids === null
      || typeof candidate.ids.counters !== 'object' || candidate.ids.counters === null) {
      throw new Error('GameSim.load: ids is invalid');
    }
    assertLoadableService(candidate);
    assertValidStaff(candidate.staff, activeRestaurant(candidate).grid);
    restoreGuestOccupancy(activeRestaurant(candidate), candidate.service);
    assertValidParkedStaff(candidate);
    advanceEmpireCounters(candidate);
    this.state = candidate;
    this.stream.setState(this.state.rngState);
  }
}

const PHASES: readonly SimPhase[] = ['prep', 'service', 'closing', 'summary'];
const UINT32_MAX = 0xffffffff;

const isUint32 = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= UINT32_MAX;
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Required top-level scalars and enums (seed, tick, day, phase, RNG state,
 * cash, reputation, active restaurant, id counters). These have no legacy
 * defaults, so anything of the wrong type or range rejects the load before
 * it can reach a live sim. Returns the first problem, or null.
 */
function scalarProblem(state: LoadableSimState): string | null {
  const s = state as unknown as Record<string, unknown>;
  if (!isUint32(s.seed)) return `seed is ${JSON.stringify(s.seed)}`;
  if (typeof s.tick !== 'number' || !Number.isSafeInteger(s.tick) || s.tick < 0) return `tick is ${JSON.stringify(s.tick)}`;
  if (typeof s.day !== 'number' || !Number.isSafeInteger(s.day) || s.day < 1) return `day is ${JSON.stringify(s.day)}`;
  if (!PHASES.includes(s.phase as SimPhase)) return `phase is ${JSON.stringify(s.phase)}`;
  if (!isUint32(s.rngState)) return `rngState is ${JSON.stringify(s.rngState)}`;
  const empire = s.empire as Record<string, unknown> | null | undefined;
  if (typeof empire !== 'object' || empire === null || Array.isArray(empire)) return 'empire is invalid';
  if (!isFiniteNumber(empire.cash)) return `empire.cash is ${JSON.stringify(empire.cash)}`;
  if (!isFiniteNumber(empire.sharedReputation)) return `empire.sharedReputation is ${JSON.stringify(empire.sharedReputation)}`;
  const restaurants = empire.restaurants;
  if (typeof restaurants !== 'object' || restaurants === null || Array.isArray(restaurants)) return 'empire.restaurants is invalid';
  if (typeof empire.activeRestaurantId !== 'string' || !hasOwn(restaurants, empire.activeRestaurantId)) {
    return `empire.activeRestaurantId ${JSON.stringify(empire.activeRestaurantId)} is not a restaurant`;
  }
  const ids = s.ids as { counters?: unknown } | null | undefined;
  if (typeof ids !== 'object' || ids === null || typeof ids.counters !== 'object' || ids.counters === null || Array.isArray(ids.counters)) {
    return 'ids is invalid';
  }
  // Integers only: a fraction would load and then throw in `nextId` at the
  // first arrival. Integers past the safe range are allowed and saturated by
  // `saturateIdCounters` (minting then fails closed with IdExhaustedError).
  for (const [prefix, n] of Object.entries(ids.counters)) {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return `ids.counters.${prefix} is ${JSON.stringify(n)}`;
  }
  return null;
}

/** Clamps integer id counters past `Number.MAX_SAFE_INTEGER` to that limit, so every counter is a safe integer. */
function saturateIdCounters(counters: Record<string, number>): void {
  for (const [prefix, n] of Object.entries(counters)) {
    if (n > Number.MAX_SAFE_INTEGER) counters[prefix] = Number.MAX_SAFE_INTEGER;
  }
}

/**
 * Moves the restaurant and staff id counters past every restaurant and staff
 * id in the empire (on duty or parked), so minting a new site cannot reuse one.
 */
function advanceEmpireCounters(state: SimStateJSON): void {
  const { restaurants } = state.empire;
  advanceCounterPast(state.ids, 'restaurant', Object.keys(restaurants));
  const staffIds = [...Object.keys(state.staff)];
  for (const r of Object.values(restaurants)) staffIds.push(...Object.keys(r.parkedStaff ?? {}));
  advanceCounterPast(state.ids, 'staff', staffIds);
}

/**
 * Inactive sites' staff: each restaurant's `parkedStaff` must be valid on its
 * own grid (tiles reserved there), the active site has none, and no staff id
 * is both on duty and parked (or parked twice).
 */
function assertValidParkedStaff(state: SimStateJSON): void {
  const seen = new Set(Object.keys(state.staff));
  for (const [id, r] of Object.entries(state.empire.restaurants)) {
    if (r.parkedStaff === undefined) continue;
    if (id === state.empire.activeRestaurantId) throw new Error(`GameSim.load: active restaurant ${id} has parked staff`);
    assertValidStaff(r.parkedStaff, r.grid);
    for (const [sid, member] of Object.entries(r.parkedStaff)) {
      if (seen.has(sid)) throw new Error(`GameSim.load: staff ${sid} appears at more than one restaurant`);
      if (member.travel !== undefined) throw new Error(`GameSim.load: parked staff ${sid} is travelling`);
      seen.add(sid);
    }
  }
}
