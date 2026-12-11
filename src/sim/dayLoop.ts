/**
 * Day cycle and the service-day tick.
 *
 * Phases:
 *   prep ──open_day──▶ service ──closeTick / close_day──▶ closing
 *   closing ──guests gone and work done (or closingMaxSeconds)──▶ summary
 *   summary ──next_day──▶ prep (day + 1)
 *
 * The clock ticks in every phase, but service systems only run in service
 * and closing. Arrivals spawn only while open (schedule.ts). At closing →
 * summary (`endServiceDay`) leftover work is abandoned, wages are charged
 * once, the level is recomputed from reputation, the report is stored and the
 * day's parties, orders and finished tasks are cleared.
 *
 * Service-day tick order:
 *   arrivals      patience, eating → pay, seat the queue (parties.ts)
 *   task_progress advance work timers (wear lands on completion), cancel
 *                 unfinished tasks on broken stations, undoing start effects,
 *                 then plan the next tasks (orders.ts)
 *   movement      walk toward tasks, replan around congestion, release stuck claims
 *   assign_staff  idle staff claim open runnable tasks
 *   economy       sales/rep apply immediately on pay or leave; wages at summary
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE, secondsToTicks } from '../config/balance';
import { RECIPES } from '../config/recipes';
import { assignAvailableStaff, runStaffMovement } from './agents';
import {
  chargeMandatory,
  COST_CATEGORIES,
  createLedger,
  dailyWages,
  DEBT_BAILOUT_FLOOR,
  levelForReputation,
  type DayLedger,
  type DaySummary,
} from './economy';
import { recordRestaurantLevel } from '../empire/empire';
import { hasOwn } from './leases';
import { cancelServiceTasksOnBrokenStations, cancelServiceTask, planServiceTasks, requeueServiceWork, runServiceWork } from './orders';
import { cancelForPartyLeave, payAndLeave, updateParties } from './parties';
import { createDayClock, elapsedTicks, spawnDueArrivals, type DayClock, type DaySchedule } from './schedule';
import { activeRestaurant, sortedValues, type Party, type ServiceHost } from './service';
import { cancelTask, getTask, isLive } from './tasks';
import type { SimPhase } from './types';

export const DAY_TICK_PHASES = ['arrivals', 'task_progress', 'movement', 'assign_staff', 'economy'] as const;

export type DayTickPhase = (typeof DAY_TICK_PHASES)[number];

export function runDayTick(sim: ServiceHost): void {
  for (const phase of DAY_TICK_PHASES) {
    switch (phase) {
      case 'arrivals':
        updateParties(sim);
        break;
      case 'task_progress':
        // Sweep first too: a loaded or edited state can hold a live task on a
        // station that is already broken, and work must not advance on it.
        cancelServiceTasksOnBrokenStations(sim);
        runServiceWork(sim);
        cancelServiceTasksOnBrokenStations(sim);
        planServiceTasks(sim);
        break;
      case 'assign_staff':
        assignAvailableStaff(sim);
        break;
      case 'movement':
        for (const task of runStaffMovement(sim)) {
          if (!requeueServiceWork(sim, task.id)) cancelTask(sim, task.id);
        }
        break;
      case 'economy':
        break;
      default: {
        const unknown: never = phase;
        throw new Error(`runDayTick: unknown phase ${String(unknown)}`);
      }
    }
  }
}

// --- Day cycle ----------------------------------------------------------------

/** The day-cycle slice of the sim state (`SimStateJSON` satisfies it). */
export interface DayCycleState {
  phase: SimPhase;
  day: number;
  schedule: DaySchedule;
  dayClock: DayClock | null;
  ledger: DayLedger;
  lastSummary: DaySummary | null;
}

const IN_HOUSE: ReadonlySet<Party['status']> = new Set(['queued', 'seating', 'ordering', 'waiting_food', 'eating']);

/** Runs one tick of whatever the current phase does (after the tick counter moved). */
export function advanceDayCycle(sim: ServiceHost, state: DayCycleState): void {
  if (state.phase === 'service') {
    const clock = state.dayClock;
    if (clock) spawnDueArrivals(sim, clock);
    runDayTick(sim);
    if (clock && elapsedTicks(clock, sim.tick) >= clock.schedule.closeTick) beginClosing(sim, state);
  } else if (state.phase === 'closing') {
    runDayTick(sim);
    const started = state.dayClock?.closingStartedTick ?? sim.tick;
    if (isServiceDrained(sim) || sim.tick - started >= secondsToTicks(BALANCE.closingMaxSeconds)) {
      endServiceDay(sim, state);
    }
  }
}

/** prep → service: plans the day's arrivals from the schedule and reputation. */
export function beginService(sim: ServiceHost, state: DayCycleState): void {
  state.dayClock = createDayClock(sim.rng, sim.tick, state.schedule, sim.empire.sharedReputation);
  state.ledger.reputationAtOpen = sim.empire.sharedReputation;
  state.ledger.levelAtOpen = sim.empire.restaurantLevel;
  state.phase = 'service';
}

