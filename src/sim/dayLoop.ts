/**
 * Service-day tick order. Later tasks fill the phases that are still empty.
 * `assign_staff` runs now so idle staff pick up open work as ticks pass.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { assignAvailableStaff, type AgentHost } from './agents';

export const DAY_TICK_PHASES = ['arrivals', 'task_progress', 'movement', 'assign_staff', 'economy'] as const;

export type DayTickPhase = (typeof DAY_TICK_PHASES)[number];

/** Runs the phases that exist today. Arrivals, progress, movement, and economy are later tasks. */
export function runDayTick(sim: AgentHost): void {
  for (const phase of DAY_TICK_PHASES) {
    switch (phase) {
      case 'assign_staff':
        assignAvailableStaff(sim);
        break;
      case 'arrivals':
      case 'task_progress':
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
