import { BALANCE } from '../config/balance';
import type { RestaurantState } from '../empire/types';
import { isTile, releaseActorTile, reserveActorTile, tileKey, type GridState } from './grid';
import { entranceTiles, interactionTilesOf, isTableKind, walkableFrom } from './layout';
import { sortedValues, type Party, type ServiceState, type TableState } from './service';
import type { Tile } from './types';

export function guestId(partyId: string, index: number): string {
  return `${partyId}/guest/${index}`;
}

function pickTiles(
  grid: GridState, party: Party, candidates: readonly Tile[], serviceTiles: ReadonlySet<string>, allowServiceTiles: boolean,
): Tile[] {
  const own = new Set(party.guestTiles?.map((_, index) => guestId(party.id, index)));
  const picked: Tile[] = [];
  const available = candidates.map((tile) => {
    const key = tileKey(tile);
    const actors = (grid.actorsByTile[key] ?? []).filter((id) => !own.has(id));
    let spaces = BALANCE.tileCapacity - actors.length;
    if (serviceTiles.has(key)) {
      // Keep a slot for staff even after any current staff member walks away.
      const guests = actors.filter((id) => id.includes('/guest/')).length;
      spaces = allowServiceTiles ? Math.min(spaces, BALANCE.tileCapacity - guests - 1) : 0;
    }
    return { tile, spaces };
  });
  // Spread people over separate tiles first, then fill spare slots if needed.
  for (let slot = 0; slot < BALANCE.tileCapacity; slot++) {
    for (const { tile, spaces } of available) {
      if (spaces <= slot) continue;
      picked.push(tile);
      if (picked.length === party.size) return picked;
    }
  }
  return picked;
}

function serviceTiles(site: RestaurantState): Set<string> {
  const tiles = new Set<string>();
  for (const { interactionTile } of [...Object.values(site.tables), ...Object.values(site.stations)]) {
    if (interactionTile) tiles.add(tileKey(interactionTile));
  }
  return tiles;
}

export function planGuestSeats(site: RestaurantState, party: Party, table: TableState): Tile[] | undefined {
  const grid = site.grid;
  const object = Object.values(site.objects).find((obj) => obj.serviceId === table.id && isTableKind(obj.kind));
  // Gridless service fixtures and legacy tables have no modeled seats.
  if (!grid || !object) return undefined;
  const approaches = interactionTilesOf(object);
  // Use the seats first, with nearby floor as overflow if a staff member
  // needs the service tile or another actor is already at a seat.
  const candidates = walkableFrom(grid, approaches).filter((tile) =>
    approaches.some((seat) => Math.abs(tile.x - seat.x) + Math.abs(tile.y - seat.y) <= 1),
  );
  return pickTiles(grid, party, candidates, serviceTiles(site), true);
}

export function setGuestTiles(grid: GridState | undefined, party: Party, tiles: Tile[]): void {
  if (grid) {
    party.guestTiles?.forEach((tile, index) => releaseActorTile(grid, tile, guestId(party.id, index)));
    tiles.forEach((tile, index) => {
      if (!reserveActorTile(grid, tile, guestId(party.id, index))) {
        throw new Error(`guest ${guestId(party.id, index)} cannot reserve tile ${tileKey(tile)}`);
      }
    });
  }
  party.guestTiles = tiles;
}

/** Fill the entrance line in arrival order. Overflow waits off the floor until space opens. */
export function placeGuestQueue(site: RestaurantState, service: ServiceState): void {
  const grid = site.grid;
  if (!grid) return;
  // Only not-yet-claimed parties occupy walkable queue tiles. Seating parties
  // wait off-grid (render still draws them at the door) so staff can path in.
  const waiting = service.queue.map((id) => service.parties[id]!)
    .filter((party) => party && (party.guestTiles?.length ?? 0) < party.size);
  if (!waiting.length) return;
  const candidates = walkableFrom(grid, entranceTiles(site).slice(0, 1));
  const reservedForService = serviceTiles(site);
  for (const party of waiting) {
    setGuestTiles(grid, party, pickTiles(grid, party, candidates, reservedForService, false));
  }
}

/** Validate persisted positions and place guests in saves from before occupancy. */
export function restoreGuestOccupancy(site: RestaurantState, service: ServiceState): void {
  const expected = new Map<string, string>();
  const legacy: Party[] = [];
  const grid = site.grid;
  for (const party of sortedValues(service.parties)) {
    const { guestTiles, status } = party;
    if (guestTiles === undefined) {
      legacy.push(party);
      continue;
    }
    if (!Array.isArray(guestTiles) || guestTiles.length > party.size
        || ((status === 'paid' || status === 'left') && guestTiles.length > 0)) {
      throw new Error(`GameSim.load: party ${party.id} has invalid guest tiles`);
    }
    for (const [index, tile] of guestTiles.entries()) {
      const id = guestId(party.id, index);
      if (!isTile(tile) || !grid?.actorsByTile[tileKey(tile)]?.includes(id)) {
        throw new Error(`GameSim.load: guest ${id} has an invalid or unreserved tile`);
      }
      expected.set(id, tileKey(tile));
    }
  }
  for (const [key, actors] of Object.entries(grid?.actorsByTile ?? {})) {
    for (const id of actors ?? []) {
      if (id.includes('/guest/') && expected.get(id) !== key) {
        throw new Error(`GameSim.load: guest ${id} has a stray tile reservation`);
      }
    }
  }
  for (const party of legacy) {
    const table = party.tableId === null ? undefined : site.tables[party.tableId];
    const atTable = table?.partyId === party.id
      && party.status !== 'queued'
      && party.status !== 'seating';
    setGuestTiles(grid, party, atTable ? planGuestSeats(site, party, table) ?? [] : []);
  }
  if (legacy.length) placeGuestQueue(site, service);
}
