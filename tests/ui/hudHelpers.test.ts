import { describe, expect, it } from 'vitest';
import { BALANCE, secondsToTicks } from '../../src/config/balance';
import { GameSim } from '../../src/sim/GameSim';
import type { SimSnapshot } from '../../src/sim/snapshot';
import {
  cashStatus,
  formatCash,
  formatCommandFailure,
  formatSimClock,
  summaryCostRows,
} from '../../src/ui/feedback';
import {
  activeSite,
  fairnessAlerts,
  inspectTile,
  listServiceTasks,
  resolveFloorTap,
} from '../../src/ui/floorModel';
import { advanceSimClock, clampSpeed, type SimClock } from '../../src/ui/simClock';
import { createTapTracker } from '../../src/ui/tapTracker';
import type { DaySummary } from '../../src/sim/economy';

const placeState = {
  tool: 'place' as const,
  placeKind: 'decor' as const,
  placeRotation: 0 as const,
  pendingMoveId: null,
};

describe('sim clock', () => {
  it('turns wall time into ticks and a fractional alpha', () => {
    const clock: SimClock = { elapsedMs: 0 };
    const step = advanceSimClock(clock, 80, { paused: false, speed: 1, tickMs: 50, maxTicks: 16 });
    expect(step.ticks).toBe(1);
    expect(step.alpha).toBeCloseTo(0.6);
  });

  it('does not bank time while paused', () => {
    const clock: SimClock = { elapsedMs: 0 };
    expect(advanceSimClock(clock, 1000, { paused: true, speed: 1, tickMs: 50, maxTicks: 16 })).toEqual({ ticks: 0, alpha: 0 });
    const next = advanceSimClock(clock, 40, { paused: false, speed: 1, tickMs: 50, maxTicks: 16 });
    expect(next.ticks).toBe(0);
    expect(next.alpha).toBeCloseTo(0.8);
  });

  it('scales by speed and caps a long frame', () => {
    const fast: SimClock = { elapsedMs: 0 };
    expect(advanceSimClock(fast, 50, { paused: false, speed: 2, tickMs: 50, maxTicks: 16 }).ticks).toBe(2);
    const stalled: SimClock = { elapsedMs: 0 };
    const capped = advanceSimClock(stalled, 10_000, { paused: false, speed: 4, tickMs: 50, maxTicks: 2 });
    expect(capped.ticks).toBe(2);
    expect(capped.alpha).toBe(0);
  });

  it('clamps speed to the balance list, preferring the slower tie', () => {
    expect(clampSpeed(1)).toBe(1);
    expect(clampSpeed(3)).toBe(2);
    expect(clampSpeed(100)).toBe(4);
    expect(BALANCE.speeds).toContain(clampSpeed(2));
  });
});

