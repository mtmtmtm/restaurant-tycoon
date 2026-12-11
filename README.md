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

## Renderer demo checklist

Run `npm run dev` and open the local URL in a WebGL 2 browser. The demo
opens the starter restaurant just after its first party arrives. Reload
the page to see the opening scene again.

- [ ] Check the cream dining tiles, sea-glass kitchen tiles, and low divider
  with a serving counter and an open doorway.
- [ ] Check that wood tables with coral seats, the entrance mat, the potted plant,
  and kitchen appliances read as distinct pieces of box furniture.
- [ ] Look for large-headed chibi staff in teal vests, cream sleeves, and coral
  bows. Guests wear berry sweaters. Watch staff move between work tiles.
- [ ] Watch the amber bar over an unserved party shrink as it waits. The bar
  disappears when the party is served or leaves.
- [ ] Drag with the mouse or one finger to pan. Scroll or use a two-finger pinch
  to zoom. The camera angle stays fixed. Reload the page and check the fitted
  view at different window sizes.
- [ ] Click or tap the entrance mat to see tile `(6, 10)` in the footer. Pan
  and zoom, then pick the same tile again. Click outside the floor to clear
  the readout.

The floor colors are inferred from furniture and the divider. Guests are
drawn at their assigned table or at the entrance based on queue order.

## Configuration

All balance numbers live in `src/config/balance.ts`; placeable objects and
the Sea Glass palette in `src/config/catalog.ts`; the dish and staff roles in
`src/config/recipes.ts`.

## Deploy

Static Vite build on Vercel (`vercel.json`): build command `npm run build`,
output directory `dist`.
