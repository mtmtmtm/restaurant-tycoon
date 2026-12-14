/**
 * Pure render-state derivations for the restaurant floor:
 * pass dishes, table plates/dirty marks, active work progress rings,
 * worn/broken station badges, patience color ramp, placement/move ghost,
 * deterministic pay/walkout popups, and guest arrival/seating/exit motion.
 *
 * Pure TypeScript: no DOM or Three.js imports so Vitest can test it directly.
 */

import { BALANCE } from '../config/balance';
import { CATALOG, type ObjectKind, type StationKind } from '../config/catalog';
import type { RoleId } from '../config/recipes';
import type { RestaurantState } from '../empire/types';
import { tileKey, type GridState } from '../sim/grid';
import { guestId } from '../sim/guestOccupancy';
import {
  footprintSize,
  footprintTilesOf,
  interactionTilesOf,
  isTableKind,
  placementBlocker,
  type PlacedObject,
  type Rotation,
} from '../sim/layout';
import { parseLeaseKey, type LeaseKey } from '../sim/leases';
import { partyPayment } from '../sim/parties';
import { findPath } from '../sim/pathfinding';
import { compareIds, type PartyStatus, type WorkItem } from '../sim/service';
import type { SimSnapshot } from '../sim/snapshot';
import type { EntityId, Tile } from '../sim/types';
import type { FloorTool, HudPanel } from '../ui/floorModel';

export const GUEST_VARIANT_COUNT = 6;
const WORN_THRESHOLD = 40;
const POPUP_DURATION_TICKS = 36;
const GUEST_WALK_SPEED = 3.2; // tiles / sim second
const GUEST_EXIT_SPEED = 3.4; // tiles / sim second
const MAX_DEPART_SECONDS = 5;

export interface FloorToolOverlay {
  selectedTile: Tile | null;
  selectedObjectId?: string;
  tool: FloorTool;
  panel: HudPanel;
  placeKind: ObjectKind;
  placeRotation: Rotation;
  pendingMoveId: string | null;
}

export interface PlacementGhost {
  kind: ObjectKind;
  origin: Tile;
  rotation: Rotation;
  valid: boolean;
  tiles: Tile[];
  interactionTiles: Tile[];
}

export interface PassDishVisual {
  key: string;
  x: number;
  y: number;
  z: number;
}

export interface TablePlateVisual {
  x: number;
  y: number;
  z: number;
  dirty: boolean;
  tilt: number;
}

export interface TableFloorVisual {
  tableId: EntityId;
  dirty: boolean;
  badgeX: number;
  badgeY: number;
  badgeZ: number;
  plates: TablePlateVisual[];
}

export type WorkVisualCategory = 'kitchen' | 'cleaning' | 'service';

export interface WorkIndicator {
  taskId: EntityId;
  kind: WorkItem['kind'];
  category: WorkVisualCategory;
  progress: number;
  x: number;
  y: number;
  z: number;
}

export interface StationBadge {
  stationId: EntityId;
  state: 'worn' | 'broken';
  condition: number;
  x: number;
  y: number;
  z: number;
}

export type PopupTone = 'cash' | 'rep_up' | 'rep_down';

export interface FloatingPopup {
  id: string;
  text: string;
  tone: PopupTone;
  x: number;
  y: number;
  z: number;
  opacity: number;
}

export interface GuestVisual {
  id: string;
  partyId: EntityId;
  variant: number;
  x: number;
  y: number;
  z: number;
  facing: 1 | -1;
  seated: boolean;
  moving: boolean;
  bob: number;
  departing: boolean;
}

/** Center of a placed object's footprint in world coordinates (x, z). */
export function objectCenter(obj: PlacedObject): { x: number; z: number } {
  const { w, h } = footprintSize(obj.kind, obj.rotation);
  return { x: obj.origin.x + w / 2, z: obj.origin.y + h / 2 };
}

/** Rotate a local offset (centered on the object's footprint) into world XZ. */
function localToWorld(obj: PlacedObject, lx: number, lz: number): { x: number; z: number } {
  const center = objectCenter(obj);
  const angle = (-obj.rotation * Math.PI) / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: center.x + lx * cos + lz * sin,
    z: center.z - lx * sin + lz * cos,
  };
}

