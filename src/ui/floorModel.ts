/**
 * What a floor tap means, and the snapshot slices the inspector shows.
 * Pure: no DOM. Placement still goes through sim commands.
 */

import { BALANCE, secondsToTicks } from '../config/balance';
import { CATALOG, type ObjectKind } from '../config/catalog';
import { ROLES, type RoleId } from '../config/recipes';
import { levelLimits } from '../empire/empire';
import type { RestaurantState } from '../empire/types';
import type { CommandRotation, SimCommand } from '../sim/commands';
import { footprintTilesOf, type PlacedObject } from '../sim/layout';
import type { SimSnapshot } from '../sim/snapshot';
import { compareIds, type Order, type PartyStatus } from '../sim/service';
import type { MovementWarning } from '../sim/tasks';
import type { EntityMap, StaffMember, Tile } from '../sim/types';

export type FloorTool = 'inspect' | 'place' | 'move' | 'rotate' | 'remove';

export interface FloorToolState {
  tool: FloorTool;
  placeKind: ObjectKind;
  placeRotation: CommandRotation;
  pendingMoveId: string | null;
}

export type HudPanel = 'prepare' | 'inspect';

export interface TileInspection {
  tile: Tile;
  objectId?: string;
  staffIds: string[];
  wall: boolean;
  actorCount: number;
  /** Set when the player picked this person. A floor tap leaves it unset. */
  explicitStaffId?: string;
}

export interface TapOutcome {
  selection: TileInspection | null;
  command: SimCommand | null;
  pendingMoveId: string | null;
  notice: string | null;
}

export interface TaskChoice {
  taskId: string;
  kind: string;
  role: RoleId;
  label: string;
  elapsedTicks: number;
  durationTicks: number;
  warning: MovementWarning | null;
  travelerId: string | null;
}

export interface PartyRow {
  id: string;
  size: number;
  status: PartyStatus;
  statusLabel: string;
  /** Seconds of patience left while the party is still waiting on the room. */
  patienceLeft: number | null;
  patienceMax: number;
  satisfaction: number | null;
  tableId: string | null;
  orders: readonly Order[];
}

export interface FairnessAlert {
  id: string;
  text: string;
}

const WAITING: ReadonlySet<PartyStatus> = new Set(['queued', 'seating', 'ordering', 'waiting_food']);

/**
 * A full tile is only a jam once a staff member has been blocked stepping onto
 * it this long. Guests at a seat plus the waiter serving them fill a tile
 * (2/2) every visit; that is ordinary service, not an alert.
 */
export const JAM_ALERT_SECONDS = 3;

const STATUS_LABEL: Record<PartyStatus, string> = {
  queued: 'Waiting for a table',
  seating: 'Being seated',
  ordering: 'Ordering',
  waiting_food: 'Waiting for food',
  eating: 'Eating',
  paid: 'Paid',
  left: 'Left',
};

const TASK_ROLE: Record<string, RoleId> = {
  seat_party: 'waiter',
  take_order: 'waiter',
  deliver_order: 'waiter',
  clear_table: 'cleaner',
  prep_order: 'chef',
  cook_order: 'chef',
  wash_dishes: 'cleaner',
};

const TASK_LABEL: Record<string, string> = {
  seat_party: 'Seat party',
  take_order: 'Take order',
  deliver_order: 'Deliver',
  clear_table: 'Clear table',
  prep_order: 'Prep',
  cook_order: 'Cook',
  wash_dishes: 'Wash dishes',
};

export function activeSite(snapshot: SimSnapshot): RestaurantState | undefined {
  return snapshot.empire.restaurants[snapshot.empire.activeRestaurantId];
}

export function roleName(role: RoleId): string {
  return ROLES[role].name;
}

export function objectCoveringTile(objects: EntityMap<PlacedObject>, tile: Tile): PlacedObject | undefined {
  const found = Object.values(objects)
    .filter((obj) => footprintTilesOf(obj).some((t) => t.x === tile.x && t.y === tile.y))
    .sort((a, b) => compareIds(a.id, b.id));
  return found[0];
}

