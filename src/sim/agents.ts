/**
 * Staff roles and task assignment.
 *
 * Auto-assign (`assignAvailableStaff`) gives each idle chef, waiter, or
 * cleaner the next open runnable task for their role. Runnable means the
 * task is open, tagged with that role, and every `requiredLeaseKeys` entry
 * is free. Cashier is a legal role and is never hired or assigned.
 *
 * Sort, applied consistently: higher `priority` first, then older
 * `createdTick`, then task id. Idle staff of a role are considered in hire
 * order (`staff_2` before `staff_10`), so the earliest id receives the
 * earliest task.
 *
 * Player reassignment releases the staff member's current task (and the
 * target task's current holder, when someone else has it) via `releaseByTask`,
 * then claims the target. If the claim does not land, both claims are put
 * back. Taking over an in-progress task leaves it in progress.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { BALANCE } from '../config/balance';
import { ROLES, type RoleId } from '../config/recipes';
import type { EmpireState } from '../empire/types';
import type { CommandResult } from './commands';
import { canEnter, isTile, isWalkable, releaseActorTile, reserveActorTile, sameTile, tileKey, type GridState } from './grid';
import { nextId, type IdState } from './ids';
import { areAllFree, hasOwn, holderOf, parseLeaseKey, type LeaseKey, type TaskId } from './leases';
import { findPath } from './pathfinding';
import { activeRestaurant, sortedValues, type ServiceHost } from './service';
import {
  activeTaskOf,
  getTask,
  isLive,
  releaseByTask,
  startTask,
  tryClaimTask,
  type MovementWarning,
  type Task,
  type TaskBoardHost,
} from './tasks';
import type { EntityId, EntityMap, StaffMember, Tile } from './types';

/** Same set as `RoleId` in recipes. Cashier is typed and not spawned. */
export type StaffRole = RoleId;

const ASSIGNABLE: readonly StaffRole[] = ['chef', 'waiter', 'cleaner'];

export interface AgentHost extends TaskBoardHost {
  readonly staff: EntityMap<StaffMember>;
  readonly ids: IdState;
  readonly empire?: EmpireState;
}

interface HeldClaim {
  taskId: TaskId;
  staffId: EntityId;
  leaseKeys: LeaseKey[];
  state: 'claimed' | 'in_progress';
}

function isAssignable(role: StaffRole): role is 'chef' | 'waiter' | 'cleaner' {
  return role === 'chef' || role === 'waiter' || role === 'cleaner';
}

/** Hire order for ids minted by `nextId` (`staff_2` before `staff_10`). */
function staffRank(id: string): [number, string] {
  const match = /_(\d+)$/.exec(id);
  const n = match?.[1] !== undefined ? Number(match[1]) : Number.POSITIVE_INFINITY;
  return [n, id];
}

/** Hires one chef, waiter, or cleaner. Cashier throws and is not stored. */
export function addStaff(sim: AgentHost, role: StaffRole): EntityId {
  if (!isAssignable(role)) throw new Error(`addStaff: ${role} is not spawned`);
  const id = nextId(sim.ids, 'staff');
  sim.staff[id] = { id, role };
  return id;
}

/**
 * Load-boundary check. Missing maps are the caller's problem; this rejects
 * invalid staff records and paths, including positions without a grid reservation.
 */
export function assertValidStaff(staff: unknown, grid?: GridState): asserts staff is EntityMap<StaffMember> {
  if (typeof staff !== 'object' || staff === null || Array.isArray(staff)) {
    throw new Error('GameSim.load: staff is not an object');
  }
  const roles: readonly string[] = [...ASSIGNABLE, 'cashier'];
  for (const [id, member] of Object.entries(staff)) {
    if (typeof member !== 'object' || member === null || Array.isArray(member)) {
      throw new Error(`GameSim.load: staff ${id} is not an object`);
    }
    const rec = member as Record<string, unknown>;
    if (rec.id !== id || typeof rec.role !== 'string' || !roles.includes(rec.role)) {
      throw new Error(`GameSim.load: staff ${id} is invalid`);
    }
    if (rec.tile !== undefined && (!isTile(rec.tile) || !grid?.actorsByTile[tileKey(rec.tile)]?.includes(id))) {
      throw new Error(`GameSim.load: staff ${id} has an invalid or unreserved tile`);
    }
    const travel = rec.travel as Record<string, unknown> | null | undefined;
    if (travel !== undefined && (
      typeof travel !== 'object' || travel === null || typeof travel.taskId !== 'string'
      || !isTile(rec.tile) || !isTile(travel.destination) || !Array.isArray(travel.path)
      || !isValidPath(rec.tile, travel.path, travel.destination)
      || typeof travel.blockedTicks !== 'number' || !Number.isSafeInteger(travel.blockedTicks) || travel.blockedTicks < 0
      || (travel.stepCredit !== undefined && !isStepCredit(travel.stepCredit))
    )) {
      throw new Error(`GameSim.load: staff ${id} has invalid travel`);
    }
  }
  for (const [key, actors] of Object.entries(grid?.actorsByTile ?? {})) {
    for (const id of actors ?? []) {
      const member = hasOwn(staff, id) ? (staff as EntityMap<StaffMember>)[id] : undefined;
      if (member && (!member.tile || tileKey(member.tile) !== key)) {
        throw new Error(`GameSim.load: staff ${id} has a stray tile reservation`);
      }
    }
  }
}

