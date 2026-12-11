/**
 * Dev / test invariant checks. Each throws with a description of the first
 * violation found. Not called from the hot path in production builds.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { ROLES } from '../config/recipes';
import { isTile } from './grid';
import { hasOwn, parseLeaseKey, type LeaseKey } from './leases';
import { getTask, isLive, type TaskBoardHost, type TaskBoardState, type TaskState } from './tasks';

export class InvariantError extends Error {
  override name = 'InvariantError';
}

/**
 * - every lease points at a task that exists, is live, and lists the key
 * - every key a task lists is held by that task in the lease map
 * - only live tasks hold keys or an owner; live tasks always have an owner
 * - no staff member owns two live tasks; task ids match their map keys
 * - every key (in the lease map and in task lists) is canonical, so one
 *   resource can never appear under two spellings
 */
export function assertLeaseInvariants(sim: TaskBoardHost): void {
  const { tasks, leases } = sim.board;
  const fail = (msg: string): never => {
    throw new InvariantError(`lease invariant: ${msg}`);
  };
  const checkKey = (key: LeaseKey, where: string): void => {
    try {
      parseLeaseKey(key);
    } catch {
      fail(`non-canonical key "${String(key)}" in ${where}`);
    }
  };

  for (const [rawKey, taskId] of Object.entries(leases)) {
    const key = rawKey as LeaseKey;
    if (taskId === undefined) continue;
    checkKey(key, `lease map`);
    const task = getTask(sim.board, taskId);
    if (!task) fail(`orphan lease ${key} → missing task ${taskId}`);
    else if (!isLive(task.state)) fail(`lease ${key} held by ${task.state} task ${taskId}`);
    else if (!task.leaseKeys.includes(key)) fail(`lease ${key} → ${taskId}, but the task does not list it`);
  }

  const ownerOf = new Map<string, string>();
  for (const [id, task] of Object.entries(tasks)) {
    if (task.id !== id) fail(`task stored under ${id} has id ${task.id}`);
    if (new Set(task.leaseKeys).size !== task.leaseKeys.length) fail(`task ${id} lists a key twice`);
    for (const key of task.leaseKeys) checkKey(key, `task ${id}`);

    if (isLive(task.state)) {
      if (task.claimedBy === null) fail(`${task.state} task ${id} has no owner`);
      else {
        const other = ownerOf.get(task.claimedBy);
        if (other) fail(`staff ${task.claimedBy} owns live tasks ${other} and ${id}`);
        ownerOf.set(task.claimedBy, id);
      }
      for (const key of task.leaseKeys) {
        if (!Object.prototype.hasOwnProperty.call(leases, key) || leases[key] !== id) fail(`task ${id} lists ${key}, but it is held by ${String(leases[key])}`);
      }
    } else {
      if (task.leaseKeys.length > 0) fail(`${task.state} task ${id} still lists keys`);
      if (task.claimedBy !== null) fail(`${task.state} task ${id} still has owner ${task.claimedBy}`);
    }
  }
}

const TASK_STATES: readonly TaskState[] = ['open', 'claimed', 'in_progress', 'done', 'cancelled'];
const TASK_ID_RE = /^task_([1-9]\d*)$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Load-boundary check for a board read from JSON: shape, field types, task id
 * numbering (never above `nextTaskSeq`, so ids are not reused), then the full
 * `assertLeaseInvariants`, which rejects any non-canonical lease key.
 */
export function assertValidTaskBoard(board: unknown): asserts board is TaskBoardState {
  const fail = (msg: string): never => {
    throw new InvariantError(`task board: ${msg}`);
  };
  if (!isRecord(board)) return fail('not an object');
  const { tasks, leases, nextTaskSeq } = board;
  if (!isRecord(tasks)) fail('tasks is not an object');
  if (!isRecord(leases)) fail('leases is not an object');
  if (typeof nextTaskSeq !== 'number' || !Number.isSafeInteger(nextTaskSeq) || nextTaskSeq < 0) {
    fail(`nextTaskSeq must be a non-negative safe integer, got ${String(nextTaskSeq)}`);
  }
  for (const [key, holder] of Object.entries(leases as Record<string, unknown>)) {
    if (typeof holder !== 'string') fail(`lease ${key} has a non-string holder`);
  }
  for (const [id, t] of Object.entries(tasks as Record<string, unknown>)) {
    const m = TASK_ID_RE.exec(id);
    if (!m) fail(`task id "${id}" is not task_N`);
    else if (Number(m[1]) > (nextTaskSeq as number)) fail(`task ${id} is above nextTaskSeq ${String(nextTaskSeq)}`);
    if (!isRecord(t)) return fail(`task ${id} is not an object`);
    if (typeof t.id !== 'string' || typeof t.kind !== 'string') fail(`task ${id} has a bad id or kind`);
    if (!TASK_STATES.includes(t.state as TaskState)) fail(`task ${id} has unknown state ${String(t.state)}`);
    if (t.claimedBy !== null && typeof t.claimedBy !== 'string') fail(`task ${id} has a bad claimedBy`);
    if (!Array.isArray(t.leaseKeys) || !t.leaseKeys.every((k) => typeof k === 'string')) {
      fail(`task ${id} has bad leaseKeys`);
    }
    if (!Number.isFinite(t.createdTick) || !Number.isFinite(t.priority)) fail(`task ${id} has a bad createdTick or priority`);
    if (hasOwn(t, 'destination') && !isTile(t.destination)) fail(`task ${id} has an invalid destination`);
    if (hasOwn(t, 'movementWarning') && t.movementWarning !== 'no_path' && t.movementWarning !== 'stuck') {
      fail(`task ${id} has an invalid movement warning`);
    }
    if (hasOwn(t, 'role') && (typeof t.role !== 'string' || !hasOwn(ROLES, t.role))) {
      fail(`task ${id} has unknown role ${String(t.role)}`);
    }
    if (hasOwn(t, 'requiredLeaseKeys')) {
      const keys = t.requiredLeaseKeys;
      if (!Array.isArray(keys) || !keys.every((k) => typeof k === 'string')) {
        fail(`task ${id} has bad requiredLeaseKeys`);
      } else {
        for (const key of keys) {
          try {
            parseLeaseKey(key as LeaseKey);
          } catch {
            fail(`task ${id} has non-canonical required lease "${String(key)}"`);
          }
        }
      }
    }
  }
  assertLeaseInvariants({ board: board as unknown as TaskBoardState });
}
