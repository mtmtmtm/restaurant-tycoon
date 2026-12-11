/**
 * Deterministic fixed-step simulation shell. Later tasks extend `step` and
 * `dispatch`; for now `step` only advances the tick counter.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE } from '../config/balance';
import type { CommandResult, SimCommand } from './commands';
import { createIdState, nextId } from './ids';
import { createRng, type Rng } from './rng';
import { assertValidTaskBoard } from './invariants';
import { createTaskBoard, type TaskBoardState } from './tasks';
import { buildSnapshot, cloneJSON, type SimSnapshot } from './snapshot';
import { SIM_STATE_VERSION, type LoadableSimState, type NewGameOptions, type SimStateJSON } from './types';

export class GameSim {
  private state: SimStateJSON;
  private rng: Rng;

  private constructor(state: SimStateJSON) {
    this.state = state;
    this.rng = createRng(0);
    this.rng.setState(state.rngState);
  }

  static newGame({ seed }: NewGameOptions): GameSim {
    const normalizedSeed = seed >>> 0;
    const ids = createIdState();
    const restaurantId = nextId(ids, 'restaurant');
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
        restaurants: { [restaurantId]: { id: restaurantId, name: 'Restaurant 1' } },
        activeRestaurantId: restaurantId,
      },
      board: createTaskBoard(),
    });
  }

  /**
   * Live task board, for sim-internal systems (`tryClaimTask(sim, ...)`).
   * UI must read `getSnapshot()` instead; this is not a detached copy.
   */
  get board(): TaskBoardState {
    return this.state.board;
  }

  step(nTicks = 1): void {
    if (!Number.isInteger(nTicks) || nTicks < 0) {
      throw new RangeError(`GameSim.step: nTicks must be a non-negative integer, got ${nTicks}`);
    }
    for (let i = 0; i < nTicks; i++) this.tick();
  }

  private tick(): void {
    this.state.tick += 1;
  }

  dispatch(cmd: SimCommand): CommandResult {
    switch (cmd.type) {
      case 'noop':
        return { ok: true };
      default: {
        const unknown: never = cmd.type;
        return { ok: false, reason: `unknown command: ${String(unknown)}` };
      }
    }
  }

  getSnapshot(): SimSnapshot {
    return buildSnapshot(this.state, BALANCE.tickHz);
  }

  serialize(): SimStateJSON {
    this.state.rngState = this.rng.getState();
    return cloneJSON(this.state);
  }

  /**
   * Replaces the state. Accepts the current shape and the earlier version-1
   * shape without `board` (it gets an empty board). A board that is present
   * is validated first; a bad one throws and leaves the current state alone.
   */
  load(state: LoadableSimState): void {
    if (state.version !== SIM_STATE_VERSION) {
      throw new Error(`GameSim.load: unsupported state version ${String(state.version)}`);
    }
    const next = cloneJSON(state);
    if (next.board === undefined) next.board = createTaskBoard();
    else assertValidTaskBoard(next.board);
    this.state = next as SimStateJSON;
    this.rng.setState(this.state.rngState);
  }
}
