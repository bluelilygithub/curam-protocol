# Stone Visualiser: handover
Prototype for Finestone. Brief: `docs/stone-visualiser-brief.md`. Status: **M1 done** (commit 20d335a7, owner approved 2026-12-05). Local only, not deployed.

## What M1 built
A 2400 × 1000 × 900 mm waterfall island (top plus waterfall end, 20 mm, 1 mm eased edges), mapped at true scale from the Breccia Savoia photo, with veins continuous over the waterfall fold. Four lighting presets, honed/polished, orbit controls, a soft contact shadow, and settle-when-still rendering (pixel ratio 1 while moving, up to 2 about 300 ms after it stops). Honesty lines on screen.
## Files (`vault/stone-visualiser/`)
- `src/mapping.ts`: pure mm maths: `netPos` (vertex to net position), `toUV`, `waterfallSeamY`, `netOverflow`. All template maths goes here and is unit tested.
- `src/scene.ts`: three.js scene, lighting presets, piece meshes (`RoundedBoxGeometry` with UVs rewritten from `mapping.ts`).
- `src/App.tsx`: the panel and the canvas host. Inline styles, no CSS file.
- `src/slabs/slabs.json`: slab data (Breccia only so far).
- `scripts/prepSlab.mjs`: `npm run prep [id]` crops to `cropPx` and writes `public/slabs/<id>.jpg` (≤4096 px) and `-2048.jpg`. Uses Vault's root `sharp` via `createRequire`; never upscales.
- `tests/mapping.test.ts`: scale, fold continuity, seam position (3 tests).
- `public/hdri/`, `CREDITS.md`, `.gitignore`.
## Run
`cd vault/stone-visualiser`, then `npm install` (first time), `npm run prep` and `npm run dev`. Open http://localhost:5179/stone-visualiser/. Tests: `npm test`. Typecheck: `npm run typecheck`.
three.js is pinned at **0.186.1** (`@types/three` 0.186.0), the same version as Room and Cellar Planner. Add-ons used: OrbitControls, HDRLoader, RoundedBoxGeometry.
## Lighting (Poly Haven CC0, 1k, in `public/hdri/`)
- Soft daylight: `lebombo_1k.hdr` plus a shadowing directional "sun".
- Warm evening: `hotel_room_1k.hdr` (dimmed) plus two 2700 K downlight spots.
- Raking spotlight: `studio_small_09_1k.hdr` (dimmed) plus one low white spot with shadows.
- Lights low: `hotel_room_1k.hdr` (very dim) plus one warm spot.
The background is a flat warm studio colour, not the HDRI. Tone mapping: Neutral.

## Decisions not in the brief
- The app lives in `vault/stone-visualiser/` (next to `cellar-planner/`), not at the repo root. Port 5179.
- Slab photos (`source-slabs/*`) and crops (`public/slabs/`) are gitignored until Finestone gives permission. A fresh clone needs the photos copied in and `npm run prep` run.
- Default cut: x = 0, top centred across the slab's height.
- Past the slab edge, the texture uses `MirroredRepeatWrapping`, so overflow shows a mirrored "next slab" with a dark seam line. The default island overflows by 100 mm (2400 + 900 > 3200), so the seam sits 100 mm above the floor.
- The contact shadow is a blurred canvas plane under the waterfall foot only (no screen-space ambient occlusion).
- The vitest config sits inside `vite.config.ts` (cast `as never`); there is no separate `vitest.config.ts`.

## Unfinished / worth knowing for M2
- The waterfall joint is a plain fold, not a 45° mitre with a hairline. The top's end face takes the slab beyond the edge; the panel starts there.
- Not built yet: slab map, cut drag and rotation, bookmatch, edge profiles, aprons, view presets, reset, the edge studio, second slab, design code.
- The island size is hardcoded twice (`App.tsx` `ISLAND` and `scene.ts`). Make one source before adding controls.
- `netPos` only knows `top` and `waterfall`; cut rotation isn't modelled yet (`Cut` is x/y only).
- Lighting strengths are first guesses. The phone layout and the 2048 px texture haven't been looked at (M4).
