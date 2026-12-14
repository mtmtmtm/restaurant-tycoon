# Restaurant Tycoon — Feel polish (quick wins)

**Date:** 2026-12-14  
**Basis:** `.superpowers/sdd/2026-12-11-restaurant-tycoon/polish-review-synthesis.md`  
**Branch:** `feat/restaurant-tycoon-mvp`  
**Constraint:** Keep deterministic `GameSim`; polish presentation + small balance/trap fixes. No sim rewrite. No pixel furniture asset pack yet (deeper bet).

## Provider routing

| Pass | Owner | Reviewer | Focus |
|---|---|---|---|
| P1 | Gemini | Claude | Floor state, room shell, character life, guest arrival/exit lerp |
| P2 | Claude | Grok | Seating/chairs/jam alerts, Day-1 balance & traps, light satisfaction→reward |
| P3 | Grok | Gemini | HUD labels, camera fit, hire unlock copy, Inspect/alerts UX |

One implementer at a time on the shared checkout. SDD briefs/reports under `.superpowers/sdd/2026-12-11-restaurant-tycoon/`.

## P1 — Floor readability (Gemini)

**Goal:** Player can follow seat→order→cook→serve→clean→pay by watching the floor.

- Draw from snapshot: plates on pass/tables, dirty marks, station progress rings, worn/broken badges, patience amber→orange→red.
- Selection tile tint + place/move ghost (wire from HUD tool state if already available; minimal bridge OK).
- Floating `+$` / `★` popups on pay and walkout (consume recent events if present; else derive from snapshot deltas in bridge — prefer snapshot fields if cheap).
- Guest arrival/exit lerp (render positions from entrance ↔ seat); sitting pose / chair backs on table seats if mesh allows.
- Room grounding: contact shadows, cutaway back/left walls, entrance doorframe; lower ambient so directional light reads.
- Character life: distinct cleaner outfit; 4–6 guest variants; walk bob + facing flip.

**Out of scope:** Multi-stop kitchen walks; pixel furniture sprites; audio.

## P2 — Mechanism traps (Claude)

**Goal:** Day 1 is fair and seating doesn’t cry wolf.

- Starter uses real chair seating / one guest per seat as needed; stop ordinary seating from emitting “Tile full” fairness alerts.
- Level 1 `maxStaff` → 4 **or** shorten prep/cook so one chef can feed ~12 guests; surface Staff X/Y in hire UI data if needed.
- Disable placeable `chair` until it grants seats (`enabled: false` or drop from `PLACEABLE_KINDS`).
- Prep remove refund (50–100%); Open-day stock/broken warning when below forecast.
- Wire satisfaction into tip and/or rep (small, documented balance change); optional demand/window tweak so 1× isn’t empty then spike.
- Prefer cleaner for `clear_table` if one-line role change is safe; otherwise document defer.

## P3 — HUD clarity (Grok)

**Goal:** HUD helps play instead of covering the game.

- Fit iso camera for desktop side panels (or collapsible Inspect when empty).
- Human labels (staff names, “Table N · party”, seconds not ticks); forecast ≠ Clock slot.
- Hire disabled + unlock copy when at cap; Staff X/Y; urgency styling for low stock.
- Filter jam alerts (coordinate with P2); keep speed dock / Close doors.

## Done when

- Manual look: service day shows plates/dirty/progress/popups; guests move to seats; room feels grounded.
- Day 1 hire or cook pacing isn’t a dead end; chair trap gone; false “tile full” gone for normal seats.
- `npm test` + `npm run build` green.
- Reports committed; push for Vercel.