/** Deterministic FNV-1a hash mod `GUEST_VARIANT_COUNT` for guest appearance variants. */
export function guestVariantIndex(partyId: string, guestIndex: number): number {
  const key = `${partyId}:${guestIndex}`;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % GUEST_VARIANT_COUNT;
}

/**
 * Projects a world XZ movement vector onto the isometric camera's screen-right
 * axis `(1, 0, -1)` so sprites flip horizontally with their movement direction.
 */
export function screenFacing(dx: number, dz: number, fallback: 1 | -1 = 1): 1 | -1 {
  const screenX = dx - dz;
  if (screenX > 0.005) return 1;
  if (screenX < -0.005) return -1;
  return fallback;
}

function lerpHex(fromHex: string, toHex: string, t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  const a = parseInt(fromHex.slice(1), 16);
  const b = parseInt(toHex.slice(1), 16);
  const ar = (a >> 16) & 0xff;
  const ag = (a >> 8) & 0xff;
  const ab = a & 0xff;
  const br = (b >> 16) & 0xff;
  const bg = (b >> 8) & 0xff;
  const bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * clamped);
  const g = Math.round(ag + (bg - ag) * clamped);
  const bl = Math.round(ab + (bb - ab) * clamped);
  return `#${((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1)}`;
}

/** Patience bar fill color: amber (high) → orange (mid) → red (urgent). */
export function patienceColor(patience: number): string {
  const p = Math.max(0, Math.min(1, patience));
  const amber = '#e0a23a';
  const orange = '#e67c2e';
  const red = '#d44743';
  if (p >= 0.6) return amber;
  if (p >= 0.3) return lerpHex(orange, amber, (p - 0.3) / 0.3);
  if (p >= 0.12) return lerpHex(red, orange, (p - 0.12) / 0.18);
  return red;
}

/** Derives plated dishes sitting on pass counter slots from `service.passContents`. */
export function derivePassDishes(
  snapshot: SimSnapshot,
  site: Readonly<RestaurantState> | undefined,
): PassDishVisual[] {
  if (!site) return [];
  const objectsByServiceId = new Map<EntityId, PlacedObject>();
  for (const obj of Object.values(site.objects)) {
    if (obj.serviceId) objectsByServiceId.set(obj.serviceId, obj);
  }
  const out: PassDishVisual[] = [];
  const slotOffsets = [-0.66, -0.22, 0.22, 0.66];
  const entries = Object.entries(snapshot.service.passContents).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [rawKey, orderId] of entries) {
    if (!orderId) continue;
    let parsed;
    try {
      parsed = parseLeaseKey(rawKey as LeaseKey);
    } catch {
      continue;
    }
    if (parsed.kind !== 'pass') continue;
    const obj = objectsByServiceId.get(parsed.ownerId);
    if (!obj) continue;
    const slot = parsed.slot ?? 0;
    const lx = slotOffsets[slot % slotOffsets.length] ?? 0;
    const lz = slot >= slotOffsets.length ? 0.16 : 0;
    const pos = localToWorld(obj, lx, lz);
    out.push({ key: rawKey, x: pos.x, y: 0.645, z: pos.z });
  }
  return out;
}

