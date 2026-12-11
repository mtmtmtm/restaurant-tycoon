# Restaurant Tycoon MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a playable browser restaurant tycoon MVP: prep layout, busy service day with pathfinding staff and parties 1–4, economy/reputation, empire unlock for a second location, local save/load, Vite+Vercel deploy.

**Architecture:** Pure TypeScript fixed-step simulation (`sim/`) owns all rules; React HUD and imperative Three.js renderer consume snapshots and dispatch commands. Empire state holds shared cash/reputation and `Restaurant[]`; only one site runs service per day.

**Tech Stack:** Vite, TypeScript, React 18+, Three.js, Vitest, IndexedDB (idb or raw), deployed as static Vercel build.

**Spec:** [docs/superpowers/specs/2026-12-11-restaurant-tycoon-design.md](../specs/2026-12-11-restaurant-tycoon-design.md)

## Global Constraints

- Simulation must never import `render/`, `ui/`, or DOM APIs; tests run headless under Vitest.
- Fixed sim rate: **20 Hz** (`TICK_HZ = 20`); speeds 1×/2×/4× mean more ticks per frame, capped.
- Starting defaults from spec: cash **1000**, reputation **50**, level **1**, plate stock **20**, ingredient portions **20**, dish buy **$2** / sell **$12**, wages chef **$25** / waiter **$20** / cleaner **$15**, patience **90s**, eat **10s**, rep **+1 / −2**, levels **0–59 / 60–79 / 80–100**.
- Config pins not fixed in spec (use these until playtest): `TILE_CAPACITY = 2`, `DEBT_BAILOUT_FLOOR = -200`, second location requires `restaurantLevel >= 3` and `sharedReputation >= 80` and cost **$500**, campaign win at level 3, default open window **300** sim seconds, forecast **12** guests at rep 50.
- Layout edits allowed only when `phase === 'prep'`.
- Art: Sea Glass palette + P Service Uniform chibi; box placeholders OK for furniture until sprites exist.
- No Google auth / cloud sync UI in MVP — only `CloudSyncAdapter` stub.
- Cashier / sushi belt appear in catalog as `enabled: false` hooks only.
- Desktop + touch both required; modern browsers; no paid external services for MVP.

## Review Focus

- Mid-service reload must not double-charge wages, sales, or ingredient consumption — covered in Task 11 save/load parity test.
- Patience leave while chef holds stove+pass leases must release both and discard pass food — covered in Task 6 cancel-cascade test.
- Opening with a disconnected kitchen must be rejected with a reason string — covered in Task 8 reachability test.
- Spending at `cash === DEBT_BAILOUT_FLOOR` must fail closed without silent clamp — covered in Task 9 economy test.
- Player reassignment of a busy waiter must not leave two staff leased to the same order — covered in Task 5 reassignment test.

---

## File structure

```
package.json
vite.config.ts
tsconfig.json
index.html
README.md
vercel.json
src/
  main.tsx
  App.tsx
  config/balance.ts
  config/catalog.ts
  config/recipes.ts
  sim/
    types.ts
    rng.ts
    ids.ts
    grid.ts
    pathfinding.ts
    leases.ts
    tasks.ts
    agents.ts
    parties.ts
    orders.ts
    economy.ts
    wear.ts
    schedule.ts
    dayLoop.ts
    commands.ts
    snapshot.ts
    invariants.ts
    GameSim.ts
    starters.ts
  empire/
    types.ts
    empire.ts
    unlock.ts
  editor/
    layoutCommands.ts
    validation.ts
  persistence/
    schema.ts
    migrate.ts
    localStore.ts
    cloudSyncStub.ts
  render/
    GameRenderer.ts
    isoCamera.ts
    sceneObjects.ts
    billboards.ts
    palette.ts
  ui/
    Hud.tsx
    PrepPanel.tsx
    ServiceControls.tsx
    Inspectors.tsx
    DaySummary.tsx
    TitleScreen.tsx
    hooks/useSimBridge.ts
  styles/app.css
tests/
  sim/
    pathfinding.test.ts
    leases.test.ts
    tasks.test.ts
    parties.test.ts
    pipeline.test.ts
    cancel.test.ts
    capacity.test.ts
    layout.test.ts
    economy.test.ts
    wear.test.ts
    determinism.test.ts
    soak.test.ts
  persistence/
    saveLoad.test.ts
    migrate.test.ts
```

