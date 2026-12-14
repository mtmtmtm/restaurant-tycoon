# Sea Glass Canteen — Restaurant Tycoon (MVP)

Browser restaurant tycoon built with Vite, React, TypeScript and Three.js.
A pure-TypeScript fixed-step simulation (`src/sim/`, 20 Hz) owns all rules;
React HUD and an imperative Three.js renderer consume snapshots.

## Requirements

- **Node.js `^20.19.0 || >=22.12.0`** (the range Vite 8 in the lockfile requires; current LTS recommended). The locked toolchain uses Vite 8 / Vitest 4 / TypeScript 7.

## Scripts

| Command           | What it does                         |
| ----------------- | ------------------------------------ |
| `npm install`     | Install dependencies                 |
| `npm run dev`     | Start the Vite dev server            |
| `npm run build`   | Type-check and build to `dist/`      |
| `npm run preview` | Serve the production build locally   |
| `npm test`        | Run the headless Vitest suite        |

## How to play

Run `npm run dev` and open the local URL in a WebGL 2 browser.

**Title.** Sea Glass Canteen offers Continue when a save is already on this
browser, and New game either way. Continue loads that save. If the save cannot
be read, the message stays on the title screen and the save is left in place
until you choose New game, which replaces it. New game also starts the autosave.

**Prep (before the doors open).** The Prepare panel edits the active restaurant:

- Inspect, place, move, rotate, or remove furniture. Pick a piece and a
  rotation, then tap a floor tile. Placement, movement, and rotation check
  access before committing. A refused placement leaves your cash intact.
  Each piece refunds on its own: removing a piece you placed this prep
  refunds its full price; removing a starter or earlier-day piece refunds
  half of that piece's price, even if you bought something else this prep.
  Chairs are not placeable yet (tables
  already seat their guests).
- Hire or fire chefs, waiters, and cleaners. Buy ingredient portions. Repair
  worn or broken stations.
- Set the day's hours (seconds after open; 300 seconds is five minutes at 1×)
  and read the guest forecast. Apply hours before Open day.
- Switch the active restaurant, or unlock a second location once the campaign
  gates are met. Open day starts service. If ingredients or clean plates are
  short of the forecast, a station is broken, or a role is missing, the
  warnings show above the button and the first click turns it into
  Open anyway.

**Service.** Pause, or run at 1×, 2×, or 4× (Space, and the 1 / 2 / 3 keys,
when you are not typing in a field). Close doors ends arrivals early; guests
already inside still finish. Tap a tile to inspect what is on it. A seated
party's table shows the party size and status. Guest details — patience,
satisfaction, and orders — are in the Guests list. Tapping the entrance does
not select a queued party. The inspector also lists broken or worn equipment,
tiles where staff have been blocked for 3 seconds or more, and jobs that have
no path or are stuck. A seat tile shared by a guest and the waiter serving
them is ordinary service and is not flagged. Choose a person and a job,
then Reassign. A job names someone only while they are walking to it. Set
priority when you want a job to run ahead of the others (higher first).

Paying parties tip by satisfaction (up to 25% when served within 30 seconds of
arriving). They earn 1 reputation per served guest, plus 1 for the table when
satisfaction is 90% or more. Below 25% satisfaction they pay but earn no
reputation. Cleaners clear tables and wash plates, so the waiter stays on
seating, orders, and delivery.

**Summary.** The day report shows guests, revenue, tips, wages, and any other costs.
A second-location purchase is labeled on its own line. Next day returns to prep.
The game saves after commands, when the phase changes, and on a timer during
service. If you start a new game in another tab, the older game stops
autosaving. Reload and choose Continue to load the latest save.

Your end-of-day reputation sets the current level and the limits at each
location.

| Level | Reputation | Staff limit | Buildable floor |
| --- | --- | --- | --- |
| 1 | 0–59 | 4 | 12 × 11 |
| 2 | 60–79 | 5 | 14 × 12 |
| 3 | 80–100 | 8 | 16 × 13 |

Level-ups add walkable floor at each location. If the level drops, you keep
your floor, furniture, and staff. New hires and the starting tiles for new
placements and moves follow the current level's limits.