export function inspectTile(snapshot: SimSnapshot, tile: Tile): TileInspection {
  const site = activeSite(snapshot);
  const key = `${tile.x},${tile.y}`;
  const object = site ? objectCoveringTile(site.objects, tile) : undefined;
  const staffIds = Object.values(snapshot.staff)
    .filter((member) => member.tile?.x === tile.x && member.tile?.y === tile.y)
    .map((member) => member.id)
    .sort(compareIds);
  const actors = site?.grid?.actorsByTile[key];
  return {
    tile,
    objectId: object?.id,
    staffIds,
    wall: site?.grid?.blockedTerrain[key] === true,
    actorCount: actors?.length ?? 0,
  };
}

/**
 * An explicit staff pick stays selected even when someone else is first on
 * that tile. A floor tap leaves `explicitStaffId` unset and uses the first id.
 */
export function staffChoice(selection: TileInspection | null): string | null {
  if (!selection) return null;
  const explicit = selection.explicitStaffId;
  if (explicit && selection.staffIds.includes(explicit)) return explicit;
  return selection.staffIds[0] ?? null;
}

export function resolveFloorTap(
  snapshot: SimSnapshot,
  tile: Tile | null,
  state: FloorToolState,
  panel: HudPanel = 'prepare',
): TapOutcome {
  if (tile === null) {
    return { selection: null, command: null, pendingMoveId: null, notice: null };
  }
  const selection = inspectTile(snapshot, tile);
  const prep = snapshot.phase === 'prep' && panel === 'prepare';
  const tool = panel === 'inspect' ? 'inspect' : state.tool;

  if (prep && tool === 'place') {
    return {
      selection,
      command: { type: 'place_object', kind: state.placeKind, origin: { ...tile }, rotation: state.placeRotation },
      pendingMoveId: null,
      notice: null,
    };
  }

  if (prep && tool === 'move') {
    if (!state.pendingMoveId) {
      if (!selection.objectId) {
        return { selection, command: null, pendingMoveId: null, notice: 'Tap a piece of furniture to move.' };
      }
      return {
        selection,
        command: null,
        pendingMoveId: selection.objectId,
        notice: 'Tap the tile where it should go.',
      };
    }
    return {
      selection: { ...selection, objectId: state.pendingMoveId },
      command: { type: 'move_object', objectId: state.pendingMoveId, origin: { ...tile } },
      pendingMoveId: null,
      notice: null,
    };
  }

  if (prep && tool === 'rotate') {
    if (!selection.objectId) {
      return { selection, command: null, pendingMoveId: null, notice: 'Tap furniture to rotate it.' };
    }
    return {
      selection,
      command: { type: 'rotate_object', objectId: selection.objectId },
      pendingMoveId: null,
      notice: null,
    };
  }

  if (prep && tool === 'remove') {
    if (!selection.objectId) {
      return { selection, command: null, pendingMoveId: null, notice: 'Tap furniture to remove it.' };
    }
    return {
      selection,
      command: { type: 'remove_object', objectId: selection.objectId },
      pendingMoveId: null,
      notice: null,
    };
  }

  return { selection, command: null, pendingMoveId: null, notice: null };
}

export function listServiceTasks(snapshot: SimSnapshot): TaskChoice[] {
  const warnings = new Map(snapshot.movementWarnings.map((warning) => [warning.taskId, warning.reason]));
  // Names only staff still walking. Someone already at the task is not listed.
  const travelers = new Map<string, string>();
  for (const member of Object.values(snapshot.staff)) {
    const taskId = member.travel?.taskId;
    if (taskId && !travelers.has(taskId)) travelers.set(taskId, member.id);
  }
  const tasks: TaskChoice[] = [];
  for (const work of Object.values(snapshot.service.work)) {
    const role = TASK_ROLE[work.kind];
    if (!role) continue;
    const detail = work.partyId ?? work.orderId ?? work.tableId;
    tasks.push({
      taskId: work.taskId,
      kind: work.kind,
      role,
      label: detail ? `${TASK_LABEL[work.kind] ?? work.kind} · ${detail}` : (TASK_LABEL[work.kind] ?? work.kind),
      elapsedTicks: work.elapsedTicks,
      durationTicks: work.durationTicks,
      warning: warnings.get(work.taskId) ?? null,
      travelerId: travelers.get(work.taskId) ?? null,
    });
  }
  tasks.sort((a, b) => compareIds(a.taskId, b.taskId));
  return tasks;
}

