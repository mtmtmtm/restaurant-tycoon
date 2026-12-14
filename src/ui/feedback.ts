/**
 * Text the HUD shows for command failures, money, and the day clock.
 * Pure: no DOM.
 */

import { DEBT_BAILOUT_FLOOR, COST_CATEGORIES, type CostCategory, type DaySummary } from '../sim/economy';
import type { SimPhase } from '../sim/types';
import type { SimSnapshot } from '../sim/snapshot';

export interface CommandFailure {
  reason: string;
  reasons?: readonly string[];
}

/** Every line the player should read. `reasons` wins when the sim sent a list. */
export function commandMessages(failure: CommandFailure): string[] {
  if (failure.reasons && failure.reasons.length > 0) return [...failure.reasons];
  return [failure.reason];
}

export function formatCommandFailure(failure: CommandFailure): string {
  return commandMessages(failure).join('\n');
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return 'Something went wrong';
}

export function formatCash(cash: number): string {
  if (!Number.isFinite(cash)) return '—';
  const rounded = Math.round(cash);
  const sign = rounded < 0 ? '-' : '';
  return `${sign}$${Math.abs(rounded).toLocaleString('en-US')}`;
}

/** Extra cash label when spending is constrained. */
export function cashStatus(cash: number): string | null {
  if (!Number.isFinite(cash)) return null;
  if (cash <= DEBT_BAILOUT_FLOOR) return 'Purchases blocked';
  if (cash < 0) return 'In debt';
  return null;
}

export function formatDelta(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const rounded = Math.round(n);
  return rounded > 0 ? `+${rounded}` : String(rounded);
}

export function formatSatisfaction(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${Math.round(value * 100)}%`;
}

/** Whole seconds of sim time as m:ss. */
export function formatSimClock(ticks: number, tickHz: number): string {
  const total = Math.max(0, Math.floor(tickHz > 0 ? ticks / tickHz : 0));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

export function ticksToSeconds(ticks: number, tickHz: number): number {
  return tickHz > 0 ? ticks / tickHz : 0;
}

const COST_LABEL: Record<CostCategory, string> = {
  wages: 'Wages',
  ingredients: 'Ingredients',
  repairs: 'Repairs',
  furniture: 'Furniture',
  expansion: 'Second location',
};

/** Non-zero cost lines. Expansion is labeled "Second location" when it was paid. */
export function summaryCostRows(summary: DaySummary): { label: string; amount: number }[] {
  return COST_CATEGORIES.filter((key) => summary.costs[key] !== 0).map((key) => ({
    label: COST_LABEL[key],
    amount: summary.costs[key],
  }));
}

export function phaseLabel(phase: SimPhase): string {
  switch (phase) {
    case 'prep':
      return 'Prep';
    case 'service':
      return 'Service';
    case 'closing':
      return 'Closing';
    case 'summary':
      return 'Summary';
    default: {
      const unknown: never = phase;
      return String(unknown);
    }
  }
}

/** Guest forecast for the Forecast stat. Kept off the Clock label. */
export function forecastLabel(guests: number): string {
  return `About ${guests}`;
}

/** Whole seconds left on a job, for the inspector. `finishing` when the timer has run out. */
export function formatRemainingSeconds(seconds: number): string {
  if (!Number.isFinite(seconds)) return '—';
  const left = Math.max(0, Math.ceil(seconds));
  return left === 0 ? 'finishing' : `${left}s left`;
}

export function clockLabel(snapshot: SimSnapshot): string {
  if (snapshot.phase === 'prep') {
    const open = formatSimClock(snapshot.schedule.openTick, snapshot.tickHz);
    const close = formatSimClock(snapshot.schedule.closeTick, snapshot.tickHz);
    return `${open}–${close}`;
  }
  if (snapshot.phase === 'summary') return 'Day complete';
  const clock = snapshot.serviceClock;
  if (!clock || clock.closing || snapshot.phase === 'closing') return 'Closing';
  const left = Math.max(0, clock.closeTick - clock.elapsedTicks);
  return `${formatSimClock(clock.elapsedTicks, snapshot.tickHz)} · ${formatSimClock(left, snapshot.tickHz)} left`;
}
