import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BALANCE } from '../../src/config/balance';
import { addStaff, placeStaff } from '../../src/sim/agents';
import { GameSim } from '../../src/sim/GameSim';
import {
  canEnter,
  createGrid,
  placeFurniture,
  releaseActorTile,
  removeFurniture,
  reserveActorTile,
  tileKey,
} from '../../src/sim/grid';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { addObject } from '../../src/sim/layout';
import { leaseKey } from '../../src/sim/leases';
import { cancelForPartyLeave, seatQueuedParties, spawnParty } from '../../src/sim/parties';
import { activeRestaurant, assertServiceInvariants } from '../../src/sim/service';
import { createTask } from '../../src/sim/tasks';
import { enterUnscheduledService, serviceSim, stepUntil, walkOneTilePerTick } from './serviceFixture';

describe('grid occupancy', () => {
  it('blocks a third actor and excludes an actor already on the tile', () => {
    const grid = createGrid(1, 1);
    const tile = { x: 0, y: 0 };

    expect(reserveActorTile(grid, tile, 'chef')).toBe(true);
    expect(reserveActorTile(grid, tile, 'waiter')).toBe(true);
    expect(canEnter(grid, tile, 'cleaner')).toBe(false);
    expect(reserveActorTile(grid, tile, 'cleaner')).toBe(false);
    expect(canEnter(grid, tile, 'chef')).toBe(true);

    releaseActorTile(grid, tile, 'chef');
    expect(reserveActorTile(grid, tile, 'cleaner')).toBe(true);
    expect(canEnter(grid, tile, 'chef')).toBe(false);
  });

  it('treats repeated reservations and releases as idempotent', () => {
    const grid = createGrid(1, 1);
    const tile = { x: 0, y: 0 };

    expect(reserveActorTile(grid, tile, 'chef')).toBe(true);
    expect(reserveActorTile(grid, tile, 'chef')).toBe(true);
    expect(reserveActorTile(grid, tile, 'waiter')).toBe(true);
    releaseActorTile(grid, tile, 'chef');
    releaseActorTile(grid, tile, 'chef');
    expect(reserveActorTile(grid, tile, 'cleaner')).toBe(true);
    expect(canEnter(grid, tile, 'guest')).toBe(false);
  });

  it('rejects reservations on blocked terrain and outside the grid', () => {
    const wall = { x: 0, y: 0 };
    const grid = createGrid(1, 1, [wall]);

    expect(reserveActorTile(grid, wall, 'chef')).toBe(false);
    expect(reserveActorTile(grid, { x: 1, y: 0 }, 'chef')).toBe(false);
    expect(reserveActorTile(grid, { x: 0.5, y: 0 }, 'chef')).toBe(false);
  });

  it('tracks the whole catalog footprint and keeps chairs walkable', () => {
    const grid = createGrid(3, 1);
    const left = { x: 0, y: 0 };
    const middle = { x: 1, y: 0 };
    const right = { x: 2, y: 0 };

    expect(placeFurniture(grid, 'table', 'table', left)).toBe(true);
    expect(placeFurniture(grid, 'chair', 'chair', middle)).toBe(false);
    expect(placeFurniture(grid, 'chair', 'chair', right)).toBe(true);
    expect(canEnter(grid, left, 'guest')).toBe(false);
    expect(canEnter(grid, middle, 'guest')).toBe(false);
    expect(canEnter(grid, right, 'guest')).toBe(true);

    removeFurniture(grid, 'table');
    expect(canEnter(grid, left, 'guest')).toBe(true);
    expect(canEnter(grid, middle, 'guest')).toBe(true);
    expect(placeFurniture(grid, 'other-chair', 'chair', right)).toBe(false);
  });

  it('leaves the grid unchanged when part of a footprint cannot be placed', () => {
    const grid = createGrid(2, 1);
    const left = { x: 0, y: 0 };
    const right = { x: 1, y: 0 };
    reserveActorTile(grid, right, 'guest');

    expect(placeFurniture(grid, 'table', 'table', left)).toBe(false);
    expect(placeFurniture(grid, 'table', 'table', right)).toBe(false);
    expect(canEnter(grid, left, 'waiter')).toBe(true);
    expect(canEnter(grid, right, 'waiter')).toBe(true);
  });
});