/** Derives served plates, dirty plates, and dirty-table badges from `site.tables`. */
export function deriveTableVisuals(site: Readonly<RestaurantState> | undefined): TableFloorVisual[] {
  if (!site) return [];
  const out: TableFloorVisual[] = [];
  const objects = Object.values(site.objects).sort((a, b) => compareIds(a.id, b.id));
  for (const obj of objects) {
    if (!isTableKind(obj.kind) || !obj.serviceId) continue;
    const table = site.tables[obj.serviceId];
    if (!table) continue;
    const plateCount = table.plates;
    if (plateCount <= 0 && !table.dirty) continue;

    const small = obj.kind === 'table_small';
    const slots: readonly [number, number][] = small
      ? plateCount === 1
        ? [[0, 0]]
        : [[-0.2, 0], [0.2, 0]]
      : plateCount === 1
        ? [[0, 0]]
        : plateCount === 2
          ? [[-0.42, 0], [0.42, 0]]
          : [[-0.42, -0.14], [0.42, -0.14], [-0.42, 0.14], [0.42, 0.14]];

    const plates: TablePlateVisual[] = [];
    const shown = Math.min(slots.length, Math.max(plateCount, table.dirty ? 1 : 0));
    for (let i = 0; i < shown; i++) {
      const [sx, sz] = slots[i]!;
      const jitterX = table.dirty ? (i % 2 === 0 ? 0.04 : -0.04) : 0;
      const jitterZ = table.dirty ? (i % 2 === 0 ? -0.03 : 0.03) : 0;
      const pos = localToWorld(obj, sx + jitterX, sz + jitterZ);
      plates.push({
        x: pos.x,
        y: 0.505,
        z: pos.z,
        dirty: table.dirty,
        tilt: table.dirty ? (i % 2 === 0 ? 0.14 : -0.12) : 0,
      });
    }
    const center = objectCenter(obj);
    out.push({
      tableId: table.id,
      dirty: table.dirty,
      badgeX: center.x,
      badgeY: 1.02,
      badgeZ: center.z,
      plates,
    });
  }
  return out;
}

const WORK_STATION_KIND: Partial<Record<WorkItem['kind'], { station: StationKind; role: RoleId }>> = {
  prep_order: { station: 'prep', role: 'chef' },
  cook_order: { station: 'cooker', role: 'chef' },
  wash_dishes: { station: 'dishwasher', role: 'cleaner' },
};

function workCategory(kind: WorkItem['kind']): WorkVisualCategory {
  if (kind === 'prep_order' || kind === 'cook_order') return 'kitchen';
  if (kind === 'wash_dishes' || kind === 'clear_table') return 'cleaning';
  return 'service';
}

function stationAnchorY(kind: ObjectKind): number {
  if (kind === 'fridge') return 1.56;
  if (kind === 'cooker' || kind === 'dishwasher') return 1.24;
  return 1.18;
}

/** Derives progress rings for active started `service.work` items. */
export function deriveWorkIndicators(
  snapshot: SimSnapshot,
  site: Readonly<RestaurantState> | undefined,
  alpha: number,
): WorkIndicator[] {
  if (!site) return [];
  const running = snapshot.phase === 'service' || snapshot.phase === 'closing';
  const frac = running ? Math.max(0, Math.min(1, alpha)) : 0;

  const objects = Object.values(site.objects).sort((a, b) => compareIds(a.id, b.id));
  const objectByService = new Map<EntityId, PlacedObject>();
  const stationsByKind = new Map<StationKind, PlacedObject[]>();
  for (const obj of objects) {
    if (obj.serviceId) objectByService.set(obj.serviceId, obj);
    const stKind = CATALOG[obj.kind].station;
    if (stKind) {
      const list = stationsByKind.get(stKind) ?? [];
      list.push(obj);
      stationsByKind.set(stKind, list);
    }
  }

  // Stationary staff tiles by role to disambiguate multiple stations of the same kind.
  const staffAtTileByRole = new Map<RoleId, Set<string>>();
  for (const member of Object.values(snapshot.staff)) {
    if (!member.tile || member.travel?.path.length) continue;
    const set = staffAtTileByRole.get(member.role) ?? new Set<string>();
    set.add(tileKey(member.tile));
    staffAtTileByRole.set(member.role, set);
  }

  const usedStations = new Set<EntityId>();
  const out: WorkIndicator[] = [];
  const items = Object.values(snapshot.service.work).sort((a, b) => compareIds(a.taskId, b.taskId));
  for (const w of items) {
    if (!w.started || w.durationTicks <= 0) continue;
    const progress = Math.max(0, Math.min(1, (w.elapsedTicks + frac) / w.durationTicks));

    const mapping = WORK_STATION_KIND[w.kind];
    if (mapping) {
      const candidates = stationsByKind.get(mapping.station) ?? [];
      const activeRoleTiles = staffAtTileByRole.get(mapping.role);
      let chosen = candidates.find((obj) => {
        if (usedStations.has(obj.id) || !obj.serviceId) return false;
        const st = site.stations[obj.serviceId];
        return st?.interactionTile !== undefined && (activeRoleTiles?.has(tileKey(st.interactionTile)) ?? false);
      });
      if (!chosen) chosen = candidates.find((obj) => !usedStations.has(obj.id)) ?? candidates[0];
      if (!chosen) continue;
      usedStations.add(chosen.id);
      const center = objectCenter(chosen);
      out.push({
        taskId: w.taskId,
        kind: w.kind,
        category: workCategory(w.kind),
        progress,
        x: center.x,
        y: stationAnchorY(chosen.kind),
        z: center.z,
      });
      continue;
    }

    // Table-anchored jobs: seat_party, take_order, deliver_order, clear_table.
    let tableId: EntityId | null | undefined = w.tableId;
    if (!tableId && w.partyId) tableId = snapshot.service.parties[w.partyId]?.tableId;
    if (!tableId && w.orderId) tableId = snapshot.service.orders[w.orderId]?.tableId;
    if (!tableId) continue;
    const tableObj = objectByService.get(tableId);
    if (!tableObj) continue;
    const center = objectCenter(tableObj);
    out.push({
      taskId: w.taskId,
      kind: w.kind,
      category: workCategory(w.kind),
      progress,
      x: center.x,
      y: 1.16,
      z: center.z,
    });
  }
  return out;
}

