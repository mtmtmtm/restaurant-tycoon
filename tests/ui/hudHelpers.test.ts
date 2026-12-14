import { describe, expect, it } from 'vitest';
import { BALANCE, secondsToTicks } from '../../src/config/balance';
import { GameSim } from '../../src/sim/GameSim';
import type { SimSnapshot } from '../../src/sim/snapshot';
import {
  cashStatus,
  clockLabel,
  forecastLabel,
  formatCash,
  formatCommandFailure,
  formatRemainingSeconds,
  formatSimClock,
  summaryCostRows,
} from '../../src/ui/feedback';
import { POINTER_GESTURE_PX as rendererGesturePx } from '../../src/render/GameRenderer';
import { POINTER_GESTURE_PX, advancePointerDrag, createPointerDrag } from '../../src/render/pointerGesture';
import {
  activeSite,
  fairnessAlerts,
  hireLimitCopy,
  hireSlotHint,
  inspectTile,
  JAM_ALERT_SECONDS,
  listServiceTasks,
  orderLine,
  partyRows,
  repProgress,
  resolveFloorTap,
  shouldAutoOpenInspect,
  staffCapacity,
  staffChoice,
  staffGivenName,
  staffRowLabel,
  stockPressure,
} from '../../src/ui/floorModel';
import { hudChromeInsets } from '../../src/ui/hudChrome';
import { compareIds, type Order, type Party } from '../../src/sim/service';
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
    expect(alerts).toContain('Waiter is stuck in a crowded aisle (3s)');
    expect(alerts.some((text) => text.includes('stuck'))).toBe(true);
    expect(listServiceTasks(patched)).toEqual([
      expect.objectContaining({ taskId: 'task_1', role: 'chef', warning: 'stuck', label: 'Cook', remainingSeconds: 3.5 }),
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
      `Chef is stuck in a crowded aisle (${JAM_ALERT_SECONDS}s)`,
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

describe('HUD labels, hire cap, and camera insets (P3 polish)', () => {
  it('names staff from their id, and keeps coordinates out of the row', () => {
    expect(staffGivenName('staff_1')).toBe('Alex');
    expect(staffGivenName('staff_2')).toBe('Blair');
    expect(staffGivenName('staff_3')).toBe('Casey');
    expect(staffGivenName('staff_1')).toBe(staffGivenName('staff_1'));
    expect(new Set(['staff_1', 'staff_2', 'staff_3', 'staff_4'].map(staffGivenName)).size).toBe(4);
    expect(staffRowLabel({ id: 'staff_1', role: 'chef' })).toBe('Alex · Chef');
  });

  it('puts the forecast beside the clock during prep, and shows level progress', () => {
    const snap = GameSim.newGame({ seed: 1 }).getSnapshot();
    expect(snap.phase).toBe('prep');
    expect(clockLabel(snap)).toBe('0:00–5:00');
    expect(clockLabel(snap).toLowerCase()).not.toContain('guest');
    expect(forecastLabel(snap.forecastGuests)).toBe('About 12');
    expect(repProgress(1, 50)).toMatchObject({ text: 'Lv 1 · 50/60' });
    expect(repProgress(3, 90).text).toBe('Lv 3 · 90/100');
    expect(formatRemainingSeconds(3.2)).toBe('4s left');
    expect(formatRemainingSeconds(0)).toBe('finishing');
  });

  it('disables hiring at the cap and points the last opening at a chef', () => {
    const sim = GameSim.newGame({ seed: 1 });
    const open = staffCapacity(sim.getSnapshot());
    expect(open).toMatchObject({ count: 3, max: 4, atCap: false });
    expect(hireLimitCopy(open)).toBeNull();
    expect(hireSlotHint(sim.getSnapshot(), open)).toMatch(/hire a chef/);

    const cleaner = Object.values(sim.getSnapshot().staff).find((member) => member.role === 'cleaner');
    expect(cleaner).toBeDefined();
    expect(sim.dispatch({ type: 'fire_staff', staffId: cleaner!.id }).ok).toBe(true);
    expect(sim.dispatch({ type: 'hire_staff', role: 'chef' }).ok).toBe(true);
    const roomForWaiter = staffCapacity(sim.getSnapshot());
    expect(roomForWaiter).toMatchObject({ count: 3, max: 4, atCap: false });
    expect(hireSlotHint(sim.getSnapshot(), roomForWaiter)).toBeNull();

    expect(sim.dispatch({ type: 'hire_staff', role: 'waiter' }).ok).toBe(true);
    const full = staffCapacity(sim.getSnapshot());
    expect(full.atCap).toBe(true);
    expect(hireLimitCopy(full)).toBe('Staff limit for level 1 — unlocks more at level 2.');
    expect(hireSlotHint(sim.getSnapshot(), full)).toBeNull();
  });

  it('flags stock at 2 or under the open-day forecast', () => {
    const snap = GameSim.newGame({ seed: 1 }).getSnapshot();
    expect(stockPressure(snap)).toEqual({ ingredients: false, plates: false });
    const site = activeSite(snap)!;
    const lowIngredients = {
      ...snap,
      empire: {
        ...snap.empire,
        restaurants: {
          ...snap.empire.restaurants,
          [site.id]: { ...site, inventory: { ...site.inventory, ingredients: 11, cleanPlates: 5 } },
        },
      },
    };
    expect(stockPressure(lowIngredients)).toEqual({ ingredients: true, plates: true });

    const duringService = { ...lowIngredients, phase: 'service' as const };
    expect(stockPressure(duringService)).toEqual({ ingredients: false, plates: false });
    const siteService = activeSite(duringService)!;
    const almostOut = {
      ...duringService,
      empire: {
        ...duringService.empire,
        restaurants: {
          ...duringService.empire.restaurants,
          [siteService.id]: { ...siteService, inventory: { ...siteService.inventory, ingredients: 2, cleanPlates: 1 } },
        },
      },
    };
    expect(stockPressure(almostOut)).toEqual({ ingredients: true, plates: true });
  });

  it('keeps Inspect closed for prep build taps and opens it while inspecting', () => {
    expect(shouldAutoOpenInspect(true, 'place')).toBe(false);
    expect(shouldAutoOpenInspect(true, 'move')).toBe(false);
    expect(shouldAutoOpenInspect(true, 'rotate')).toBe(false);
    expect(shouldAutoOpenInspect(true, 'remove')).toBe(false);
    expect(shouldAutoOpenInspect(true, 'inspect')).toBe(true);
    expect(shouldAutoOpenInspect(true, 'move', 'staff_1')).toBe(true);
    expect(shouldAutoOpenInspect(false, 'place')).toBe(true);
  });

  it('labels a seated party and a job in seconds, without raw ids', () => {
    const snap = GameSim.newGame({ seed: 1 }).getSnapshot();
    const tableId = Object.keys(activeSite(snap)!.tables).sort(compareIds)[0]!;
    const party: Party = {
      id: 'party_9',
      size: 4,
      status: 'waiting_food',
      arrivedTick: 0,
      tableId,
      occupyTaskId: null,
      taskId: null,
      orderIds: [],
      servedTick: null,
      eatUntilTick: null,
      satisfaction: null,
      leftTick: null,
    };
    const withParty: SimSnapshot = {
      ...snap,
      service: {
        ...snap.service,
        parties: { party_9: party },
        work: {
          task_1: {
            taskId: 'task_1',
            kind: 'seat_party',
            durationTicks: snap.tickHz * 5,
            elapsedTicks: snap.tickHz,
            started: true,
            partyId: party.id,
            tableId,
          },
        },
      },
    };
    expect(partyRows(withParty).map((row) => row.headline)).toEqual(['Table 1 · party of 4']);
    expect(listServiceTasks(withParty)[0]).toMatchObject({ label: 'Seat party · Table 1', remainingSeconds: 4 });
    const queued: Party = { ...party, id: 'party_2', tableId: null, status: 'queued', size: 2 };
    expect(partyRows({ ...snap, service: { ...snap.service, parties: { party_2: queued } } })[0]?.headline).toBe('Party of 2');
    const order: Order = {
      id: 'order_1',
      partyId: party.id,
      tableId,
      dish: 'house_special',
      status: 'preparing',
      createdTick: 0,
      reservedIngredients: 1,
      hasPlate: false,
      prepped: false,
      passSlot: null,
      taskId: null,
      blocked: 'no_stock',
      servedTick: null,
    };
    expect(orderLine(order)).toBe('House Special · Cooking · out of ingredients');
  });

  it('keeps jam filtering and speaks it as an aisle, with info separated from urgent', () => {
    const snap = GameSim.newGame({ seed: 1 }).getSnapshot();
    const pass = fairnessAlerts({
      ...snap,
      service: {
        ...snap.service,
        passContents: { slot: 'order_1' } as SimSnapshot['service']['passContents'],
      },
    });
    expect(pass).toEqual([{ id: 'pass', text: '1 dish waiting on the pass', tone: 'info' }]);
  });

  it('insets side panels on a desktop gap and bottom sheets on a phone', () => {
    const root = { left: 0, right: 1200, top: 0, bottom: 800, width: 1200, height: 800 };
    const topbar = { left: 8, right: 1192, top: 8, bottom: 64, width: 1184, height: 56 };
    const dock = { left: 400, right: 800, top: 720, bottom: 792, width: 400, height: 72 };
    const prepare = { left: 8, right: 348, top: 200, bottom: 710, width: 340, height: 510 };
    const inspect = { left: 840, right: 1192, top: 220, bottom: 710, width: 352, height: 490 };
    expect(hudChromeInsets(root, { topbar, dock, prepare, inspect })).toEqual({
      left: 360,
      right: 372,
      top: 76,
      bottom: 92,
    });
    const collapsed = { left: 8, right: 348, top: 640, bottom: 710, width: 340, height: 70 };
    const tucked = hudChromeInsets(root, { topbar, dock, prepare: collapsed });
    expect(tucked.left).toBe(0);
    expect(tucked.bottom).toBe(172);
    const phone = { left: 0, right: 400, top: 0, bottom: 800, width: 400, height: 800 };
    const sheet = { left: 8, right: 392, top: 400, bottom: 700, width: 384, height: 300 };
    const mobile = hudChromeInsets(phone, { prepare: sheet });
    expect(mobile.left).toBe(0);
    expect(mobile.right).toBe(0);
    expect(mobile.bottom).toBe(412);
  });
});