describe('staff movement', () => {
  const defaultCapacity = BALANCE.tileCapacity;
  // These cases count exact ticks; walk speed itself is covered below.
  let restoreWalk: () => void = () => {};
  beforeEach(() => { restoreWalk = walkOneTilePerTick(); });
  afterEach(() => {
    Object.assign(BALANCE, { tileCapacity: defaultCapacity });
    restoreWalk();
  });

  it('queues a party on available floor when two staff fill the entrance tile', () => {
    const sim = enterUnscheduledService(GameSim.newGame({ seed: 1, layout: 'empty' }));
    const restaurant = activeRestaurant(sim);
    const entrance = { x: 0, y: 0 };
    const spare = { x: 1, y: 0 };
    const grid = restaurant.grid = createGrid(2, 1);
    expect(addObject(restaurant, sim.ids, 'entrance', entrance).ok).toBe(true);
    const chef = addStaff(sim, 'chef');
    const waiter = addStaff(sim, 'waiter');
    expect(placeStaff(sim, chef, entrance)).toBe(true);
    expect(placeStaff(sim, waiter, entrance)).toBe(true);

    const partyId = spawnParty(sim, { size: 2 });
    sim.step(1);
    expect(sim.service.parties[partyId]?.status).toBe('queued');
    expect(grid.actorsByTile[tileKey(entrance)]).toEqual([chef, waiter]);
    expect(grid.actorsByTile[tileKey(spare)]).toHaveLength(2);
    expect(canEnter(grid, spare, undefined)).toBe(false);
  });

  it('keeps queue tiles until the waiter seats them, then preserves seats on load and frees on exit', () => {
    const sim = enterUnscheduledService(GameSim.newGame({ seed: 1 }));
    const site = activeRestaurant(sim);
    const tables = Object.values(site.tables);
    for (const table of tables) table.dirty = true;
    const id = spawnParty(sim, { size: 4 });
    const party = sim.service.parties[id]!;
    seatQueuedParties(sim);
    expect(party.status).toBe('queued');
    expect(party.guestTiles).toHaveLength(4);
    const queueTiles = party.guestTiles!.map(tileKey);

    tables.find((table) => table.seatCount === 4)!.dirty = false;
    seatQueuedParties(sim);
    expect(party.status).toBe('seating');
    // Off the walkable queue while the waiter walks to the door (still drawn in render).
    expect(party.guestTiles ?? []).toEqual([]);
    const guestsOnFloor = (game: GameSim) => Object.values(activeRestaurant(game).grid!.actorsByTile)
      .flat().filter((actor) => actor?.startsWith(`${id}/guest/`));
    expect(guestsOnFloor(sim)).toEqual([]);

    // Finish the waiter's seat_party so guests take table seats.
    for (let i = 0; i < 400 && party.status === 'seating'; i++) sim.step(1);
    expect(party.status).toBe('ordering');
    expect(party.guestTiles).toHaveLength(4);
    expect(party.guestTiles!.map(tileKey)).not.toEqual(queueTiles);
    expect(guestsOnFloor(sim)).toHaveLength(4);

    const saved = sim.serialize();
    const resumed = GameSim.newGame({ seed: 2 });
    resumed.load(saved);
    expect(resumed.serialize()).toEqual(saved);
    cancelForPartyLeave(resumed, id);
    expect(guestsOnFloor(resumed)).toEqual([]);
  });

  it('cancels both claims and warns when two staff jam a capacity-one corridor', () => {
    Object.assign(BALANCE, { tileCapacity: 1 });
    const sim = enterUnscheduledService(GameSim.newGame({ seed: 1, layout: 'empty' }));
    const left = { x: 0, y: 0 };
    const right = { x: 3, y: 0 };
    const grid = activeRestaurant(sim).grid = createGrid(4, 1);
    const chef = addStaff(sim, 'chef');
    const waiter = addStaff(sim, 'waiter');
    expect(placeStaff(sim, chef, { x: 1, y: 0 })).toBe(true);
    expect(placeStaff(sim, waiter, { x: 2, y: 0 })).toBe(true);
    const prep = leaseKey.stationSlot('prep', 0);
    const chefTask = createTask(sim, {
      kind: 'walk', role: 'chef', createdTick: sim.tick, destination: right, requiredLeaseKeys: [prep],
    });
    const waiterTask = createTask(sim, { kind: 'walk', role: 'waiter', createdTick: sim.tick, destination: left });

    sim.step(BALANCE.stuckTaskTimeoutTicks);
    expect(sim.board.tasks[chefTask]?.state).toBe('claimed');
    expect(sim.board.tasks[waiterTask]?.state).toBe('claimed');
    expect(sim.getSnapshot().movementWarnings).toEqual([]);
    expect(grid.actorsByTile).toEqual({ '1,0': [chef], '2,0': [waiter] });
    expect(canEnter(grid, right, chef)).toBe(true);

    const resumed = GameSim.newGame({ seed: 2, layout: 'empty' });
    const saved = sim.serialize();
    resumed.load(saved);
    const unreserved = sim.serialize();
    delete unreserved.empire.restaurants[unreserved.empire.activeRestaurantId]!.grid!.actorsByTile['1,0'];
    expect(() => resumed.load(unreserved)).toThrow(/unreserved tile/);
    expect(resumed.serialize()).toEqual(saved);
    sim.step();
    resumed.step();
    expect(resumed.serialize()).toEqual(sim.serialize());
    expect(sim.board.tasks[chefTask]?.state).toBe('cancelled');
    expect(sim.board.tasks[waiterTask]?.state).toBe('cancelled');
    expect(sim.board.leases).toEqual({});
    expect(sim.getSnapshot().movementWarnings).toEqual([
      { taskId: chefTask, reason: 'stuck' }, { taskId: waiterTask, reason: 'stuck' },
    ]);
    assertLeaseInvariants(sim);
  });

  it('repaths around a newly full tile after waiting the configured interval', () => {
    Object.assign(BALANCE, { tileCapacity: 1 });
    const sim = enterUnscheduledService(GameSim.newGame({ seed: 1, layout: 'empty' }));
    const grid = activeRestaurant(sim).grid = createGrid(4, 2);
    const chef = addStaff(sim, 'chef');
    expect(placeStaff(sim, chef, { x: 0, y: 0 })).toBe(true);
    const goal = { x: 3, y: 0 };
    createTask(sim, { kind: 'walk', role: 'chef', createdTick: sim.tick, destination: goal });

    sim.step(2);
    expect(sim.getSnapshot().staff[chef]?.tile).toEqual({ x: 1, y: 0 });
    expect(reserveActorTile(grid, { x: 2, y: 0 }, 'guest')).toBe(true);
    sim.step(BALANCE.repathEveryTicks);
    expect(sim.staff[chef]?.tile).toEqual({ x: 1, y: 0 });
    sim.step();
    expect(sim.staff[chef]?.tile).toEqual({ x: 1, y: 1 });
    sim.step(3);
    expect(sim.staff[chef]?.tile).toEqual(goal);
    expect(grid.actorsByTile).toEqual({ '2,0': ['guest'], '3,0': [chef] });
    expect(sim.getSnapshot().movementWarnings).toEqual([]);
  });

  it('cancels a task immediately when its destination is free but unreachable', () => {
    const sim = enterUnscheduledService(GameSim.newGame({ seed: 1, layout: 'empty' }));
    activeRestaurant(sim).grid = createGrid(3, 1, [{ x: 1, y: 0 }]);
    const chef = addStaff(sim, 'chef');
    expect(placeStaff(sim, chef, { x: 0, y: 0 })).toBe(true);
    const taskId = createTask(sim, { kind: 'walk', role: 'chef', createdTick: sim.tick, destination: { x: 2, y: 0 } });

    sim.step(2);
    expect(sim.board.tasks[taskId]?.state).toBe('cancelled');
    expect(sim.getSnapshot().movementWarnings).toEqual([{ taskId, reason: 'no_path' }]);
  });

  it('gates service on arrival and preserves a started prep timer and stock across timeout', () => {
    Object.assign(BALANCE, { tileCapacity: 1 });
    const { sim, stations } = serviceSim({ chefs: 2 });
    const restaurant = activeRestaurant(sim);
    const grid = restaurant.grid = createGrid(4, 1);
    const prepTile = { x: 3, y: 0 };
    restaurant.stations[stations.prep]!.interactionTile = prepTile;
    const chef = 'staff_1';
    const replacement = 'staff_2';
    expect(placeStaff(sim, chef, { x: 1, y: 0 })).toBe(true);
    expect(placeStaff(sim, replacement, { x: 0, y: 0 })).toBe(true);
    const partyId = spawnParty(sim, { size: 1 });

    stepUntil(sim, () => Object.values(sim.service.work).some((w) => w.kind === 'prep_order'));
    const prep = Object.values(sim.service.work).find((w) => w.kind === 'prep_order')!;
    sim.step(2);
    expect(sim.staff[chef]?.tile).toEqual(prepTile);
    expect(prep.elapsedTicks).toBe(0);
    expect(restaurant.inventory.reservedIngredients).toBe(0);
    sim.step();
    expect(prep.elapsedTicks).toBe(1);
    expect(restaurant.inventory.reservedIngredients).toBe(1);
    expect(sim.dispatch({ type: 'reassign_staff', staffId: replacement, taskId: prep.taskId })).toEqual({ ok: true });
    expect(placeStaff(sim, chef, { x: 2, y: 0 })).toBe(true);
    expect(reserveActorTile(grid, prepTile, 'guest')).toBe(true);

    sim.step(BALANCE.stuckTaskTimeoutTicks);
    expect(sim.board.tasks[prep.taskId]?.state).toBe('open');
    expect(sim.getSnapshot().movementWarnings).toEqual([{ taskId: prep.taskId, reason: 'stuck' }]);
    expect(sim.board.leases[leaseKey.stationSlot(stations.prep, 0)]).toBeUndefined();
    expect(prep.elapsedTicks).toBe(1);
    expect(restaurant.inventory.reservedIngredients).toBe(1);
    assertLeaseInvariants(sim);
    assertServiceInvariants(sim);

    releaseActorTile(grid, prepTile, 'guest');
    sim.step(3);
    expect(sim.staff[chef]?.tile).toEqual(prepTile);
    expect(prep.elapsedTicks).toBe(2);
    expect(restaurant.inventory.reservedIngredients).toBe(1);
    expect(sim.getSnapshot().movementWarnings).toEqual([]);
    stepUntil(sim, () => sim.service.parties[partyId]?.status === 'paid');
    expect(restaurant.inventory.reservedIngredients).toBe(0);
    expect(restaurant.inventory.ingredients).toBe(BALANCE.startingIngredientPortions - 1);
    assertLeaseInvariants(sim);
    assertServiceInvariants(sim);
  });
});
