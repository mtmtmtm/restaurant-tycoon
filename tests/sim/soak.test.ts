/**
 * Soak: 30 full day cycles on the starter restaurant at max speed
 * (prep → service → closing → summary → next day), with a simple prep bot
 * that restocks and repairs. A short open window keeps CI fast while still
 * crossing 30 real day boundaries, closing included.
 */
import { describe, expect, it } from 'vitest';
import { BALANCE, secondsToTicks } from '../../src/config/balance';
import { GameSim } from '../../src/sim/GameSim';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { activeRestaurant, assertServiceInvariants } from '../../src/sim/service';

const DAYS = 30;
const OPEN_SECONDS = 60;
const RESTOCK_TO = 20;
/** Open window + the closing cap + slack: a day that runs longer is stuck. */
const MAX_DAY_TICKS = secondsToTicks(OPEN_SECONDS + BALANCE.closingMaxSeconds + 30);
const CHECK_EVERY_TICKS = 10;

function prepBot(sim: GameSim): void {
  const r = activeRestaurant(sim);
  // The schedule must take, or the day stalls with no cause reported.
  expect(sim.dispatch({ type: 'set_schedule', openTick: 0, closeTick: secondsToTicks(OPEN_SECONDS) })).toEqual({ ok: true });
  // Spending results are ignored on purpose: below the debt floor it fails closed.
  const missing = RESTOCK_TO - r.inventory.ingredients;
  if (missing > 0) sim.dispatch({ type: 'buy_ingredients', portions: missing });
  for (const station of Object.values(r.stations)) {
    if (station.condition < BALANCE.equipmentConditionMax / 2) {
      sim.dispatch({ type: 'repair_equipment', targetId: station.id });
    }
  }
}

function assertHealthy(sim: GameSim): void {
  assertLeaseInvariants(sim);
  assertServiceInvariants(sim);
  const { cash, sharedReputation: reputation } = sim.empire;
  expect(Number.isFinite(cash)).toBe(true);
  expect(reputation).toBeGreaterThanOrEqual(BALANCE.reputationMin);
  expect(reputation).toBeLessThanOrEqual(BALANCE.reputationMax);
}

describe('soak', () => {
  it(`runs ${DAYS} starter days at max speed without breaking invariants`, () => {
    const sim = GameSim.newGame({ seed: 7, layout: 'starter' });
    let served = 0;

    for (let day = 1; day <= DAYS; day++) {
      expect(sim.phase).toBe('prep');
      expect(sim.serialize().day).toBe(day);
      prepBot(sim);
      expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });

      let ticks = 0;
      while (sim.phase !== 'summary') {
        sim.step();
        ticks += 1;
        if (ticks % CHECK_EVERY_TICKS === 0) assertHealthy(sim);
        if (ticks > MAX_DAY_TICKS) throw new Error(`day ${day} did not reach summary in ${MAX_DAY_TICKS} ticks`);
      }
      assertHealthy(sim);

      const summary = sim.getSnapshot().lastSummary;
      expect(summary?.day).toBe(day);
      expect(Number.isFinite(summary?.cashEnd)).toBe(true);
      expect(summary!.servedGuests + summary!.lostGuests).toBeLessThanOrEqual(summary!.arrivedGuests);
      served += summary!.servedGuests;

      // The summary save resumes to the same state.
      const saved = sim.serialize();
      const resumed = GameSim.newGame({ seed: 1, layout: 'empty' });
      resumed.load(saved);
      expect(resumed.serialize()).toEqual(saved);

      expect(sim.dispatch({ type: 'next_day' })).toEqual({ ok: true });
      // The day is over: no live work, leases or travel carry into prep.
      expect(sim.board.leases).toEqual({});
      expect(Object.values(sim.staff).every((m) => m.travel === undefined)).toBe(true);
    }

    expect(sim.serialize().day).toBe(DAYS + 1);
    expect(served).toBeGreaterThan(0);
  });
});
