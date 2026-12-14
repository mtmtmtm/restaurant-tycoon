/**
 * What a floor tap means, and the snapshot slices the inspector shows.
 * Pure: no DOM. Placement still goes through sim commands.
 */

import { BALANCE, secondsToTicks } from '../config/balance';
import { CATALOG, type ObjectKind } from '../config/catalog';
import { RECIPES, ROLES, type RoleId } from '../config/recipes';
import { levelLimits } from '../empire/empire';
import type { RestaurantState } from '../empire/types';
import type { CommandRotation, SimCommand } from '../sim/commands';
import { footprintTilesOf, type PlacedObject } from '../sim/layout';
import type { SimSnapshot } from '../sim/snapshot';
import { compareIds, type Order, type OrderBlock, type OrderStatus, type PartyStatus } from '../sim/service';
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

/**
 * A new selection opens Inspect only while the player is inspecting.
 * Prep place, move, rotate, and remove taps leave a hidden Inspect closed.
 * Picking a staff member by name still opens it.
 */
export function shouldAutoOpenInspect(
  showBuild: boolean,
  tool: FloorTool,
  explicitStaffId?: string,
): boolean {
  return !showBuild || tool === 'inspect' || Boolean(explicitStaffId);
}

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
  /** Seconds left on the job timer. The bar may still use ticks. */
  remainingSeconds: number;
  warning: MovementWarning | null;
  travelerId: string | null;
}

export interface PartyRow {
  id: string;
  size: number;
  status: PartyStatus;
  statusLabel: string;
  /** "Table 2 · party of 4", or "Party of 4" while they are still in the queue. */
  headline: string;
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
  /** Urgent needs a decision now. Info is the room talking. */
  tone: 'urgent' | 'info';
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

/** Stable given names for hired ids. `staff_1` is always the same person. */
const STAFF_NAMES = [
  'Alex', 'Blair', 'Casey', 'Drew', 'Eden', 'Finn',
  'Gray', 'Harper', 'Indy', 'Jules', 'Kai', 'Lane',
  'Morgan', 'Noel', 'Oakley', 'Parker', 'Quinn', 'Reese',
  'Sam', 'Taylor', 'Uma', 'Vale',
] as const;

export function staffGivenName(id: string): string {
  const numbered = /_(\d+)$/.exec(id);
  if (numbered) {
    const n = Number(numbered[1]);
    if (n > 0) return STAFF_NAMES[(n - 1) % STAFF_NAMES.length]!;
  }
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return STAFF_NAMES[(hash >>> 0) % STAFF_NAMES.length]!;
}

export function staffRowLabel(member: Pick<StaffMember, 'id' | 'role'>): string {
  return `${staffGivenName(member.id)} · ${roleName(member.role)}`;
}

/** 1-based table numbers in id order, stable for the life of the restaurant. */
export function tableIndex(snapshot: SimSnapshot): ReadonlyMap<string, number> {
  const ids = Object.keys(activeSite(snapshot)?.tables ?? {}).sort(compareIds);
  return new Map(ids.map((id, index) => [id, index + 1]));
}

export function tableLabel(snapshot: SimSnapshot, tableId: string | null | undefined): string | null {
  if (!tableId) return null;
  const number = tableIndex(snapshot).get(tableId);
  return number ? `Table ${number}` : null;
}

export function partyStatusLabel(status: PartyStatus): string {
  return STATUS_LABEL[status];
}

export function partyHeadline(snapshot: SimSnapshot, party: { size: number; tableId: string | null }): string {
  const where = tableLabel(snapshot, party.tableId);
  return where ? `${where} · party of ${party.size}` : `Party of ${party.size}`;
}

const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  ordered: 'Ordered',
  preparing: 'Cooking',
  ready: 'Ready to serve',
  served: 'Served',
  cancelled: 'Cancelled',
};

const ORDER_BLOCK_LABEL: Record<OrderBlock, string> = {
  no_stock: 'out of ingredients',
  no_plates: 'out of clean plates',
  no_station: 'waiting on a station',
  broken_equipment: 'waiting on a repair',
  pass_full: 'the pass is full',
};

export function orderLine(order: Order): string {
  const dish = RECIPES[order.dish]?.name ?? 'Dish';
  const status = ORDER_STATUS_LABEL[order.status] ?? order.status;
  const blocked = order.blocked ? ORDER_BLOCK_LABEL[order.blocked] : null;
  return blocked ? `${dish} · ${status} · ${blocked}` : `${dish} · ${status}`;
}

/** Level plus reputation toward the next band (`Lv 1 · 50/60`). At the top band the goal is 100. */
export function repProgress(level: number, reputation: number): { text: string; label: string } {
  const next = BALANCE.levelBands.find((band) => band.level === level + 1);
  const goal = next ? next.minReputation : BALANCE.reputationMax;
  const rep = Math.round(reputation);
  const text = `Lv ${level} · ${rep}/${goal}`;
  const label = next
    ? `Level ${level}, reputation ${rep} of ${goal} to reach level ${level + 1}`
    : `Level ${level}, reputation ${rep} of ${goal}`;
  return { text, label };
}

/** Shown under the hire buttons when `staffCapacity().atCap` is true. */
export function hireLimitCopy(cap: StaffCapacity): string | null {
  if (!cap.atCap) return null;
  const nextLevel = cap.level + 1;
  if (nextLevel <= BALANCE.levelProgression.length) {
    return `Staff limit for level ${cap.level} — unlocks more at level ${nextLevel}.`;
  }
  return `Staff limit for level ${cap.level}.`;
}