**Camera.** Drag with the mouse or one finger to pan. Scroll or pinch to zoom.
Reset view clears pan and returns zoom to the fitted floor. A short press
selects or places; a longer move pans. The camera angle stays fixed.

The floor is the isometric view: cream dining tiles, sea-glass kitchen
tiles, box furniture, and chibi staff in teal vests. Staff walk at their
role's pace (chefs and cleaners 2 tiles per second, waiters 2.5, at 1×).
Guests wear berry sweaters. Queuing and seated guests share the two-person
tile capacity with staff. If the queue runs out of room, extra guests wait
off the floor. An amber bar over a waiting party shrinks until they are
served or they leave.

## Controls at a glance

| Where    | Input                                  | Action                                  |
| -------- | -------------------------------------- | --------------------------------------- |
| Title    | Continue / New game                    | Load the save, or start over            |
| Prep     | Pick a tool, tap a floor tile          | Inspect, place, move, rotate, remove    |
| Prep     | Prepare panel buttons                  | Staff, stock, repairs, hours, locations |
| Prep     | Open day                               | Start service                           |
| Service  | Space                                  | Pause / resume                          |
| Service  | 1 / 2 / 3                              | 1× / 2× / 4×                            |
| Service  | Tap a tile, then Reassign / priority   | Inspect and direct staff                |
| Service  | Close doors                            | Stop arrivals early                     |
| Summary  | Next day                               | Back to prep                            |
| Any      | Drag (mouse or one finger)             | Pan                                     |
| Any      | Wheel or pinch                         | Zoom                                    |
| Any      | Reset view                             | Re-fit the floor                        |

Keyboard shortcuts are ignored while a text field has focus.

## Architecture

```
            commands                       snapshots (detached copies)
  React UI ──────────▶  GameSim (src/sim)  ─────────────────────────────▶ React HUD
 (src/ui)               fixed 20 Hz step                                   Three.js renderer
     ▲                  pure TypeScript                                    (src/render)
     │                       │ serialize / load
     │                       ▼
     └──────────── persistence (src/persistence): IndexedDB → localStorage → memory
```

- **`src/sim/`** — the whole game: day loop, parties, orders, task board with
  leases, staff movement on the grid, economy, wear, invariants. No DOM, React
  or Three imports. Deterministic from a seed plus a command list.
- **`src/editor/`, `src/empire/`** — layout commands and validation; shared
  cash/reputation and the second-location unlock.
- **`src/config/`** — every balance number (`balance.ts`), the catalog and
  palette (`catalog.ts`), the dish and staff roles (`recipes.ts`).
- **`src/ui/`** — React HUD. `useSimBridge` owns the sim, runs the
  fixed-step clock (`simClock.ts`, capped steps per frame), sends commands and
  publishes snapshots.
- **`src/render/`** — imperative Three.js isometric scene. It reads snapshots
  and interpolates between ticks; it never changes sim state.
- **`src/persistence/`** — versioned save envelope, migration, validation
  before replacing a save, autosave. `cloudSyncStub.ts` is the phase-2 seam.

## Art direction

- **Sea Glass Canteen** palette: cream dining floor, sea-glass kitchen tiles,
  coral seats, airy walls (`SEA_GLASS` in `src/config/catalog.ts`).
- **P · Service Uniform** characters: Q-version / chibi people, larger than the
  furniture. Staff wear a teal vest, cream sleeves and a coral bow tie; guests
  wear berry sweaters, so staff and guests read apart at a glance
  (`SERVICE_UNIFORM`).
- Furniture is still box placeholders; the plan is pixel sprites on quads.
  The reference boards are `art-style-samples-codex-chibi.html` (option P) and
  the other `art-style-samples*.html` files in the repo root.

## Assumptions and limitations

- One dish (House Special) and one restaurant type. Cashier is a data hook
  only: it cannot be hired and gets no AI. Sushi belt and the other restaurant
  types are deferred.
- Local saves only, one save slot per browser. Google sign-in and cloud sync
  are deferred (`cloudSyncStub.ts` is a no-op that never touches the network).
