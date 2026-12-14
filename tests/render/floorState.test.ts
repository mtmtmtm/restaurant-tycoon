import { describe, expect, it } from 'vitest';
import { BALANCE, secondsToTicks } from '../../src/config/balance';
import { GameSim } from '../../src/sim/GameSim';
import { leaseKey } from '../../src/sim/leases';
import type { SimSnapshot } from '../../src/sim/snapshot';
import {
  derivePassDishes,
  deriveStationBadges,
  deriveTableVisuals,
  deriveWorkIndicators,
  evaluatePlacementGhost,
  GUEST_VARIANT_COUNT,
  GuestMotionTracker,
  guestVariantIndex,
  patienceColor,
  PopupTracker,
  screenFacing,
  type FloorToolOverlay,
} from '../../src/render/floorState';
import { activeSite } from '../../src/ui/floorModel';

function baseOverlay(overrides: Partial<FloorToolOverlay> = {}): FloorToolOverlay {
  return {
    selectedTile: null,
    tool: 'inspect',
    panel: 'prepare',
    placeKind: 'table_small',
    placeRotation: 0,
    pendingMoveId: null,
    ...overrides,
  };
}

describe('floor state derivations', () => {
  it('derives pass dishes on pass counter slots from service.passContents', () => {
    const base = GameSim.newGame({ seed: 1 }).getSnapshot();
    const site = activeSite(base)!;
    const passObj = Object.values(site.objects).find((o) => o.kind === 'pass')!;
    const slot0 = leaseKey.passSlot(passObj.serviceId!, 0);
    const slot2 = leaseKey.passSlot(passObj.serviceId!, 2);
    const snap: SimSnapshot = {
      ...base,
      service: {
        ...base.service,
        passContents: { [slot0]: 'order_1', [slot2]: 'order_2' },
      },
    };
    const dishes = derivePassDishes(snap, site);
    expect(dishes).toHaveLength(2);
    expect(dishes[0]!.y).toBeCloseTo(0.645);
    expect(dishes[0]!.x).not.toBe(dishes[1]!.x);
  });

  it('derives served plates and dirty marks from site.tables', () => {
    const base = GameSim.newGame({ seed: 1 }).getSnapshot();
    const site = activeSite(base)!;
    const [t1, t2] = Object.values(site.tables);
    expect(t1 && t2).toBeTruthy();
    const patchedSite = {
      ...site,
      tables: {
        ...site.tables,
        [t1!.id]: { ...t1!, plates: 2, dirty: false, partyId: 'party_1' },
        [t2!.id]: { ...t2!, plates: 1, dirty: true, partyId: null },
      },
    };
    const visuals = deriveTableVisuals(patchedSite);
    expect(visuals).toHaveLength(2);
    const served = visuals.find((v) => v.tableId === t1!.id)!;
    const dirty = visuals.find((v) => v.tableId === t2!.id)!;
    expect(served.dirty).toBe(false);
    expect(served.plates).toHaveLength(2);
    expect(served.plates.every((p) => !p.dirty)).toBe(true);
    expect(dirty.dirty).toBe(true);
    expect(dirty.plates).toHaveLength(1);
    expect(dirty.plates[0]!.dirty).toBe(true);
  });

  it('derives progress rings for started station and table work items', () => {
    const base = GameSim.newGame({ seed: 1 }).getSnapshot();
    const site = activeSite(base)!;
    const tableId = Object.keys(site.tables)[0]!;
    const snap: SimSnapshot = {
      ...base,
      phase: 'service',
      service: {
        ...base.service,
        work: {
          task_cook: {
            taskId: 'task_cook',
            kind: 'cook_order',
            durationTicks: 100,
            elapsedTicks: 50,
            started: true,
            orderId: 'order_1',
          },
          task_unstarted: {
            taskId: 'task_unstarted',
            kind: 'prep_order',
            durationTicks: 80,
            elapsedTicks: 0,
            started: false,
            orderId: 'order_2',
          },
          task_clear: {
            taskId: 'task_clear',
            kind: 'clear_table',
            durationTicks: 40,
            elapsedTicks: 20,
            started: true,
            tableId,
          },
        },
      },
    };
    const rings = deriveWorkIndicators(snap, site, 0.5);
    expect(rings).toHaveLength(2);
    const cook = rings.find((r) => r.taskId === 'task_cook')!;
    const clear = rings.find((r) => r.taskId === 'task_clear')!;
    expect(cook.category).toBe('kitchen');
    expect(cook.progress).toBeCloseTo(0.505);
    expect(clear.category).toBe('cleaning');
    expect(clear.progress).toBeCloseTo(0.5125);
  });

  it('derives worn and broken badges only for degraded wearing stations', () => {
    const base = GameSim.newGame({ seed: 1 }).getSnapshot();
    const site = activeSite(base)!;
    const cooker = Object.values(site.stations).find((s) => s.kind === 'cooker')!;
    const fridge = Object.values(site.stations).find((s) => s.kind === 'fridge')!;
    const patchedSite = {
      ...site,
      stations: {
        ...site.stations,
        [cooker.id]: { ...cooker, condition: 0 },
        [fridge.id]: { ...fridge, condition: 25 },
      },
    };
    const badges = deriveStationBadges(patchedSite);
    expect(badges.map((b) => [b.stationId, b.state])).toEqual(
      expect.arrayContaining([
        [cooker.id, 'broken'],
        [fridge.id, 'worn'],
      ]),
    );
    expect(badges).toHaveLength(2);
  });

  it('transitions patience bar color from amber to orange to red', () => {
    const high = patienceColor(0.85);
    const mid = patienceColor(0.3);
    const low = patienceColor(0.08);
    expect(high).toBe('#e0a23a');
    expect(mid).toBe('#e67c2e');
    expect(low).toBe('#d44743');
    expect(patienceColor(0.45)).not.toBe(high);
    expect(patienceColor(0.45)).not.toBe(low);
  });

  it('evaluates green/red placement and move ghost validity', () => {
    const base = GameSim.newGame({ seed: 1 }).getSnapshot();
    const site = activeSite(base)!;
    const plant = Object.values(site.objects).find((o) => o.kind === 'decor')!;

    const openSpot = evaluatePlacementGhost(
      base,
      site,
      baseOverlay({ tool: 'place', placeKind: 'decor' }),
      { x: 2, y: 6 },
    );
    expect(openSpot?.valid).toBe(true);
    expect(openSpot?.tiles).toEqual([{ x: 2, y: 6 }]);

    // Wall tile at (0, 4) should be invalid.
    const blockedSpot = evaluatePlacementGhost(
      base,
      site,
      baseOverlay({ tool: 'place', placeKind: 'decor' }),
      { x: 0, y: 4 },
    );
    expect(blockedSpot?.valid).toBe(false);

    // A disabled kind (chair, P2 polish) is never green, matching `addObject`.
    const chairSpot = evaluatePlacementGhost(
      base,
      site,
      baseOverlay({ tool: 'place', placeKind: 'chair' }),
      { x: 2, y: 6 },
    );
    expect(chairSpot?.valid).toBe(false);

    // Move ghost ignores the moving object's own tile.
    const selfMove = evaluatePlacementGhost(
      base,
      site,
      baseOverlay({ tool: 'move', pendingMoveId: plant.id }),
      plant.origin,
    );
    expect(selfMove?.valid).toBe(true);

    // Hidden during service.
    const duringService = evaluatePlacementGhost(
      { ...base, phase: 'service' },
      site,
      baseOverlay({ tool: 'place', placeKind: 'decor' }),
      { x: 2, y: 6 },
    );
    expect(duringService).toBeNull();
  });

  it('hashes guest variants deterministically across at least 4 distinct variants and computes isometric facing', () => {
    const seen = new Set<number>();
    for (let i = 1; i <= 30; i++) {
      const v = guestVariantIndex(`party_${i}`, i % 4);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(GUEST_VARIANT_COUNT);
      expect(guestVariantIndex(`party_${i}`, i % 4)).toBe(v);
      seen.add(v);
    }
    expect(seen.size).toBeGreaterThanOrEqual(4);
    expect(screenFacing(1, 0, -1)).toBe(1);
    expect(screenFacing(0, 1, 1)).toBe(-1);
    expect(screenFacing(1, 1, -1)).toBe(-1);
  });
});