---

### Task 1: Project scaffold, config, and balance modules

**Files:**
- Create: `package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/main.tsx`, `src/App.tsx`, `src/config/balance.ts`, `src/config/catalog.ts`, `src/config/recipes.ts`, `README.md` (stub), `vercel.json`
- Test: `tests/sim/determinism.test.ts` (config import smoke only in this task; full determinism later)

**Interfaces:**
- Consumes: nothing
- Produces: `BALANCE` const object with every Global Constraints numeric default; `ObjectDef` / `RecipeDef` / `RoleDef` types and catalogs; `DishId = 'house_special'`; scripts `dev`, `build`, `test`, `preview`

- [ ] **Step 1: Scaffold Vite React-TS app with Vitest + three dependency**

Run: `npm create vite@latest . -- --template react-ts` (or equivalent in empty repo), add `three`, `vitest`, `@types/three`. Ensure `npm test` runs Vitest.

- [ ] **Step 2: Write failing test that `BALANCE.startingCash === 1000` and `BALANCE.tickHz === 20`**

```ts
import { describe, it, expect } from 'vitest';
import { BALANCE } from '../../src/config/balance';

describe('BALANCE', () => {
  it('pins starting cash and tick rate from spec', () => {
    expect(BALANCE.startingCash).toBe(1000);
    expect(BALANCE.tickHz).toBe(20);
    expect(BALANCE.dishSellPrice).toBe(12);
    expect(BALANCE.tileCapacity).toBe(2);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/sim/determinism.test.ts`
Expected: FAIL (module missing)

- [ ] **Step 4: Implement `src/config/balance.ts`, `catalog.ts`, `recipes.ts` with spec defaults and Sea Glass hex palette constants**

Include catalog entries for entrance, table (seats 1–4 variants or seatCount property), chair, fridge, prep, cooker, pass, dishwasher, bin, decor; stub `cashier_counter` and `sushi_belt` with `enabled: false`.

- [ ] **Step 5: Run test to verify it passes; commit**

```bash
git add -A && git commit -m "chore: scaffold vite app and balance config"
```

---

### Task 2: Core sim types, RNG, IDs, and GameSim shell

**Files:**
- Create: `src/sim/types.ts`, `src/sim/rng.ts`, `src/sim/ids.ts`, `src/sim/GameSim.ts`, `src/sim/snapshot.ts`, `src/sim/commands.ts`, `src/empire/types.ts`
- Test: `tests/sim/determinism.test.ts` (extend)

**Interfaces:**
- Consumes: `BALANCE`
- Produces:
  - `createRng(seed: number): Rng` with `next(): number`, `int(min,max): number`, `fork(): Rng`, `getState(): number`, `setState(s: number): void`
  - `GameSim` with `step(nTicks?: number): void`, `dispatch(cmd: SimCommand): CommandResult`, `getSnapshot(): SimSnapshot`, `serialize(): SimStateJSON`, `load(state: SimStateJSON): void`
  - `SimPhase = 'prep' | 'service' | 'closing' | 'summary'`
  - `SimCommand` union starting with `{ type: 'noop' }` (expanded in later tasks)
  - Entity maps as plain records keyed by string ids

- [ ] **Step 1: Write failing test — same seed + N steps of noop yields identical `serialize()` hash twice**

```ts
it('is deterministic for identical seeds', () => {
  const a = GameSim.newGame({ seed: 42 });
  const b = GameSim.newGame({ seed: 42 });
  a.step(100); b.step(100);
  expect(stableHash(a.serialize())).toBe(stableHash(b.serialize()));
});
```

- [ ] **Step 2: Run test — expect FAIL**

- [ ] **Step 3: Implement types, mulberry32 (or equivalent) RNG, id allocator, empty `GameSim.newGame` that sets empire cash/rep from `BALANCE`, phase `'prep'`, and `step` that advances tick counter only**

- [ ] **Step 4: Tests pass; commit `feat: add GameSim shell and deterministic rng`**

---

### Task 3: Grid, occupancy, and pathfinding

**Files:**
- Create: `src/sim/grid.ts`, `src/sim/pathfinding.ts`
- Test: `tests/sim/pathfinding.test.ts`, `tests/sim/capacity.test.ts`