export function partyRows(snapshot: SimSnapshot): PartyRow[] {
  const patienceTicks = secondsToTicks(BALANCE.patienceSeconds);
  const orders = Object.values(snapshot.service.orders);
  return Object.values(snapshot.service.parties)
    .filter((party) => party.status !== 'left')
    .sort((a, b) => compareIds(a.id, b.id))
    .map((party) => ({
      id: party.id,
      size: party.size,
      status: party.status,
      statusLabel: STATUS_LABEL[party.status],
      patienceLeft: WAITING.has(party.status)
        ? Math.max(0, (patienceTicks - (snapshot.tick - party.arrivedTick)) / snapshot.tickHz)
        : null,
      patienceMax: BALANCE.patienceSeconds,
      satisfaction: party.satisfaction,
      tableId: party.tableId,
      orders: orders.filter((order) => order.partyId === party.id).sort((a, b) => compareIds(a.id, b.id)),
    }));
}

export function passDishCount(snapshot: SimSnapshot): number {
  return Object.keys(snapshot.service.passContents).length;
}

export function fairnessAlerts(snapshot: SimSnapshot): FairnessAlert[] {
  const alerts: FairnessAlert[] = [];
  for (const warning of snapshot.movementWarnings) {
    const why = warning.reason === 'no_path' ? 'has no path' : 'is stuck';
    alerts.push({ id: `move-${warning.taskId}`, text: `Job ${warning.taskId} ${why}` });
  }
  const site = activeSite(snapshot);
  if (site) {
    for (const station of Object.values(site.stations).sort((a, b) => compareIds(a.id, b.id))) {
      const name = CATALOG[station.kind].name;
      if (station.condition <= 0) alerts.push({ id: `broken-${station.id}`, text: `${name} is broken` });
      else if (station.condition < 40) alerts.push({ id: `worn-${station.id}`, text: `${name} is worn (${station.condition})` });
    }
    const dirty = Object.values(site.tables).filter((table) => table.dirty).length;
    if (dirty > 0) alerts.push({ id: 'dirty', text: dirty === 1 ? '1 table needs clearing' : `${dirty} tables need clearing` });
    if (site.inventory.ingredients <= 2) {
      alerts.push({ id: 'ingredients', text: `Ingredients low (${site.inventory.ingredients})` });
    }
    if (site.inventory.cleanPlates <= 2) {
      alerts.push({ id: 'plates', text: `Clean plates low (${site.inventory.cleanPlates})` });
    }
    const grid = site.grid;
    if (grid) {
      // Longest wait of any staff member blocked on their next step, per tile.
      const blockedOn = new Map<string, { ticks: number; role: RoleId }>();
      for (const member of Object.values(snapshot.staff).sort((a, b) => compareIds(a.id, b.id))) {
        const next = member.travel?.path[0];
        const ticks = member.travel?.blockedTicks ?? 0;
        if (!next || ticks <= 0) continue;
        const key = `${next.x},${next.y}`;
        if ((blockedOn.get(key)?.ticks ?? 0) < ticks) blockedOn.set(key, { ticks, role: member.role });
      }
      const minTicks = JAM_ALERT_SECONDS * snapshot.tickHz;
      for (const [key, actors] of Object.entries(grid.actorsByTile).sort(([a], [b]) => compareIds(a, b))) {
        const blocked = blockedOn.get(key);
        if ((actors?.length ?? 0) < BALANCE.tileCapacity || !blocked || blocked.ticks < minTicks) continue;
        const waited = Math.floor(blocked.ticks / snapshot.tickHz);
        alerts.push({
          id: `jam-${key}`,
          text: `Tile ${key} is full (${actors?.length ?? 0}/${BALANCE.tileCapacity}): ${roleName(blocked.role)} blocked ${waited}s`,
        });
      }
    }
  }
  for (const order of Object.values(snapshot.service.orders).sort((a, b) => compareIds(a.id, b.id))) {
    if (order.blocked) alerts.push({ id: `block-${order.id}`, text: `Order ${order.id} is blocked: ${order.blocked.replaceAll('_', ' ')}` });
  }
  const patienceTicks = secondsToTicks(BALANCE.patienceSeconds);
  for (const party of Object.values(snapshot.service.parties).sort((a, b) => compareIds(a.id, b.id))) {
    if (!WAITING.has(party.status)) continue;
    const left = patienceTicks - (snapshot.tick - party.arrivedTick);
    if (left < snapshot.tickHz * 20) {
      alerts.push({
        id: `patience-${party.id}`,
        text: `Party of ${party.size} is impatient (${Math.max(0, Math.ceil(left / snapshot.tickHz))}s)`,
      });
    }
  }
  const pass = passDishCount(snapshot);
  if (pass > 0) alerts.push({ id: 'pass', text: pass === 1 ? '1 dish on the pass' : `${pass} dishes on the pass` });
  return alerts;
}

