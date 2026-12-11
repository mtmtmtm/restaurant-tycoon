# Restaurant Tycoon MVP — Design Spec

Date: 2026-12-11  
Status: Draft for user review  
Approach: Vertical slice first, empire shell second

## 1. Product summary

Single-player web restaurant tycoon. The player designs and operates restaurants, manages staff and inventory, serves customers, earns money, and grows reputation. First ship focuses on a complete, testable **standard waiter-service** loop, with empire-shaped state so a second location can unlock after a reputation/level gate plus unlock cost.

Deploy as a static Vite app on Vercel. No required accounts for MVP.

## 2. Confirmed decisions

| Topic | Decision |
|---|---|
| Layout editing | Prep / planning phase only |
| Service agency | Active management: reassign / prioritize staff and jobs; auto-assign default |
| Cash failure | Soft debt with limited bailout (not instant hard game over) |
| Furniture art pipeline | Box placeholders → Sea Glass pixel sprites on quads via asset manifest |
| Camera | Fixed isometric; pan + zoom only |
| Parties | Size 1–4 with multi-seat table claiming |
| Input | Mouse/keyboard and touch (tap, drag-pan, pinch-zoom) |
| Difficulty | Fair challenge; floor as busy as possible while still beatable |
| Session goals | Campaign clear (day/reputation target) then continue / sandbox |
| Multi-restaurant | In first ship after vertical slice; one restaurant day at a time; switch in prep; shared cash/reputation |
| Second location unlock | Reputation/level gate **and** unlock cost |
| Restaurant types (MVP) | Standard waiter-service only |
| Cashier role / sushi belt | Data hooks only; playable in phase 2 |
| Cloud sync | Local-first MVP; Google login + cross-device sync as phase 2 (`CloudSyncAdapter` stub) |
| Art direction | **Sea Glass Canteen** palette + **P · Service Uniform** Q版/chibi characters (larger relative to furniture) |
| Delivery strategy | Approach 1: solid one-restaurant loop first; `Empire → Restaurant[]` from day one |

## 3. Architecture & stack

### Stack

- Vite + TypeScript
- React for HUD / menus / panels
- Plain Three.js (orthographic) for the scene — imperative, not per-entity React reconciliation
- Pure TypeScript simulation (no DOM)
- Static deploy to Vercel; no backend required for MVP

### State shape

```
Empire
  cash, debt/bailout, campaign progress
  sharedReputation, restaurantLevel (empire progression)
  restaurants: Restaurant[]
  activeRestaurantId
Restaurant
  layout, inventory, staff, per-site stats (served/lost, wear)
  day phase / in-flight sim when active
```

Cash and reputation are empire-shared. Only one restaurant runs a service day at a time. Location switch is prep-only.

### Module boundaries

| Module | Responsibility |
|---|---|
| `sim/` | Deterministic rules: grid, pathfinding, tasks/leases, agents, economy, wear, clock, parties |
| `editor/` | Prep-only layout commands; sim validates before commit |
| `render/` | Snapshot consumer + interpolation; never mutates sim |
| `ui/` | React HUD, build palette, reassignment, end-of-day, schedule, empire switcher |
| `persistence/` | Versioned JSON; IndexedDB with localStorage fallback; `CloudSyncAdapter` stub |

**Flow:** UI/editor → commands → fixed-step sim (~20 Hz) → throttled snapshots → React + Three.js.  
Sim I/O stays serializable (Worker-ready later; main thread for MVP).

### Data-driven vs hardcoded

**Data-driven:** object catalog (footprint, interaction tiles, cost, wear), recipes, balance constants, arrival curves, schedule defaults, level/area/staff caps, second-location unlock, debt/bailout caps, asset manifest, tile occupancy caps, role definitions (including deferred cashier).

**Hardcoded MVP:** task type set for standard service, day phases, party seating algorithm details, role AI for chef/waiter/cleaner.

## 4. Simulation

### Day phases

