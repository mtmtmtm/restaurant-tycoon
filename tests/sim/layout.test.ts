import { afterEach, describe, expect, it } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { Autosaver } from '../../src/persistence/autosave';
import { createLocalStore, memoryBackend } from '../../src/persistence/localStore';
import type { StationKind } from '../../src/config/catalog';
import { validateLayout } from '../../src/editor/validation';
import { GameSim } from '../../src/sim/GameSim';
import { isWalkable, tileKey } from '../../src/sim/grid';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { addObject, interactionTilesOf, type PlacedObject } from '../../src/sim/layout';
import { partyPayment, spawnParty } from '../../src/sim/parties';
import { activeRestaurant, assertServiceInvariants } from '../../src/sim/service';
import { registerStation } from '../../src/sim/service';
import { buildStarterRestaurant, splitStarter, STARTER_STAFF } from '../../src/sim/starters';
import { stepUntil } from './serviceFixture';

const STATIONS: StationKind[] = ['fridge', 'prep', 'cooker', 'pass', 'dishwasher', 'bin'];

function starterSim(seed = 1): GameSim {
  return GameSim.newGame({ seed, layout: 'starter' });
}

function objectsOf(sim: GameSim, kind: PlacedObject['kind']): PlacedObject[] {
  return Object.values(activeRestaurant(sim).objects).filter((o) => o.kind === kind);
}

describe('starter restaurant', () => {
  it('validates ok with every station, tables, trio staff and BALANCE stock', () => {
    const sim = starterSim();
    expect(validateLayout(sim)).toEqual({ ok: true });

    const r = activeRestaurant(sim);
    const grid = r.grid!;
    expect(r.inventory).toEqual({
      ingredients: BALANCE.startingIngredientPortions,
      reservedIngredients: 0,
      cleanPlates: BALANCE.startingPlates,
      dirtyPlates: 0,
    });
    for (const kind of STATIONS) {
      const stations = Object.values(r.stations).filter((s) => s.kind === kind);
      expect(stations.length, kind).toBeGreaterThanOrEqual(1);
      for (const s of stations) expect(s.interactionTile && isWalkable(grid, s.interactionTile), kind).toBe(true);
    }
    expect(Object.keys(r.tables).length).toBeGreaterThanOrEqual(3);
    for (const t of Object.values(r.tables)) expect(t.interactionTile && isWalkable(grid, t.interactionTile)).toBe(true);
    expect(objectsOf(sim, 'entrance')).toHaveLength(1);

    const roles = Object.values(sim.staff).map((s) => s.role).sort();
    expect(roles).toEqual(['chef', 'cleaner', 'waiter']);
    for (const s of Object.values(sim.staff)) {
      expect(s.tile && isWalkable(grid, s.tile)).toBe(true);
      expect(grid.actorsByTile[tileKey(s.tile!)]).toContain(s.id);
    }
  });

  it('buildStarterRestaurant delivers the floor, stock and placed trio of the starter game, and survives save/load', () => {
    const sim = starterSim();
    const built = buildStarterRestaurant();
    expect(Object.values(built.staff).map((s) => [s.role, s.tile])).toEqual(STARTER_STAFF.map((s) => [s.role, s.tile]));
    for (const s of Object.values(built.staff)) expect(built.grid!.actorsByTile[tileKey(s.tile!)]).toEqual([s.id]);
    const { restaurant, staff } = splitStarter(built);
    expect(restaurant).toEqual(activeRestaurant(sim));
    expect(staff).toEqual(sim.staff);
    expect(restaurant).not.toHaveProperty('staff');

    const resumed = GameSim.newGame({ seed: 9, layout: 'empty' });
    resumed.load(sim.serialize());
    expect(resumed.serialize()).toEqual(sim.serialize());
    expect(validateLayout(resumed)).toEqual({ ok: true });
  });

  it('round-trips a mid-service save whose registry tiles are live destinations', () => {
    const sim = starterSim(4);
    expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });
    spawnParty(sim, { size: 2 });
    sim.step(200);
    const resumed = GameSim.newGame({ seed: 9, layout: 'empty' });
    resumed.load(sim.serialize());
    expect(resumed.serialize()).toEqual(sim.serialize());
  });

  it('serves a party end to end with staff walking the starter floor', () => {
    const sim = starterSim();
    expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });
    const partyId = spawnParty(sim, { size: 2 });
    stepUntil(sim, () => sim.service.parties[partyId]?.status === 'paid', 6000, () => {
      assertLeaseInvariants(sim);
      assertServiceInvariants(sim);
    });
    expect(sim.getSnapshot().movementWarnings).toEqual([]);
    const pay = partyPayment(sim.service.parties[partyId]!, sim.service.orders);
    expect(pay.revenue).toBe(2 * BALANCE.dishSellPrice);
    expect(sim.empire.cash).toBe(BALANCE.startingCash + pay.revenue + pay.tip);
  });
});

