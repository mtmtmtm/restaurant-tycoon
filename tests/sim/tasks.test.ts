import { describe, expect, it } from 'vitest';
import { addStaff, assignAvailableStaff } from '../../src/sim/agents';
import { DAY_TICK_PHASES } from '../../src/sim/dayLoop';
import { GameSim } from '../../src/sim/GameSim';
import { enterUnscheduledService } from './serviceFixture';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { holderOf, leaseKey } from '../../src/sim/leases';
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

describe('staff assignment and reassignment', () => {
  const seat = leaseKey.tableSeat('table_1', 0);

  it('names assign_staff in the day-tick order and runs it from step', () => {
    expect([...DAY_TICK_PHASES]).toEqual(['arrivals', 'task_progress', 'movement', 'assign_staff', 'economy']);
    const sim = enterUnscheduledService(GameSim.newGame({ seed: 1, layout: 'empty' }));
    const waiter = addStaff(sim, 'waiter');
    const taskId = createTask(sim, { kind: 'seat_party', createdTick: 0, role: 'waiter', requiredLeaseKeys: [seat] });
    sim.step();
    expect(activeTaskOf(sim.board, waiter)).toBe(taskId);
    expect(holderOf(sim.board, seat)).toBe(taskId);
    assertLeaseInvariants(sim);
  });

  it('does not let two waiters claim the same seat task', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    const a = addStaff(sim, 'waiter');
    const b = addStaff(sim, 'waiter');
    const taskId = createTask(sim, { kind: 'seat_party', createdTick: 0, role: 'waiter', requiredLeaseKeys: [seat] });
    assignAvailableStaff(sim);
    assignAvailableStaff(sim);
    expect(sim.board.tasks[taskId]).toMatchObject({ state: 'claimed', claimedBy: a, leaseKeys: [seat] });
    expect(activeTaskOf(sim.board, b)).toBeUndefined();
    expect(tryClaimTask(sim, taskId, b, [seat])).toBe(false);
    expect(sim.board.tasks[taskId]?.claimedBy).toBe(a);
    expect(holderOf(sim.board, seat)).toBe(taskId);
    assertLeaseInvariants(sim);
  });

  it('reassign moves a seat lease to the other waiter without two owners', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    const a = addStaff(sim, 'waiter');
    const b = addStaff(sim, 'waiter');
    const taskId = createTask(sim, { kind: 'seat_party', createdTick: 0, role: 'waiter', requiredLeaseKeys: [seat] });
    assignAvailableStaff(sim);
    expect(sim.board.tasks[taskId]?.claimedBy).toBe(a);
    startTask(sim, taskId);

    expect(sim.dispatch({ type: 'reassign_staff', staffId: b, taskId })).toEqual({ ok: true });
    expect(sim.board.tasks[taskId]).toMatchObject({ state: 'in_progress', claimedBy: b, leaseKeys: [seat] });
    expect(activeTaskOf(sim.board, a)).toBeUndefined();
    expect(activeTaskOf(sim.board, b)).toBe(taskId);
    expect(holderOf(sim.board, seat)).toBe(taskId);
    const owners = Object.values(sim.board.tasks)
      .map((task) => task.claimedBy)
      .filter((id) => id !== null);
    expect(owners).toEqual([b]);
    assertLeaseInvariants(sim);
  });

  it('reassigns a busy waiter onto another busy waiter order without double owners', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    const a = addStaff(sim, 'waiter');
    const b = addStaff(sim, 'waiter');
    const orderA = leaseKey.order('order_a');
    const orderB = leaseKey.order('order_b');
    const taskA = createTask(sim, {
      kind: 'deliver',
      createdTick: 0,
      role: 'waiter',
      requiredLeaseKeys: [orderA],
    });
    const taskB = createTask(sim, {
      kind: 'deliver',
      createdTick: 1,
      role: 'waiter',
      requiredLeaseKeys: [orderB],
    });
    assignAvailableStaff(sim);
    expect(activeTaskOf(sim.board, a)).toBe(taskA);
    expect(activeTaskOf(sim.board, b)).toBe(taskB);
    startTask(sim, taskA);
    startTask(sim, taskB);

    expect(sim.dispatch({ type: 'reassign_staff', staffId: b, taskId: taskA })).toEqual({ ok: true });
    expect(sim.board.tasks[taskA]).toMatchObject({ state: 'in_progress', claimedBy: b, leaseKeys: [orderA] });
    expect(sim.board.tasks[taskB]).toMatchObject({ state: 'open', claimedBy: null, leaseKeys: [] });
    expect(holderOf(sim.board, orderA)).toBe(taskA);
    expect(holderOf(sim.board, orderB)).toBeUndefined();
    expect(activeTaskOf(sim.board, a)).toBeUndefined();
    expect(activeTaskOf(sim.board, b)).toBe(taskA);
    const liveOwners = Object.values(sim.board.tasks)
      .filter((task) => task.state === 'claimed' || task.state === 'in_progress')
      .map((task) => task.claimedBy);
    expect(liveOwners).toEqual([b]);
    assertLeaseInvariants(sim);
  });

  it('releases the previous lease, then claims the new task', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    const waiter = addStaff(sim, 'waiter');
    const order = leaseKey.order('order_1');
    const first = createTask(sim, { kind: 'seat_party', createdTick: 0, role: 'waiter', requiredLeaseKeys: [seat] });
    const second = createTask(sim, { kind: 'deliver', createdTick: 1, role: 'waiter', requiredLeaseKeys: [order] });
    assignAvailableStaff(sim);
    expect(activeTaskOf(sim.board, waiter)).toBe(first);

    expect(sim.dispatch({ type: 'reassign_staff', staffId: waiter, taskId: second })).toEqual({ ok: true });
    expect(sim.board.tasks[first]).toMatchObject({ state: 'open', claimedBy: null, leaseKeys: [] });
    expect(holderOf(sim.board, seat)).toBeUndefined();
    expect(sim.board.tasks[second]).toMatchObject({ state: 'claimed', claimedBy: waiter, leaseKeys: [order] });
    expect(holderOf(sim.board, order)).toBe(second);
    expect(activeTaskOf(sim.board, waiter)).toBe(second);
    assertLeaseInvariants(sim);
  });

  it('moves a waiter onto a task that needs the lease they already hold', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    const waiter = addStaff(sim, 'waiter');
    const first = createTask(sim, { kind: 'seat_party', createdTick: 0, role: 'waiter', requiredLeaseKeys: [seat] });
    const second = createTask(sim, { kind: 'clear', createdTick: 4, role: 'waiter', requiredLeaseKeys: [seat] });
    assignAvailableStaff(sim);
    expect(activeTaskOf(sim.board, waiter)).toBe(first);

    expect(sim.dispatch({ type: 'reassign_staff', staffId: waiter, taskId: second })).toEqual({ ok: true });
    expect(sim.board.tasks[first]).toMatchObject({ state: 'open', claimedBy: null, leaseKeys: [] });
    expect(sim.board.tasks[second]).toMatchObject({ state: 'claimed', claimedBy: waiter, leaseKeys: [seat] });
    expect(holderOf(sim.board, seat)).toBe(second);
    expect(activeTaskOf(sim.board, waiter)).toBe(second);
    assertLeaseInvariants(sim);
  });

  it('keeps the current lease when the target is blocked', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    const waiter = addStaff(sim, 'waiter');
    const order = leaseKey.order('order_1');
    const mine = createTask(sim, { kind: 'deliver', createdTick: 0, role: 'waiter', requiredLeaseKeys: [order] });
    const blocked = createTask(sim, {
      kind: 'seat_party',
      createdTick: 1,
      priority: 9,
      role: 'waiter',
      requiredLeaseKeys: [seat],
    });
    const holder = createTask(sim, { kind: 'x', createdTick: 0 });
    expect(tryClaimTask(sim, holder, 'blocker', [seat])).toBe(true);
    assignAvailableStaff(sim);
    expect(activeTaskOf(sim.board, waiter)).toBe(mine);
    expect(sim.board.tasks[blocked]?.state).toBe('open');
    startTask(sim, mine);

    expect(sim.dispatch({ type: 'reassign_staff', staffId: waiter, taskId: blocked })).toEqual({
      ok: false,
      reason: 'leases unavailable',
    });
    expect(sim.board.tasks[mine]).toMatchObject({ state: 'in_progress', claimedBy: waiter, leaseKeys: [order] });
    expect(holderOf(sim.board, seat)).toBe(holder);
    expect(holderOf(sim.board, order)).toBe(mine);
    assertLeaseInvariants(sim);
  });

  it('does not steal across roles', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    const chef = addStaff(sim, 'chef');
    const waiter = addStaff(sim, 'waiter');
    const taskId = createTask(sim, { kind: 'seat_party', createdTick: 0, role: 'waiter', requiredLeaseKeys: [seat] });
    assignAvailableStaff(sim);
    expect(sim.board.tasks[taskId]?.claimedBy).toBe(waiter);
    expect(sim.dispatch({ type: 'reassign_staff', staffId: chef, taskId })).toEqual({ ok: false, reason: 'role mismatch' });
    expect(sim.board.tasks[taskId]).toMatchObject({ state: 'claimed', claimedBy: waiter, leaseKeys: [seat] });
    expect(activeTaskOf(sim.board, chef)).toBeUndefined();
    assertLeaseInvariants(sim);
  });

  it('assigns higher priority first, then the older task', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    const waiter = addStaff(sim, 'waiter');
    const older = createTask(sim, { kind: 'take_order', createdTick: 1, priority: 0, role: 'waiter' });
    const newer = createTask(sim, { kind: 'seat_party', createdTick: 9, priority: 0, role: 'waiter' });
    expect(sim.dispatch({ type: 'set_task_priority', taskId: newer, priority: 2 })).toEqual({ ok: true });
    assignAvailableStaff(sim);
    expect(activeTaskOf(sim.board, waiter)).toBe(newer);

    releaseByTask(sim, newer);
    expect(sim.dispatch({ type: 'set_task_priority', taskId: newer, priority: 0 })).toEqual({ ok: true });
    assignAvailableStaff(sim);
    expect(activeTaskOf(sim.board, waiter)).toBe(older);
  });

  it('breaks equal priority by createdTick, not insertion order', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    const waiter = addStaff(sim, 'waiter');
    const newer = createTask(sim, { kind: 'x', createdTick: 9, priority: 1, role: 'waiter' });
    const older = createTask(sim, { kind: 'x', createdTick: 1, priority: 1, role: 'waiter' });
    assignAvailableStaff(sim);
    expect(activeTaskOf(sim.board, waiter)).toBe(older);
    expect(sim.board.tasks[newer]?.state).toBe('open');
  });

  it('rejects a cashier hire and bad reassign or priority commands', () => {
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    expect(() => addStaff(sim, 'cashier')).toThrow(/cashier is not spawned/);
    expect(sim.staff).toEqual({});
    const waiter = addStaff(sim, 'waiter');
    const taskId = createTask(sim, { kind: 'seat_party', createdTick: 0, role: 'waiter' });
    expect(sim.dispatch({ type: 'reassign_staff', staffId: 'staff_404', taskId })).toEqual({
      ok: false,
      reason: 'unknown staff',
    });
    expect(sim.dispatch({ type: 'reassign_staff', staffId: waiter, taskId: 'task_404' })).toEqual({
      ok: false,
      reason: 'unknown task',
    });
    expect(sim.dispatch({ type: 'set_task_priority', taskId: 'task_404', priority: 1 })).toEqual({
      ok: false,
      reason: 'unknown task',
    });
    expect(sim.dispatch({ type: 'set_task_priority', taskId, priority: Number.NaN })).toEqual({
      ok: false,
      reason: 'invalid priority',
    });
    expect(sim.board.tasks[taskId]?.priority).toBe(0);
    expect(activeTaskOf(sim.board, waiter)).toBeUndefined();

    sim.staff.staff_9 = { id: 'staff_9', role: 'cashier' };
    const ring = createTask(sim, { kind: 'ring_up', createdTick: 0, role: 'cashier' });
    assignAvailableStaff(sim);
    expect(sim.board.tasks[ring]?.state).toBe('open');
    expect(activeTaskOf(sim.board, waiter)).toBe(taskId);
    expect(sim.dispatch({ type: 'reassign_staff', staffId: 'staff_9', taskId: ring })).toEqual({
      ok: false,
      reason: 'cashier is not assignable',
    });
    assertLeaseInvariants(sim);
  });

  it('loads a save with no staff map and rejects an unknown role', () => {
    const saved = GameSim.newGame({ seed: 4, layout: 'empty' }).serialize();
    delete (saved as Partial<typeof saved>).staff;
    const sim = GameSim.newGame({ seed: 1, layout: 'empty' });
    sim.load(saved);
    expect(sim.staff).toEqual({});
    expect(addStaff(sim, 'cleaner')).toBe('staff_1');

    const bad = GameSim.newGame({ seed: 2, layout: 'empty' }).serialize();
    (bad.staff as Record<string, { id: string; role: string }>).staff_9 = { id: 'staff_9', role: 'host' };
    const other = GameSim.newGame({ seed: 3, layout: 'empty' });
    const untouched = other.serialize();
    expect(() => other.load(bad)).toThrow(/staff/);
    expect(other.serialize()).toEqual(untouched);
  });
});