function isStepCredit(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= BALANCE.tickHz;
}

/**
 * Credit a role earns per tick toward the next tile (see `travel.stepCredit`).
 * Clamped to (0, tickHz]: at most one tile per tick, and never frozen in place.
 */
export function walkCreditPerTick(role: StaffRole): number {
  const speed = ROLES[role].walkSpeed;
  if (!Number.isFinite(speed) || speed <= 0) return BALANCE.tickHz;
  return Math.min(speed, BALANCE.tickHz);
}

/** Fraction (0–1) of the way to the next tile, `alpha` ticks after the snapshot. */
export function walkProgress(member: Pick<StaffMember, 'role' | 'travel'>, alpha = 0): number {
  const credit = (member.travel?.stepCredit ?? 0) + alpha * walkCreditPerTick(member.role);
  return Math.min(1, Math.max(0, credit / BALANCE.tickHz));
}

/**
 * Where to draw a staff member, in tile units (tile corner origin), `alpha`
 * ticks after the snapshot: mid-stride toward the next path tile. A blocked
 * step keeps its full stride credit, so the sprite holds at the blocked edge
 * instead of snapping back to its tile centre, and steps on from there.
 */
export function staffRenderPosition(
  member: Pick<StaffMember, 'role' | 'tile' | 'travel'>, alpha = 0,
): { x: number; y: number } | undefined {
  if (!member.tile) return undefined;
  const { x, y } = member.tile;
  const next = member.travel?.path[0];
  if (!next) return { x, y };
  const t = walkProgress(member, alpha);
  return { x: x + (next.x - x) * t, y: y + (next.y - y) * t };
}

function isValidPath(from: Tile, path: unknown[], destination: Tile): boolean {
  for (const step of path) {
    if (!isTile(step) || Math.abs(step.x - from.x) + Math.abs(step.y - from.y) !== 1) return false;
    from = step;
  }
  return path.length === 0 || sameTile(from, destination);
}

function compareTasks(a: Task, b: Task): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.createdTick !== b.createdTick) return a.createdTick - b.createdTick;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function leasesFree(sim: AgentHost, keys: readonly LeaseKey[]): boolean {
  for (const key of keys) {
    try {
      parseLeaseKey(key);
    } catch {
      return false;
    }
  }
  return areAllFree(sim.board.leases, keys);
}

function idleStaff(sim: AgentHost, role: StaffRole): StaffMember[] {
  const out: StaffMember[] = [];
  for (const member of Object.values(sim.staff)) {
    if (member.role === role && activeTaskOf(sim.board, member.id) === undefined) out.push(member);
  }
  out.sort((a, b) => {
    const [an, aid] = staffRank(a.id);
    const [bn, bid] = staffRank(b.id);
    if (an !== bn) return an - bn;
    if (aid < bid) return -1;
    if (aid > bid) return 1;
    return 0;
  });
  return out;
}

function openRunnable(sim: AgentHost, role: StaffRole): Task[] {
  const out: Task[] = [];
  for (const task of Object.values(sim.board.tasks)) {
    if (task.role !== role || task.state !== 'open') continue;
    if (!leasesFree(sim, task.requiredLeaseKeys ?? [])) continue;
    out.push(task);
  }
  out.sort(compareTasks);
  return out;
}

