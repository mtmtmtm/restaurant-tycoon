/**
 * Autosave driver: the game loop steps and dispatches through it instead of
 * the sim directly. It saves
 * - after a successful command (meaningful change: layout, hire, buy, open…),
 * - on the tick a phase changes (service → closing → summary),
 * - every `BALANCE.autosaveEveryTicks` while a day is running (service or
 *   closing), counted from the last save.
 *
 * Each save is a synchronous `serialize()` at a tick boundary; the write is
 * queued behind earlier writes so they land in order. Write failures go to
 * `onError` / `lastError` and never throw into the loop. The sim stays pure:
 * it does not know it is being saved.
 */

import { BALANCE } from '../config/balance';
import type { CommandResult, SimCommand } from '../sim/commands';
import type { GameSim } from '../sim/GameSim';
import type { SimPhase } from '../sim/types';
import { SaveSupersededError, type LocalStore } from './localStore';

export interface AutosaveOptions {
  everyTicks?: number;
  onError?: (err: unknown) => void;
}

export class Autosaver {
  private readonly everyTicks: number;
  private readonly onError: ((err: unknown) => void) | undefined;
  private lastPhase: SimPhase;
  private lastSavedTick: number;
  private queue: Promise<void> = Promise.resolve();
  private superseded = false;
  lastError: unknown = null;

  constructor(private readonly sim: GameSim, private readonly store: LocalStore, options: AutosaveOptions = {}) {
    this.everyTicks = options.everyTicks ?? BALANCE.autosaveEveryTicks;
    if (!Number.isInteger(this.everyTicks) || this.everyTicks < 1) {
      throw new RangeError(`Autosaver: everyTicks must be a positive integer, got ${this.everyTicks}`);
    }
    this.onError = options.onError;
    this.lastPhase = sim.phase;
    this.lastSavedTick = sim.tick;
  }

  /** Re-reads phase and tick after the sim was replaced in place (e.g. `loadInto`). */
  resync(): void {
    this.lastPhase = this.sim.phase;
    this.lastSavedTick = this.sim.tick;
    this.superseded = false;
    this.lastError = null;
  }

  /** Steps one tick at a time so no phase boundary or cadence tick is skipped. */
  step(nTicks = 1): void {
    if (!Number.isInteger(nTicks) || nTicks < 0) {
      throw new RangeError(`Autosaver.step: nTicks must be a non-negative integer, got ${nTicks}`);
    }
    for (let i = 0; i < nTicks; i++) {
      this.sim.step();
      if (this.superseded) continue;
      const phase = this.sim.phase;
      if (phase !== this.lastPhase) this.saveNow();
      else if ((phase === 'service' || phase === 'closing') && this.sim.tick - this.lastSavedTick >= this.everyTicks) {
        this.saveNow();
      }
    }
  }

  dispatch(cmd: SimCommand): CommandResult {
    const result = this.sim.dispatch(cmd);
    if (result.ok && cmd.type !== 'noop') this.saveNow();
    return result;
  }

  /** Captures the sim now and queues the write. */
  saveNow(): void {
    if (this.superseded) return;
    this.lastPhase = this.sim.phase;
    this.lastSavedTick = this.sim.tick;
    let env;
    try {
      env = this.store.envelopeFor(this.sim);
    } catch (err) {
      this.fail(err);
      return;
    }
    // Captured now: a clearSave issued before this write runs drops it.
    const epoch = this.store.epoch;
    this.queue = this.queue.then(async () => {
      if (!this.superseded) await this.store.writeEnvelope(env, epoch);
    }).catch((err: unknown) => {
      if (err instanceof SaveSupersededError) this.superseded = true;
      this.fail(err);
    });
  }

  /** Resolves when every queued write has finished (or failed). */
  flush(): Promise<void> {
    return this.queue;
  }

  private fail(err: unknown): void {
    this.lastError = err;
    try {
      this.onError?.(err);
    } catch {
      // An observer that throws must not reject the queue and stall later saves.
    }
  }
}