describe('pay/walkout popups and guest motion trackers', () => {
  it('emits deterministic +$ and +★ popups on pay, -2★ on walkout, and expires cleanly', () => {
    const sim = GameSim.newGame({ seed: 7 });
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    const popups = new PopupTracker();

    // Seed initial service snapshot.
    const initial = sim.getSnapshot();
    const initialSite = activeSite(initial)!;
    expect(popups.sync(initial, initialSite, 0)).toEqual([]);

    // Step through an entire service day and collect all distinct popups emitted.
    const seenTexts = new Set<string>();
    const maxTicks = secondsToTicks(BALANCE.defaultOpenWindowSeconds + BALANCE.closingMaxSeconds);
    for (let step = 0; step < maxTicks; step += 10) {
      sim.step(10);
      const snap = sim.getSnapshot();
      const site = activeSite(snap);
      for (const pop of popups.sync(snap, site, 0)) seenTexts.add(pop.text);
      if (snap.phase === 'summary') break;
    }

    // At least one party should have paid (+$...) or walked out (-2★).
    const sawPayOrWalkout = [...seenTexts].some((t) => t.startsWith('+$') || t.endsWith('★'));
    expect(sawPayOrWalkout).toBe(true);

    // After day ends (summary/prep), popups are cleared completely.
    const endSnap = sim.getSnapshot();
    expect(popups.sync(endSnap, activeSite(endSnap), 0)).toEqual([]);
  });

  it('lerps guests on arrival/seating/exit and leaves no permanent ghosts', () => {
    const sim = GameSim.newGame({ seed: 3 });
    expect(sim.dispatch({ type: 'open_day' }).ok).toBe(true);
    const tracker = new GuestMotionTracker();

    // Seed initial frame.
    const startSnap = sim.getSnapshot();
    tracker.sync(startSnap, activeSite(startSnap), 0);

    let sawMovingArrival = false;
    let sawSeated = false;
    let sawDeparting = false;

    const maxTicks = secondsToTicks(BALANCE.defaultOpenWindowSeconds + BALANCE.closingMaxSeconds);
    for (let i = 0; i < maxTicks; i += 2) {
      sim.step(2);
      const snap = sim.getSnapshot();
      const visuals = tracker.sync(snap, activeSite(snap), 0);
      for (const g of visuals) {
        if (!g.departing && g.moving) sawMovingArrival = true;
        if (g.seated) sawSeated = true;
        if (g.departing) sawDeparting = true;
      }
      if (snap.phase === 'summary') break;
    }

    expect(sawMovingArrival).toBe(true);
    expect(sawSeated).toBe(true);
    expect(sawDeparting).toBe(true);

    // Once summary/prep is reached, zero guests/ghosts remain.
    const finalSnap = sim.getSnapshot();
    expect(tracker.sync(finalSnap, activeSite(finalSnap), 0)).toEqual([]);
  });

  it('emits both +$/+★ on pay and -2★ on impatient walkout and drops departing ghosts mid-service', () => {
    const base = GameSim.newGame({ seed: 11 }).getSnapshot();
    const site = activeSite(base)!;
    const tableId = Object.keys(site.tables)[0]!;
    const tableObj = Object.values(site.objects).find((o) => o.serviceId === tableId)!;
    const seatTile = { x: tableObj.origin.x, y: tableObj.origin.y + 1 };

    const popups = new PopupTracker();
    const motion = new GuestMotionTracker();

    const t0: SimSnapshot = {
      ...base,
      phase: 'service',
      tick: 100,
      service: {
        ...base.service,
        parties: {
          party_pay: {
            id: 'party_pay',
            size: 2,
            status: 'eating',
            arrivedTick: 10,
            tableId,
            occupyTaskId: null,
            taskId: null,
            orderIds: ['order_1', 'order_2'],
            servedTick: 80,
            eatUntilTick: 120,
            satisfaction: 0.9,
            leftTick: null,
            guestTiles: [seatTile, seatTile],
          },
          party_walk: {
            id: 'party_walk',
            size: 1,
            status: 'queued',
            arrivedTick: 10,
            tableId: null,
            occupyTaskId: null,
            taskId: null,
            orderIds: [],
            servedTick: null,
            eatUntilTick: null,
            satisfaction: null,
            leftTick: null,
            guestTiles: [{ x: 6, y: 10 }],
          },
        },
        orders: {
          order_1: {
            id: 'order_1', partyId: 'party_pay', tableId, dish: 'house_special', status: 'served',
            createdTick: 20, reservedIngredients: 0, hasPlate: false, prepped: true, passSlot: null,
            taskId: null, blocked: null, servedTick: 75,
          },
          order_2: {
            id: 'order_2', partyId: 'party_pay', tableId, dish: 'house_special', status: 'served',
            createdTick: 20, reservedIngredients: 0, hasPlate: false, prepped: true, passSlot: null,
            taskId: null, blocked: null, servedTick: 80,
          },
        },
      },
    };

    expect(popups.sync(t0, site, 0)).toEqual([]);
    expect(motion.sync(t0, site, 0)).toHaveLength(3);

    // Transition party_pay -> paid and party_walk -> left on tick 105.
    const t1: SimSnapshot = {
      ...t0,
      tick: 105,
      service: {
        ...t0.service,
        parties: {
          party_pay: { ...t0.service.parties.party_pay!, status: 'paid', leftTick: 105, guestTiles: [] },
          party_walk: { ...t0.service.parties.party_walk!, status: 'left', leftTick: 105, guestTiles: [] },
        },
      },
    };
    const immediatePopups = popups.sync(t1, site, 0);
    // Satisfaction 0.9: $24 + round(24 × 0.25 × 0.9) = $29 tip included; 2★ + 1★ delight bonus.
    expect(immediatePopups.map((p) => p.text)).toEqual(expect.arrayContaining(['+$29', '-2★']));

    // 4 ticks later the staggered +3★ popup is also visible.
    const t2: SimSnapshot = { ...t1, tick: 109 };
    expect(popups.sync(t2, site, 0).map((p) => p.text)).toEqual(expect.arrayContaining(['+$29', '+3★', '-2★']));

    // Departing guests start walking toward entrance, then vanish completely well within 6s while still in service.
    expect(motion.sync(t1, site, 0).every((g) => g.departing)).toBe(true);
    let departingCount = 0;
    for (let tick = 110; tick <= 240; tick += 5) {
      departingCount = motion.sync({ ...t1, tick }, site, 0).length;
    }
    expect(departingCount).toBe(0);
    expect(popups.sync({ ...t1, tick: 240 }, site, 0)).toEqual([]);
  });
});