/** Derives worn / broken badges from station condition fields. */
export function deriveStationBadges(site: Readonly<RestaurantState> | undefined): StationBadge[] {
  if (!site) return [];
  const out: StationBadge[] = [];
  const objects = Object.values(site.objects).sort((a, b) => compareIds(a.id, b.id));
  for (const obj of objects) {
    if (!obj.serviceId) continue;
    const station = site.stations[obj.serviceId];
    if (!station) continue;
    if (CATALOG[station.kind].wearPerUse <= 0) continue;
    if (station.condition >= WORN_THRESHOLD) continue;
    const center = objectCenter(obj);
    out.push({
      stationId: station.id,
      state: station.condition <= 0 ? 'broken' : 'worn',
      condition: station.condition,
      x: center.x,
      y: stationAnchorY(obj.kind) + 0.14,
      z: center.z,
    });
  }
  return out;
}

/** Evaluates the ghost footprint and green/red validity for Place or Move mode. */
export function evaluatePlacementGhost(
  snapshot: SimSnapshot,
  site: Readonly<RestaurantState> | undefined,
  overlay: FloorToolOverlay | null,
  hoveredTile: Tile | null,
): PlacementGhost | null {
  if (!site?.grid || !overlay || !hoveredTile) return null;
  if (snapshot.phase !== 'prep' || overlay.panel !== 'prepare') return null;

  if (overlay.tool === 'place') {
    const placement = { kind: overlay.placeKind, origin: hoveredTile, rotation: overlay.placeRotation };
    const blocker = placementBlocker(site.grid, placement);
    const def = CATALOG[placement.kind];
    const affordable = snapshot.empire.cash - def.cost >= BALANCE.debtBailoutFloor;
    // Same gate as `addObject`: a disabled kind (e.g. chair) is never green.
    return {
      ...placement,
      valid: def.enabled && blocker === undefined && affordable,
      tiles: footprintTilesOf(placement),
      interactionTiles: interactionTilesOf(placement),
    };
  }

  if (overlay.tool === 'move' && overlay.pendingMoveId) {
    const obj = site.objects[overlay.pendingMoveId];
    if (!obj) return null;
    const placement = { kind: obj.kind, origin: hoveredTile, rotation: obj.rotation };
    const blocker = placementBlocker(site.grid, placement, obj.id);
    return {
      ...placement,
      valid: blocker === undefined,
      tiles: footprintTilesOf(placement),
      interactionTiles: interactionTilesOf(placement),
    };
  }

  return null;
}

function entranceWorldPoint(site: Readonly<RestaurantState>): { tile: Tile; x: number; z: number } {
  const entrance = Object.values(site.objects)
    .filter((o) => o.kind === 'entrance')
    .sort((a, b) => compareIds(a.id, b.id))[0];
  if (entrance) {
    const center = objectCenter(entrance);
    return { tile: entrance.origin, x: center.x, z: center.z };
  }
  const w = site.grid?.width ?? 1;
  const h = site.grid?.height ?? 1;
  return { tile: { x: Math.floor(w / 2), y: h - 1 }, x: w / 2, z: h - 0.5 };
}

