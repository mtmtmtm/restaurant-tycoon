import { describe, expect, it } from 'vitest';
import { GameSim } from '../../src/sim/GameSim';
import { assertLeaseInvariants, assertValidTaskBoard } from '../../src/sim/invariants';
import { holderOf, isCanonicalLeaseKey, leaseKey, parseLeaseKey, type LeaseKey } from '../../src/sim/leases';
import {
  cancelTask,
  completeTask,
  createTask,
  createTaskBoard,
  getTask,
  releaseByTask,
  startTask,
  tryClaimTask,
  type TaskBoardHost,
} from '../../src/sim/tasks';
import type { LoadableSimState, SimStateJSON } from '../../src/sim/types';

const stove1 = leaseKey.stationSlot('cooker_1', 1);
const alias = 'station:cooker_1#01' as LeaseKey;

function host(): TaskBoardHost {
  return { board: createTaskBoard() };
}

/** A saved state whose board holds `stove1` under its alias spelling. */
function savedWithAliasedLease(): SimStateJSON {
  const sim = GameSim.newGame({ seed: 3, layout: 'empty' });
  const id = createTask(sim, { kind: 'cook', createdTick: 0 });
  expect(tryClaimTask(sim, id, 'staff_1', [stove1])).toBe(true);
  const saved = sim.serialize();
  delete saved.board.leases[stove1];
  saved.board.leases[alias] = id;
  saved.board.tasks[id]!.leaseKeys = [alias];
  return saved;
}

describe('canonical lease keys', () => {
  it('rejects aliases, wrong slot arity and unsafe slots', () => {
    for (const bad of [
      'station:cooker_1#01', // leading zero aliases #1
      'station:cooker_1#00',
      'station:cooker_1', // station needs a slot
      'seat:table_1',
      'pass:pass_1',
      'plate:restaurant_1',
      'order:order_7#0', // order never has a slot
      'station:cooker_1#9007199254740993', // beyond Number.MAX_SAFE_INTEGER
      'station:cooker_1#',
      'station:cooker_1#-1',
      'station:cooker_1#1.0',
    ]) {
      expect(() => parseLeaseKey(bad as LeaseKey), bad).toThrow(/malformed/);
      expect(isCanonicalLeaseKey(bad), bad).toBe(false);
    }
  });

  it('accepts exactly what the builders emit, including large safe slots', () => {
    const big = leaseKey.plate('restaurant_1', Number.MAX_SAFE_INTEGER);
    for (const k of [stove1, leaseKey.stationSlot('c', 0), leaseKey.order('order_7'), big]) {
      expect(isCanonicalLeaseKey(k)).toBe(true);
    }
    expect(parseLeaseKey(big).slot).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('assertLeaseInvariants rejects an aliased lease held consistently by its task', () => {
    const sim = host();
    const id = createTask(sim, { kind: 'cook', createdTick: 0 });
    // Hand-built "consistent" board: lease map and task agree on the alias.
    sim.board.tasks[id]!.state = 'claimed';
    sim.board.tasks[id]!.claimedBy = 'staff_1';
    sim.board.tasks[id]!.leaseKeys = [alias];
    sim.board.leases[alias] = id;
    expect(() => assertLeaseInvariants(sim)).toThrow(/non-canonical/);
  });

  it('tryClaimTask throws on a non-canonical key and changes nothing', () => {
    const sim = host();
    const id = createTask(sim, { kind: 'cook', createdTick: 0 });
    expect(() => tryClaimTask(sim, id, 'staff_1', [stove1, alias])).toThrow(/malformed/);
    expect(sim.board.leases).toEqual({});
    expect(getTask(sim.board, id)).toMatchObject({ state: 'open', claimedBy: null, leaseKeys: [] });
  });
});

describe('GameSim.load board validation', () => {
  it('refuses a board with an aliased lease, so the slot cannot be double-claimed', () => {
    const saved = savedWithAliasedLease();
    const other = GameSim.newGame({ seed: 9, layout: 'empty' });
    const before = other.serialize();
    expect(() => other.load(saved)).toThrow(/non-canonical/);
    expect(other.serialize()).toEqual(before); // failed load leaves state alone
  });

  it('refuses malformed boards', () => {
    const base = GameSim.newGame({ seed: 1, layout: 'empty' });
    createTask(base, { kind: 'cook', createdTick: 0 });
    const good = base.serialize();
    const cases: Array<(s: SimStateJSON) => void> = [
      (s) => (s.board.nextTaskSeq = 0), // task_1 above the counter → id reuse
      (s) => (s.board.nextTaskSeq = -1),
      (s) => ((s.board as unknown as Record<string, unknown>).tasks = null),
      (s) => ((s.board.tasks.task_1 as unknown as Record<string, unknown>).state = 'zombie'),
      (s) => ((s.board.tasks.task_1 as unknown as Record<string, unknown>).leaseKeys = 'x'),
      (s) => {
        (s.board.tasks as Record<string, unknown>)['constructor'] = { ...s.board.tasks.task_1!, id: 'constructor' };
      },
    ];
    for (const mutate of cases) {
      const s = structuredClone(good);
      mutate(s);
      expect(() => GameSim.newGame({ seed: 2, layout: 'empty' }).load(s)).toThrow();
    }
    expect(() => assertValidTaskBoard(good.board)).not.toThrow();
  });

  it('loads the earlier version-1 shape (no board) with an empty, usable board', () => {
    const prior: LoadableSimState = GameSim.newGame({ seed: 4, layout: 'empty' }).serialize();
    delete prior.board;
    expect(prior.version).toBe(1);

    const sim = GameSim.newGame({ seed: 8, layout: 'empty' });
    sim.load(prior);
    expect(sim.board).toEqual(createTaskBoard());
    const id = createTask(sim, { kind: 'cook', createdTick: 0 });
    expect(id).toBe('task_1');
    expect(tryClaimTask(sim, id, 'staff_1', [stove1])).toBe(true);
    assertLeaseInvariants(sim);
    expect(sim.serialize().board.leases[stove1]).toBe(id);
  });
});

describe('unknown task ids that collide with Object.prototype', () => {
  it('are treated as unknown by every board operation', () => {
    const sim = host();
    const real = createTask(sim, { kind: 'cook', createdTick: 0 });
    expect(tryClaimTask(sim, real, 'staff_1', [stove1])).toBe(true);

    for (const id of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(getTask(sim.board, id)).toBeUndefined();
      expect(() => releaseByTask(sim, id)).not.toThrow();
      expect(cancelTask(sim, id)).toBe(false);
      expect(startTask(sim, id)).toBe(false);
      expect(completeTask(sim, id)).toBe(false);
      expect(tryClaimTask(sim, id, 'staff_2', [])).toBe(false);
    }
    expect(holderOf(sim.board, stove1)).toBe(real);
    assertLeaseInvariants(sim);
  });
});
