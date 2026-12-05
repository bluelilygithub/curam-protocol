# Stone Visualiser: handover
Prototype for Finestone. Brief: `docs/stone-visualiser-brief.md`. Status: **M1 done** (commit 20d335a7, owner approved 2026-12-05). **M2 committed.** **M3 and M4 pushed.** The owner confirmed Finestone's permission on 2026-12-05; the prepared slab textures are committed and served live.

## What is built
- **Waterfall island**: default 2200 × 1000 × 900 mm, so it fits one 3200 mm slab. Length slider from 1800 to 3600 mm. Past one slab, a dark seam line shows and the net carries on.
- The top and the waterfall are two 20 mm plates mitred at 45°, with hairlines on the joint.
- Bookmatch option.
- **Edge studio**: a 600 × 600 mm benchtop corner on a plain cabinet.
- Every edge profile in the brief. Each runs around every exposed edge, including the vertical edges of the waterfall.
- **Slab map**: drag the cut, rotate it in 90° steps, plus a ±10° fine angle. The outline turns red and a warning shows when the cut runs off the slab.
- Four view presets and Reset.
- **Two slabs** (M3): Breccia Savoia and Emperador Silver Dark (3000 × 1900 mm, placeholder). A slab picker appears when there is more than one. Switching slab resets the cut to that slab's default.
- **Design code** (M3): the address always carries `?d=SV1.…`, so copying it shares the exact view. See below.
- **Embedding** (M3): when framed, the app posts its content height to the embedding site only (`stone-vis:height`), and accepts no messages. Test page: `/stone-visualiser/embed-test.html`.
- **Copy link** (M4): saves the current free camera angle into the code (`SV2.`) and copies the link. If the browser blocks copying (common in frames), a box shows the link to copy by hand. Inside a frame the link is the visualiser's own address, not the host page's; a host frame needs `allow="clipboard-write"` (the embed test page has it).
- **Phone layout** (M4): under 640 px the canvas is full width at 55% of the screen height, the panel sits below and the slab map scales to the panel. Phones and tablets (coarse pointer or screen under 1024 px wide) load the 2048 px photo.
- **Loading state** (M4): "Loading slab…" shows over the canvas while a photo or lighting file loads; the old one stays until the new one is ready.
- **Camera** (M4 screen check): every preset fits the piece to about 80% of the view (on load, template or length change, resize, and the Fit button or a double-click). Resize only refits if nobody has moved the camera since. Zoom limits scale with the piece; zoom is damped and goes towards the cursor. Plain scroll scrolls the page; Ctrl/⌘ + scroll zooms, with a short hint; + / − buttons; touch pinch unchanged. Panning keeps the target inside the piece's box plus 15%; the camera can't go below the floor.
- **Backdrop**: a seamless curved bowl (flat floor 6 m out, then a 4 m curve up), one unlit tone matching the background, plus an invisible shadow-catching floor. No horizon line.
- **Default cut fits** (`fitCut`, `fitLength` in `geometry.ts`): the default tries no rotation, then a quarter turn, sized for a 60 mm apron. The default island length is the longest up to 2200 mm that fits the slab. A length or edge change that pushes the cut off the slab re-places it, if a fitting cut exists; otherwise it stays and the seam shows. Switching slab shortens the island if needed.
- **Raking spotlight**: from beyond the island's left end, 4 cm above the top, aimed along the front edge, with a short reach so the floor stays dark.
- **Profiles as data**: `PROFILES` in `geometry.ts` is the one list (label, shape, kind solid/mitred/laminated, apron depth, permanent `code`). The menu, design code and fabrication rule all read it; a new profile is one entry. Added: shark nose (9 mm front), double pencil round, mitred 20 mm and 100 mm. **Codes are permanent**: never renumber or reuse; a new profile takes the next unused number (13 is the highest today). The menu order can change freely.
- **Corner radius** (square, 50, 300 mm): the island's two left-end corners and the edge studio corner. The profile is swept round the curve; its UV is (radius + unfold) out from the curve's centre, the same rule as straight edges, so the top runs on unbroken. The flat top and underside are triangulated outlines with the arcs in them. The waterfall end always stays square (a note says why).
- **Fabrication rule** (`cornerProfile`): a mitred apron with a radius keeps its mitre on the straight runs; the curves are built as a laminated strip of the same depth, hairlines at the joins, with the message "A seamless mitre can't follow a curve…". Mitred 20 mm falls back to a laminated "strip" of zero height, which is just an eased edge.
- **Panel design** (owner's mockup, 2026-12-05): white page and studio, panel docked right (300 px, full height, scrolls on its own; stacked below on phones and in a frame). Template, edge, corner and finish are picture tiles; edge icons are drawn from the real `PROFILES` shapes (`src/icons.tsx`), so a new profile gets its icon free. The four mitred aprons share one tile with 20/40/60/100 mm chips. Lighting and view are small icon buttons; square slider handles in `src/ui.css`. Text is about 12 px on desktop, 16 px on phones; buttons stay 44 px tall.
- From M1: four lighting presets, honed or polished finish, a contact shadow, settle-when-still rendering, and the honesty lines.

## Files (`vault/stone-visualiser/`)
- `src/mapping.ts`: the cut transform (net to slab: rotate about a pivot, then shift), `toUV`, `bookmatch`, `computeUVs` and `overflowMm`. These are pure functions.
- `src/geometry.ts`: edge profiles, `unfold` (net distance along a profile), the sweep, `buildIsland`, `buildStudio` and `templateNet` (outline rectangles, pivot, bookmatch seam). Pure functions, except that it uses three's `ShapeUtils` for end caps.
- `src/scene.ts`: the three.js scene, lights, cameras, and the seam shader.
- `src/App.tsx`: the panel, plus `SlabMap`. Inline styles.
- `src/designCode.ts`: `encodeDesign` / `decodeDesign` for the `SV1.` code.
- `src/main.tsx`: mounts the app, plus the auto-height message when framed.
- `public/embed-test.html` + `embed-test.js`: a minimal host page; `embed-test.js` is the host-side snippet a real site would copy.
- `src/slabs/slabs.json`, `scripts/prepSlab.mjs`, `public/hdri/`, `CREDITS.md`: unchanged from M1.
- `tests/mapping.test.ts`: 25 tests (incl. the default fits both slabs with no seam, top continuity round 50 and 300 mm corners, the mitre-on-curve fallback). `tests/designCode.test.ts`: 19 tests (incl. unique profile codes and old links opening the same edge). `tests/designCode.test.ts`: 17 tests.

## How the geometry works
- **Edges are sweeps.** An edge is a 2D profile (o = distance outward from the edge, d = depth below the top) swept along a straight line. Every profile starts on the top 25 mm in from the edge (`P`) and ends on the underside 25 mm in. That leaves the faces between edges as plain rectangles.
- **Corners are mitred.** At a 45° corner each profile point is moved along its edge: by o for a corner in plan, by −d for the waterfall fold. Both edges then compute exactly the same vertex, so there are no gaps, no overlaps and no twist. Shading creases at the joint, and a hairline is drawn along it.
- **Texture mapping.** Each vertex stores its net position once (attribute `net`). Moving the cut, rotating it or toggling bookmatch only rewrites the `uv` attribute.
- **The unfold rule.** Faces flatter than 60° add their horizontal travel, which is the straight-down projection. Steeper faces add their vertical travel, which is the fold rule. The total is accumulated along the profile, so the UV never jumps where the rule switches.
- **Seams.** Past the slab edge the texture wraps mirrored (the next slab in the bundle, never tiled). The fragment shader darkens a strip about 0.8 mm wide wherever the UV crosses a slab edge, for any rotation.

## Design code (`SV1.` / `SV2.` / `SV3.`)
Rule: **every control that changes the view is in the code.** Today that is slab, template, edge (apron type and size are part of the edge id), finish, light, bookmatch, cut x, cut y, cut rotation, fine angle, camera preset and island length: `[version, slab, kind, edge, finish, light, bookmatch, x, y, rot, fine, view, L]`, JSON then base64url. Choice lists (except the edge, which uses permanent codes) store indexes, so they are **append-only**, slabs too (order in `slabs.json`).
- Never trusted: a wrong prefix, bad base64, bad JSON, wrong length, another version or over 400 characters gives the defaults. Numbers are clamped (x, y ±10 m; fine ±10° in 0.5° steps; length 1800 to 3600 mm in 100s; rotation mod 4); an unknown choice falls back to its default.
- **SV3**: the edge is stored as its permanent `PROFILES` code, not a menu position, and the corner radius (mm) is added after the length: `[3, slab, kind, edgeCode, finish, light, bookmatch, x, y, rot, fine, view, L, radius, (6 camera values)]`. An unknown code gives the default edge; a radius not in 0/50/300 opens square. SV1/SV2 edge positions map through the frozen `LEGACY_EDGES` list in `designCode.ts` (codes 1-9 equal those positions + 1); they open square. New links are always SV3.
- **SV2** (M4) is SV1 with version 2, optionally followed by six more numbers: the camera position and target in whole centimetres. The address bar only gets the camera when **Copy link** is pressed; any later control change rewrites the address without it (the preset camera). Camera values are clamped to ±9 m, with the camera at least 1 cm above the floor; OrbitControls then enforces its own distance and angle limits. SV1 links still open (preset camera). New links are always SV2.
- Adding a control: add a field to `Design`, to both functions, and a sample to `SAMPLES` in the test. The test fails until the sample exists, then checks that changing that control changes the code and that the code restores it. A new field means a new length: bump to `SV4` and keep decoding the older ones.

## Vault seams (M3)
1. `server/routes/stoneVisRouter.js`: a copy of `cellarLiteRouter.js`, mounted in `server/index.js` right after the Cellar Lite mount, before helmet and `requireAuth`, only if `dist/stone-visualiser/index.html` exists. Static files, GET and HEAD only, no login, its own content security policy (adds `blob:` for connect and workers, which three.js loaders use), `STONE_VIS_FRAME_ANCESTORS` (unset = only Vault may frame it). Logs through pino. One change from Cellar: only `assets/` is cached for a year. Slab photos and HDRIs keep their names when replaced, so they get `no-cache`.
2. **Build hook (TEMPORARY SEAM).** `scripts/buildStoneVisualiser.js` builds into `dist/stone-visualiser/` with `npm ci` from the app's own lockfile (its modules aren't in the base image; the owner accepted the extra install time). Vault's build chain is in the root `package.json`, which mustn't change for this prototype, so the first statement of `scripts/buildCellarPlanner.js` calls it, in its own try/catch, **before any of Cellar's logic**. Cellar's script has no `process.exit()`; its two `throw`s are inside its own try/catch and it always ends with exit 0. The stone script never throws or exits either. **Remove** that call and add `node scripts/buildStoneVisualiser.js` to the root build script when Finestone goes ahead and a slow deploy is acceptable.