**Interfaces:**
- Consumes: catalog footprints, `BALANCE.tileCapacity`
- Produces:
  - `GridState` — walkability, furniture occupancy, actor occupancy counts
  - `findPath(grid, from: Tile, to: Tile, opts?: { ignoreActorId?: string }): Tile[] | null` — 4-connected A*
  - `canEnter(grid, tile, actorId): boolean` — false if occupancy >= capacity (excluding self)
  - `reserveActorTile` / `releaseActorTile`

- [ ] **Step 1: Write failing tests**

  - Path around a blocking fridge footprint finds corridor route  
  - `canEnter` false when two actors already on tile and capacity is 2  
  - No path returns `null` (not throw)

- [ ] **Step 2: Run — FAIL**

- [ ] **Step 3: Implement grid + A* treating furniture solid; actor capacity blocks entry; paths may plan through tiles that will free (replan on blocked move is Task 7)**

- [ ] **Step 4: Pass; commit `feat: grid occupancy and A* pathfinding`**

---

### Task 4: Leases and task board core

**Files:**
- Create: `src/sim/leases.ts`, `src/sim/tasks.ts`, `src/sim/invariants.ts`
- Test: `tests/sim/leases.test.ts`, `tests/sim/tasks.test.ts`

**Interfaces:**
- Consumes: entity ids
- Produces:
  - `TaskState = 'open' | 'claimed' | 'in_progress' | 'done' | 'cancelled'`
  - `tryClaimTask(sim, taskId, staffId, leaseKeys: LeaseKey[]): boolean` — all-or-nothing
  - `releaseByTask(sim, taskId): void`
  - `LeaseKey` covers station slots, table seats, pass slots, order ids, plate reservations
  - `assertLeaseInvariants(sim): void` (throws in tests / dev)

- [ ] **Step 1: Write failing tests — exclusive lease; second claim fails; `releaseByTask` frees all keys; property-style loop of random cancel never leaves orphan leases**

- [ ] **Step 2: FAIL**

- [ ] **Step 3: Implement lease map + task board without role AI yet**

- [ ] **Step 4: Pass; commit `feat: atomic task leases`**

---

### Task 5: Staff agents, auto-assign, and player reassignment

**Files:**
- Create: `src/sim/agents.ts`
- Modify: `src/sim/commands.ts`, `src/sim/GameSim.ts`, `src/sim/dayLoop.ts` (stub tick order)
- Test: `tests/sim/tasks.test.ts` (extend)

**Interfaces:**
- Consumes: tasks, pathfinding, leases
- Produces:
  - Roles: `'chef' | 'waiter' | 'cleaner'` (cashier in types but not spawned)
  - `assignAvailableStaff(sim): void` — oldest open runnable task per role
  - Commands: `{ type: 'reassign_staff'; staffId; taskId }`, `{ type: 'set_task_priority'; taskId; priority: number }`
  - Reassign releases prior leases via `releaseByTask` then claims new task atomically or fails with reason

- [ ] **Step 1: Write failing test — two waiters cannot claim same seat task; reassign moves lease without double owners**

- [ ] **Step 2: FAIL → implement → PASS**

- [ ] **Step 3: Commit `feat: staff assignment and reassignment commands`**

---

### Task 6: Parties, orders, kitchen pipeline, cancel cascade

**Files:**
- Create: `src/sim/parties.ts`, `src/sim/orders.ts`
- Modify: `src/sim/dayLoop.ts`, `src/sim/agents.ts`, `src/sim/economy.ts` (stub cash on pay)
- Test: `tests/sim/parties.test.ts`, `tests/sim/pipeline.test.ts`, `tests/sim/cancel.test.ts`

**Interfaces:**
- Consumes: grid seats, leases, recipes, plates/ingredients inventory on restaurant
- Produces:
  - Party spawn with size 1–4; atomic multi-seat claim or stay in queue
  - Order lifecycle: `ordered → preparing → ready → served | cancelled`
  - Chef steps: reserve ingredients + clean plate at prep start; cook; place on pass
  - Waiter: seat, take order, deliver matching `orderId`, clear table after leave
  - Cleaner: dirty table → dishwasher → bin; restore clean plate
  - `cancelForPartyLeave(sim, partyId): void` — reputation −2, release leases, discard pass food, spawn cleanup if needed
  - Satisfaction from service duration vs config curve; success: +1 rep, +$12

