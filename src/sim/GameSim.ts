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
import { canSpend, createLedger, forecastGuests, isValidLedger, spendFor, type DayLedger } from './economy';
import { dayClockProblem, defaultSchedule, scheduleProblem, type DaySchedule } from './schedule';
import { repairStation } from './wear';
import { createIdState, nextId, type IdState } from './ids';
import { assertValidTaskBoard } from './invariants';
import { createRng, type Rng } from './rng';
import { activeRestaurant, assertValidService, createServiceState, startingInventory, type ServiceState } from './service';
import type { EmpireState } from '../empire/types';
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
      case 'move_object':
      case 'rotate_object':
      case 'remove_object':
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
    return placed;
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
    if (next.ledger === undefined) next.ledger = createLedger(next.empire as EmpireState);
    else if (!isValidLedger(next.ledger)) throw new Error('GameSim.load: ledger is invalid');
    next.lastSummary ??= null;
    if (typeof next.empire !== 'object' || next.empire === null || typeof next.empire.restaurants !== 'object' || next.empire.restaurants === null) {
      throw new Error('GameSim.load: empire.restaurants is invalid');
    }
    for (const [id, r] of Object.entries(next.empire.restaurants)) normalizeRestaurant(id, r);
    const candidate = next as SimStateJSON;
    assertLoadableService(candidate);
    assertValidStaff(candidate.staff, activeRestaurant(candidate).grid);
    this.state = candidate;
    this.stream.setState(this.state.rngState);
  }
}
