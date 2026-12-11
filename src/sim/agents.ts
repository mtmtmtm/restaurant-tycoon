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

import type { RoleId } from '../config/recipes';
import type { CommandResult } from './commands';
import { nextId, type IdState } from './ids';
import { areAllFree, hasOwn, holderOf, parseLeaseKey, type LeaseKey, type TaskId } from './leases';
import {
  activeTaskOf,
  getTask,
  isLive,
  releaseByTask,
  startTask,
  tryClaimTask,
  type Task,
  type TaskBoardHost,
} from './tasks';
import type { EntityId, EntityMap, StaffMember } from './types';

/** Same set as `RoleId` in recipes. Cashier is typed and not spawned. */
export type StaffRole = RoleId;

const ASSIGNABLE: readonly StaffRole[] = ['chef', 'waiter', 'cleaner'];

export interface AgentHost extends TaskBoardHost {
  readonly staff: EntityMap<StaffMember>;
  readonly ids: IdState;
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
 * a present map that is not `{ id, role }` records with a known role.
 */
export function assertValidStaff(staff: unknown): asserts staff is EntityMap<StaffMember> {
  if (typeof staff !== 'object' || staff === null || Array.isArray(staff)) {
    throw new Error('GameSim.load: staff is not an object');
  }
  const roles: readonly string[] = ['chef', 'waiter', 'cleaner', 'cashier'];
  for (const [id, member] of Object.entries(staff)) {
    if (typeof member !== 'object' || member === null || Array.isArray(member)) {
      throw new Error(`GameSim.load: staff ${id} is not an object`);
    }
    const rec = member as Record<string, unknown>;
    if (rec.id !== id || typeof rec.role !== 'string' || !roles.includes(rec.role)) {
      throw new Error(`GameSim.load: staff ${id} is invalid`);
    }
  }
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
  for (const role of ASSIGNABLE) {
    const idle = idleStaff(sim, role);
    if (idle.length === 0) continue;
    const tasks = openRunnable(sim, role);
    let index = 0;
    for (const member of idle) {
      while (index < tasks.length) {
        const task = tasks[index];
        index += 1;
        if (task === undefined || task.state !== 'open') continue;
        const keys = task.requiredLeaseKeys ?? [];
        if (!leasesFree(sim, keys)) continue;
        if (tryClaimTask(sim, task.id, member.id, keys)) break;
      }
    }
  }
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
