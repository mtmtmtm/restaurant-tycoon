/**
 * Dev / test invariant checks. Each throws with a description of the first
 * violation found. Not called from the hot path in production builds.
 *
 * Pure: no DOM, render, or UI imports.
 */

import { parseLeaseKey, type LeaseKey } from './leases';
import { isLive, type TaskBoardHost } from './tasks';

export class InvariantError extends Error {
  override name = 'InvariantError';
}

/**
 * - every lease points at a task that exists, is live, and lists the key
 * - every key a task lists is held by that task in the lease map
 * - only live tasks hold keys or an owner; live tasks always have an owner
 * - no staff member owns two live tasks; task ids match their map keys
 */
export function assertLeaseInvariants(sim: TaskBoardHost): void {
  const { tasks, leases } = sim.board;
  const fail = (msg: string): never => {
    throw new InvariantError(`lease invariant: ${msg}`);
  };

  for (const [rawKey, taskId] of Object.entries(leases)) {
    const key = rawKey as LeaseKey;
    if (taskId === undefined) continue;
    parseLeaseKey(key);
    const task = tasks[taskId];
    if (!task) fail(`orphan lease ${key} → missing task ${taskId}`);
    else if (!isLive(task.state)) fail(`lease ${key} held by ${task.state} task ${taskId}`);
    else if (!task.leaseKeys.includes(key)) fail(`lease ${key} → ${taskId}, but the task does not list it`);
  }

  const ownerOf = new Map<string, string>();
  for (const [id, task] of Object.entries(tasks)) {
    if (task.id !== id) fail(`task stored under ${id} has id ${task.id}`);
    if (new Set(task.leaseKeys).size !== task.leaseKeys.length) fail(`task ${id} lists a key twice`);

    if (isLive(task.state)) {
      if (task.claimedBy === null) fail(`${task.state} task ${id} has no owner`);
      else {
        const other = ownerOf.get(task.claimedBy);
        if (other) fail(`staff ${task.claimedBy} owns live tasks ${other} and ${id}`);
        ownerOf.set(task.claimedBy, id);
      }
      for (const key of task.leaseKeys) {
        if (leases[key] !== id) fail(`task ${id} lists ${key}, but it is held by ${String(leases[key])}`);
      }
    } else {
      if (task.leaseKeys.length > 0) fail(`${task.state} task ${id} still lists keys`);
      if (task.claimedBy !== null) fail(`${task.state} task ${id} still has owner ${task.claimedBy}`);
    }
  }
}