## Before the first deploy (after permission)
- Done 2026-12-05: the prepared textures in `public/slabs/` are committed (originals in `source-slabs/` stay local). A new slab's textures must be committed too, or the live page shows "Slab photo not found".
- Link to it as `/stone-visualiser/?v=n` (the stale-cache trap).

## Adding a slab
1. Copy the photo into `source-slabs/` (gitignored).
2. Add an entry to the **end** of `src/slabs/slabs.json` (never reorder: design codes store the index). Measure `cropPx` on the photo with a 4 px inset so no background shows. Keep `sizeConfirmed: false` until the real size is known.
3. Run `npm run prep`. It writes the full texture and a `-2048.jpg` copy into `public/slabs/`.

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
- Original slab photos (source-slabs/) stay gitignored; only the prepared textures are committed.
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
- The feature-wall template (optional in the brief, skipped).
- The camera isn't in the address while orbiting, only after Copy link.
- Not checked on a real phone yet.
- With a rounded corner and a mitred or laminated apron, the inner (hidden) faces of the straight runs and the curve don't line up exactly where they meet; only visible from underneath.
- Lighting strengths are still first guesses.

## Vault page, guide and tooltips (2026-12-05)

The admin menu link opens **/stone** (`client/src/pages/StoneVisualiserPage.jsx`), a Vault page that frames the public `/stone-visualiser/` and adds the guide chat (`server/services/stoneTutor.js`, `/api/stone-tutor`, admin only, AI rate limit; ids in `client/src/pages/stone/stoneTools.mjs`; test `node server/services/stoneTutor.test.js`). The public page stays clean: no guide, no AI.