/** service → closing: no more arrivals; guests already inside are served or leave. */
export function beginClosing(sim: ServiceHost, state: DayCycleState): void {
  if (state.phase !== 'service') return;
  state.dayClock ??= {
    openedAtTick: sim.tick,
    schedule: { ...state.schedule },
    arrivals: [],
    nextArrival: 0,
    closingStartedTick: null,
  };
  state.dayClock.closingStartedTick = sim.tick;
  state.phase = 'closing';
}

/** No guest inside or queued, and no service task open or running. */
export function isServiceDrained(sim: ServiceHost): boolean {
  if (sim.service.queue.length > 0) return false;
  if (Object.values(sim.service.parties).some((p) => IN_HOUSE.has(p.status))) return false;
  for (const taskId of Object.keys(sim.service.work)) {
    const t = getTask(sim.board, taskId);
    if (t && (t.state === 'open' || isLive(t.state))) return false;
  }
  return true;
}

/** The day's report from its parties and ledger (call before clearing them). */
export function buildDaySummary(sim: ServiceHost, state: DayCycleState): DaySummary {
  let arrivedGuests = 0;
  let servedGuests = 0;
  let lostGuests = 0;
  let revenue = 0;
  let satisfactionWeight = 0;
  let satisfactionSum = 0;
  const parties = Object.values(sim.service.parties);
  for (const p of parties) {
    arrivedGuests += p.size;
    if (p.status === 'left') lostGuests += p.size;
    if (p.status !== 'paid') continue;
    let served = 0;
    for (const id of p.orderIds) {
      const o = sim.service.orders[id];
      if (o?.status !== 'served') continue;
      served += 1;
      revenue += RECIPES[o.dish].sellPrice;
    }
    servedGuests += served;
    if (p.satisfaction !== null && served > 0) {
      satisfactionWeight += served;
      satisfactionSum += p.satisfaction * served;
    }
  }
  const costs = { ...state.ledger.costs };
  const totalCosts = COST_CATEGORIES.reduce((sum, c) => sum + costs[c], 0);
  const rep = sim.empire.sharedReputation;
  return {
    day: state.day,
    arrivedParties: parties.length,
    arrivedGuests,
    servedGuests,
    lostGuests,
    revenue,
    costs,
    totalCosts,
    profit: revenue - totalCosts,
    avgSatisfaction: satisfactionWeight > 0 ? satisfactionSum / satisfactionWeight : null,
    reputationStart: state.ledger.reputationAtOpen,
    reputationEnd: rep,
    reputationDelta: rep - state.ledger.reputationAtOpen,
    levelStart: state.ledger.levelAtOpen,
    levelEnd: sim.empire.restaurantLevel,
    cashEnd: sim.empire.cash,
    belowBailoutFloor: sim.empire.cash < DEBT_BAILOUT_FLOOR,
  };
}

/**
 * closing → summary. Abandons whatever is still running (guests still
 * eating pay; anyone else waiting leaves), charges wages once, recomputes the
 * level, stores the report and clears the day's parties, orders and finished
 * tasks. Dirty tables and plates carry over to the next day.
 */
export function endServiceDay(sim: ServiceHost, state: DayCycleState): DaySummary {
  for (const party of sortedValues(sim.service.parties)) {
    if (party.status === 'eating') payAndLeave(sim, party);
    else if (IN_HOUSE.has(party.status)) cancelForPartyLeave(sim, party.id);
  }
  for (const task of sortedValues(sim.board.tasks)) {
    if (task.state === 'done' || task.state === 'cancelled') continue;
    if (hasOwn(sim.service.work, task.id)) cancelServiceTask(sim, task.id);
    else cancelTask(sim, task.id);
  }
  for (const member of Object.values(sim.staff)) delete member.travel;

  const wages = dailyWages(sim.staff);
  chargeMandatory(sim.empire, wages);
  state.ledger.costs.wages += wages;
  recordRestaurantLevel(sim.empire, levelForReputation(sim.empire.sharedReputation));
  const summary = buildDaySummary(sim, state);

  const service = sim.service;
  service.parties = {};
  service.orders = {};
  service.queue = [];
  service.work = {};
  service.passContents = {};
  service.washTaskId = null;
  for (const table of Object.values(activeRestaurant(sim).tables)) table.clearTaskId = null;
  for (const [id, task] of Object.entries(sim.board.tasks)) {
    if (task.state === 'done' || task.state === 'cancelled') delete sim.board.tasks[id];
  }

  state.dayClock = null;
  state.lastSummary = summary;
  state.phase = 'summary';
  return summary;
}

/** summary → prep: next day, fresh ledger. The last report stays readable. */
export function startNextDay(sim: ServiceHost, state: DayCycleState): void {
  state.day += 1;
  state.ledger = createLedger(sim.empire);
  state.phase = 'prep';
}