- You play one restaurant's day at a time. A second location unlocks at level
  3 and 80 shared reputation, for 500 (paying it may not take cash below the
  debt floor). Cash and reputation are shared between sites.
- Soft debt: wages always get paid and can push cash below the bailout floor
  (−200). Below it, furniture, stock, repairs and the unlock are refused until
  revenue brings cash back. There is no game-over screen.
- Layout edits, stock, repairs, hours and the unlock happen in prep only, not
  during service.
- Staff walk to each job's primary station, where the work takes place.
  Leases reserve paired stations, such as the fridge during prep and the
  serving counter during cooking. Multi-stop kitchen walks are deferred.
  Guests move directly from the queue to their reserved table positions.
- Idle staff stand where they finished and do not step aside; at tile
  capacity 1 they can block a corridor until the stuck watchdog (15 s)
  requeues the job.
- The sim runs on the main thread (no Web Worker). No audio.
- Balance values marked `pin` in `balance.ts` are first guesses. One chef
  serves the day-1 forecast, but slowly: satisfaction (and tips) roughly
  double with a second chef, which level 1's fourth staff slot allows.
- The production bundle splits three.js (~540 kB minified, ~134 kB gzip)
  into its own vendor chunk.

## Manual E2E checklist

Run `npm run build && npm run preview` (or `npm run dev`) and check in a
desktop browser and on a touch device (or device emulation):

1. **New game.** Title shows New game; with no save, no Continue. Start one:
   the starter floor appears with a chef, a waiter and a cleaner.
2. **Prep.** Place a plant, rotate it, move it, remove it (full refund). Remove a starter
   plant: half its price back. Put a piece on a
   wall or on staff: the refusal lists reasons. Buy 10 portions and see cash
   drop. Set hours to 120 seconds and apply; the forecast updates.
3. **Play a day.** Open day. Guests queue, take seats, and order. Check that
   queuing and seated guests count in the tile inspector. Watch the chef walk
   to the prep table and cooker for their jobs, the waiter deliver, and the
   cleaner clear and wash. Parties eat, pay, and leave. Patience bars shrink.
   Try Pause, 1×, 2×, 4× with Space and 1/2/3.
4. **Direct staff.** Tap a station or table with a job, pick a person and a
   job, Reassign; raise a job's priority.
5. **Close and summary.** Close doors early; guests inside finish. The summary
   shows guests, revenue, wages and costs. Next day returns to prep, day + 1.
6. **Save / continue.** Mid-service, wait a few seconds and reload the tab.
   Continue resumes the same day and phase from the last autosave (at most
   10 sim seconds old). Start New game in a second tab, let the first tab
   reach its next autosave, then reload the second tab and check Continue.
   It should resume the replacement game.
7. **Camera.** Drag to pan, wheel/pinch to zoom, Reset view. A short tap still
   selects or places; a drag never places.
8. **Wear.** Over several days stations wear; repair a worn one in prep.
9. **(Optional) Unlock.** Reach level 3 and 80 reputation, pay 500 to unlock
   the second location, switch between sites, and play a day at the new one.

The headless suite (`npm test`) covers the sim rules, including a 30-day soak
(`tests/sim/soak.test.ts`), save migration and the HUD helpers.

## Configuration

All balance numbers live in `src/config/balance.ts`; placeable objects and
the Sea Glass palette in `src/config/catalog.ts`; the dish and staff roles in
`src/config/recipes.ts`.

## Deploy

The game is a static site: `npm run build` type-checks and writes `dist/`.
There is no server, API or environment variable.

**Vercel** (`vercel.json` sets the Vite preset, `npm run build` and `dist`,
and long-lived caching for the hashed files in `/assets`):

1. Push the repo to GitHub and import it in Vercel, or run `vercel` from the
   repo root with the Vercel CLI. Vercel detects the settings from
   `vercel.json`.
2. Use a Node.js version matching `^20.19.0 || >=22.12.0` in the project settings (22.x or newer recommended).
3. Deploy. `vercel --prod` promotes from the CLI.

Any other static host works: upload `dist/` and serve `index.html` at `/`.
Saves live in the player's browser, per origin, so a new domain starts with no
save.