function doorThresholdOffset(site: Readonly<RestaurantState>, tile: Tile): { dx: number; dz: number } {
  const grid = site.grid;
  if (!grid) return { dx: 0, dz: 0.38 };
  if (tile.y >= grid.height - 1) return { dx: 0, dz: 0.38 };
  if (tile.y <= 0) return { dx: 0, dz: -0.38 };
  if (tile.x <= 0) return { dx: -0.38, dz: 0 };
  if (tile.x >= grid.width - 1) return { dx: 0.38, dz: 0 };
  return { dx: 0, dz: 0.38 };
}

// --- Deterministic Pay / Walkout Popup Tracker ------------------------------

interface ActivePopup {
  id: string;
  text: string;
  tone: PopupTone;
  x: number;
  baseY: number;
  z: number;
  startTime: number;
}

/**
 * Tracks party status transitions in `SimSnapshot` to emit deterministic
 * floating `+$`, `+★`, and `-2★` popups without touching `GameSim`.
 */
export class PopupTracker {
  private readonly seenStatus = new Map<EntityId, PartyStatus>();
  private readonly lastPartyAnchor = new Map<EntityId, { x: number; z: number }>();
  private active: ActivePopup[] = [];
  private contextKey: string | null = null;
  private lastTime = -1;
  private nextSeq = 0;

  reset(): void {
    this.seenStatus.clear();
    this.lastPartyAnchor.clear();
    this.active = [];
    this.contextKey = null;
    this.lastTime = -1;
  }

  sync(
    snapshot: SimSnapshot,
    site: Readonly<RestaurantState> | undefined,
    alpha: number,
  ): FloatingPopup[] {
    if (!site || (snapshot.phase !== 'service' && snapshot.phase !== 'closing')) {
      this.reset();
      return [];
    }

    const simTime = snapshot.tick + Math.max(0, Math.min(1, alpha));
    const key = `${site.id}:${snapshot.day}`;
    const resetNeeded = this.contextKey !== key || simTime + 0.001 < this.lastTime;

    const tableCenterById = new Map<EntityId, { x: number; z: number }>();
    for (const obj of Object.values(site.objects)) {
      if (isTableKind(obj.kind) && obj.serviceId) tableCenterById.set(obj.serviceId, objectCenter(obj));
    }
    const door = entranceWorldPoint(site);

    if (resetNeeded) {
      this.reset();
      this.contextKey = key;
      this.lastTime = simTime;
      for (const party of Object.values(snapshot.service.parties)) {
        this.seenStatus.set(party.id, party.status);
        const anchor = this.resolvePartyAnchor(party, tableCenterById, door);
        if (anchor) this.lastPartyAnchor.set(party.id, anchor);
      }
      return [];
    }
    this.lastTime = simTime;

    const parties = Object.values(snapshot.service.parties).sort((a, b) => compareIds(a.id, b.id));
    for (const party of parties) {
      const prev = this.seenStatus.get(party.id);
      const liveAnchor = this.resolvePartyAnchor(party, tableCenterById, door);
      if (liveAnchor) this.lastPartyAnchor.set(party.id, liveAnchor);

      if (prev !== 'paid' && party.status === 'paid') {
        const anchor = (party.tableId ? tableCenterById.get(party.tableId) : undefined)
          ?? this.lastPartyAnchor.get(party.id)
          ?? { x: door.x, z: door.z };
        // Same numbers `payAndLeave` books: dish sales + satisfaction tip, and rep.
        const payment = partyPayment(party, snapshot.service.orders);
        const revenue = payment.revenue + payment.tip;
        const rep = payment.rep;
        if (revenue > 0) {
          this.active.push({
            id: `pop_${++this.nextSeq}`,
            text: `+$${revenue}`,
            tone: 'cash',
            x: anchor.x,
            baseY: 1.18,
            z: anchor.z,
            startTime: simTime,
          });
        }
        if (rep > 0) {
          this.active.push({
            id: `pop_${++this.nextSeq}`,
            text: `+${rep}★`,
            tone: 'rep_up',
            x: anchor.x + 0.14,
            baseY: 1.48,
            z: anchor.z - 0.14,
            startTime: simTime + 3,
          });
        }
      } else if (prev !== 'left' && party.status === 'left') {
        const anchor = (party.tableId ? tableCenterById.get(party.tableId) : undefined)
          ?? this.lastPartyAnchor.get(party.id)
          ?? { x: door.x, z: door.z };
        this.active.push({
          id: `pop_${++this.nextSeq}`,
          text: `${BALANCE.repOnImpatientLeave}★`,
          tone: 'rep_down',
          x: anchor.x,
          baseY: 1.28,
          z: anchor.z,
          startTime: simTime,
        });
      }
      this.seenStatus.set(party.id, party.status);
    }

    const visible: FloatingPopup[] = [];
    const remaining: ActivePopup[] = [];
    for (const pop of this.active) {
      const age = simTime - pop.startTime;
      if (age >= POPUP_DURATION_TICKS) continue;
      remaining.push(pop);
      if (age < 0) continue;
      const t = age / POPUP_DURATION_TICKS;
      const easeOut = 1 - (1 - t) * (1 - t);
      const opacity = t < 0.65 ? 1 : Math.max(0, 1 - (t - 0.65) / 0.35);
      visible.push({
        id: pop.id,
        text: pop.text,
        tone: pop.tone,
        x: pop.x,
        y: pop.baseY + easeOut * 0.85,
        z: pop.z,
        opacity,
      });
    }
    this.active = remaining;
    return visible;
  }