1. **Prep** — layout, hire/fire, buy ingredients, repair, set open/close schedule, switch location, open day  
2. **Service** — arrivals while within player-set open window; pause / 1× / 2× / 4×; active reassignment  
3. **Closing** — no new arrivals; finish or abandon in-flight work  
4. **Summary** — accounting report → back to Prep  

### Timestep & movement

- Fixed **20 Hz**, seeded RNG, fixed system order per tick  
- Positions: integer tile + progress along path segment  
- **Tile capacity:** each walkable tile holds up to N actors (staff + guests, config). At capacity the tile is blocked for entry; agents wait and replan. Deadlock watchdog cancels/requeues stuck tasks  
- Furniture blocks pathing; interaction tiles / stations use exclusive leases  

### Parties & customers

- Party size 1–4 claims enough adjacent seats at one table atomically, or keeps queuing  
- Visible patience from arrival until food served; satisfaction from service speed  
- Leave on patience expiry: no payment, reputation down, cancel cascade, release leases, discard prepared food / free pass slots, no stuck tasks  
- Show blocked causes (no table, no path, no stock, no plates, full tiles, broken equipment)

### Job board & roles

- Task states: `Open → Claimed → InProgress → Done | Cancelled`  
- Auto-assign oldest runnable job by role; player may reassign/prioritize during service  
- Atomic multi-lease claim (e.g. stove **and** pass slot before cook); single `releaseByTask`  
- **Chef:** fridge → prep → cook → pass  
- **Waiter:** seat party, take orders, deliver correct dish, clear after leave  
- **Cleaner:** dirty tables → dishwasher → waste bin  
- **Cashier:** typed/deferred — not required for standard MVP workflow  
- Plates: clean stock required to serve; dirty after leave; dishwasher restores; never negative stock  

### Economy & progression (in-sim)

- Ingredients reserved/consumed at prep start; revenue on pay; wages end of day; repairs/purchases in prep  
- Soft debt with bailout cap; block spends when over cap rules say so; allow day to finish; New Game always available  
- Reputation clamped; busy arrival curve scaled with reputation; forecast shown before open  
- Levels unlock buildable area and caps without deleting existing objects  
- Campaign win when configured target met; then continue with expansion path  

### Safety

- Wait timeouts + stuck-task watchdog  
- Cancel → discard/cleanup jobs  
- Reachability validation before Open (entrance, tables, stations)  
- No layout edits during Service  
- Dev invariant: every lease points at a live task  

## 5. Layout, objects & empire

### Editing

Grid floor with dining / kitchen / cleaning areas. Place, move, rotate with preview + cost. Reject OOB, overlap, capacity, blocked access, unreachable interaction tiles — with visible explanation.

### MVP objects (standard type)

Entrance/queue, multi-seat tables + chairs, fridge, prep table, cooker, serving counter, dishwasher, waste bin, simple decor (visual only), floor/wall color.

**Hooks (not playable workflows yet):** cashier station, sushi belt, alternate restaurant type configs.

### Starting defaults (config)

- Cash $1000, reputation 50/100, level 1  
- Prebuilt functional layout; 1 chef, 1 waiter, 1 cleaner  
- ~20 clean plates; ingredients for ~20 portions  
- One dish: buy portion $2, sell $12; wages chef $25 / waiter $20 / cleaner $15  
- Default schedule length ~300 sim seconds at 1× (player-adjustable open/close)  
- ~12 customers/day at rep 50, scaled up for “busy fair” feel; patience ~90s; eat ~10s  
- Rep +1 success / −2 impatience leave; levels 1:0–59, 2:60–79, 3:80–100  

### Empire

Shared cash and reputation. Play one restaurant’s day at a time. Second restaurant: same standard type, new map instance, after level/rep gate **and** unlock cost. Later types (fast food, dessert, buffet, sushi) stay phase 2+.

### Equipment

Condition separate from level. Use wears equipment; low condition slows; broken unusable until paid repair in prep. Decor does not affect service in MVP.

