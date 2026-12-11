import { describe, expect, it } from 'vitest';
import { assertLeaseInvariants } from '../../src/sim/invariants';
import { holderOf, leaseKey } from '../../src/sim/leases';
import { spawnParty } from '../../src/sim/parties';
import { createRng } from '../../src/sim/rng';
import { activeRestaurant, registerTable } from '../../src/sim/service';
import { serviceSim, stepUntil } from './serviceFixture';

describe('party spawn', () => {
  it('draws sizes 1–4 from the seeded rng, identically for the same seed', () => {
    const sizes = (seed: number) => {
      const { sim } = serviceSim({ seed, tables: [] });
      return Array.from({ length: 200 }, () => sim.service.parties[spawnParty(sim)]!.size);
    };
    const a = sizes(11);
    expect(sizes(11)).toEqual(a);
    expect(new Set(a)).toEqual(new Set([1, 2, 3, 4]));
    expect(sizes(12)).not.toEqual(a);
  });

  it('rejects sizes outside 1–4', () => {
    const { sim } = serviceSim();
    for (const size of [0, 5, 1.5, Number.NaN]) expect(() => spawnParty(sim, { size })).toThrow(RangeError);
    expect(sim.service.queue).toEqual([]);
  });

  it('queues a new party with arrival tick and full patience', () => {
    const { sim } = serviceSim();
    sim.step(3);
    const id = spawnParty(sim, { size: 3 });
    expect(sim.service.parties[id]).toMatchObject({ id, size: 3, status: 'queued', arrivedTick: 3, tableId: null });
    expect(sim.service.queue).toEqual([id]);
  });
});

describe('seating', () => {
  it('a party of 4 with only 2-seat tables stays queued and takes no seat', () => {
    const { sim } = serviceSim({ tables: [2, 2] });
    const id = spawnParty(sim, { size: 4 });
    sim.step(20);
    expect(sim.service.parties[id]!.status).toBe('queued');
    expect(Object.keys(sim.board.leases)).toEqual([]);
  });

  it('claims every needed seat at one table atomically, held by the party', () => {
    const { sim } = serviceSim({ tables: [2] });
    const id = spawnParty(sim, { size: 4 });
    sim.step(1);
    expect(sim.service.parties[id]!.status).toBe('queued');
    const big = registerTable(sim, 4);
    sim.step(1);
    const party = sim.service.parties[id]!;
    expect(party.status).toBe('seating');
    expect(party.tableId).toBe(big);
    const holders = [0, 1, 2, 3].map((s) => holderOf(sim.board, leaseKey.tableSeat(big, s)));
    expect(new Set(holders).size).toBe(1);
    const occupy = sim.board.tasks[holders[0]!]!;
    expect(occupy).toMatchObject({ kind: 'occupy_table', claimedBy: id });
    expect(activeRestaurant(sim).tables[big]!.partyId).toBe(id);
    assertLeaseInvariants(sim);
  });

  it('picks the smallest table that fits', () => {
    const { sim, tables } = serviceSim({ tables: [4, 2] });
    const id = spawnParty(sim, { size: 2 });
    sim.step(1);
    expect(sim.service.parties[id]!.tableId).toBe(tables[1]);
  });

  it('lets a smaller party past a big one that cannot fit', () => {
    const { sim, tables } = serviceSim({ tables: [2] });
    const big = spawnParty(sim, { size: 4 });
    const small = spawnParty(sim, { size: 1 });
    sim.step(1);
    expect(sim.service.parties[big]!.status).toBe('queued');
    expect(sim.service.parties[small]!.tableId).toBe(tables[0]);
    expect(sim.service.queue).toEqual([big]);
  });

  it('does not seat anyone at a dirty table until it is cleared', () => {
    const { sim, tables } = serviceSim({ tables: [2], waiters: 1 });
    const first = spawnParty(sim, { size: 1 });
    stepUntil(sim, () => sim.service.parties[first]!.status === 'paid');
    const table = activeRestaurant(sim).tables[tables[0]!]!;
    expect(table.dirty).toBe(true);
    const second = spawnParty(sim, { size: 1 });
    sim.step(1);
    expect(sim.service.parties[second]!.status).toBe('queued');
    stepUntil(sim, () => sim.service.parties[second]!.status !== 'queued');
    expect(table.dirty).toBe(false);
    expect(sim.service.parties[second]!.tableId).toBe(tables[0]);
  });
});

describe('rng.int', () => {
  it('handles the full uint32 span and rejects spans above it', () => {
    const r = createRng(3);
    for (let i = 0; i < 50; i++) {
      const v = r.int(0, 2 ** 32 - 1);
      expect(Number.isInteger(v) && v >= 0 && v < 2 ** 32).toBe(true);
    }
    expect(() => r.int(0, 2 ** 32)).toThrow(RangeError);
  });
});
