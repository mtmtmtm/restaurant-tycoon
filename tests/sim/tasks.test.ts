import { describe, expect, it } from 'vitest';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { leaseKey } from '../../src/sim/leases';
import {
  activeTaskOf,
  cancelTask,
  completeTask,
  createTask,
  createTaskBoard,
  releaseByTask,
  startTask,
  tryClaimTask,
  type TaskBoardHost,
} from '../../src/sim/tasks';

function host(): TaskBoardHost {
  return { board: createTaskBoard() };
}

const seat = leaseKey.tableSeat('table_1', 0);

describe('task board lifecycle', () => {
  it('creates open tasks with sequential ids and default priority', () => {
    const sim = host();
    const a = createTask(sim, { kind: 'seat_party', createdTick: 3 });
    const b = createTask(sim, { kind: 'take_order', createdTick: 4, priority: 2 });
    expect(a).toBe('task_1');
    expect(b).toBe('task_2');
    expect(sim.board.tasks[a]).toEqual({
      id: a,
      kind: 'seat_party',
      state: 'open',
      claimedBy: null,
      leaseKeys: [],
      createdTick: 3,
      priority: 0,
    });
    expect(sim.board.tasks[b]?.priority).toBe(2);
  });

  it('walks open → claimed → in_progress → done and frees leases on done', () => {
    const sim = host();
    const t = createTask(sim, { kind: 'seat_party', createdTick: 0 });
    expect(startTask(sim, t)).toBe(false); // must be claimed first
    expect(tryClaimTask(sim, t, 'staff_1', [seat])).toBe(true);
    expect(sim.board.tasks[t]).toMatchObject({ state: 'claimed', claimedBy: 'staff_1', leaseKeys: [seat] });
    expect(startTask(sim, t)).toBe(true);
    expect(sim.board.tasks[t]?.state).toBe('in_progress');
    expect(completeTask(sim, t)).toBe(true);
    expect(sim.board.tasks[t]).toMatchObject({ state: 'done', claimedBy: null, leaseKeys: [] });
    expect(sim.board.leases).toEqual({});
    assertLeaseInvariants(sim);
  });

  it('only completes in_progress tasks', () => {
    const sim = host();
    const t = createTask(sim, { kind: 'x', createdTick: 0 });
    expect(completeTask(sim, t)).toBe(false);
    tryClaimTask(sim, t, 'staff_1', []);
    expect(completeTask(sim, t)).toBe(false);
    expect(sim.board.tasks[t]?.state).toBe('claimed');
  });

  it('cancels from any live state and releases leases; terminal states stick', () => {
    const sim = host();
    const open = createTask(sim, { kind: 'x', createdTick: 0 });
    const claimed = createTask(sim, { kind: 'x', createdTick: 0 });
    const running = createTask(sim, { kind: 'x', createdTick: 0 });
    tryClaimTask(sim, claimed, 'staff_1', [seat]);
    tryClaimTask(sim, running, 'staff_2', [leaseKey.order('order_1')]);
    startTask(sim, running);

    for (const id of [open, claimed, running]) expect(cancelTask(sim, id)).toBe(true);
    expect(sim.board.leases).toEqual({});
    for (const id of [open, claimed, running]) {
      expect(sim.board.tasks[id]).toMatchObject({ state: 'cancelled', claimedBy: null, leaseKeys: [] });
    }
    expect(cancelTask(sim, open)).toBe(false);
    expect(tryClaimTask(sim, open, 'staff_3', [])).toBe(false);
    expect(startTask(sim, open)).toBe(false);
    assertLeaseInvariants(sim);
  });

  it('releaseByTask returns a live task to open so it can be reclaimed', () => {
    const sim = host();
    const t = createTask(sim, { kind: 'x', createdTick: 0 });
    tryClaimTask(sim, t, 'staff_1', [seat]);
    startTask(sim, t);
    releaseByTask(sim, t);
    expect(sim.board.tasks[t]).toMatchObject({ state: 'open', claimedBy: null, leaseKeys: [] });
    expect(tryClaimTask(sim, t, 'staff_2', [seat])).toBe(true);
    assertLeaseInvariants(sim);
  });

  it('rejects claims on unknown or non-open tasks', () => {
    const sim = host();
    const t = createTask(sim, { kind: 'x', createdTick: 0 });
    expect(tryClaimTask(sim, 'task_404', 'staff_1', [])).toBe(false);
    expect(tryClaimTask(sim, t, 'staff_1', [])).toBe(true);
    expect(tryClaimTask(sim, t, 'staff_2', [])).toBe(false);
    expect(sim.board.tasks[t]?.claimedBy).toBe('staff_1');
  });

  it('lets one staff member hold at most one live task', () => {
    const sim = host();
    const a = createTask(sim, { kind: 'x', createdTick: 0 });
    const b = createTask(sim, { kind: 'x', createdTick: 0 });
    expect(tryClaimTask(sim, a, 'staff_1', [])).toBe(true);
    expect(activeTaskOf(sim.board, 'staff_1')).toBe(a);
    expect(tryClaimTask(sim, b, 'staff_1', [seat])).toBe(false);
    expect(sim.board.leases).toEqual({});
    releaseByTask(sim, a);
    expect(activeTaskOf(sim.board, 'staff_1')).toBeUndefined();
    expect(tryClaimTask(sim, b, 'staff_1', [seat])).toBe(true);
    assertLeaseInvariants(sim);
  });

  it('treats duplicate keys in one claim as a single lease', () => {
    const sim = host();
    const t = createTask(sim, { kind: 'x', createdTick: 0 });
    expect(tryClaimTask(sim, t, 'staff_1', [seat, seat])).toBe(true);
    expect(sim.board.tasks[t]?.leaseKeys).toEqual([seat]);
    assertLeaseInvariants(sim);
  });
});
