import { describe, expect, it } from 'vitest';
import { GameSim } from '../../src/sim/GameSim';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { holderOf, leaseKey, parseLeaseKey, type LeaseKey } from '../../src/sim/leases';
import {
  cancelTask,
  completeTask,
  createTask,
  createTaskBoard,
  releaseByTask,
  startTask,
  tryClaimTask,
  type TaskBoardHost,
  type TaskState,
} from '../../src/sim/tasks';
import { createRng } from '../../src/sim/rng';

function host(): TaskBoardHost {
  return { board: createTaskBoard() };
}

const stove = leaseKey.stationSlot('cooker_1', 0);
const pass0 = leaseKey.passSlot('pass_1', 0);

describe('leaseKey', () => {
  it('builds distinct, parseable keys for every resource kind', () => {
    const keys = [
      leaseKey.stationSlot('cooker_1', 0),
      leaseKey.tableSeat('table_1', 2),
      leaseKey.passSlot('pass_1', 1),
      leaseKey.order('order_7'),
      leaseKey.plate('restaurant_1', 3),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.map(parseLeaseKey)).toEqual([
      { kind: 'station', ownerId: 'cooker_1', slot: 0 },
      { kind: 'seat', ownerId: 'table_1', slot: 2 },
      { kind: 'pass', ownerId: 'pass_1', slot: 1 },
      { kind: 'order', ownerId: 'order_7' },
      { kind: 'plate', ownerId: 'restaurant_1', slot: 3 },
    ]);
  });

  it('rejects ids and slots that would make keys ambiguous', () => {
    expect(() => leaseKey.order('a:b')).toThrow();
    expect(() => leaseKey.order('a#b')).toThrow();
    expect(() => leaseKey.order('')).toThrow();
    expect(() => leaseKey.stationSlot('cooker_1', -1)).toThrow();
    expect(() => leaseKey.stationSlot('cooker_1', 1.5)).toThrow();
    expect(() => parseLeaseKey('nope' as LeaseKey)).toThrow();
  });
});

describe('lease exclusivity', () => {
  it('gives a key to exactly one task', () => {
    const sim = host();
    const a = createTask(sim, { kind: 'cook', createdTick: 0 });
    const b = createTask(sim, { kind: 'cook', createdTick: 0 });

    expect(tryClaimTask(sim, a, 'staff_1', [stove])).toBe(true);
    expect(holderOf(sim.board, stove)).toBe(a);
    expect(tryClaimTask(sim, b, 'staff_2', [stove])).toBe(false);
    expect(holderOf(sim.board, stove)).toBe(a);
    expect(sim.board.tasks[b]?.state).toBe('open');
    assertLeaseInvariants(sim);
  });

  it('is all-or-nothing: a partial conflict takes no keys', () => {
    const sim = host();
    const a = createTask(sim, { kind: 'serve', createdTick: 0 });
    const b = createTask(sim, { kind: 'cook', createdTick: 0 });

    expect(tryClaimTask(sim, a, 'staff_1', [pass0])).toBe(true);
    expect(tryClaimTask(sim, b, 'staff_2', [stove, pass0])).toBe(false);
    expect(holderOf(sim.board, stove)).toBeUndefined();
    expect(sim.board.tasks[b]).toMatchObject({ state: 'open', claimedBy: null, leaseKeys: [] });
    assertLeaseInvariants(sim);
  });

  it('releaseByTask frees every key so another task can take them', () => {
    const sim = host();
    const a = createTask(sim, { kind: 'cook', createdTick: 0 });
    const b = createTask(sim, { kind: 'cook', createdTick: 1 });
    const keys = [stove, pass0, leaseKey.order('order_1'), leaseKey.plate('restaurant_1', 0)];

    expect(tryClaimTask(sim, a, 'staff_1', keys)).toBe(true);
    releaseByTask(sim, a);
    for (const k of keys) expect(holderOf(sim.board, k)).toBeUndefined();
    expect(Object.keys(sim.board.leases)).toEqual([]);
    assertLeaseInvariants(sim);

    expect(tryClaimTask(sim, b, 'staff_2', keys)).toBe(true);
    assertLeaseInvariants(sim);
  });

  it('releaseByTask is idempotent and ignores unknown tasks', () => {
    const sim = host();
    const a = createTask(sim, { kind: 'cook', createdTick: 0 });
    tryClaimTask(sim, a, 'staff_1', [stove]);
    releaseByTask(sim, a);
    releaseByTask(sim, a);
    releaseByTask(sim, 'task_999');
    expect(sim.board.leases).toEqual({});
    assertLeaseInvariants(sim);
  });
});