describe('starter corridors at tile capacity 1', () => {
  const defaults = { tileCapacity: BALANCE.tileCapacity, patienceSeconds: BALANCE.patienceSeconds };
  afterEach(() => Object.assign(BALANCE, defaults));

  // Trio only: with two staff of one role, an idle one can park on the
  // other's table interaction tile (movement never steps idle staff aside).
  it('serves a 2-top and a 4-top with the trio and no stuck or unreachable staff', () => {
    // At real walk speed one chef cannot plate six dishes inside the default
    // patience; this case is about corridors, so the guests wait it out.
    Object.assign(BALANCE, { tileCapacity: 1, patienceSeconds: 600 });
    const sim = starterSim(3);
    expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });
    const parties = [2, 4].map((size) => spawnParty(sim, { size }));
    const warnings = new Set<string>();
    stepUntil(sim, () => parties.every((id) => sim.service.parties[id]?.status === 'paid'), 12000, () => {
      for (const w of sim.getSnapshot().movementWarnings) warnings.add(w.reason);
      assertLeaseInvariants(sim);
    });
    expect([...warnings]).toEqual([]);
  });
});

describe('layout validation', () => {
  it('fails to open when the cooker is blocked off from the pass, with a reason', () => {
    const sim = starterSim();
    const [cooker] = objectsOf(sim, 'cooker');
    const [front] = interactionTilesOf(cooker!);
    // Construct the kind of invalid floor a legacy save could contain.
    expect(addObject(activeRestaurant(sim), sim.ids, 'decor', front!)).toMatchObject({ ok: true });

    const result = validateLayout(sim);
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.reasons).toEqual([expect.stringMatching(/cooker .*unreachable/)]);

    const open = sim.dispatch({ type: 'open_day' });
    expect(open.ok).toBe(false);
    expect(open.ok ? '' : open.reason).toMatch(/cooker .*unreachable/);
    expect(sim.getSnapshot().phase).toBe('prep');
  });

  it('reports a missing station kind and a missing entrance', () => {
    const sim = starterSim();
    const r = activeRestaurant(sim);
    for (const kind of ['bin', 'entrance'] as const) {
      for (const o of objectsOf(sim, kind)) expect(sim.dispatch({ type: 'remove_object', objectId: o.id })).toMatchObject({ ok: true });
    }
    expect(Object.values(r.stations).some((s) => s.kind === 'bin')).toBe(false);
    const result = validateLayout(sim);
    expect(result.ok).toBe(false);
    const reasons = result.ok ? [] : result.reasons;
    expect(reasons).toContain('no entrance');
    expect(reasons).toContain('no bin');
  });

  it('flags a table whose interaction tiles are all cut off, naming each tile', () => {
    const sim = starterSim();
    const [small] = objectsOf(sim, 'table_small');
    const tiles = interactionTilesOf(small!);
    for (const tile of tiles) {
      expect(addObject(activeRestaurant(sim), sim.ids, 'decor', tile)).toMatchObject({ ok: true });
    }
    const result = validateLayout(sim);
    expect(result.ok ? [] : result.reasons).toEqual(
      tiles.map((t) => `table_small ${small!.id} interaction tile (${t.x},${t.y}) is unreachable`),
    );
  });

  it('refuses to open when one table approach is blocked even though another is open', () => {
    const sim = starterSim();
    const small = objectsOf(sim, 'table_small').find((o) => o.origin.x === 5 && o.origin.y === 7)!;
    expect(interactionTilesOf(small)).toEqual([{ x: 4, y: 7 }, { x: 6, y: 7 }]);
    expect(addObject(activeRestaurant(sim), sim.ids, 'decor', { x: 4, y: 7 })).toMatchObject({ ok: true });

    const open = sim.dispatch({ type: 'open_day' });
    expect(open).toEqual({
      ok: false,
      reason: `table_small ${small.id} interaction tile (4,7) is unreachable`,
      reasons: [`table_small ${small.id} interaction tile (4,7) is unreachable`],
    });
    expect(sim.phase).toBe('prep');
  });

  it('refuses to open a kitchen sealed off from the dining room even with an entrance on each side', () => {
    const sim = starterSim();
    // Seal the doorway and the kitchen-side pass approaches.
    for (const origin of [{ x: 8, y: 4 }, { x: 9, y: 4 }, { x: 4, y: 3 }, { x: 5, y: 3 }]) {
      expect(addObject(activeRestaurant(sim), sim.ids, 'decor', origin), JSON.stringify(origin)).toMatchObject({ ok: true });
    }
    const sealed = validateLayout(sim);
    expect(sealed.ok ? [] : sealed.reasons).toEqual(expect.arrayContaining([expect.stringMatching(/^cooker .*unreachable/)]));

    // A second entrance on the kitchen side must not stitch the two parts together.
    expect(addObject(activeRestaurant(sim), sim.ids, 'entrance', { x: 0, y: 2 })).toMatchObject({ ok: true });
    const open = sim.dispatch({ type: 'open_day' });
    expect(open.ok).toBe(false);
    const reasons = open.ok ? [] : open.reasons!;
    expect(reasons).toContain('entrance tile (0,2) is cut off from entrance tile (6,10)');
    expect(reasons).toEqual(expect.arrayContaining([expect.stringMatching(/^cooker .*unreachable/)]));
    expect(sim.phase).toBe('prep');
  });

  it('rejects a save whose layout-linked registry tile is not one of the object approaches', () => {
    const sim = starterSim();
    const save = sim.serialize();
    const r = save.empire.restaurants[save.empire.activeRestaurantId]!;
    const cooker = Object.values(r.objects).find((o) => o.kind === 'cooker')!;
    r.stations[cooker.serviceId!]!.interactionTile = { x: 0, y: 4 }; // divider wall
    const target = GameSim.newGame({ seed: 2, layout: 'empty' });
    const before = target.serialize();
    expect(() => target.load(save)).toThrow(/service tile 0,4 is not one of its interaction tiles/);
    expect(target.serialize()).toEqual(before);
  });

  it('refuses to open when a live registry tile points away from the object', () => {
    const sim = starterSim();
    const r = activeRestaurant(sim);
    const [cooker] = objectsOf(sim, 'cooker');
    r.stations[cooker!.serviceId!]!.interactionTile = { x: 0, y: 2 }; // walkable, reachable, not an approach
    const open = sim.dispatch({ type: 'open_day' });
    expect(open.ok ? '' : open.reason).toBe(`cooker ${cooker!.id} service tile (0,2) is not one of its interaction tiles`);
    expect(sim.phase).toBe('prep');
  });

  it('still loads legacy registry records that no placed object links to', () => {
    const sim = GameSim.newGame({ seed: 5, layout: 'empty' });
    registerStation(sim, 'cooker', { x: 40, y: 40 });
    const resumed = GameSim.newGame({ seed: 6, layout: 'empty' });
    resumed.load(sim.serialize());
    expect(resumed.serialize()).toEqual(sim.serialize());
  });
});