- [ ] **Step 1: Write failing golden-path test — party of 2 completes seat→order→cook→serve→eat→pay→clean with cash += 24 and rep +2**

- [ ] **Step 2: Write failing cancel test — leave during `preparing` releases stove+pass and never negative ingredients reserved**

- [ ] **Step 3: Implement pipeline + cancel; PASS both**

- [ ] **Step 4: Commit `feat: party service pipeline and cancel cascade`**

---

### Task 7: Movement execution, tile jams, watchdog

**Files:**
- Modify: `src/sim/agents.ts`, `src/sim/pathfinding.ts`, `src/sim/dayLoop.ts`
- Test: `tests/sim/capacity.test.ts` (extend)

**Interfaces:**
- Consumes: paths, capacity
- Produces: per-tick move along path; if next tile `!canEnter`, wait and repath every N ticks; `BALANCE.stuckTaskTimeoutTicks` cancels/requeues with warning flag on snapshot

- [ ] **Step 1: Failing test — corridor of capacity 1 with two staff eventually both reach goals without permanent deadlock (or watchdog cancels with warning within timeout)**

- [ ] **Step 2: Implement move/repath/watchdog → PASS → commit `feat: movement with capacity blocking and watchdog`**

---

### Task 8: Starter layout, editor commands, reachability

**Files:**
- Create: `src/sim/starters.ts`, `src/editor/layoutCommands.ts`, `src/editor/validation.ts`
- Test: `tests/sim/layout.test.ts`

**Interfaces:**
- Consumes: catalog, grid, phase
- Produces:
  - `buildStarterRestaurant(): RestaurantState` — prebuilt functional layout + trio staff + stocks from `BALANCE`
  - Commands: place/move/rotate/remove object; hire/fire; only when `phase === 'prep'`
  - `validateLayout(sim): { ok: true } | { ok: false; reasons: string[] }` — entrance, each table interaction tile, fridge/prep/cooker/pass/dishwasher/bin reachable
  - `openDay` command rejected if validation fails

- [ ] **Step 1: Failing tests — starter validates ok; blocking cooker from pass fails open with reason; place during service rejected**

- [ ] **Step 2: Implement → PASS → commit `feat: starter layout and prep editor validation`**

---

### Task 9: Economy, debt, wear, schedule, day phases

**Files:**
- Create: `src/sim/economy.ts`, `src/sim/wear.ts`, `src/sim/schedule.ts`
- Modify: `src/sim/dayLoop.ts`, `src/sim/commands.ts`
- Test: `tests/sim/economy.test.ts`, `tests/sim/wear.test.ts`

**Interfaces:**
- Consumes: `BALANCE`
- Produces:
  - `trySpend(empire, amount): boolean` — fails if `cash - amount < DEBT_BAILOUT_FLOOR`
  - End-of-day wage payout; daily summary struct (arrived/served/lost, revenue, costs, profit, avg satisfaction, rep delta)
  - Player schedule: `openTick` / `closeTick`; arrivals only in window; closing drains
  - Equipment condition; use wears; broken blocks lease claim; repair command in prep
  - Reputation clamp 0–100; level from thresholds; forecast guests from rep curve

- [ ] **Step 1: Failing tests — spend blocked at bailout floor; wear to broken prevents cook claim; wages applied once in summary; schedule stops arrivals after close**

- [ ] **Step 2: Implement → PASS → commit `feat: economy debt wear and day schedule`**

---

### Task 10: Empire unlock and second location

**Files:**
- Create: `src/empire/empire.ts`, `src/empire/unlock.ts`
- Modify: `src/sim/GameSim.ts`, `src/sim/commands.ts`
- Test: `tests/sim/economy.test.ts` or `tests/sim/layout.test.ts` (extend)

**Interfaces:**
- Consumes: shared rep/level/cash
- Produces:
  - `canUnlockSecondLocation(empire): { ok: boolean; reasons: string[] }`
  - Command `unlock_restaurant` — pays $500, appends new starter map, does not delete first
  - Command `set_active_restaurant` — prep only; switches active site for next day

