# Sea Glass Canteen — Restaurant Tycoon (MVP)

Browser restaurant tycoon built with Vite, React, TypeScript and Three.js.
A pure-TypeScript fixed-step simulation (`src/sim/`, 20 Hz) owns all rules;
React HUD and an imperative Three.js renderer consume snapshots.

## Requirements

- **Node.js 20+** (LTS recommended). The locked toolchain uses Vite 8 / Vitest 4 / TypeScript 7.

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
  rotation, then tap a floor tile. A refused edit lists every reason.
- Hire or fire chefs, waiters, and cleaners. Buy ingredient portions. Repair
  worn or broken stations.
- Set the day's hours (seconds after open; 300 seconds is five minutes at 1×)
  and read the guest forecast. Apply hours before Open day.
- Switch the active restaurant, or unlock a second location once the campaign
  gates are met. Open day starts service.

**Service.** Pause, or run at 1×, 2×, or 4× (Space, and the 1 / 2 / 3 keys,
when you are not typing in a field). Close doors ends arrivals early; guests
already inside still finish. Tap a tile to inspect what is on it. A seated
party's table shows the party size and status. Guest details — patience,
satisfaction, and orders — are in the Guests list. Tapping the entrance does
not select a queued party. The inspector also lists broken or worn equipment,
full tiles, and jobs that have no path or are stuck. Choose a person and a job,
then Reassign. A job names someone only while they are walking to it. Set
priority when you want a job to run ahead of the others (higher first).

**Summary.** The day report shows guests, revenue, wages, and any other costs.
A second-location purchase is labeled on its own line. Next day returns to prep.
The game saves after commands, when the phase changes, and on a timer during
service.

**Camera.** Drag with the mouse or one finger to pan. Scroll or pinch to zoom.
Reset view clears pan and returns zoom to the fitted floor. A short press
selects or places; a longer move pans. The camera angle stays fixed.

The floor is still the isometric view: cream dining tiles, sea-glass kitchen
tiles, box furniture, and chibi staff in teal vests. Guests wear berry
sweaters. An amber bar over a waiting party shrinks until they are served or
they leave.

## Configuration

All balance numbers live in `src/config/balance.ts`; placeable objects and
the Sea Glass palette in `src/config/catalog.ts`; the dish and staff roles in
`src/config/recipes.ts`.

## Deploy

Static Vite build on Vercel (`vercel.json`): build command `npm run build`,
output directory `dist`.