  private resolvePartyAnchor(
    party: { tableId: EntityId | null; guestTiles?: Tile[] },
    tableCenterById: Map<EntityId, { x: number; z: number }>,
    door: { x: number; z: number },
  ): { x: number; z: number } | undefined {
    if (party.tableId) {
      const tablePos = tableCenterById.get(party.tableId);
      if (tablePos) return tablePos;
    }
    const lead = party.guestTiles?.[0];
    if (lead) return { x: lead.x + 0.5, z: lead.y + 0.5 };
    return { x: door.x, z: door.z };
  }
}

// --- Deterministic Guest Arrival / Seating / Exit Motion Tracker ------------

interface GuestTrack {
  id: string;
  partyId: EntityId;
  variant: number;
  x: number;
  z: number;
  targetKey: string;
  waypoints: Array<{ x: number; z: number }>;
  facing: 1 | -1;
  walkPhase: number;
  moving: boolean;
}

interface DepartingTrack {
  id: string;
  partyId: EntityId;
  variant: number;
  x: number;
  z: number;
  waypoints: Array<{ x: number; z: number }>;
  facing: 1 | -1;
  walkPhase: number;
  startedAtSec: number;
}

function buildWaypoints(
  grid: GridState,
  fromX: number,
  fromZ: number,
  toTile: Tile,
  finalX: number,
  finalZ: number,
): Array<{ x: number; z: number }> {
  const fromTile: Tile = {
    x: Math.max(0, Math.min(grid.width - 1, Math.floor(fromX))),
    y: Math.max(0, Math.min(grid.height - 1, Math.floor(fromZ))),
  };
  const path = findPath(grid, fromTile, toTile, { allowCongestion: true });
  const points: Array<{ x: number; z: number }> = [];
  if (path && path.length > 0) {
    for (let i = 0; i < path.length - 1; i++) {
      const step = path[i]!;
      points.push({ x: step.x + 0.5, z: step.y + 0.5 });
    }
  }
  points.push({ x: finalX, z: finalZ });
  return points;
}

function advanceAlongWaypoints(
  track: { x: number; z: number; waypoints: Array<{ x: number; z: number }>; facing: 1 | -1; walkPhase: number },
  stepDist: number,
): boolean {
  let remaining = stepDist;
  let moved = false;
  while (remaining > 0 && track.waypoints.length > 0) {
    const next = track.waypoints[0]!;
    const dx = next.x - track.x;
    const dz = next.z - track.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 0.001) {
      track.x = next.x;
      track.z = next.z;
      track.waypoints.shift();
      continue;
    }
    track.facing = screenFacing(dx, dz, track.facing);
    moved = true;
    if (remaining >= dist) {
      track.x = next.x;
      track.z = next.z;
      track.walkPhase += dist;
      remaining -= dist;
      track.waypoints.shift();
    } else {
      const ratio = remaining / dist;
      track.x += dx * ratio;
      track.z += dz * ratio;
      track.walkPhase += remaining;
      remaining = 0;
    }
  }
  return moved || track.waypoints.length > 0;
}

