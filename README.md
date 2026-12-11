# Sea Glass Canteen — Restaurant Tycoon (MVP)

Browser restaurant tycoon built with Vite, React, TypeScript and Three.js.
A pure-TypeScript fixed-step simulation (`src/sim/`, 20 Hz) owns all rules;
React HUD and an imperative Three.js renderer consume snapshots.

> Stub README — controls, architecture, limitations and the manual E2E
> checklist are filled in by later tasks.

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

## Configuration

All balance numbers live in `src/config/balance.ts`; placeable objects and
the Sea Glass palette in `src/config/catalog.ts`; the dish and staff roles in
`src/config/recipes.ts`.

## Deploy

Static Vite build on Vercel (`vercel.json`): build command `npm run build`,
output directory `dist`.
