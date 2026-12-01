> **Kept as given (2026-12-01).** Progress and what was actually built: `docs/design-lifter.md`. Where M1 departed from this brief:
> ids are integers (SERIAL) like the rest of Vault, not UUIDs, because `attachments."entityId"` is an INTEGER; and the capture routes carry
> no `aiLimiter` until a route makes a model call. M2 departures: `method` is one value per design, not per token; the font-swap call gets the
> family name and kind, not a crop of rendered text; the description may also mention 0-2 px hairlines and the 1440 / 390 capture widths;
> a failed description keeps the tokens (status `failed` with a message saying so) rather than losing everything. M3 departures: build state lives on
> `dl_pages` (status / stage / progress / errorMessage); lint and brand share ONE retry; a brand name left after it is replaced by the business
> name in code; Compare uses the design's 1440 screenshot; versions also store `costUsd`.

# Design Lifter: brief for Claude Code

You are working in Vault (commit ab9bbf5886fb or later). Build a new tool, **Design Lifter**, in the Web & SEO group. It reads the design system of a website the owner likes, writes it out as a portable `design.md`, and then builds an example homepage and internal pages in that style from a site brief and a prompt. The results can be pushed to a GitHub repo, or turned into a website, brochure or slideshow plan in the Plans tool.

The tool follows the same pattern as HTML Content Check: **code measures, the AI describes, the person judges.** The tokens (colours, type, spacing, radius, shadow, layout) are measured by code from the rendered page. The model never invents or changes a measured value. It names, describes and writes prose and pages.

> **Read first, before writing code:** `CLAUDE.md`, `docs/core-conventions.md`, `docs/restyle.md`, `docs/brand-from-url.md`, `docs/web-extractor.md`, `docs/plans.md`, `docs/pdf-agent.md` (the PDF -> HTML pipeline: background job, progress, change requests, zip), `docs/graphics-tools.md` (fal), `docs/recycle-bin.md`, `docs/guide-chat.md`, `docs/key-files.md`.
> This brief was written without those docs. Where it names a function or a file that does not exist, or a doc says otherwise, **the doc wins**. Stop and ask the owner when the difference changes a decision below.

---

## 1. Decisions already made

| # | Area | Decision |
|---|---|---|
| 1 | Name | Design Lifter. Flag `designLifter`, route `/design-lifter`, API mount `/api/design-lifter`, table prefix `dl_`, doc `docs/design-lifter.md`. |
| 2 | Placement | A new tool in **Web & SEO**. It reuses restyle's page loader (`server/services/restyle/renderPage.js`). It is not a job inside Style editor. |
| 3 | Access | Lifecycle `preview`, default **off**, so in practice it is admin-only. Admins are never narrowed. Push to GitHub is `requireAdmin` even if members get the tool later, because the token is workspace-wide. |
| 4 | Use case | The owner's own inspiration. No CRM client link, no Save to Note in v1. |
| 5 | Sources | Either (a) one public URL: the homepage plus up to **4 internal pages** the person picks, or (b) **several uploaded screenshots** (a mood board, with no live site). One site per design; blending sites is later. |
| 6 | Sign-in | Public pages only. No signed-in capture. |
| 7 | design.md shape | YAML front matter holding the tokens, then prose sections. It is portable to any Claude Code repo. |
| 8 | design.md coverage | Tokens; layout and components; imagery and motion; voice and tone. |
| 9 | Measured vs estimated | URL designs give **measured** tokens. Screenshot designs give **estimated** tokens, read off images by the vision model. Each token carries `method: measured \| estimated`, and the UI marks estimates with ⚠️, as Business Profiler marks single-source facts. |
| 10 | Fidelity | **Inspired-by.** Never the source's logo, photos, brand name or copy. Copy is checked by code (section 4.6). |
| 11 | Fonts | A paid or non-Google font is swapped for the closest Google Font automatically. The swap (from, to, why) is recorded in the design.md and shown in the UI. |
| 12 | Images | Code-generated SVG placeholders by default. A "Generate images" button calls fal for chosen slots, with the cost shown first. |
| 13 | Page output | Static HTML. All styling comes from CSS variables in a generated `tokens.css`. No framework and no page scripts. |
| 14 | Page choice | Page-type tiles (Home, About, Services, Service detail, Contact, Article, Pricing, Case study) plus a free prompt field. |
| 15 | Site brief | One brief per project (business name, offer, audience, tone notes, must-haves). Each page adds its own prompt. |
| 16 | Iterating | Change requests ("make the hero shorter") create a new version. Every version is kept, and you can open or restore any of them. |
| 17 | Shared chrome | The homepage defines `<header>` and `<footer>`. Code copies them into every internal page after generation, so navigation always matches. |
| 18 | Export: GitHub | One fine-grained token, `DESIGN_LIFTER_GITHUB_TOKEN` (contents: read/write), set in Railway. Each project names its target `owner/repo` and branch. A push makes **one commit** containing `design.md`, `tokens.css`, `/pages`, `/assets`. The GitHub REST API is called with `fetch`, so no new package is needed. |
| 19 | Export: Plans | "Plan a website / brochure / slideshow" makes a draft of steps (with working-day lengths and waits-on links) and saves it as a Plan in the existing **Plans** tool. **Plan only. Building the brochure or slideshow is a later milestone.** The button is hidden when the Plans flag is off for the person. |
| 20 | Small extras | Copy and download of design.md, and a zip download of the project (`archiver`). Both are cheap; drop them if the owner objects. |
| 21 | Packages | **None added.** Use playwright, jsdom, dompurify, archiver, sharp and the existing fal and model services. The YAML is written by a small emitter in code, because no YAML package is installed (rule 19). |

