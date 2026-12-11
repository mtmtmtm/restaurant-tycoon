import { expect } from 'vitest';
import { secondsToTicks } from '../../src/config/balance';
import { GameSim } from '../../src/sim/GameSim';
import { stepUntil } from '../sim/serviceFixture';

/** Starter game opened on a short day, stepped until orders are in flight. */
export function midServiceSim(seed = 3): GameSim {
  const sim = GameSim.newGame({ seed });
  expect(sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(90) })).toEqual({ ok: true });
  expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });
  stepUntil(sim, () => Object.keys(sim.service.orders).length >= 2, 20_000);
  // A little further so cash has moved or work is mid-flight.
  sim.step(37);
  expect(sim.phase).toBe('service');
  expect(Object.keys(sim.service.orders).length).toBeGreaterThan(0);
  return sim;
}

/** In-memory `localStorage` stand-in (Storage subset). */
export class MemoryStorage {
  readonly map = new Map<string, string>();
  writes = 0;
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.writes += 1;
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}