/**
 * Smoothly lerps guests from entrance → queue → table seat → back out the
 * entrance on pay/leave. Bounded exit lifetime guarantees no permanent ghosts.
 */
export class GuestMotionTracker {
  private readonly active = new Map<string, GuestTrack>();
  private readonly departing = new Map<string, DepartingTrack>();
  private contextKey: string | null = null;
  private lastSimSec = -1;

  reset(): void {
    this.active.clear();
    this.departing.clear();
    this.contextKey = null;
    this.lastSimSec = -1;
  }

  sync(
    snapshot: SimSnapshot,
    site: Readonly<RestaurantState> | undefined,
    alpha: number,
  ): GuestVisual[] {
    const grid = site?.grid;
    if (!site || !grid || (snapshot.phase !== 'service' && snapshot.phase !== 'closing')) {
      this.reset();
      return [];
    }

    const tickHz = snapshot.tickHz > 0 ? snapshot.tickHz : BALANCE.tickHz;
    const simSec = (snapshot.tick + Math.max(0, Math.min(1, alpha))) / tickHz;
    const key = `${site.id}:${snapshot.day}`;
    const initialLoad = this.contextKey !== key || simSec + 0.0001 < this.lastSimSec;
    const dtSec = initialLoad ? 0 : Math.max(0, simSec - this.lastSimSec);
    if (initialLoad) {
      this.reset();
      this.contextKey = key;
    }
    this.lastSimSec = simSec;

    const door = entranceWorldPoint(site);
    const threshold = doorThresholdOffset(site, door.tile);
    const entryX = door.x + threshold.dx;
    const entryZ = door.z + threshold.dz;

    const tableCenterById = new Map<EntityId, { x: number; z: number }>();
    for (const obj of Object.values(site.objects)) {
      if (isTableKind(obj.kind) && obj.serviceId) tableCenterById.set(obj.serviceId, objectCenter(obj));
    }

    const liveGuestIds = new Set<string>();
    const visuals: GuestVisual[] = [];
    const parties = Object.values(snapshot.service.parties).sort((a, b) => compareIds(a.id, b.id));

    // Parties waiting for the waiter (seating, no floor tiles yet) stand in a
    // render-only doorway line so they stay visible without blocking pathfinding.
    let holdingLine = 0;
    for (const party of parties) {
      if (party.status !== 'seating' || (party.guestTiles?.length ?? 0) > 0) continue;
      for (let index = 0; index < party.size; index++) {
        const id = guestId(party.id, index);
        liveGuestIds.add(id);
        this.departing.delete(id);
        const variant = guestVariantIndex(party.id, index);
        const lane = holdingLine++;
        const targetX = entryX + ((lane % 2) * 0.28 - 0.14);
        const targetZ = entryZ + Math.floor(lane / 2) * 0.32 + 0.2;
        const targetKey = `hold:${lane}`;
        let track = this.active.get(id);
        if (!track) {
          track = {
            id,
            partyId: party.id,
            variant,
            x: initialLoad ? targetX : entryX,
            z: initialLoad ? targetZ : entryZ,
            targetKey,
            waypoints: initialLoad ? [] : [{ x: targetX, z: targetZ }],
            facing: 1,
            walkPhase: 0,
            moving: !initialLoad,
          };
          this.active.set(id, track);
        } else if (track.targetKey !== targetKey) {
          track.targetKey = targetKey;
          track.waypoints = [{ x: targetX, z: targetZ }];
        }
        const stillMoving = advanceAlongWaypoints(track, dtSec * GUEST_WALK_SPEED);
        track.moving = stillMoving;
        const bob = stillMoving ? Math.abs(Math.sin(track.walkPhase * Math.PI * 1.8)) * 0.075 : 0;
        visuals.push({
          id,
          partyId: party.id,
          variant,
          x: track.x,
          y: 0.02 + bob,
          z: track.z,
          facing: track.facing,
          seated: false,
          moving: stillMoving,
          bob,
          departing: false,
        });
      }
    }

    for (const party of parties) {
      const tiles = party.guestTiles ?? [];
      if (tiles.length === 0) continue;
      // Seated pose only after the waiter finishes guiding them off the entrance line.
      const seatedAtTable = party.tableId !== null
        && party.status !== 'queued'
        && party.status !== 'seating';
      const tableCenter = party.tableId ? tableCenterById.get(party.tableId) : undefined;

      tiles.forEach((tile, index) => {
        const id = guestId(party.id, index);
        liveGuestIds.add(id);
        this.departing.delete(id);

        const actors = grid.actorsByTile[tileKey(tile)] ?? [];
        const slot = actors.indexOf(id);
        const offset = actors.length > 1 && slot >= 0
          ? (slot - (actors.length - 1) / 2) * (0.5 / (actors.length - 1))
          : 0;
        const targetX = tile.x + 0.5 + offset;
        const targetZ = tile.y + 0.5;
        const targetKey = `${tile.x},${tile.y}:${offset.toFixed(2)}`;
        const variant = guestVariantIndex(party.id, index);

        let track = this.active.get(id);
        if (!track) {
          const startX = initialLoad ? targetX : entryX;
          const startZ = initialLoad ? targetZ : entryZ;
          const waypoints = initialLoad
            ? []
            : buildWaypoints(grid, startX, startZ, tile, targetX, targetZ);
          track = {
            id,
            partyId: party.id,
            variant,
            x: startX,
            z: startZ,
            targetKey,
            waypoints,
            facing: 1,
            walkPhase: 0,
            moving: waypoints.length > 0,
          };
          this.active.set(id, track);
        } else if (track.targetKey !== targetKey) {
          track.targetKey = targetKey;
          track.waypoints = buildWaypoints(grid, track.x, track.z, tile, targetX, targetZ);
        }

        const stillMoving = advanceAlongWaypoints(track, dtSec * GUEST_WALK_SPEED);
        track.moving = stillMoving;
        const seated = seatedAtTable && !stillMoving;
        if (seated && tableCenter) {
          track.facing = screenFacing(tableCenter.x - track.x, tableCenter.z - track.z, track.facing);
        }
        const bob = stillMoving ? Math.abs(Math.sin(track.walkPhase * Math.PI * 1.8)) * 0.075 : 0;
        visuals.push({
          id,
          partyId: party.id,
          variant,
          x: track.x,
          y: seated ? 0.22 : 0.02 + bob,
          z: track.z,
          facing: track.facing,
          seated,
          moving: stillMoving,
          bob,
          departing: false,
        });
      });
    }

    // Any previously active guest no longer on the floor transitions to departing
    // (if their party paid or left) or is dropped cleanly.
    for (const [id, track] of [...this.active.entries()]) {
      if (liveGuestIds.has(id)) continue;
      this.active.delete(id);
      const party = snapshot.service.parties[track.partyId];
      if (!initialLoad && party && (party.status === 'paid' || party.status === 'left')) {
        const waypoints = buildWaypoints(grid, track.x, track.z, door.tile, entryX, entryZ);
        this.departing.set(id, {
          id,
          partyId: track.partyId,
          variant: track.variant,
          x: track.x,
          z: track.z,
          waypoints,
          facing: track.facing,
          walkPhase: track.walkPhase,
          startedAtSec: simSec,
        });
      }
    }

    // Advance departing guests and immediately discard once outside or timed out.
    for (const [id, dep] of [...this.departing.entries()]) {
      if (simSec - dep.startedAtSec >= MAX_DEPART_SECONDS) {
        this.departing.delete(id);
        continue;
      }
      advanceAlongWaypoints(dep, dtSec * GUEST_EXIT_SPEED);
      if (dep.waypoints.length === 0) {
        this.departing.delete(id);
        continue;
      }
      const bob = Math.abs(Math.sin(dep.walkPhase * Math.PI * 1.8)) * 0.075;
      visuals.push({
        id: dep.id,
        partyId: dep.partyId,
        variant: dep.variant,
        x: dep.x,
        y: 0.02 + bob,
        z: dep.z,
        facing: dep.facing,
        seated: false,
        moving: true,
        bob,
        departing: true,
      });
    }

    return visuals;
  }
}
