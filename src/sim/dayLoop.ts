/**
 * Service-day tick order:
 *   arrivals      patience, eating → pay, seat the queue (parties.ts)
 *   task_progress advance work timers, then plan the next tasks (orders.ts)
 *   movement      Task 7
 *   assign_staff  idle staff claim open runnable tasks
 *   economy       sales/rep apply immediately on pay or leave; wages are Task 9
 *
 * Pure: no DOM, render, or UI imports.
 */

import { assignAvailableStaff } from './agents';
import { planServiceTasks, runServiceWork } from './orders';
import { updateParties } from './parties';
import type { ServiceHost } from './service';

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
      case 'economy':
        break;
      default: {
        const unknown: never = phase;
        throw new Error(`runDayTick: unknown phase ${String(unknown)}`);
      }
    }
  }
}