/** One open slot and no second chef: point day-1 (and any later 1-slot room) at the kitchen. */
export function hireSlotHint(snapshot: SimSnapshot, cap: StaffCapacity): string | null {
  if (cap.atCap || cap.max - cap.count !== 1) return null;
  const chefs = Object.values(snapshot.staff).filter((member) => member.role === 'chef').length;
  if (chefs >= 2) return null;
  return 'One opening left — hire a chef so the kitchen can keep up.';
}

export interface StockPressure {
  ingredients: boolean;
  plates: boolean;
}

/** Down to 2 in any phase. Under the day's forecast only during prep, before guests arrive. */
export function stockPressure(snapshot: SimSnapshot): StockPressure {
  const site = activeSite(snapshot);
  if (!site) return { ingredients: false, plates: false };
  const guests = snapshot.forecastGuests;
  const { ingredients, cleanPlates } = site.inventory;
  const prep = snapshot.phase === 'prep';
  return {
    ingredients: ingredients <= 2 || (prep && ingredients < guests),
    plates: cleanPlates <= 2 || (prep && cleanPlates < Math.ceil(guests / 2)),
  };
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
  const hz = snapshot.tickHz > 0 ? snapshot.tickHz : 1;
  const tasks: TaskChoice[] = [];
  for (const work of Object.values(snapshot.service.work)) {
    const role = TASK_ROLE[work.kind];
    if (!role) continue;
    const base = TASK_LABEL[work.kind] ?? work.kind.replaceAll('_', ' ');
    const tableId = work.tableId
      ?? (work.orderId ? snapshot.service.orders[work.orderId]?.tableId : undefined)
      ?? (work.partyId ? snapshot.service.parties[work.partyId]?.tableId : undefined);
    const where = tableLabel(snapshot, tableId);
    tasks.push({
      taskId: work.taskId,
      kind: work.kind,
      role,
      label: where ? `${base} · ${where}` : base,
      elapsedTicks: work.elapsedTicks,
      durationTicks: work.durationTicks,
      remainingSeconds: Math.max(0, (work.durationTicks - work.elapsedTicks) / hz),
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
      headline: partyHeadline(snapshot, party),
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
    const kind = snapshot.service.work[warning.taskId]?.kind;
    const role = kind ? TASK_ROLE[kind] : undefined;
    const who = role ? roleName(role) : 'Staff';
    const why = warning.reason === 'no_path' ? 'cannot find a way through' : 'is stuck';
    alerts.push({ id: `move-${warning.taskId}`, text: `${who} ${why}`, tone: 'urgent' });
  }
  const site = activeSite(snapshot);
  if (site) {
    for (const station of Object.values(site.stations).sort((a, b) => compareIds(a.id, b.id))) {
      const name = CATALOG[station.kind].name;
      if (station.condition <= 0) alerts.push({ id: `broken-${station.id}`, text: `${name} is broken`, tone: 'urgent' });
      else if (station.condition < 40) alerts.push({ id: `worn-${station.id}`, text: `${name} is wearing out`, tone: 'info' });
    }
    const dirty = Object.values(site.tables).filter((table) => table.dirty).length;
    if (dirty > 0) {
      alerts.push({
        id: 'dirty',
        text: dirty === 1 ? '1 table needs clearing' : `${dirty} tables need clearing`,
        tone: 'info',
      });
    }
    if (site.inventory.ingredients <= 2) {
      alerts.push({ id: 'ingredients', text: `Ingredients low (${site.inventory.ingredients})`, tone: 'urgent' });
    }
    if (site.inventory.cleanPlates <= 2) {
      alerts.push({ id: 'plates', text: `Clean plates low (${site.inventory.cleanPlates})`, tone: 'urgent' });
    }
    const grid = site.grid;
    if (grid) {
      // Longest wait of any staff member blocked on their next step, per tile.
      // P2: only after JAM_ALERT_SECONDS, so a full seat during a normal visit stays quiet.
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
          text: `${roleName(blocked.role)} is stuck in a crowded aisle (${waited}s)`,
          tone: 'urgent',
        });
      }
    }
  }
  for (const order of Object.values(snapshot.service.orders).sort((a, b) => compareIds(a.id, b.id))) {
    if (!order.blocked) continue;
    const where = tableLabel(snapshot, order.tableId);
    const dish = RECIPES[order.dish]?.name ?? 'An order';
    const why = ORDER_BLOCK_LABEL[order.blocked];
    alerts.push({
      id: `block-${order.id}`,
      text: where ? `${where} · ${dish} is held up: ${why}` : `${dish} is held up: ${why}`,
      tone: 'urgent',
    });
  }
  const patienceTicks = secondsToTicks(BALANCE.patienceSeconds);
  for (const party of Object.values(snapshot.service.parties).sort((a, b) => compareIds(a.id, b.id))) {
    if (!WAITING.has(party.status)) continue;
    const left = patienceTicks - (snapshot.tick - party.arrivedTick);
    if (left < snapshot.tickHz * 20) {
      const seconds = Math.max(0, Math.ceil(left / snapshot.tickHz));
      alerts.push({
        id: `patience-${party.id}`,
        text: `${partyHeadline(snapshot, party)} is about to leave (${seconds}s)`,
        tone: 'urgent',
      });
    }
  }
  const pass = passDishCount(snapshot);
  if (pass > 0) {
    alerts.push({
      id: 'pass',
      text: pass === 1 ? '1 dish waiting on the pass' : `${pass} dishes waiting on the pass`,
      tone: 'info',
    });
  }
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
