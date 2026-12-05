# Stone Visualiser: prototype brief

For Claude Code, working in Vault (`version-7`). Save this file as `docs/stone-visualiser-brief.md`. Each milestone has a short prompt at the end.

## 0. How to work (token budget matters)

- **One milestone per session.** Start in plan mode, then `/clear` when the milestone is done. Use Sonnet unless the owner says otherwise.
- **Read only the files named here.** Don't read `docs/cellar-planner.md`: the lessons from it are in section 7.
- **Don't take screenshots or run browser loops to judge how it looks.** Build it, tell the owner how to open it, and let them report back. They judge the visuals.
- **Run only this app's tests**, never Vault's full suite.
- **At the start of each milestone, give a short reuse report** (≤10 lines: files you'll copy and why) and wait for the owner's go-ahead.

## 1. What we're building

A browser-based 3D visualiser for Finestone Granite & Marble (Brisbane and Gold Coast), a supplier of premium natural stone slabs. It shows a **specific real slab** made into finished pieces, faithfully: the veins at true scale, carried over mitred edges and down a waterfall, and shown under different lighting. Customers are architects, designers, stonemasons, and homeowners who buy a slab for their mason. This is an **unpaid prototype to pitch to the owner**. The owner's main concern is **faithfulness on edges and shaped pieces**, and the rendering has to beat Cellar Planner's, which was switched off for poor quality.

## 2. Decisions already made

| Topic | Decision |
|---|---|
| Location | `stone-visualiser/` at the repo root: its own Vite + React + TypeScript app with its own `package.json`, modelled on `cellar-planner/`. |
| Renderer | **three.js, real-time physically based rendering**, pinned to one exact version, in the app's own `package.json`. Plain three.js plus its `examples/jsm` add-ons (OrbitControls, an HDR loader). No react-three-fiber. **Don't reuse** Cellar's inside view (`cellarScene.ts`, `CellarView.tsx`) or its path tracer. |
| The stone | **Always rendered from the real slab photograph. Never generated or "enhanced" by AI. No model calls anywhere in this app.** |
| Scope | Static bundle only: **no database, no API routes, no enquiries, no CRM, no Vault login**. |
| Slabs | Data files in the app (section 4). Two slabs to start. Dimensions are **placeholders** until the owner confirms them, and the screen says so. |
| Templates | (1) **Waterfall island** with a bookmatch option. (2) **Edge studio**: a close-up of a benchtop corner. A feature wall is optional, in M4 only if the budget allows. |
| Edge profiles | Eased square (1 mm arris), pencil round (3 mm radius), half bullnose, full bullnose, bevel (10 mm × 45°), ogee, **mitred apron** (40 and 60 mm), **laminated apron** (40 mm). Sizes are typical industry values: label them as such. |
| Thickness | 20 mm slabs (both are 20 mm). A thicker look only comes from an apron. |
| Finish | Honed and polished: honed is high roughness with no clear-coat; polished is low roughness with clear-coat. Both slabs are sold honed, which is the default. |
| Lighting presets | Soft daylight (window), warm evening (about 2,700 K downlights), raking spotlight (low-angle spot with shadows, to show edges), lights low. Use 1k HDRIs from Poly Haven (CC0) **stored in the app** (the content security policy blocks outside files). Record credits in `CREDITS.md`. The background is a neutral studio, not the HDRI. |
| Design code | `SV1.` + base64url of a versioned array (slab, template, edge, finish, light, bookmatch, cut x, cut y, cut rotation, camera preset). It goes in the address (`?d=`), is clamped, and is never trusted, following Cellar's `CL1.` in `cellar-planner/src/lite/settings.ts`. |
| Hosting | From M3: Vault serves the built bundle publicly at `/stone-visualiser/`, copying `server/routes/cellarLiteRouter.js`, with its own variable `STONE_VIS_FRAME_ANCESTORS` (unset = only Vault may frame it). **Nothing is deployed until the owner confirms Finestone has given permission to use their photos.** Until then, everything runs locally only. |
| Vault page / nav / flag | **None in the prototype.** |
| House rules waived for this preview prototype | Tour, guide chat, tooltip-coverage test, `VoiceInput`, e2e and axe suites, settings card, recycle bin (there's no user data). Add them only if Finestone goes ahead. |
| House rules kept | No edits to the root `package.json` or lockfile (rule 19); the router logs through pino; a changelog entry per commit (rule 18, kept short); `docs/stone-visualiser.md` (rule 17). |
| Read-only | `cellar-planner/`, `planner-core/`, `room-planner/`. Copy what you need into `stone-visualiser/`; never refactor shared code (Cellar is live on a client's site). |

## 3. How the texture mapping works (the core of the product)

- **Units:** millimetres everywhere. The slab texture spans the slab's real size, so UV = (position on the slab in mm) ÷ (slab size in mm).
- **Every template is a flat pattern** (a "net") of pieces laid on the slab, then folded into 3D. **Cut placement** is a 2D transform of the whole net on the slab: offset x/y in mm, plus rotation in 90° steps and a fine angle. Pieces must stay inside the slab, or the screen warns.
- **Waterfall island** (default 2400 L × 1000 D × 900 H mm): the top piece; the waterfall end panel *adjoining the top's end edge on the slab* (folded down 90°, so veins run on unbroken over the corner); and, for a mitred apron, the apron strip adjoining the top's front edge. If the island is too big for one slab, show a seam and continue the net on a second slab. **Never tile the photo.**
- **Bookmatch:** the top splits along its length. The second half uses a **mirrored copy of the same photo**, representing the next slab in the bundle (a stated assumption). The two halves meet in mirror image at the seam.
- **Solid profiles** (pencil round, bullnose, bevel, ogee): build the edge geometry by sweeping the profile shape along the edge. **UVs are projected straight down from the top**, so each profile point takes the slab position directly above it. Veins then carry over the curve with slight stretching, which is honest for a 20 mm slab.
- **Mitred apron:** a point at depth *d* below the front edge takes the slab position *d* mm beyond that edge, in the net's direction. That makes the fold continuous. Draw a hairline at the 45° joint.
- **Laminated apron:** the top edge as eased square, then a 20 mm strip below from a **different region of the slab** (a 600 mm offset), with a thin glue line. The mismatch is deliberate: it shows the difference from a mitre.
- **Eased edges everywhere:** even "square" edges get a 1 mm arris, so they catch a line of light.

## 4. Slab data (no database)

`stone-visualiser/src/slabs/slabs.json`, one entry per slab:

```json
{
  "id": "breccia-savoia-bl52861",
  "name": "Breccia Savoia",
  "bundle": "BL52861",
  "thicknessMm": 20,
  "finish": "honed",
  "widthMm": 3200, "heightMm": 1870, "sizeConfirmed": false,
  "source": "source-slabs/Breccia-Savoia-20mm-Honed-BL52861-scaled.jpeg",
  "cropPx": { "x": 284, "y": 316, "w": 1935, "h": 1127 },
  "texture": "slabs/breccia-savoia-bl52861.jpg"
}
```

Second slab: Emperador Silver Dark, BL13061, 20 mm, honed, **3000 × 1900 mm (placeholder)**, source `Emperador-Silver-Dark-Honed-BL13061-Scaled.jpeg`, `cropPx {x:184, y:176, w:1492, h:943}`.

The crops were measured from the owner's files, with a 4 px inset so no background shows. Placeholder sizes keep each photo's proportions. The owner will copy the source photos into `stone-visualiser/source-slabs/`.

**Preparation script** `stone-visualiser/scripts/prepSlab.mjs`: uses `sharp` (already installed at the root) to crop to `cropPx` and write a JPEG of up to 4096 px on the long side, plus a 2048 px copy for phones. No automatic corner detection in the prototype. The current photos are website-sized (about 1,900 px across). Say on screen that sharper originals are coming; don't upscale.

## 5. Screen

- **Picture first**: a large canvas. A control panel sits beside it on desktop and below it on tablet and phone.
- **Controls:** slab, template, edge profile, finish, lighting, bookmatch, view presets (front, corner, edge close-up, top), reset.
- **Slab map:** a small picture of the whole slab with the net's outline over it. Drag to move the cut, with buttons to rotate it. This is the "choose the best part of the slab" feature, and it should feel direct.
- **Honesty lines, always visible:** "Colours are indicative. See the slab in person." "Slab size not yet confirmed" (while `sizeConfirmed` is false). A line naming the edge sizes as typical values.
- **Quality:** set the texture colour space to sRGB and the output colour space to sRGB; use Neutral or AgX tone mapping; use maximum anisotropic filtering with mipmaps; add soft contact shadows and ambient occlusion where the island meets the floor. **Settle when still:** render fast while moving, then about 300 ms after the camera stops, raise the pixel ratio (up to 2) and refine.
- **Look:** calm and editorial: warm neutral background and a quiet serif or sans for headings, so the stone is the colour on the page. 16 px inputs and 44 px touch targets (iPhones zoom into smaller inputs).

## 6. Vault seams (keep this list current in `docs/stone-visualiser.md`)

1. `server/routes/stoneVisRouter.js`: a copy of `cellarLiteRouter.js` (static files, no login, strict content security policy, `no-cache` on the page and long caching on hashed assets, GET and HEAD only, `STONE_VIS_FRAME_ANCESTORS`), mounted where the Cellar router is mounted. **M3 only.**
2. The build hook: build the app into `dist/stone-visualiser/` the way `scripts/buildCellarPlanner.js` builds Cellar's lite bundle. It must not fail Vault's build. **Find how Cellar's build is wired in without editing the root `package.json`, and follow that. M3 only.**

Nothing else in Vault changes.

## 7. Lessons carried over from Cellar Planner

- An embedded frame is as tall as its content, so nothing inside it can stick to the screen. Auto-height and viewport messages come from the page script (`cellar-planner/lite-wordpress/cellar-lite-fill.js`). Copy only the auto-height part, in M3.
- Only post messages to the embedding origin, and only accept messages from it.
- The stale-cache trap: hashed asset names, `no-cache` on `index.html`, and link to the folder with `?v=n`.
- Inputs at 16 px or more; touch targets at 44 px or more.
- The client rejected slow, path-traced "photos". **Rendering must be instant.**

## 8. Milestones (one session each)

### M1: Rendering spike (go / no-go)
0. **Check and report, without building anything yet:** whether three.js is already used by `room-planner/` or in `planner-core/render3d/` (and whether anything there is worth copying); how Cellar's app dependencies are installed during Vault's build, and whether a dependency in `stone-visualiser/package.json` would trigger the slow base-image rebuild (see `docs/deploy-speed.md`). Wait for the owner's go-ahead.
1. Scaffold `stone-visualiser/` (Vite + React + TypeScript; a dev server on its own port).
2. `prepSlab.mjs` for the Breccia slab.
3. A simple island: the top and the waterfall end, with eased edges, mapped at true scale, and the fold mapping working.
4. The four lighting presets, honed/polished, orbit controls, settle-when-still, contact shadow.

**Done when:** the owner opens it locally and judges it side by side with the slab photo. If it doesn't look like the stone, stop and discuss. Don't move on.

### M2: Templates, edges and the slab map
The full waterfall net with bookmatching and seams; the slab map with dragging and rotation; the edge studio with every profile in section 2; mitred versus laminated aprons. Unit tests (section 9).

**Done when:** veins visibly run on unbroken over the mitre and waterfall, a laminated apron visibly doesn't match, and moving the cut on the slab map updates the 3D view instantly.

### M3: Second slab, design codes, public route
The Emperador slab; the `SV1.` design code in the address; the router and build hook (section 6); a minimal embed test page with auto-height. **Deploy only after the owner confirms permission.**

**Done when:** a link reopens exactly the same view, and the bundle serves from Vault without a login.

### M4: Polish and docs
The phone layout; loading states; the 2048 px texture on phones; the honesty lines; `docs/stone-visualiser.md` (what it is, how to run it, how to add a slab, the Vault seams, what's not built); a changelog entry. Optional: the feature-wall template, if the budget allows.

## 9. Tests

These follow Cellar's setup inside `stone-visualiser/` (`npm test` in the app folder; no new root scripts).

- **Scale:** a 100 mm move on the model is a 100 mm move on the slab, for both slabs.
- **Fold continuity:** at the waterfall corner and the mitred apron edge, UVs on either side of the fold are equal (within a tolerance).
- **Laminated:** the strip's UVs are offset from the edge above it (no continuity).
- **Bookmatch:** the two halves mirror each other across the seam.
- **Net inside slab:** pieces outside the slab trigger the warning; an island too big for one slab gets a seam, never tiling.
- **Design code:** round trip; clamping; old, newer and garbage codes are rejected safely.

## 10. Prompts to paste

**M1:** "Read `docs/stone-visualiser-brief.md`, sections 0–4 and 8 (M1). Do M1 step 0 and report back in 10 lines or fewer. Don't build anything until I say go."

**M2:** "Read `docs/stone-visualiser-brief.md`, sections 0, 2, 3, 5 and 8 (M2), and `docs/stone-visualiser.md` if it exists. Plan M2, give me your reuse report, then wait."

**M3:** "Read `docs/stone-visualiser-brief.md`, sections 0, 2, 6, 7 and 8 (M3). Plan M3, give me your reuse report, then wait. Don't deploy until I confirm permission."

**M4:** "Read `docs/stone-visualiser-brief.md`, sections 0, 5, 8 (M4) and 9. Plan M4, then wait."