describe('assertLeaseInvariants', () => {
  it('throws on an orphan lease that points at no task', () => {
    const sim = host();
    sim.board.leases[stove] = 'task_404';
    expect(() => assertLeaseInvariants(sim)).toThrow(/orphan|task_404/);
  });

  it('throws when a lease points at a finished task', () => {
    const sim = host();
    const a = createTask(sim, { kind: 'cook', createdTick: 0 });
    tryClaimTask(sim, a, 'staff_1', [stove]);
    sim.board.tasks[a]!.state = 'done';
    expect(() => assertLeaseInvariants(sim)).toThrow();
  });

  it('throws when a task lists a key the lease map does not give it', () => {
    const sim = host();
    const a = createTask(sim, { kind: 'cook', createdTick: 0 });
    tryClaimTask(sim, a, 'staff_1', [stove]);
    delete sim.board.leases[stove];
    expect(() => assertLeaseInvariants(sim)).toThrow();
  });
});

describe('random cancel property', () => {
  const pool: LeaseKey[] = [
    leaseKey.stationSlot('cooker_1', 0),
    leaseKey.stationSlot('prep_1', 0),
    leaseKey.tableSeat('table_1', 0),
    leaseKey.tableSeat('table_1', 1),
    leaseKey.passSlot('pass_1', 0),
    leaseKey.passSlot('pass_1', 1),
    leaseKey.order('order_1'),
    leaseKey.order('order_2'),
    leaseKey.plate('restaurant_1', 0),
    leaseKey.plate('restaurant_1', 1),
  ];

  for (const seed of [1, 2, 3, 42, 1337]) {
    it(`never leaks a lease (seed ${seed})`, () => {
      const rng = createRng(seed);
      const sim = host();
      const staff = Array.from({ length: 8 }, (_, i) => `staff_${i + 1}`);
      let claimed = 0;
      let refused = 0;

      for (let step = 0; step < 2000; step++) {
        const ids = Object.keys(sim.board.tasks);
        // Bias each op toward tasks where it can act, but keep some fully random
        // picks so invalid transitions are exercised too.
        const pickWhere = (ok: (s: TaskState) => boolean) => {
          const fit = ids.filter((id) => ok(sim.board.tasks[id]!.state));
          const from = fit.length > 0 && rng.next() < 0.8 ? fit : ids;
          return from[rng.int(0, from.length - 1)]!;
        };
        const live = (s: TaskState) => s === 'claimed' || s === 'in_progress';
        const roll = rng.int(0, 9);
        if (roll <= 1 || ids.length === 0) {
          createTask(sim, { kind: 'job', createdTick: step });
        } else if (roll <= 4) {
          const keys = pool.filter(() => rng.next() < 0.25);
          const target = pickWhere((s) => s === 'open');
          if (tryClaimTask(sim, target, staff[rng.int(0, staff.length - 1)]!, keys)) claimed++;
          else refused++;
        } else if (roll === 5) {
          startTask(sim, pickWhere((s) => s === 'claimed'));
        } else if (roll === 6) {
          completeTask(sim, pickWhere((s) => s === 'in_progress'));
        } else if (roll <= 8) {
          cancelTask(sim, pickWhere(live));
        } else {
          releaseByTask(sim, pickWhere(live));
        }
        assertLeaseInvariants(sim);
      }

      expect(claimed).toBeGreaterThan(50); // the loop must really exercise claims
      expect(refused).toBeGreaterThan(50); // ...and contention

      for (const id of Object.keys(sim.board.tasks)) cancelTask(sim, id);
      assertLeaseInvariants(sim);
      expect(sim.board.leases).toEqual({});
      for (const t of Object.values(sim.board.tasks)) {
        expect(t.leaseKeys).toEqual([]);
        expect(t.claimedBy).toBeNull();
      }
    });
  }
});

describe('GameSim integration', () => {
  it('keeps the board on sim state and round-trips it through serialize/load', () => {
    const sim = GameSim.newGame({ seed: 5, layout: 'empty' });
    const id = createTask(sim, { kind: 'cook', createdTick: 0 });
    expect(tryClaimTask(sim, id, 'staff_1', [stove])).toBe(true);
    assertLeaseInvariants(sim);

    const saved = sim.serialize();
    expect(saved.board.leases[stove]).toBe(id);

    const other = GameSim.newGame({ seed: 9, layout: 'empty' });
    other.load(saved);
    assertLeaseInvariants(other);
    expect(holderOf(other.board, stove)).toBe(id);
    const next = createTask(other, { kind: 'cook', createdTick: 0 });
    expect(next).not.toBe(id);
    expect(tryClaimTask(other, next, 'staff_2', [stove])).toBe(false);
  });
});