/** Claims the best open runnable task for each idle assignable staff member. */
export function assignAvailableStaff(sim: AgentHost): void {
  const grid = sim.empire ? activeRestaurant({ empire: sim.empire }).grid : undefined;
  for (const role of ASSIGNABLE) {
    const idle = idleStaff(sim, role);
    if (idle.length === 0) continue;
    const tasks = openRunnable(sim, role);
    for (const member of idle) {
      for (const task of tasks) {
        if (task.state !== 'open' || !canRetryTravel(grid, member, task)) continue;
        const keys = task.requiredLeaseKeys ?? [];
        if (!leasesFree(sim, keys)) continue;
        if (tryClaimTask(sim, task.id, member.id, keys)) break;
      }
    }
  }
}

/** After a watchdog release, let staff retry as soon as a clear route exists. */
function canRetryTravel(grid: GridState | undefined, staff: StaffMember, task: Task): boolean {
  if (task.movementWarning === undefined || task.destination === undefined) return true;
  if (!grid || !staff.tile) return false;
  return findPath(grid, staff.tile, task.destination, { ignoreActorId: staff.id, allowCongestion: false }) !== null;
}

/** Places an employee on the active floor, preserving their position if the tile is full. */
export function placeStaff(sim: ServiceHost, staffId: EntityId, tile: Tile): boolean {
  const grid = activeRestaurant(sim).grid;
  const staff = hasOwn(sim.staff, staffId) ? sim.staff[staffId] : undefined;
  if (!grid || !staff || !occupyTile(grid, staff, tile)) return false;
  delete staff.travel;
  return true;
}

/** Reserve before releasing the old tile so a blocked move leaves occupancy intact. */
function occupyTile(grid: GridState, staff: StaffMember, tile: Tile): boolean {
  if (!reserveActorTile(grid, tile, staff.id)) return false;
  if (staff.tile && !sameTile(staff.tile, tile)) releaseActorTile(grid, staff.tile, staff.id);
  staff.tile = { ...tile };
  return true;
}

/** Positioned work can advance only at its walkable destination. */
export function staffAtDestination(sim: ServiceHost, task: Task): boolean {
  if (task.destination === undefined) return true;
  const grid = activeRestaurant(sim).grid;
  const staff = task.claimedBy !== null && hasOwn(sim.staff, task.claimedBy) ? sim.staff[task.claimedBy] : undefined;
  return !!grid && !!staff?.tile && sameTile(staff.tile, task.destination) && isWalkable(grid, staff.tile);
}

/**
 * Walks each assigned staff member toward their task at their role's
 * `walkSpeed` (tiles per second at 1×) and returns claims the caller must
 * release. A step lands once `stepCredit` reaches `tickHz`; a blocked step
 * keeps its full credit and retries every tick (renderers hold at the edge).
 */
export function runStaffMovement(sim: ServiceHost): Task[] {
  const grid = activeRestaurant(sim).grid;
  const failed: Task[] = [];
  for (const staff of sortedValues(sim.staff)) {
    const taskId = activeTaskOf(sim.board, staff.id);
    const task = taskId === undefined ? undefined : getTask(sim.board, taskId);
    if (!task?.destination) {
      delete staff.travel;
      continue;
    }
    const reason = advanceTravel(grid, staff, task.id, task.destination, walkCreditPerTick(staff.role));
    if (reason) {
      task.movementWarning = reason;
      delete staff.travel;
      failed.push(task);
    } else if (staff.tile && sameTile(staff.tile, task.destination)) {
      delete task.movementWarning;
      delete staff.travel;
    }
  }
  return failed;
}