---

## 2. How it works (pipeline)

### 2.1 Capture (URL designs): code only, background job
1. Check every URL with `checkSsrf` / the restyle loader's own checks. Internal pages must be on the same registrable domain as the homepage.
2. Load each page in headless Chromium through `renderPage` at **1440 px** and **390 px**. Wait for fonts (`document.fonts.ready`) and for the network to go idle. Dismiss cookie banners where a simple selector rule finds one; don't fight harder than that.
3. Take a full-page screenshot at each width. Store it through `server/utils/attachments.js` so it counts against the user's quota. Downscale the copy sent to the model with `sharp`.
4. Run a **style collector** script in the page (`page.evaluate`) that walks visible elements and returns:
   - colours (background, text, border) with **area weights** (element box area × visibility)
   - for each text element: font family, size, weight, line height, letter spacing and tag, plus the role it plays (h1–h6, p, nav link, button, small)
   - spacing values (margin, padding, gap) with frequency
   - border radius, box shadow, transition and animation durations and easings
   - widest content container, column counts in grids
   - `@font-face` families and their source hosts, so code can tell Google Fonts from self-hosted or paid fonts
   - same-origin stylesheet media queries (breakpoints); where the CSSOM is blocked, infer them from the 1440 vs 390 layout difference
   - **component candidates** with their bounding boxes and computed styles: header/nav, first large section (hero), buttons (`a`/`button` with a background or border), repeated sibling groups (cards), forms and inputs, footer
   - **short text samples** for the voice analysis: the headline, one subhead, one button label and one paragraph opening, each cut to ≤ 160 characters. Nothing longer is stored.
5. Save the raw result as `dl_captures.computed`.

### 2.2 Tokens: code only
`server/services/designLifter/tokens.js` turns the captures into tokens:
- **Colours:** cluster the colours (convert to OKLab, merge within ΔE ≈ 3), then rank the clusters by area weight. Assign roles by rule: the largest background is `background`; the next distinct surface is `surface`; the most-used body text is `text`; a lower-contrast text is `muted`; the most-used button or link background is `primary`, with `primary-contrast` as its text; the next saturated colour is `accent`; the most-used border is `border`. Keep up to 4 extra colours as `extra-*`. Record each token's contrast against `background` (WCAG ratio).
- **Type:** distinct sizes by role, the nearest modular ratio (1.125 / 1.2 / 1.25 / 1.333 / 1.414 / 1.5), and the heading and body families, weights and line heights.
- **Spacing:** detect a base unit (4 or 8 if most values are multiples of it, otherwise the most common small value) and a scale of up to 10 steps.
- **Radius, shadow, motion:** the most common values, named sm / md / lg / pill.
- **Layout:** container width, gutter, column count and breakpoints.

