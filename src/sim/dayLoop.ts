/**
 * Service-day tick order:
 *   arrivals      patience, eating → pay, seat the queue (parties.ts)
 *   task_progress advance work timers, then plan the next tasks (orders.ts)
 *   movement      walk toward tasks, replan around congestion, release stuck claims
 *   assign_staff  idle staff claim open runnable tasks
 *   economy       sales/rep apply immediately on pay or leave; wages are Task 9
 *
 * Pure: no DOM, render, or UI imports.
 */

import { assignAvailableStaff, runStaffMovement } from './agents';
import { planServiceTasks, requeueServiceWork, runServiceWork } from './orders';
import { updateParties } from './parties';
import type { ServiceHost } from './service';
import { cancelTask } from './tasks';

export const DAY_TICK_PHASES = ['arrivals', 'task_progress', 'movement', 'assign_staff', 'economy'] as const;

export type DayTickPhase = (typeof DAY_TICK_PHASES)[number];

export function runDayTick(sim: ServiceHost): void {
  for (const phase of DAY_TICK_PHASES) {
    switch (phase) {
      case 'arrivals':
        updateParties(sim);
        break;
      case 'task_progress':
        runServiceWork(sim);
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
