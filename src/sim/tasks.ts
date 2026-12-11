/**
 * Task board: jobs with an explicit state machine and atomic lease claims.
 * No role AI here; staff agents (Task 5) decide what to claim.
 *
 *   open ──tryClaimTask──▶ claimed ──startTask──▶ in_progress ──completeTask──▶ done
 *     ▲                       │                      │
 *     └──────releaseByTask────┴──────────────────────┘
 *   any non-terminal ──cancelTask──▶ cancelled
 *
 * Leases are held only while a task is `claimed` or `in_progress`. Every exit
 * from those states goes through `releaseByTask`, so it is the single place
 * that frees resources.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { acquireAll, areAllFree, hasOwn, parseLeaseKey, releaseAll, type LeaseKey, type LeaseMap, type TaskId } from './leases';
import type { EntityId, EntityMap } from './types';

export type { TaskId } from './leases';

export type TaskState = 'open' | 'claimed' | 'in_progress' | 'done' | 'cancelled';

export interface Task {
  id: TaskId;
  /** Free-form job kind; role AI (Task 5+) narrows this. */
  kind: string;
  state: TaskState;
  /** Staff id while claimed / in progress, otherwise null. */
  claimedBy: EntityId | null;
  /** Keys this task holds right now (empty unless claimed / in progress). */
  leaseKeys: LeaseKey[];
  createdTick: number;
  /** Higher runs first; ties broken by createdTick (oldest first) in Task 5. */
  priority: number;
}

export interface TaskBoardState {
  tasks: EntityMap<Task>;
  leases: LeaseMap;
  /** Last issued task number; task ids are minted only here. */
  nextTaskSeq: number;
}

/** Anything that carries a board: `SimStateJSON`, a `GameSim`, or a bare test host. */
export interface TaskBoardHost {
  readonly board: TaskBoardState;
}

export interface NewTask {
  kind: string;
  createdTick: number;
  priority?: number;
}

export function createTaskBoard(): TaskBoardState {
  return { tasks: {}, leases: {}, nextTaskSeq: 0 };
}

export function isLive(state: TaskState): state is 'claimed' | 'in_progress' {
  return state === 'claimed' || state === 'in_progress';
}

export function createTask(sim: TaskBoardHost, spec: NewTask): TaskId {
  const board = sim.board;
  board.nextTaskSeq += 1;
  const id = `task_${board.nextTaskSeq}`;
  board.tasks[id] = {
    id,
    kind: spec.kind,
    state: 'open',
    claimedBy: null,
    leaseKeys: [],
    createdTick: spec.createdTick,
    priority: spec.priority ?? 0,
  };
  return id;
}

/**
 * The task stored under `taskId`, or undefined. Only own entries count, so ids
 * such as `constructor` or `__proto__` are unknown, never inherited values.
 */
export function getTask(board: TaskBoardState, taskId: TaskId): Task | undefined {
  return hasOwn(board.tasks, taskId) ? board.tasks[taskId] : undefined;
}

/** The live task a staff member holds, if any. */
export function activeTaskOf(board: TaskBoardState, staffId: EntityId): TaskId | undefined {
  for (const t of Object.values(board.tasks)) {
    if (t.claimedBy === staffId && isLive(t.state)) return t.id;
  }
  return undefined;
}

/**
 * Claims an open task for `staffId` and every key in `leaseKeys`, or changes
 * nothing. Fails if the task is missing or not open, the staff member already
 * holds a live task, or any key is held. Throws (before changing anything) if
 * a key is not canonical, i.e. not built by `leaseKey.*`.
 */
export function tryClaimTask(
  sim: TaskBoardHost,
  taskId: TaskId,
  staffId: EntityId,
  leaseKeys: readonly LeaseKey[],
): boolean {
  const board = sim.board;
  for (const k of leaseKeys) parseLeaseKey(k);
  const task = getTask(board, taskId);
  if (!task || task.state !== 'open') return false;
  if (activeTaskOf(board, staffId) !== undefined) return false;

  const keys = [...new Set(leaseKeys)];
  if (!areAllFree(board.leases, keys)) return false;

  acquireAll(board.leases, keys, taskId);
  task.leaseKeys = keys;
  task.claimedBy = staffId;
  task.state = 'claimed';
  return true;
}

/**
 * Frees every lease the task holds and clears its owner. A live task goes back
 * to `open`; open and terminal tasks are left as they are. Unknown ids are a
 * no-op, so this is safe to call more than once.
 */
export function releaseByTask(sim: TaskBoardHost, taskId: TaskId): void {
  const task = getTask(sim.board, taskId);
  if (!task) return;
  releaseAll(sim.board.leases, task.leaseKeys, taskId);
  task.leaseKeys = [];
  task.claimedBy = null;
  if (isLive(task.state)) task.state = 'open';
}

export function startTask(sim: TaskBoardHost, taskId: TaskId): boolean {
  const task = getTask(sim.board, taskId);
  if (!task || task.state !== 'claimed') return false;
  task.state = 'in_progress';
  return true;
}

export function completeTask(sim: TaskBoardHost, taskId: TaskId): boolean {
  const task = getTask(sim.board, taskId);
  if (!task || task.state !== 'in_progress') return false;
  releaseByTask(sim, taskId);
  task.state = 'done';
  return true;
}

export function cancelTask(sim: TaskBoardHost, taskId: TaskId): boolean {
  const task = getTask(sim.board, taskId);
  if (!task || task.state === 'done' || task.state === 'cancelled') return false;
  releaseByTask(sim, taskId);
  task.state = 'cancelled';
  return true;
}