This code is deterministic and fully unit-tested (section 7).

### 2.3 Analysis: one model call, structured output
A `standard` model call (vision) gets the downscaled screenshots, the **tokens as JSON** and the text samples. It returns JSON only, validated by code:

```json
{
  "summary": "...",
  "feel": ["...", "..."],
  "colourUse": "...",
  "typography": "...",
  "layout": "...",
  "components": [{ "name": "button-primary", "spec": "...", "states": "..." }],
  "imagery": "...",
  "motion": "...",
  "voice": { "description": "...", "headlineStyle": "...", "sentenceLength": "...", "formality": "..." },
  "dos": ["..."],
  "donts": ["..."]
}
```

- The model may **refer to** token names only (e.g. `--color-primary`). Code rejects the output if it contains a hex value or px size that is not in the tokens, then retries once with the error message. If the retry fails, the job ends as `failed` with a plain message.
- For **screenshot designs**, a separate first call asks for estimated tokens in the same shape as `tokens.js` output, each marked `method: "estimated"`. Code then validates the shape and range (valid hex, sizes 8–120 px, and so on).

### 2.4 Font swaps
For each heading and body family that is not served from Google Fonts:
1. Code checks the family against the Google Fonts catalogue (reuse Font Customizer's catalogue source; read `docs/key-files.md` for where it lives).
2. If the family is not in the catalogue, a `light` call gets a crop of rendered text (from the screenshot, by bounding box) and the classification (serif / sans / slab / mono / display), and returns 3 candidates.
3. Code keeps only candidates that exist in the catalogue and picks the first. It records `{ from, to, alternatives, reason }`.

### 2.5 design.md assembly: code
Code writes the file. The front matter comes from tokens (code), and the prose comes from the validated analysis JSON. The model never writes the YAML.

```markdown
---
name: "Inspired by example.com"
source:
  kind: url            # url | screenshots
  url: "https://example.com"
  pages: ["/", "/about", "/services"]
  captured: "2026-12-01"
  method: measured     # measured | estimated
colors:
  background: { value: "#FAF8F5", contrast: null }
  surface:    { value: "#FFFFFF" }
  text:       { value: "#1C1B1A", contrast: 16.2 }
  muted:      { value: "#6B6760", contrast: 5.1 }
  primary:    { value: "#0F5C4A", contrast: 7.4 }
  primary-contrast: { value: "#FFFFFF" }
  accent:     { value: "#E3A33B" }
  border:     { value: "#E7E2DA" }
typography:
  fonts:
    heading: { family: "Fraunces", fallback: "Georgia, serif", swappedFrom: "GT Super" }
    body:    { family: "Inter", fallback: "system-ui, sans-serif" }
  ratio: 1.25
  scale: { display: 64, h1: 48, h2: 36, h3: 28, h4: 22, body: 17, small: 14 }
  lineHeight: { heading: 1.1, body: 1.6 }
  weights: { heading: 600, body: 400, strong: 600 }
spacing: { base: 8, scale: [4, 8, 12, 16, 24, 32, 48, 64, 96, 128] }
radius: { sm: 4, md: 8, lg: 16, pill: 999 }
shadow: { sm: "0 1px 2px rgba(0,0,0,.06)", md: "0 4px 16px rgba(0,0,0,.08)" }
layout: { container: 1200, gutter: 24, columns: 12, breakpoints: { sm: 640, md: 900, lg: 1200 } }
motion: { duration: 200, easing: "cubic-bezier(.2,.8,.2,1)" }
---

# Design: Inspired by example.com
## Overview and feel
## Colour use
## Typography
## Layout and spacing
## Components
### Header and navigation / Hero / Buttons / Cards / Forms / Footer / Section patterns
## Imagery
## Motion
## Voice and tone
## Do / Don't
## Font swaps
## Provenance
(what was measured, what was estimated, pages read, date; no logos, photos or copy were taken)
```

`tokens.css` is generated from the same tokens (`--color-primary`, `--font-heading`, `--space-4`, `--radius-md`, and so on), so the design.md and the pages can never disagree.

### 2.6 Page builder
- **Input:** the design.md, `tokens.css` variable names (not values), the project brief, the page type with a short code-held outline for that type, the free prompt, and, for internal pages, the homepage's `<header>`/`<footer>` as "reuse exactly".
- **Model:** `standard`, run as a background job with progress (follow the PDF -> HTML pattern), and streamed where that pipeline streams.
- **Output:** one complete HTML document that links `tokens.css` and at most the chosen Google Fonts. Images are `<img data-dl-slot="<slot>" ...>` with a placeholder `src`.
- **Post-processing (code), in this order:**
  1. Sanitise with jsdom + DOMPurify: remove `<script>`, `on*` attributes, `javascript:` URLs, external stylesheets except Google Fonts, and iframes.
  2. **Token lint:** count colour and length values in `style` attributes and `<style>` blocks that are not `var(--…)` or 0. Above a threshold (start at 5), retry once with the list; otherwise save with a warning badge.
  3. **Copy overlap check:** 6-word shingles of the page text against the stored text samples and the source brand name. Any match is shown as "This page reuses wording from the source site", and the source brand name is never allowed (retry once).
  4. **Chrome sync** (internal pages): replace `<header>` and `<footer>` with the homepage's current versions. When the homepage gets a new version, show "Header or footer changed: update N pages?" (one click, which makes new versions).
  5. Rewrite links between pages to `./<slug>.html`.
- **Change requests:** the current HTML plus the request go in and the full new HTML comes out. The same post-processing runs, and the result is saved as a new version.
- **Preview:** a sandboxed iframe (`sandbox=""`, `srcdoc`) at Device preview's phone / tablet / desktop widths, with a side-by-side view of the version and the source screenshot.

### 2.7 Images
- **Placeholders:** code-made SVGs (aspect ratio from the slot, a `muted`-coloured box and a slot label), stored per project.
- **"Generate images":** pick slots, then a `light` call writes one prompt per slot from the Imagery section, the brief and the slot context. Show the prompts and the fal cost estimate, then run (reuse the Graphics fal service). Results are stored as attachments. A slot → asset map at project level is applied when rendering and exporting, so images don't create new page versions.

### 2.8 Push to GitHub (admin)
- Validate `owner/repo` (`^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`) and the branch name. Calls go to `api.github.com` only.
- Use the Git Data API: get the base ref (create the branch from the default branch if it is missing), create blobs (base64 for images), create a tree, create a commit ("Design Lifter: <project> (<n> pages)"), then update the ref. Store `lastPushSha` and `lastPushedAt`.
- Layout in the repo: `design.md`, `tokens.css`, `pages/index.html`, `pages/<slug>.html`, `assets/<file>`. Pages link `../tokens.css` and `../assets/…`.
- If the token is missing, the button explains this and points to Settings, where an admin line shows "GitHub token: set / not set". 401 and 403 responses give a plain message and call `SuggestionService.captureIf()` once per day ("Design Lifter's GitHub token was refused").
- The token is never logged, and never sent to the client.

### 2.9 Plan a website, brochure or slideshow
- Three tiles. A `standard` call gets the design.md summary, the brief and the pages built so far, and returns steps as JSON `{ name, days, waitsOn: [index], notes }` (website: sitemap, content, each page, images, review, launch; brochure: format and panels, copy, images, layout, print spec; slideshow: outline, slide list, visuals, rehearsal).
- Code validates it (no cycles, days 0.5–20, at most 30 steps) and shows it for editing. "Create plan" then calls the **Plans service** (read `docs/plans.md` for its create function, and do not write to Plans tables directly) and stores `planId` on the project, with an "Open plan" link.

---

## 3. Data model (SQL)

Add to `server/db.js` as idempotent DDL. Check `docs/schema-notes.md` for the id type and timestamp conventions, and match them.

```sql
CREATE TABLE IF NOT EXISTS dl_designs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  "sourceKind"  TEXT NOT NULL CHECK ("sourceKind" IN ('url','screenshots')),
  "sourceUrl"   TEXT,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','capturing','measuring','analysing','ready','failed')),
  progress      INTEGER NOT NULL DEFAULT 0,
  tokens        JSONB,
  analysis      JSONB,
  "fontSwaps"   JSONB NOT NULL DEFAULT '[]'::jsonb,
  "designMd"    TEXT,
  "tokensCss"   TEXT,
  "textSamples" JSONB NOT NULL DEFAULT '[]'::jsonb,   -- each <= 160 chars
  "errorMessage" TEXT,
  "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS dl_designs_user_idx ON dl_designs ("userId", "updatedAt" DESC);

CREATE TABLE IF NOT EXISTS dl_captures (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "designId"      UUID NOT NULL REFERENCES dl_designs(id) ON DELETE CASCADE,
  "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  "pageUrl"       TEXT,                 -- null for uploaded screenshots
  "pageRole"      TEXT NOT NULL CHECK ("pageRole" IN ('home','internal','screenshot')),
  width           INTEGER,
  "attachmentId"  UUID,                 -- screenshot, via attachments.js
  computed        JSONB,                -- style collector output (null for screenshots)
  "sortOrder"     INTEGER NOT NULL DEFAULT 0,
  "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS dl_captures_design_idx ON dl_captures ("designId");

CREATE TABLE IF NOT EXISTS dl_projects (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  "designId"     UUID NOT NULL REFERENCES dl_designs(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  brief          JSONB NOT NULL DEFAULT '{}'::jsonb,  -- businessName, offer, audience, toneNotes, mustHaves
  "imageMap"     JSONB NOT NULL DEFAULT '{}'::jsonb,  -- slot -> asset id
  "repoFullName" TEXT,
  "repoBranch"   TEXT,
  "lastPushSha"  TEXT,
  "lastPushedAt" TIMESTAMPTZ,
  "planId"       INTEGER,               -- match the Plans id type
  "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS dl_projects_user_idx ON dl_projects ("userId", "updatedAt" DESC);

CREATE TABLE IF NOT EXISTS dl_pages (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "projectId"        UUID NOT NULL REFERENCES dl_projects(id) ON DELETE CASCADE,
  "userId"           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  "pageType"         TEXT NOT NULL,     -- home, about, services, service-detail, contact, article, pricing, case-study, custom
  title              TEXT NOT NULL,
  slug               TEXT NOT NULL,
  prompt             TEXT NOT NULL DEFAULT '',
  "currentVersionId" UUID,
  "sortOrder"        INTEGER NOT NULL DEFAULT 0,
  "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE ("projectId", slug)
);
-- one home page per project
CREATE UNIQUE INDEX IF NOT EXISTS dl_pages_one_home ON dl_pages ("projectId") WHERE "pageType" = 'home';

CREATE TABLE IF NOT EXISTS dl_page_versions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "pageId"        UUID NOT NULL REFERENCES dl_pages(id) ON DELETE CASCADE,
  "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  "versionNo"     INTEGER NOT NULL,
  html            TEXT NOT NULL,
  "changeRequest" TEXT,
  reason          TEXT NOT NULL DEFAULT 'build' CHECK (reason IN ('build','change','chrome-sync','restore')),
  warnings        JSONB NOT NULL DEFAULT '[]'::jsonb,  -- token lint, copy overlap
  model           TEXT,
  "inputTokens"   INTEGER,
  "outputTokens"  INTEGER,
  "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE ("pageId", "versionNo")
);

CREATE TABLE IF NOT EXISTS dl_assets (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "projectId"    UUID NOT NULL REFERENCES dl_projects(id) ON DELETE CASCADE,
  "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('placeholder','generated')),
  slot           TEXT NOT NULL,
  "attachmentId" UUID,
  svg            TEXT,                  -- placeholders only
  prompt         TEXT,
  width          INTEGER,
  height         INTEGER,
  "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

The recycle bin gets adapters for `dl_designs` (with its captures and projects), `dl_projects` (with pages, versions and assets) and `dl_pages` (with versions). Deleting a design that has projects shows the inline confirmation "This also removes N projects".

---

## 4. API

Mount: `app.use('/api/design-lifter', requireAuth, requireFeature('designLifter'), aiLimiter, designLifterRouter)`. Named routes go before `/:id`. Every query filters by `"userId"`, and every id is checked against its owner (404 when it isn't theirs). Status polling routes are registered **before** `aiLimiter`, or skipped by it (Translate's fix, 2026-11-17).

| Method | Path | Does | Notes |
|---|---|---|---|
| GET | `/designs` | List designs (search, recent first) | |
| POST | `/designs/from-url` | `{ url, pages: [url…≤4], name? }` → creates the design and queues the capture job | SSRF; same domain; returns `{ id, jobId }` |
| POST | `/designs/from-screenshots` | multipart, 1–10 images | attachments quota; png/jpg/webp ≤ 10 MB each |
| GET | `/designs/:id` | Design with tokens, analysis, swaps, captures meta | |
| GET | `/designs/:id/status` | `{ status, progress, errorMessage }` | not AI-limited |
| GET | `/designs/:id/design.md` | Download | `text/markdown` |
| GET | `/designs/:id/tokens.css` | Download | |
| PATCH | `/designs/:id` | Rename | |
| POST | `/designs/:id/reanalyse` | Re-run analysis on the stored captures | model call |
| DELETE | `/designs/:id` | moveToBin | |
| GET | `/captures/:id/image` | Screenshot | owner check through the design |
| GET | `/projects` · POST `/projects` | List / create `{ designId, name, brief }` | |
| GET · PATCH · DELETE | `/projects/:id` | Read / edit brief, repo / moveToBin | |
| POST | `/projects/:id/pages` | `{ pageType, title, slug?, prompt }` → queues build | model call |
| GET | `/pages/:id` | Page with current version and version list | |
| GET | `/pages/:id/status` | Build job status | not AI-limited |
| POST | `/pages/:id/change` | `{ request }` → new version | model call |
| POST | `/pages/:id/restore/:versionId` | Copy a version as the new current one | |
| POST | `/projects/:id/sync-chrome` | Copy the home header/footer to the internal pages | code only |
| DELETE | `/pages/:id` | moveToBin | |
| POST | `/projects/:id/images/prompts` | `{ slots }` → prompts plus cost estimate | light model |
| POST | `/projects/:id/images/generate` | `{ slots, prompts }` → fal | paid API |
| GET | `/projects/:id/zip` | Zip download | archiver |
| POST | `/projects/:id/push` | Push to GitHub | **`requireAdmin`** |
| POST | `/projects/:id/plan/draft` | `{ kind: website\|brochure\|slideshow }` → steps | model call; 403 if the Plans flag is off |
| POST | `/projects/:id/plan` | `{ kind, steps }` → creates the Plan through the Plans service | |
| GET | `/guide/*` | Guide chat through `guideRouter` | registered in `server/config/guides.js` |

All model calls use `getModelsForUser(userId)` (`standard` for analysis, pages and plans; `light` for font candidates and image prompts) and log usage under the tool name `design-lifter`. All server logging goes through `getLogger()`: never page HTML, screenshots, brief text or the token.

---

## 5. UI

**Page:** `client/src/pages/DesignLifterPage.jsx`, one entry in `appNavigation.js` (Web & SEO) and a route in `App.jsx`. The layout is the same as Business Profiler / Video Tools: a left tool menu, and a start screen titled **"What do you want to do?"** with job tiles:

1. Capture a site's design (URL)
2. Design from screenshots
3. Build a homepage
4. Build an internal page
5. Push to GitHub (admin)
6. Plan a website, brochure or slideshow

Below the tiles: **Recent designs** and **Recent projects**.

**Design view** (tabs):
- **Overview:** colour swatches with role, hex and contrast badge; a type specimen in the swapped fonts; spacing ruler; radius and shadow samples; ⚠️ on estimated tokens; font swap notes.
- **design.md:** rendered with `mdComponents`, with a raw toggle, Copy and Download.
- **Captures:** the screenshots at both widths, with the measured component boxes drawn as an overlay that can be switched on.
- **Projects:** projects that use this design, and "New project".

**Project view:**
- **Brief** panel (fields with `VoiceInput`).
- **Pages** list (home first) with a page-type tile row and a prompt field (`VoiceInput`) for "Add page".
- **Builder:** a two-column preview (from `xl`) with the sandboxed iframe on the left. On the right: a phone / tablet / desktop switch, the version list, the change request box (`VoiceInput`), warning badges (token lint, copy overlap), "Compare with source" (shows the screenshot beside it) and image slots.
- **Export:** zip, GitHub (repo, branch, last push sha with a link), Plans tiles.

Building, analysing and pushing are background jobs with a progress bar; you can leave the page and come back, as with PDF -> HTML. A toast and a Needs-attention item appear when a job finishes. `ProcessingModal` is used only for blocking short steps (push, plan creation).

**Vault UI rules:** `Tooltip` on every control; an (i) box with the "How it works" text (section 5.1); a compass tour; guide chat via `TutorChat`; icons through `getIcon` (register new ones such as `designLifter`, `swatch`, `github` in the icon map first); `Dialog` for modals; `Skeleton` and `EmptyState`; theme variables only, hover by opacity, 200 ms transitions, full desktop width; inline Yes / No deletes; `apiClient` for every call.

### 5.1 "How it works" text (for the (i) box, guide and docs)

**What it does.** Design Lifter reads the design of a website you like (its colours, type, spacing, components, imagery, motion and voice) and writes it down as a design.md that Claude Code or any builder can follow. Then it builds an example homepage and internal pages in that style, about your business, not theirs.

**Measured, not guessed.** For a live site, a real browser opens the pages at desktop and phone width, and code measures every colour, font size, gap and corner. The AI only describes what was measured. For screenshots, the values are estimates and are marked ⚠️.

**Inspired by, not copied.** Their logo, photos, brand name and wording are never used. Paid fonts are swapped for the closest free Google Font, and the swap is noted. If a page repeats wording from the source site, Design Lifter tells you.

**Build pages.** Write a brief once, pick a page type and say what the page needs. Ask for changes in plain words; every version is kept. Internal pages always share the homepage's header and footer.

**Take it further.** Push the design.md and pages to a GitHub repo, download a zip, or turn it into a website, brochure or slideshow plan in Plans.

**Saved and recoverable.** Designs and projects stay until you delete them. A deleted one goes to Vault's recycle bin for 30 days.

---

## 6. Conventions checklist

- [ ] Flag `designLifter` in `server/config/featureAccess.js` **and** `client/src/utils/featureAccess.js`, same default (off), `FEATURE_LIFECYCLE: 'preview'` on both sides.
- [ ] Nav entry only in `appNavigation.js` plus a route in `App.jsx`.
- [ ] Mount behind `requireAuth`, `requireFeature('designLifter')` and `aiLimiter` (status routes excluded); push is `requireAdmin`.
- [ ] Every query filters `"userId"`; ids are checked against the owner; named routes go before `/:id`.
- [ ] `getModelsForUser()` only; no model ids in code; usage logged.
- [ ] `safeFetch` / `checkSsrf` for every user URL; Playwright only through `renderPage`.
- [ ] Recycle bin with `moveToBin` in the same transaction, plus restore adapters.
- [ ] `SuggestionService.captureIf()` for the refused GitHub token and repeated token-lint failures (one a day per kind).
- [ ] `getLogger()` only; no secrets or content in logs.
- [ ] Idempotent DDL; camelCase columns quoted; `Number()` on counts; BEGIN / COMMIT / ROLLBACK.
- [ ] UI kit rules (section 5); `apiClient` only.
- [ ] Guide registered in `server/config/guides.js`; catalogue matches the tool list (the drift test passes).
- [ ] New routes classified in the route manifest; the cross-user test covers the new mount.
- [ ] `DESIGN_LIFTER_GITHUB_TOKEN` added to `docs/env-vars.md`; no package.json or lockfile change.
- [ ] `docs/design-lifter.md` written; the key files listed in `docs/key-files.md`.
- [ ] A `Changelog:` commit for every commit (what, files, goal, benefit, honest concerns), including costs measured in real runs.

---

## 7. Milestones (one Claude Code session each)

**M1: Capture.** Flag, nav, route, page shell with job tiles and an empty state; tables; `renderPage`-based capture at 1440 / 390; the style collector; screenshots through attachments; the background job with status; screenshot upload path (storage only); design list, rename and delete (recycle bin). Tests: collector on fixture HTML pages (run in Playwright against local `file://` fixtures), ownership, SSRF and same-domain rejection.

**M2: Tokens and design.md.** `tokens.js` (colour clustering and roles, type scale and ratio, spacing base, radius, shadow, motion, layout); the analysis call with validation and one retry; estimated tokens for screenshot designs; font swaps; the YAML emitter, design.md assembly and `tokens.css`; the Design view tabs (Overview, design.md, Captures). Record the real cost of one analysis on production in the changelog.

**M3: Homepage builder.** Projects and brief; page build job; sanitise, token lint and copy overlap; preview at three widths; versions, change requests and restore; Compare with source.

**M4: Internal pages and images.** Page-type tiles and outlines; chrome sync, and the "header or footer changed" prompt; link rewriting; placeholders; image prompts, cost and fal generation; the slot map; zip download.

**M5: GitHub and Plans.** Settings line for the token status; push through the Git Data API with branch creation; plan drafts for the three kinds; validation; creation through the Plans service; links both ways.

**M6: Help and docs.** Tour, (i) box, guide chat, tooltips everywhere, `VoiceInput` on every text field, `docs/design-lifter.md`, `docs/key-files.md`, a User Guide entry, and a final pass against the Code Map rules.

---

## 8. Tests (run directly with `node path/to/file.test.js`; never add scripts to package.json)

- `server/services/designLifter/tokens.test.js`: colour clustering merges near-duplicates; area weight beats frequency; role assignment on fixtures (light site, dark site, a site with a single brand colour); type ratio detection; spacing base of 4 vs 8 vs neither; contrast values.
- `server/services/designLifter/collector.test.js`: the collector against 3 fixture pages (`file://`): finds hero, buttons, cards, footer, @font-face hosts and breakpoints; text samples are ≤ 160 characters.
- `server/services/designLifter/designMd.test.js`: the YAML emitter quotes and escapes correctly (a small subset parser in the test round-trips it); the front matter equals the tokens; every token in `tokens.css` is in the YAML and every YAML colour is in `tokens.css`; estimated tokens carry the marker.
- `server/services/designLifter/analysisValidate.test.js`: output with an unknown hex or px value is rejected; valid output passes; the retry is called once.
- `server/services/designLifter/fontSwap.test.js`: a Google family is kept; a non-Google family is swapped; candidates not in the catalogue are dropped.
- `server/services/designLifter/sanitize.test.js`: scripts, `on*`, `javascript:`, iframes and external CSS are removed; Google Fonts is kept.
- `server/services/designLifter/tokenLint.test.js` and `copyOverlap.test.js`: thresholds, brand name always caught, no false hit on common phrases ("contact us today" across a 6-word window).
- `server/services/designLifter/chromeSync.test.js`: header and footer replaced; links rewritten; a page with no header gets one.
- `server/services/designLifter/githubPush.test.js`: a mocked `fetch` sees ref → blobs → tree → commit → ref update in order; a missing branch is created from the default; 401 gives a plain error and calls `captureIf`; the token never appears in thrown messages.
- `server/services/designLifter/planDraft.test.js`: a cycle is rejected; days are clamped; at most 30 steps.
- `server/routes/designLifter.db.test.js`: CRUD, owner checks (another user's id gives 404), recycle bin delete and restore for a design with a project, version numbering, the one-home-page rule, push refused for a non-admin.
- Existing suites updated: feature flag parity, route manifest, guide drift, cross-user test.

---

## 9. Concerns to record honestly

- Some sites block headless browsers or hide content behind cookie walls; the capture may then measure the wall. The Captures tab shows what was actually seen, so the owner can tell.
- Colour roles are worked out by rule. Unusual sites (photo-led, dark with many accents) may get the wrong `primary`. v1 has no per-token override; a "change role" control is a likely follow-up.
- The copy overlap check catches repeated wording, not paraphrase. "Inspired-by" still depends on the owner's judgement.
- The cost per analysis and per page is unknown until M2 and M3 run on production; record it in the changelog then.
- Pushed pages use Google Fonts over the network; a site that must avoid third-party requests would need the fonts self-hosted (Font Customizer can download them, which is a possible follow-up).