## 6. Rendering, UI & controls

### Visual direction

- Fixed orthographic isometric camera; pan/zoom  
- Sea Glass Canteen palette: cream dining floor, sea-glass kitchen tiles, coral seats, airy walls  
- Furniture: box placeholders first, then pixel sprites on quads  
- Characters: **Q版 / chibi**, larger vs furniture, **P · Service Uniform** (high-contrast vest/bow for staff vs guests)  
- Reference samples: [`art-style-samples-codex-chibi.html`](../../../art-style-samples-codex-chibi.html) (option P)

### Fairness visuals (required)

Patience/satisfaction, party size, staff task + blocked reason, order/pass contents, dirty/broken badges, progress rings, money/rep popups, tile-capacity jam feedback, placement rejection on tiles.

### HUD & controls

Cash (incl. debt), day/phase, schedule clock, time left, reputation/level, inventory warnings, pre-open forecast. Inspectors for customer, staff, equipment. Build / staff / menu / inventory / schedule / open-day / locations. End-of-day report. Pause, speed, click-to-reassign during service.

## 7. Persistence, tests & delivery

### Persistence

Versioned empire snapshot including layouts, inventory, staff, reputation, day/phase, in-flight sim (leases, paths, carried items, RNG). Autosave on meaningful changes and mid-service tick boundaries. Continue / New Game. Migrate or reject invalid saves without duplicating payments/orders.

`CloudSyncAdapter` stub reserved for phase 2 Google auth + cross-device sync. MVP is local-only (IndexedDB, localStorage fallback).

### Automated tests (Vitest, headless sim)

1. Lease exclusivity  
2. Property test: random cancels → zero leaked leases  
3. Determinism (seed + commands → same state hash)  
4. Full party pipeline golden path  
5. Patience cancel cascade  
6. Tile-capacity blockage + replan  
7. Layout reachability rejection  
8. Economy + debt/bailout accounting  
9. Wear / breakdown  
10. Mid-service save ↔ load parity  
11. 30-day soak, no stuck tasks  
12. Save schema migration  

Plus README manual E2E checklist.

### Delivery

- `npm run dev` / `build` / `test`  
- Vercel static (Vite) docs in README  
- Central `config` for all balance numbers  
- README: controls, assumptions, architecture, limitations (cashier/sushi/cloud deferred)

## 8. MVP cut list

### Ship

- One playable standard restaurant with full day loop  
- Empire data model + unlock path for second standard location  
- Parties 1–4, tile capacity, player schedule, active reassignment  
- Soft debt, wear/repair, save/load, touch + desktop  
- Sea Glass + chibi uniform art direction (placeholders acceptable)

### Defer (keep hooks)

- Playable cashier workflow, sushi belt, other restaurant types  
- Google login / cloud sync  
- Live remodel during service  
- Sim in Web Worker  
- Audio, deep staff RPG, decor gameplay effects  

## 9. Open tuning (post-first-playable)

Exact bailout cap, second-location cost/gate numbers, campaign win target, tile capacity N, default open/close times, and arrival intensity for “busy fair” — all config; retune after playtests.

## 10. Acceptance criteria (MVP)

- New game starts with valid layout, cash, staff, ingredients, plates  
- Prep editing rejects invalid/inaccessible placements with explanation  
- Party queues, seats, orders, receives correct meals, eats, pays, leaves; staff walk full kitchen/delivery/clean loop  
- Impatient leave cancels safely; reputation falls; resources released  
- Empty stock, no plates, broken equipment, full tiles, unreachable paths show clear waits/warnings without deadlock or negative stock  
- Equipment wears and repairs; reputation affects demand; levels affect area/caps  
- End-of-day accounting reconciles; restock and run another day; pause/reload without duplicate transactions  
- Second location unlockable when gate + cost met; play one site per day  
- Builds locally, deploys to Vercel per README; automated tests cover core rules above  