The guide's Open button posts `{ type: 'sv-guide', id }` to the frame (same origin only); the visualiser scrolls to `[data-guide="<id>"]` and outlines it briefly. Add a `data-guide` mark and a catalogue entry in both files when a control is added.

Inside the visualiser: every control has a tooltip (`src/Tip.tsx`, Vault's Tooltip look, hidden on touch). The view's pointer shows what a drag does (grab, grabbing while rotating, move while panning, zoom-in/out during Ctrl+scroll), and a faint line in the view's corner lists the controls.

## Icons: copy, PDF, email, tour, info (2026-12-05)

A row of icons at the top of the panel (`src/App.tsx`, `data-guide="icons"`): Copy link, Download PDF, Email PDF, a tour and the (i) help.

- **Download PDF** builds a one-page A4 design sheet in the browser (`src/pdf.ts`, pdf-lib) from a snapshot of the view (`scene.ts` `snapshot()`) and the design facts.
- **Email PDF** shows only inside Vault: the frame posts `{ type: 'sv-ready' }`, the page replies `{ type: 'sv-enabled' }`; the envelope posts `{ type: 'sv-email', pdf, title, link }` and the page sends it through `/api/stone/email-pdf` (`server/routes/stoneEmail.js`, admin, 10/hour) to the signed-in person's own address, replying `{ type: 'sv-email-result' }`. Never a typed address.
- **Tour** and **(i)** are native, no dependency (`src/help.tsx`), so they work on the public page too (the Vault page no longer has its own compass or info box).

pdf-lib is a dependency of the visualiser only (`stone-visualiser/package.json`); its lockfile is not in the base-image build, so this does not slow the deploy.

The icon row sits as a glossy toolbar over the 3D view (`src/App.tsx`, `.sv-icbtn` in `src/ui.css`), not in the panel. Its chat icon posts `{ type: 'sv-open-guide' }` to the parent, which opens the guide chat (an optional `openSignal` prop on the shared TutorChat). The guide chat and the email icon stay Vault-only; the public page shows copy, PDF, tour and info.

## Public guide chat (2026-12-05)

The visualiser now has its own chat on the public page (`src/Chat.tsx`), which calls `/api/stone-tutor-public` (`server/routes/stoneTutorPublic.js`, public, IP-limited 15/hour, usage logged under the first admin). The chat icon in the toolbar opens it on the public page, and opens Vault's own guide chat on the Vault page (via `sv-open-guide`).
