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
import { POINTER_GESTURE_PX as rendererGesturePx } from '../../src/render/GameRenderer';
import { POINTER_GESTURE_PX, advancePointerDrag, createPointerDrag } from '../../src/render/pointerGesture';
import {
  activeSite,
  fairnessAlerts,
  inspectTile,
  JAM_ALERT_SECONDS,
  listServiceTasks,
  resolveFloorTap,
  staffChoice,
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
      tips: 0,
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
      // A waiter has been stuck 3 s stepping onto the full tile 1,1.
      staff: {
        ...base.staff,
        blocked_waiter: {
          id: 'blocked_waiter', role: 'waiter', tile: { x: 1, y: 2 },
          travel: { taskId: 'task_9', destination: { x: 1, y: 0 }, path: [{ x: 1, y: 1 }], blockedTicks: 3 * base.tickHz },
        },
      },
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
    expect(alerts).toContain('Tile 1,1 is full (2/2): Waiter blocked 3s');
    expect(alerts.some((text) => text.includes('stuck'))).toBe(true);
    expect(listServiceTasks(patched)).toEqual([
      expect.objectContaining({ taskId: 'task_1', role: 'chef', warning: 'stuck', label: 'Cook · order_1' }),
    ]);
  });
});

describe('jam alerts only for real blocks (P2 polish)', () => {
  function fullTile(blockedTicks: number | null): SimSnapshot {
    const base = GameSim.newGame({ seed: 4 }).getSnapshot();
    const site = activeSite(base)!;
    const staff = blockedTicks === null ? base.staff : {
      ...base.staff,
      walker: {
        id: 'walker', role: 'chef' as const, tile: { x: 7, y: 6 },
        travel: { taskId: 'task_9', destination: { x: 9, y: 6 }, path: [{ x: 8, y: 6 }, { x: 9, y: 6 }], blockedTicks },
      },
    };
    return {
      ...base,
      phase: 'service',
      staff,
      empire: {
        ...base.empire,
        restaurants: {
          ...base.empire.restaurants,
          [site.id]: {
            ...site,
            // A seated guest and the waiter serving them: ordinary 2/2.
            grid: { ...site.grid!, actorsByTile: { ...site.grid!.actorsByTile, '8,6': ['party_1/guest/0', 'staff_2'] } },
          },
        },
      },
    };
  }
  const jams = (snap: SimSnapshot) => fairnessAlerts(snap).filter((alert) => alert.id.startsWith('jam-'));

  it('does not alert on a full seat tile nobody is waiting for', () => {
    expect(jams(fullTile(null))).toEqual([]);
  });

  it('does not alert on a short block while people pass', () => {
    expect(jams(fullTile(JAM_ALERT_SECONDS * BALANCE.tickHz - 1))).toEqual([]);
  });

  it('alerts once someone has been blocked on the full tile long enough', () => {
    expect(jams(fullTile(JAM_ALERT_SECONDS * BALANCE.tickHz)).map((alert) => alert.text)).toEqual([
      `Tile 8,6 is full (2/2): Chef blocked ${JAM_ALERT_SECONDS}s`,
    ]);
  });

  it('a normal starter service day raises no jam alert', () => {
    const sim = GameSim.newGame({ seed: 1 });
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    let jamTicks = 0;
    let fullTicks = 0;
    while (sim.phase !== 'summary') {
      sim.step(5);
      const snap = sim.getSnapshot();
      const grid = activeSite(snap)!.grid!;
      if (Object.values(grid.actorsByTile).some((a) => (a?.length ?? 0) >= BALANCE.tileCapacity)) fullTicks += 1;
      if (jams(snap).length > 0) jamTicks += 1;
    }
    // Tiles do fill up during ordinary service; none of it is a jam.
    expect(fullTicks).toBeGreaterThan(0);
    expect(jamTicks).toBe(0);
  });
});