describe('command and money text', () => {
  it('shows each rejection reason on its own line', () => {
    expect(formatCommandFailure({ reason: 'a; b', reasons: ['no entrance', 'no tables'] })).toBe('no entrance\nno tables');
    expect(formatCommandFailure({ reason: 'not enough cash' })).toBe('not enough cash');
  });

  it('uses the sim reason list when a day cannot open', () => {
    const result = GameSim.newGame({ seed: 1, layout: 'empty' }).dispatch({ type: 'open_day' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(formatCommandFailure(result)).toBe((result.reasons ?? [result.reason]).join('\n'));
  });

  it('formats cash, debt, and the second-location cost', () => {
    expect(formatCash(1000)).toBe('$1,000');
    expect(formatCash(-40)).toBe('-$40');
    expect(cashStatus(-40)).toBe('In debt');
    expect(cashStatus(-200)).toBe('Purchases blocked');
    expect(cashStatus(10)).toBeNull();
    const summary: DaySummary = {
      day: 2,
      arrivedParties: 1,
      arrivedGuests: 2,
      servedGuests: 2,
      lostGuests: 0,
      revenue: 24,
      costs: { wages: 60, ingredients: 0, repairs: 0, furniture: 25, expansion: 500 },
      totalCosts: 585,
      profit: -561,
      avgSatisfaction: null,
      reputationStart: 50,
      reputationEnd: 51,
      reputationDelta: 1,
      levelStart: 1,
      levelEnd: 1,
      cashEnd: 400,
      belowBailoutFloor: false,
    };
    expect(summaryCostRows(summary).map((row) => row.label)).toEqual(['Wages', 'Furniture', 'Second location']);
  });

  it('renders sim ticks as m:ss', () => {
    expect(formatSimClock(secondsToTicks(90), 20)).toBe('1:30');
    expect(formatSimClock(secondsToTicks(6), BALANCE.tickHz)).toBe('0:06');
  });
});

describe('floor taps', () => {
  it('places, moves, and inspects from a tap', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const snap = sim.getSnapshot();
    const site = activeSite(snap);
    expect(site).toBeDefined();
    const plant = Object.values(site!.objects).find((obj) => obj.kind === 'decor');
    expect(plant).toBeDefined();

    const placed = resolveFloorTap(snap, { x: 2, y: 6 }, placeState);
    expect(placed.command).toEqual({ type: 'place_object', kind: 'decor', origin: { x: 2, y: 6 }, rotation: 0 });

    const outside = resolveFloorTap(snap, null, placeState);
    expect(outside.selection).toBeNull();
    expect(outside.command).toBeNull();

    const picked = resolveFloorTap(snap, plant!.origin, { ...placeState, tool: 'move' });
    expect(picked.command).toBeNull();
    expect(picked.pendingMoveId).toBe(plant!.id);
    const moved = resolveFloorTap(snap, { x: 2, y: 6 }, { ...placeState, tool: 'move', pendingMoveId: plant!.id });
    expect(moved.command).toEqual({ type: 'move_object', objectId: plant!.id, origin: { x: 2, y: 6 } });

    const entrance = resolveFloorTap(snap, { x: 6, y: 10 }, { ...placeState, tool: 'inspect' });
    expect(entrance.command).toBeNull();
    expect(entrance.selection?.objectId).toBeDefined();
    expect(inspectTile(snap, { x: 7, y: 2 }).staffIds.length).toBeGreaterThan(0);

    const duringService = resolveFloorTap({ ...snap, phase: 'service' }, { x: 2, y: 6 }, placeState);
    expect(duringService.command).toBeNull();
    expect(duringService.selection?.tile).toEqual({ x: 2, y: 6 });
  });
});

describe('fairness and jobs from a snapshot', () => {
  it('lists broken gear, low stock, a full tile, and a cook job', () => {
    const base = GameSim.newGame({ seed: 4 }).getSnapshot();
    const site = activeSite(base);
    expect(site?.grid).toBeDefined();
    const station = Object.values(site!.stations)[0];
    expect(station).toBeDefined();
    const patched: SimSnapshot = {
      ...base,
      phase: 'service',
      service: {
        ...base.service,
        work: {
          task_1: {
            taskId: 'task_1',
            kind: 'cook_order',
            durationTicks: 80,
            elapsedTicks: 10,
            started: true,
            orderId: 'order_1',
          },
        },
      },
      movementWarnings: [{ taskId: 'task_1', reason: 'stuck' }],
      empire: {
        ...base.empire,
        restaurants: {
          ...base.empire.restaurants,
          [site!.id]: {
            ...site!,
            stations: { ...site!.stations, [station!.id]: { ...station!, condition: 0 } },
            inventory: { ...site!.inventory, ingredients: 0, cleanPlates: 1 },
            grid: {
              ...site!.grid!,
              actorsByTile: { ...site!.grid!.actorsByTile, '1,1': ['a', 'b'] },
            },
          },
        },
      },
    };
    const alerts = fairnessAlerts(patched).map((alert) => alert.text);
    expect(alerts.some((text) => text.includes('broken'))).toBe(true);
    expect(alerts.some((text) => text.includes('Ingredients low'))).toBe(true);
    expect(alerts.some((text) => text.includes('Clean plates low'))).toBe(true);
    expect(alerts.some((text) => text.includes('Tile 1,1 is full'))).toBe(true);
    expect(alerts.some((text) => text.includes('stuck'))).toBe(true);
    expect(listServiceTasks(patched)).toEqual([
      expect.objectContaining({ taskId: 'task_1', role: 'chef', warning: 'stuck', label: 'Cook · order_1' }),
    ]);
  });
});

describe('tap tracker', () => {
  it('accepts a tap and ignores a drag or a pinch', () => {
    const taps = createTapTracker();
    taps.pointerDown(1, 0, 0);
    expect(taps.pointerUp(1, 4, 4)).toEqual({ x: 4, y: 4 });

    taps.pointerDown(1, 0, 0);
    taps.pointerMove(1, 40, 0);
    expect(taps.pointerUp(1, 40, 0)).toBeNull();

    taps.pointerDown(1, 0, 0);
    taps.pointerDown(2, 30, 0);
    expect(taps.pointerUp(1, 0, 0)).toBeNull();
    expect(taps.pointerUp(2, 36, 0)).toBeNull();

    taps.pointerDown(3, 0, 0);
    taps.pointerCancel(3);
    taps.pointerDown(4, 8, 8);
    expect(taps.pointerUp(4, 8, 8)).toEqual({ x: 8, y: 8 });
  });
});
