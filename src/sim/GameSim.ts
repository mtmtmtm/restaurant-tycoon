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
import { runDayTick } from './dayLoop';
import { createIdState, nextId, type IdState } from './ids';
import { assertValidTaskBoard } from './invariants';
import { createRng, type Rng } from './rng';
import { activeRestaurant, assertValidService, createServiceState, startingInventory, type ServiceState } from './service';
import type { EmpireState } from '../empire/types';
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

  static newGame({ seed, layout = 'empty' }: NewGameOptions): GameSim {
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
    return new GameSim({
      version: SIM_STATE_VERSION,
      seed: normalizedSeed,
      tick: 0,
      day: 1,
      phase: 'prep',
      rngState: createRng(normalizedSeed).getState(),
      ids,
      empire: {
        cash: BALANCE.startingCash,
        sharedReputation: BALANCE.startingReputation,
        restaurantLevel: BALANCE.startingLevel,
        restaurants: { [restaurantId]: restaurant },
        activeRestaurantId: restaurantId,
      },
      board: createTaskBoard(),
      staff,
      service: createServiceState(),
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
    runDayTick(this);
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
      case 'move_object':
      case 'rotate_object':
      case 'remove_object':
      case 'hire_staff':
      case 'fire_staff':
        return applyLayoutCommand(this, cmd);
      case 'open_day':
        return this.openDay();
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
    this.state.phase = 'service';
    return { ok: true };
  }

  getSnapshot(): SimSnapshot {
    return buildSnapshot(this.state, BALANCE.tickHz);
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