export interface StaffCapacity {
  /** Staff on duty at the active site. */
  count: number;
  /** Hire limit for the current level (`levelProgression[level].maxStaff`). */
  max: number;
  level: number;
  /** Hiring is refused until the level rises (or someone is fired). */
  atCap: boolean;
}

/** Staff X / Y for the hire UI, from the same limit `hire_staff` enforces. */
export function staffCapacity(snapshot: SimSnapshot): StaffCapacity {
  const level = snapshot.empire.restaurantLevel;
  const { maxStaff } = levelLimits(level);
  const count = Object.keys(snapshot.staff).length;
  return { count, max: maxStaff, level, atCap: count >= maxStaff };
}

/**
 * Pre-open checks for the Open day button. Empty means nothing to warn about.
 * These are warnings, not rules: the player may open anyway (a broken station
 * with no cash to repair it must never lock the game).
 */
export function openDayWarnings(snapshot: SimSnapshot): string[] {
  if (snapshot.phase !== 'prep') return [];
  const site = activeSite(snapshot);
  if (!site) return [];
  const out: string[] = [];
  const guests = snapshot.forecastGuests;
  const { ingredients, cleanPlates, dirtyPlates } = site.inventory;
  if (ingredients < guests) {
    out.push(`Only ${ingredients} ingredients for about ${guests} guests: buy ${guests - ingredients} more.`);
  }
  // Plates are washed and reused during service, so half the forecast is enough to start.
  if (cleanPlates < Math.ceil(guests / 2)) {
    const dirty = dirtyPlates > 0 ? ` (${dirtyPlates} dirty wait for washing)` : '';
    out.push(`Only ${cleanPlates} clean plates for about ${guests} guests${dirty}.`);
  }
  for (const station of Object.values(site.stations).sort((a, b) => compareIds(a.id, b.id))) {
    if (station.condition <= 0) out.push(`${CATALOG[station.kind].name} is broken: repair it or its orders will stall.`);
  }
  const roles = new Set(Object.values(snapshot.staff).map((member) => member.role));
  for (const role of ['chef', 'waiter', 'cleaner'] as const) {
    if (!roles.has(role)) out.push(`No ${roleName(role).toLowerCase()} on staff.`);
  }
  return out;
}

export function staffOnDuty(snapshot: SimSnapshot): StaffMember[] {
  return Object.values(snapshot.staff).sort((a, b) => compareIds(a.id, b.id));
}