describe('prep editor commands', () => {
  it('rejects an inaccessible table without charging or autosaving', async () => {
    const sim = starterSim();
    const store = createLocalStore(memoryBackend());
    const saver = new Autosaver(sim, store);
    await store.saveGame(sim);
    const before = sim.serialize();
    const cmd = { type: 'place_object', kind: 'table_small', origin: { x: 0, y: 6 }, rotation: 0 } as const;

    expect(saver.dispatch(cmd)).toMatchObject({ ok: false, reason: expect.stringMatching(/\(-1,6\).*unreachable/) });
    await saver.flush();
    expect(sim.serialize()).toEqual(before);
    expect((await store.loadGame())?.serialize()).toEqual(before);
  });

  it('allows partial repairs and rejects moves, rotations and decor that block an approach', () => {
    const sim = starterSim();
    const [bin] = objectsOf(sim, 'bin');
    const [cooker] = objectsOf(sim, 'cooker');
    expect(sim.dispatch({ type: 'remove_object', objectId: bin!.id }).ok).toBe(true);
    expect(sim.dispatch({ type: 'move_object', objectId: cooker!.id, origin: { x: 0, y: 2 } }).ok).toBe(true);
    const before = sim.serialize();
    expect(sim.dispatch({ type: 'rotate_object', objectId: cooker!.id })).toMatchObject({
      ok: false, reason: expect.stringMatching(/cooker .*unreachable/),
    });
    expect(sim.dispatch({ type: 'move_object', objectId: cooker!.id, origin: { x: 2, y: 10 } }).ok).toBe(false);
    expect(sim.dispatch({ type: 'place_object', kind: 'decor', origin: { x: 0, y: 3 } })).toMatchObject({
      ok: false, reason: expect.stringMatching(/cooker .*unreachable/),
    });
    expect(sim.serialize()).toEqual(before);
    expect(sim.dispatch({ type: 'open_day' })).toMatchObject({ ok: false, reasons: ['no bin'] });
  });

  it('rejects every layout and staff edit once service has started', () => {
    const sim = starterSim();
    expect(sim.dispatch({ type: 'open_day' })).toEqual({ ok: true });
    expect(sim.getSnapshot().phase).toBe('service');
    const before = sim.serialize();
    const [cooker] = objectsOf(sim, 'cooker');
    const chef = Object.values(sim.staff).find((s) => s.role === 'chef')!;

    const place = sim.dispatch({ type: 'place_object', kind: 'decor', origin: { x: 1, y: 2 }, rotation: 0 });
    expect(place).toEqual({ ok: false, reason: expect.stringMatching(/prep/) });
    for (const cmd of [
      { type: 'move_object', objectId: cooker!.id, origin: { x: 1, y: 2 } },
      { type: 'rotate_object', objectId: cooker!.id },
      { type: 'remove_object', objectId: cooker!.id },
      { type: 'hire_staff', role: 'waiter' },
      { type: 'fire_staff', staffId: chef.id },
      { type: 'open_day' },
    ] as const) {
      expect(sim.dispatch(cmd), cmd.type).toEqual({ ok: false, reason: expect.stringMatching(/prep/) });
    }
    expect(sim.serialize()).toEqual(before);
  });

  it('places, moves and rotates with catalog footprints and rotated interaction tiles', () => {
    const sim = starterSim();
    const r = activeRestaurant(sim);
    const placed = sim.dispatch({ type: 'place_object', kind: 'cooker', origin: { x: 2, y: 2 }, rotation: 0 });
    expect(placed.ok).toBe(true);
    const id = (placed as { objectId: string }).objectId;
    const obj = r.objects[id]!;
    const station = r.stations[obj.serviceId!]!;
    expect(station.kind).toBe('cooker');
    expect(station.interactionTile).toEqual({ x: 2, y: 3 });

    expect(sim.dispatch({ type: 'rotate_object', objectId: id })).toEqual({ ok: true });
    expect(r.objects[id]!.rotation).toBe(1);
    expect(interactionTilesOf(r.objects[id]!)).toEqual([{ x: 1, y: 2 }]);
    expect(station.interactionTile).toEqual({ x: 1, y: 2 });

    expect(sim.dispatch({ type: 'move_object', objectId: id, origin: { x: 3, y: 3 } })).toEqual({ ok: true });
    expect(r.grid!.furnitureByTile['2,2']).toBeUndefined();
    expect(r.grid!.furnitureByTile['3,3']?.id).toBe(id);
    expect(station.interactionTile).toEqual({ x: 2, y: 3 });

    // A 2×1 table rotated a quarter turn becomes 1×2.
    const table = sim.dispatch({ type: 'place_object', kind: 'table', origin: { x: 10, y: 5 }, rotation: 1 });
    expect(table.ok).toBe(true);
    const tid = (table as { objectId: string }).objectId;
    expect(r.grid!.furnitureByTile['10,5']?.id).toBe(tid);
    expect(r.grid!.furnitureByTile['10,6']?.id).toBe(tid);
    expect(r.grid!.furnitureByTile['11,5']).toBeUndefined();
    expect(r.tables[r.objects[tid]!.serviceId!]!.seatCount).toBe(4);
  });

  it('rejects overlap, out of bounds, disabled kinds and blocking a staff member', () => {
    const sim = starterSim();
    const [cooker] = objectsOf(sim, 'cooker');
    const chef = Object.values(sim.staff).find((s) => s.role === 'chef')!;
    const before = sim.serialize();
    const bad = [
      { type: 'place_object', kind: 'fridge', origin: cooker!.origin, rotation: 0 },
      { type: 'place_object', kind: 'fridge', origin: { x: 99, y: 0 }, rotation: 0 },
      { type: 'place_object', kind: 'cashier_counter', origin: { x: 1, y: 2 }, rotation: 0 },
      { type: 'place_object', kind: 'sushi_belt', origin: { x: 1, y: 2 }, rotation: 0 },
      { type: 'place_object', kind: 'fridge', origin: chef.tile!, rotation: 0 },
      { type: 'place_object', kind: 'fridge', origin: { x: 1, y: 2 }, rotation: 5 },
    ] as const;
    for (const cmd of bad) expect(sim.dispatch(cmd as never).ok, JSON.stringify(cmd)).toBe(false);
    expect(sim.serialize()).toEqual(before);
  });

  it('refuses to move or remove a station that service work is using', () => {
    const sim = starterSim();
    const r = activeRestaurant(sim);
    const [table] = objectsOf(sim, 'table_small');
    r.tables[table!.serviceId!]!.dirty = true;
    expect(sim.dispatch({ type: 'remove_object', objectId: table!.id })).toEqual({ ok: false, reason: 'object is in use' });
    expect(sim.dispatch({ type: 'rotate_object', objectId: table!.id })).toEqual({ ok: false, reason: 'object is in use' });
    expect(r.objects[table!.id]).toBeDefined();
  });

  it('hires onto a walkable reachable tile and fires releasing the tile', () => {
    const sim = starterSim();
    const r = activeRestaurant(sim);
    const waiter = Object.values(sim.staff).find((member) => member.role === 'waiter')!;
    expect(sim.dispatch({ type: 'fire_staff', staffId: waiter.id }).ok).toBe(true);
    const hired = sim.dispatch({ type: 'hire_staff', role: 'waiter' });
    expect(hired.ok).toBe(true);
    const staffId = (hired as { staffId: string }).staffId;
    const tile = sim.staff[staffId]!.tile!;
    expect(isWalkable(r.grid!, tile)).toBe(true);
    expect(r.grid!.actorsByTile[tileKey(tile)]).toContain(staffId);
    expect(validateLayout(sim)).toEqual({ ok: true });

    expect(sim.dispatch({ type: 'hire_staff', role: 'cashier' }).ok).toBe(false);

    expect(sim.dispatch({ type: 'fire_staff', staffId })).toEqual({ ok: true });
    expect(sim.staff[staffId]).toBeUndefined();
    expect(Object.values(r.grid!.actorsByTile).flat()).not.toContain(staffId);
    expect(sim.dispatch({ type: 'fire_staff', staffId })).toEqual({ ok: false, reason: 'unknown staff' });
  });
});