describe('inspect panel, staff pick, and gesture threshold', () => {
  it('does not place, move, rotate, or remove while the inspect panel is showing', () => {
    const snap = GameSim.newGame({ seed: 1 }).getSnapshot();
    const plant = Object.values(activeSite(snap)!.objects).find((obj) => obj.kind === 'decor');
    expect(plant).toBeDefined();
    const base = {
      placeKind: 'decor' as const,
      placeRotation: 0 as const,
      pendingMoveId: null,
    };
    for (const tool of ['place', 'rotate', 'remove'] as const) {
      const outcome = resolveFloorTap(snap, plant!.origin, { ...base, tool }, 'inspect');
      expect(outcome.command).toBeNull();
    }
    const moving = resolveFloorTap(
      snap,
      { x: 2, y: 6 },
      { ...base, tool: 'move', pendingMoveId: plant!.id },
      'inspect',
    );
    expect(moving.command).toBeNull();
    expect(resolveFloorTap(snap, plant!.origin, { ...base, tool: 'remove' }, 'inspect').selection?.objectId).toBe(plant!.id);
    expect(resolveFloorTap(snap, plant!.origin, { ...base, tool: 'remove' }, 'prepare').command).toEqual({
      type: 'remove_object',
      objectId: plant!.id,
    });
  });

  it('keeps the second staff member on a shared tile and reassigns that id', () => {
    const snap = GameSim.newGame({ seed: 1 }).getSnapshot();
    const members = Object.values(snap.staff);
    expect(members.length).toBeGreaterThanOrEqual(2);
    const tile = { x: 4, y: 4 };
    const firstMember = members[0]!;
    const secondMember = members[1]!;
    const patched: SimSnapshot = {
      ...snap,
      staff: {
        ...snap.staff,
        [firstMember.id]: { ...firstMember, tile },
        [secondMember.id]: { ...secondMember, tile },
      },
    };
    const inspection = inspectTile(patched, tile);
    expect(inspection.staffIds).toHaveLength(2);
    const second = inspection.staffIds[1];
    expect(second).toBeDefined();
    const picked = staffChoice({ ...inspection, explicitStaffId: second });
    expect(picked).toBe(second);
    expect(picked).not.toBe(inspection.staffIds[0]);
    expect({ type: 'reassign_staff' as const, staffId: picked!, taskId: 'task_1' }.staffId).toBe(second);
    expect(staffChoice(inspection)).toBe(inspection.staffIds[0]);
  });

  it('does not remove after a pan past the shared threshold, and a shorter move still taps', () => {
    expect(rendererGesturePx).toBe(POINTER_GESTURE_PX);
    const snap = GameSim.newGame({ seed: 1 }).getSnapshot();
    const plant = Object.values(activeSite(snap)!.objects).find((obj) => obj.kind === 'decor');
    expect(plant).toBeDefined();
    const removeState = {
      tool: 'remove' as const,
      placeKind: 'decor' as const,
      placeRotation: 0 as const,
      pendingMoveId: null,
    };

    const held = advancePointerDrag(createPointerDrag(0, 0), POINTER_GESTURE_PX, 0);
    expect(held.drag.panning).toBe(false);
    expect(held.dx).toBe(0);
    expect(held.dy).toBe(0);
    const panned = advancePointerDrag(held.drag, POINTER_GESTURE_PX + 1, 0);
    expect(panned.drag.panning).toBe(true);
    expect(panned.dx).toBe(1);

    const panTracker = createTapTracker();
    panTracker.pointerDown(1, 0, 0);
    panTracker.pointerMove(1, POINTER_GESTURE_PX + 1, 0);
    const panRelease = panTracker.pointerUp(1, POINTER_GESTURE_PX + 1, 0);
    expect(panRelease).toBeNull();
    const panCommand = panRelease ? resolveFloorTap(snap, plant!.origin, removeState).command : null;
    expect(panCommand).toBeNull();

    const tapTracker = createTapTracker();
    tapTracker.pointerDown(1, 0, 0);
    tapTracker.pointerMove(1, POINTER_GESTURE_PX, 0);
    expect(tapTracker.pointerUp(1, POINTER_GESTURE_PX, 0)).toEqual({ x: POINTER_GESTURE_PX, y: 0 });
    expect(resolveFloorTap(snap, plant!.origin, removeState).command).toEqual({
      type: 'remove_object',
      objectId: plant!.id,
    });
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
