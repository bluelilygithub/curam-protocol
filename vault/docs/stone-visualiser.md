# Stone Visualiser: handover
Prototype for Finestone. Brief: `docs/stone-visualiser-brief.md`. Status: **M1 done** (commit 20d335a7, owner approved 2026-12-05). **M2 committed.** The owner has looked at it; their visual notes are still to come. Local only, not deployed.

## What is built
- **Waterfall island**: default 2200 × 1000 × 900 mm, so it fits one 3200 mm slab. Length slider from 1800 to 3600 mm. Past one slab, a dark seam line shows and the net carries on.
- The top and the waterfall are two 20 mm plates mitred at 45°, with hairlines on the joint.
- Bookmatch option.
- **Edge studio**: a 600 × 600 mm benchtop corner on a plain cabinet.
- Every edge profile in the brief. Each runs around every exposed edge, including the vertical edges of the waterfall.
- **Slab map**: drag the cut, rotate it in 90° steps, plus a ±10° fine angle. The outline turns red and a warning shows when the cut runs off the slab.
- Four view presets and Reset.
- From M1: four lighting presets, honed or polished finish, a contact shadow, settle-when-still rendering, and the honesty lines.

## Files (`vault/stone-visualiser/`)
- `src/mapping.ts`: the cut transform (net to slab: rotate about a pivot, then shift), `toUV`, `bookmatch`, `computeUVs` and `overflowMm`. These are pure functions.
- `src/geometry.ts`: edge profiles, `unfold` (net distance along a profile), the sweep, `buildIsland`, `buildStudio` and `templateNet` (outline rectangles, pivot, bookmatch seam). Pure functions, except that it uses three's `ShapeUtils` for end caps.
- `src/scene.ts`: the three.js scene, lights, cameras, and the seam shader.
- `src/App.tsx`: the panel, plus `SlabMap`. Inline styles.
- `src/slabs/slabs.json`, `scripts/prepSlab.mjs`, `public/hdri/`, `CREDITS.md`: unchanged from M1.
- `tests/mapping.test.ts`: 12 tests.

## How the geometry works
- **Edges are sweeps.** An edge is a 2D profile (o = distance outward from the edge, d = depth below the top) swept along a straight line. Every profile starts on the top 25 mm in from the edge (`P`) and ends on the underside 25 mm in. That leaves the faces between edges as plain rectangles.
- **Corners are mitred.** At a 45° corner each profile point is moved along its edge: by o for a corner in plan, by −d for the waterfall fold. Both edges then compute exactly the same vertex, so there are no gaps, no overlaps and no twist. Shading creases at the joint, and a hairline is drawn along it.
- **Texture mapping.** Each vertex stores its net position once (attribute `net`). Moving the cut, rotating it or toggling bookmatch only rewrites the `uv` attribute.
- **The unfold rule.** Faces flatter than 60° add their horizontal travel, which is the straight-down projection. Steeper faces add their vertical travel, which is the fold rule. The total is accumulated along the profile, so the UV never jumps where the rule switches.
- **Seams.** Past the slab edge the texture wraps mirrored (the next slab in the bundle, never tiled). The fragment shader darkens a strip about 0.8 mm wide wherever the UV crosses a slab edge, for any rotation.

## Run
`cd vault/stone-visualiser`, then `npm install` (first time), `npm run prep` and `npm run dev`. Open http://localhost:5179/stone-visualiser/. Tests: `npm test`. Typecheck: `npm run typecheck`.

three.js is pinned at **0.186.1**.

## Lighting (Poly Haven CC0, 1k, in `public/hdri/`)
- Soft daylight: `lebombo_1k.hdr`, plus a sun.
- Warm evening: `hotel_room_1k.hdr`, plus two 2700 K spots.
- Raking spotlight: `studio_small_09_1k.hdr`, plus one low spot.
- Lights low: `hotel_room_1k.hdr` (very dim), plus one warm spot.

The background is flat. Tone mapping: Neutral.

## Decisions not in the brief
- The app lives in `vault/stone-visualiser/`. Port 5179.
- Slab photos and crops are gitignored until Finestone gives permission.
- The chosen edge, including an apron, runs around all exposed edges. The island's front, back and left end, and the waterfall's front and back vertical edges, all get it. One profile per piece is what makes the mitres meet cleanly.
- **Laminated strip.** It is taken from 600 mm *inward* on the slab, so it always stays on the slab.
- **Edge faces at corners.** Where two edges meet at a mitre, the edge faces show mirrored veins across the joint, as a real mitred corner does. The top surface stays continuous.
- **Underside.** The flat underside rectangle doesn't match the underside part of the edge sweep, 25 mm in from the edge. You only see this from below.
- **Default cut.** It is always sized for the widest edge, a 60 mm apron, so it never starts red whichever edge is picked. The island sits 10 mm plus 60 mm in from the slab's left edge, centred across the slab's height. The studio is centred.
- **Centre cut button.** It puts the net's centre on the slab's centre and keeps the rotation (the rotation pivot is the net's centre).
- **Off-slab warning wording.** The warning calls the continuation the "next slab in bundle (assumed)".
- **Bookmatch in the studio.** It has no effect there.
- **Config.** The vitest config sits inside `vite.config.ts`.

## Not built yet
- The second slab and the `SV1.` design code (M3).
- The router and build hook (M3).
- The phone layout and the 2048 px texture on phones (M4).
- Lighting strengths are still first guesses.