function advanceTravel(
  grid: GridState | undefined, staff: StaffMember, taskId: TaskId, destination: Tile, creditPerTick: number,
): MovementWarning | undefined {
  const from = staff.tile;
  if (!grid || !from || !isWalkable(grid, from)) return 'no_path';
  if (sameTile(from, destination)) return;

  if (staff.travel?.taskId !== taskId || !sameTile(staff.travel.destination, destination)) {
    staff.travel = { taskId, destination: { ...destination }, path: [], blockedTicks: 0 };
  }
  const travel = staff.travel;
  const shouldPlan = travel.blockedTicks === 0
    ? travel.path.length === 0
    : travel.blockedTicks % BALANCE.repathEveryTicks === 0;
  if (shouldPlan) {
    const path = findPath(grid, from, destination, { ignoreActorId: staff.id });
    if (path === null && (!isWalkable(grid, destination) || canEnter(grid, destination, staff.id))) return 'no_path';
    travel.path = path ?? [];
  }

  // Still crossing the current tile: not blocked, nothing to try yet.
  const credit = (travel.stepCredit ?? 0) + creditPerTick;
  if (credit < BALANCE.tickHz) {
    travel.stepCredit = credit;
    return;
  }

  const next = travel.path[0];
  if (next && occupyTile(grid, staff, next)) {
    travel.path.shift();
    // Carry the remainder so speeds that do not divide tickHz keep their pace.
    // After a block the stride was held at the edge, so start the next one
    // from zero rather than lurch ahead by the tick spent waiting.
    travel.stepCredit = travel.blockedTicks > 0 ? 0 : credit - BALANCE.tickHz;
    travel.blockedTicks = 0;
    return;
  }
  // Blocked: hold a full stride and retry every tick.
  travel.stepCredit = BALANCE.tickHz;
  travel.blockedTicks += 1;
  if (travel.blockedTicks >= BALANCE.stuckTaskTimeoutTicks) return 'stuck';
}

function heldClaim(sim: AgentHost, taskId: TaskId): HeldClaim | undefined {
  const task = getTask(sim.board, taskId);
  if (!task || !isLive(task.state) || task.claimedBy === null) return undefined;
  return { taskId, staffId: task.claimedBy, leaseKeys: [...task.leaseKeys], state: task.state };
}

function restoreClaim(sim: AgentHost, snap: HeldClaim | undefined): void {
  if (!snap) return;
  if (!tryClaimTask(sim, snap.taskId, snap.staffId, snap.leaseKeys)) return;
  if (snap.state === 'in_progress') startTask(sim, snap.taskId);
}

/**
 * Puts `staffId` on `taskId`. Releases that staff member's current task and,
 * when another staff member holds the target, releases them too. The claim
 * either lands or both previous claims are restored.
 */
export function reassignStaff(sim: AgentHost, staffId: EntityId, taskId: TaskId): CommandResult {
  const staff = hasOwn(sim.staff, staffId) ? sim.staff[staffId] : undefined;
  if (!staff || staff.id !== staffId) return { ok: false, reason: 'unknown staff' };
  if (staff.role === 'cashier') return { ok: false, reason: 'cashier is not assignable' };

  const task = getTask(sim.board, taskId);
  if (!task) return { ok: false, reason: 'unknown task' };
  if (task.role === undefined) return { ok: false, reason: 'task has no role' };
  if (task.role !== staff.role) return { ok: false, reason: 'role mismatch' };
  if (task.claimedBy === staffId && isLive(task.state)) return { ok: true };
  if (task.state === 'done' || task.state === 'cancelled') return { ok: false, reason: `task is ${task.state}` };

  const keys = task.requiredLeaseKeys ?? [];
  for (const key of keys) {
    try {
      parseLeaseKey(key);
    } catch {
      return { ok: false, reason: 'leases unavailable' };
    }
  }

  const priorId = activeTaskOf(sim.board, staffId);
  const allowed = new Set<TaskId>();
  if (priorId !== undefined) allowed.add(priorId);
  if (isLive(task.state)) allowed.add(task.id);
  for (const key of keys) {
    const holder = holderOf(sim.board, key);
    if (holder !== undefined && !allowed.has(holder)) return { ok: false, reason: 'leases unavailable' };
  }

  const resume = task.state === 'in_progress';
  const prior = priorId !== undefined && priorId !== taskId ? heldClaim(sim, priorId) : undefined;
  const displaced =
    isLive(task.state) && task.claimedBy !== null && task.claimedBy !== staffId ? heldClaim(sim, taskId) : undefined;

  if (prior) releaseByTask(sim, prior.taskId);
  if (displaced) releaseByTask(sim, displaced.taskId);

  if (!tryClaimTask(sim, taskId, staffId, keys)) {
    restoreClaim(sim, displaced);
    restoreClaim(sim, prior);
    return { ok: false, reason: 'claim failed' };
  }
  if (resume) startTask(sim, taskId);
  return { ok: true };
}

export function setTaskPriority(sim: TaskBoardHost, taskId: TaskId, priority: number): CommandResult {
  if (typeof priority !== 'number' || !Number.isFinite(priority)) return { ok: false, reason: 'invalid priority' };
  const task = getTask(sim.board, taskId);
  if (!task) return { ok: false, reason: 'unknown task' };
  task.priority = priority;
  return { ok: true };
}