- [ ] **Step 1: Failing tests — unlock fails under gate; succeeds at level 3 + rep 80 + cash; switch blocked in service**

- [ ] **Step 2: Implement → PASS → commit `feat: empire second location unlock`**

---

### Task 11: Persistence (local) + CloudSync stub

**Files:**
- Create: `src/persistence/schema.ts`, `migrate.ts`, `localStore.ts`, `cloudSyncStub.ts`
- Test: `tests/persistence/saveLoad.test.ts`, `tests/persistence/migrate.test.ts`

**Interfaces:**
- Consumes: `GameSim.serialize/load`
- Produces:
  - `SAVE_VERSION` number; `saveGame` / `loadGame` / `clearSave`
  - Autosave hooks on phase change and every `BALANCE.autosaveEveryTicks` during service
  - Mid-service save/load parity: continue N ticks after load matches uninterrupted hash for cash/rep/orders
  - `CloudSyncAdapter` interface with no-op implementation

- [ ] **Step 1: Failing parity + migration tests**

- [ ] **Step 2: Implement IndexedDB with localStorage fallback → PASS → commit `feat: versioned local save load`**

---

### Task 12: Three.js renderer (Sea Glass + chibi placeholders)

**Files:**
- Create: `src/render/GameRenderer.ts`, `isoCamera.ts`, `sceneObjects.ts`, `billboards.ts`, `palette.ts`
- Modify: `src/App.tsx`

**Interfaces:**
- Consumes: `SimSnapshot` only
- Produces: `GameRenderer.mount(el)`, `render(snapshot, alpha)`, `dispose()`, `setView({ pan, zoom })`, picking against floor plane for tile coords; Sea Glass colors from `palette.ts`; staff billboards use P uniform colors (dark vest, coral bow)

- [ ] **Step 1: Manual check checklist in README — scene shows floor zones, furniture boxes, larger chibi-colored billboards, patience bar**

- [ ] **Step 2: Implement orthographic iso camera, box furniture, billboard quads, pan/zoom (mouse + touch)

- [ ] **Step 3: Commit `feat: isometric three.js renderer`**

---

### Task 13: React UI bridge and full HUD

**Files:**
- Create: `src/ui/hooks/useSimBridge.ts`, `Hud.tsx`, `PrepPanel.tsx`, `ServiceControls.tsx`, `Inspectors.tsx`, `DaySummary.tsx`, `TitleScreen.tsx`, `src/styles/app.css`
- Modify: `src/App.tsx`, `src/main.tsx`

**Interfaces:**
- Consumes: `GameSim`, renderer, persistence
- Produces: Title Continue/New Game; prep tools; open day; pause/speed; click reassign; schedule editor; location switcher; summary modal; fairness warnings from snapshot

- [ ] **Step 1: Wire `useSimBridge` — rAF loop steps sim by speed, passes interpolation alpha to renderer, throttles React state**

- [ ] **Step 2: Implement HUD panels binding to commands; reject reasons shown in UI**

- [ ] **Step 3: Touch handlers for tap select/place, drag pan, pinch zoom**

- [ ] **Step 4: Commit `feat: react hud and sim bridge`**

---

### Task 14: Soak test, README, Vercel polish

**Files:**
- Create/modify: `tests/sim/soak.test.ts`, `README.md`, `vercel.json`
- Modify: any bugfixes discovered

**Interfaces:**
- Consumes: full sim
- Produces: documented controls, architecture, assumptions, limitations, manual E2E checklist, deploy steps

- [ ] **Step 1: Write soak test — 30 summary days at max speed, `assertLeaseInvariants`, no throw, cash finite**

- [ ] **Step 2: Run full suite `npm test` and `npm run build` — both green**

- [ ] **Step 3: Finish README (controls, Sea Glass/P art notes, deferred cashier/sushi/cloud, Vercel)**

- [ ] **Step 4: Commit `docs: readme and soak test; chore: release mvp build`**

---

## Self-review notes (author)

- Spec coverage: sim loop, parties, leases, capacity, editor, economy/debt, wear, empire unlock, save/load, renderer, HUD, touch, tests, Vercel — each mapped to a task. Deferred cashier/sushi/cloud only as stubs (Tasks 1, 11).
- Review Focus items each have an owning automated test.
- Exact unlock/debt/capacity numbers pinned in Global Constraints for implementers.
