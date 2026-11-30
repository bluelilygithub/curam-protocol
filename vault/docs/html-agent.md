# HTML · Lighthouse

Lighthouse lab audit at **`/html`**. Paste a public URL. Vault runs Google PageSpeed Insights for **mobile and desktop**, then you toggle between the two reports. This is not the SEO crawl at `/seo`.

**Frontend:** `vault/client/src/pages/HtmlAuditPage.jsx`  
**Backend:** `vault/server/routes/htmlAudit.js` · `htmlLighthouse.js` · `htmlAuditService.js` · `htmlRunCompare.js` · `htmlPageSource.js`  
**Table:** `html_audits` (raw page HTML in `"pageSource"` BYTEA, gzipped)

---

## Flow

1. **New run** — URL and optional name.
2. **PageSpeed** — two `runPagespeed` calls in parallel (mobile + desktop), categories performance, accessibility, best-practices, SEO. Requires **`PAGESPEED_API_KEY`**.
3. **Saved run** — toggle Mobile / Desktop, then two tabs that both follow that toggle:
   - **Report**: category scores, progress chart, a "N things to fix" pointer to Actions, lab metrics and field data (side by side from `xl`; every row has a hover explanation), opportunities, diagnostics, failed checks, warnings (each with a one-line descriptor), and **Copy for AI** (a ready-to-paste improvement prompt for the chosen device, containing the findings and what to weigh up; built by `client/src/pages/pageSpeed/pageSpeedLlmBrief.mjs`, test `node client/src/pages/pageSpeed/pageSpeedLlmBrief.test.mjs`). **Copy mobile + desktop** beside it still copies the raw developer brief for both devices.
   - **Actions**: the work order as a plain-English to-do list grouped **Fix first / Do next / When there is time** (P0/P1/P2). Each card: what is wrong, why it matters, what to do, who usually does it (Developer / Content editor / Hosting), job size, and "Also on desktop" / "Mobile only". "For your developer" expands the original technical ticket and evidence. Category filter, progress bar, Hide done, Copy action list. **Ticks and notes are saved on the run**: column `html_audits."actionsDone"` JSONB `{ mobile: { <actionKey>: { done, doneAt, note } }, desktop: {...} }`, written by `PUT /api/html/audits/:id/actions/:view` `{ key, done?, note? }` (`applyActionUpdate()` in `htmlAuditService.js`, test `node server/services/htmlAuditService.test.js`; does not touch `"updatedAt"` so ticking never reorders the run list). Ticks made before this (browser-only, `localStorage` `vault:pagespeed-done:<auditId>:<view>`) are moved up once when the run opens, then the local copy is cleared. A new run starts with no ticks.
   - **PDF report** (button above the tabs and on the Actions tab): dialog with devices, All / Still to do / Done only, Scores and timings, Developer detail, optional Title, Prepared for, Prepared by, Summary (Prepared by, Developer detail and the filter are remembered per browser). Built in the browser with `@react-pdf/renderer` (`client/src/pages/pageSpeed/pageSpeedReportPdf.jsx`, lazy-loaded), A4, ticked boxes with done dates and notes, page numbers. Downloaded, not emailed. Logic and the plain-English text per Lighthouse audit id: `client/src/pages/pageSpeed/pageSpeedActions.mjs` (`ACTION_HELP`; unknown audits fall back to Lighthouse's title and the category's reason). Works on old runs too: tickets are matched to audits by title, no server change. Test: `node client/src/pages/pageSpeed/pageSpeedActions.test.mjs`.

**Score estimates** (`client/src/pages/pageSpeed/scoreImpact.mjs`, test `node client/src/pages/pageSpeed/scoreImpact.test.mjs`): each action shows a green badge with the points fixing it could add, the Actions header shows "Fix first list only" and "Everything still to do" as score from -> to (ticked actions left out), each group heading shows its total, and the Actions copy and PDF carry the same. Accessibility, Best practices and SEO are exact: `weight x (1 - score) / category total weight x 100`, using `weight` per finding and `categoryWeights` per view, stored by `htmlLighthouse.js` from each category's `auditRefs` (Lighthouse zeroes n/a and manual audits there). Performance (marked ~) is an estimate: the finding's Lighthouse `metricSavings` (LCP/FCP/TBT/CLS) is taken off the lab timings and the score recomputed with Lighthouse 10-12's log-normal curves and weights (FCP 10, SI 10, LCP 25, TBT 30, CLS 25; mobile and desktop curves), as a difference from the score recomputed from the unchanged timings so rounding cancels. Combined performance savings overlap, so per timing it takes the largest saving plus half of the rest. Runs saved before 2026-11-10 have neither weights nor savings, so they show a "run this page again" line instead.

**Guide chat:** Page speed guide (`guideId` `page-speed`, `POST /api/page-speed-tutor`, flag `html`, `server/services/pageSpeedTutor.js`, wrapper `client/src/pages/pageSpeed/PageSpeedTutorChat.jsx`). Shared list `pageSpeed/pageSpeedTools.mjs` (also the (i) box text, `HOW_IT_WORKS`, shown once per browser, key `vault_pagespeed_info_seen`). Test: `node server/services/pageSpeedTutor.test.js`. When a control is added, update `pageSpeedTools.mjs` and `CATALOG` together.

SSRF-safe: the page URL is DNS-checked before it is sent to Google.

---

## Changes I made (added 2026-11-30)

A paragraph on each run (`html_audits."changeNotes"`) for what the owner changed on the site before the test. Typed in the new-run form or edited at the top of the Report tab (saved on blur or Save). The newer run's note travels in the compare result as `changeNotes`, goes into the Explain prompt (treated as a claim, not proof) and is printed under the PDF header as "Changes made before this test".

## What changed (comparing runs, added 2026-11-30)

Goal: when a score or timing moves a lot between two runs of the same address, say what caused it.

**Saved on every run (from 2026-11-30):**

- `report.<device>.causes`: `causeData()` in `htmlLighthouse.js`. Holds the file list (biggest 250, with URL, type, bytes and entity), totals by type, third parties (bytes and blocking ms), server response and redirect ms, the LCP element with its phase breakdown (TTFB / load delay / load duration / render delay, read from `largest-contentful-paint-element` in Lighthouse 11 or `lcp-breakdown-insight` in Lighthouse 12+), whether the LCP image is lazy-loaded, layout-shift elements, per-script main-thread time and totals. Every part tolerates a missing audit. It has only been tested against hand-built Lighthouse results, not a live Google response.
- `report.pageSource`: Vault fetches the page itself (`fetchPageSource()` in `htmlPageSource.js`, one direct SSRF-guarded fetch running in parallel with the two Google tests) and keeps a clean summary of it: scripts (head or body, async/defer/module, `?ver=`), stylesheets, preload/preconnect hints, the first 40 images (loading, fetchpriority, width/height), iframes, tracking ids (GTM/GA/AW), inline JS/CSS sizes, generator, title, canonical and robots. File keys drop the query and build hashes (`app.3f2a1b9c.js` becomes `app.js`), so a rebuild is not reported as a new file. A 4xx/5xx status, non-HTML or a bot-check page saves `{ problem }` instead. A failed fetch never fails the run.
- Raw HTML: gzipped in `html_audits."pageSource"`, kept for the newest **5** runs of each address (`KEEP_SOURCE_RUNS`); older rows are set to NULL after each new run. Download only, served as `text/plain` attachment, never as HTML.

**Comparing** (`compareRuns()` in `htmlRunCompare.js`, pure; test `node server/services/htmlRunCompare.test.js`): two runs, per device. A change is **significant** when a category score moves by 10 points or more, or a timing moves past LCP 500 ms, FCP 300 ms, TBT 200 ms, CLS 0.05 or Speed Index 750 ms (`THRESHOLDS`). Each significant timing gets likely causes from fixed rules:

- **LCP:** a changed LCP element or image, then each phase that moved by 150 ms or more. TTFB is matched to server or redirect time; load delay to lazy-loading, preloads, fetchpriority or blocking scripts in the source; load duration to the LCP image's bytes and other image files; render delay to blocking scripts and styles and script time.
- **FCP / Speed Index:** server time, blocking source changes, and CSS/font/script/document files.
- **TBT:** per-script time, third-party blocking, total main-thread work, and source changes.
- **CLS:** new or removed shifting elements, width/height changes in the source, and fonts.

When nothing matches, it says "No clear cause found" plainly. Accessibility, Best practices and SEO moves are explained by the checks now failing or now passing. Warnings appear when the Lighthouse version differs or Google's benchmarkIndex moved by 20% or more. Runs without `causes` (before 2026-11-30) compare on scores, timings and checks only. "Same address" is `urlKey()`: host without www, path without trailing slash, query kept.

**Where it shows:**

- **Report tab, top:** the What changed panel (`client/src/pages/pageSpeed/RunChanges.jsx`). It uses the previous run of the same address, or a run picked in **Compare with**, and follows the Mobile/Desktop toggle. It opens by itself when something is significant.
- **Explain in plain English:** `POST /api/html/audits/:id/compare/explain`. One `light` model call over `compareForPrompt()`, behind aiLimiter, logged as `page_speed_explain`, only when clicked.
- **Page source button:** downloads the raw HTML.
- **Inbox:** after each new run, `worstDrop()` sends a significant worsening to the Suggestions inbox (`source: 'html'`, fingerprint `drop:<auditId>`) with the top likely causes.
- **PDF:** a "What changed" option (on by default when there is a compared run) adds the before/after table, causes and page-source changes per device.

---

## Work order

`workOrder()` in `htmlLighthouse.js` builds the ranked ticket list in two passes:

1. **Curated tickets** — a handful of well-understood, high-value patterns (redirect chains, LCP image discoverability, unused/render-blocking JS, unused/unminified CSS, heading order, colour contrast, forced reflow) get specific, code-level guidance (exact HTML attributes, exact fix) rather than a generic audit description. Each curated ticket records the audit id(s) it consumed.
2. **Generic tickets** — every remaining failed audit, opportunity, or low-scoring diagnostic/warning across **all four PSI categories** (Performance, Accessibility, SEO, Best practices) that wasn't already claimed by a curated ticket gets its own ticket, titled from the audit and using Lighthouse's own description as the action text. This is what closes the gap where Accessibility/SEO/Best-practices audits used to score a number with no accompanying guidance.

Priority: failed audits (binary, outright fail) → P0; opportunities with ≥300ms or ≥100KB savings → P0, else P1; low-scoring diagnostics → P1 (score < 0.5) or P2; warnings → P2. Every ticket carries a `category`/`categoryLabel` so the UI can show which of the four scores it addresses.

---

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/html/audits` | List runs |
| `POST` | `/api/html/audits` | `{ url, name? }` → mobile + desktop |
| `GET` | `/api/html/audits/:id/compare?with=<id>` | What changed vs `with`, or vs the previous run of the same address (`{ compare: null }` if none) |
| `POST` | `/api/html/audits/:id/compare/explain` | `{ with? }` → `{ text }`, plain-English explanation (light model, aiLimiter) |
| `GET` | `/api/html/audits/:id/source` | Raw page HTML as a text/plain download (404 when not kept) |
| `PUT` | `/api/html/audits/:id/notes` | Save "Changes I made" on a run. Body `{ changeNotes }` (trimmed, max 4000 chars) |
| `PUT` | `/api/html/audits/:id/actions/:view` | Tick / note one action |
| `GET` | `/api/html/audits/:id` | Full report (`hasSource` says if raw HTML is kept) |
| `DELETE` | `/api/html/audits/:id` | Remove run |

Feature flag: **`html`**.

Every control (URL/name inputs, run button, mobile/desktop toggle, Report/Actions tabs, category score cards, metric and field-data rows, action badges/ticks/filters, copy/delete buttons, search/sort/website filter) shows a themed hover popover via the shared `client/src/components/Tooltip.jsx` component. The (i) icon next to the "Page speed" sidebar title opens the "How Page speed works" box (`ToolInfoModal`).

**Filter by website:** the sidebar's website dropdown (only shown once 2+ distinct hostnames have runs) narrows the run list to one site and drives the progress chart below from just that site's history.

**Progress chart:** `ScoreTrendChart` in `HtmlAuditPage.jsx` — a plain inline SVG line chart (no charting library) plotting Performance score over time for one website, built from the already-stored `score`/`createdAt` fields on `listAudits()` results (no extra query). Single series, so no legend is needed (the chart title names it); the line uses the app's own `--color-primary` token rather than a fixed hex, so it follows whichever theme (including dark mode) is active. Shows automatically on the detail page once a site has 2+ runs, and on the landing page once a website filter is selected.

A run often takes about a minute (two PSI jobs in parallel). Use ProcessingModal.

## Get a PageSpeed Insights API key

There is no separate “Lighthouse API” signup. HTML uses Google’s **PageSpeed Insights API**.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or select a project (free; billing is not required for the default quota).
2. Enable **PageSpeed Insights API**: [API library](https://console.cloud.google.com/apis/library/pagespeedonline.googleapis.com). Same project as the key.
3. Create an API key: [Credentials](https://console.cloud.google.com/apis/credentials) → **Create credentials** → **API key**.
4. **Application restrictions:** None. Do not use HTTP referrers (Vault is server-side) and do not lock a Railway IP.
5. **API restrictions:** “Don’t restrict key”, **or** Restrict key with **PageSpeed Insights API** ticked. Enabling the API in the Library is not enough if the key is restricted to other APIs — that returns **API_KEY_SERVICE_BLOCKED** (“Requests to this API are blocked”).
6. Railway: variable name **`PAGESPEED_API_KEY`** on the **Vault web** service (not Postgres). No quotes around the value. Redeploy after adding it.

Google’s getting-started page (includes **Get a Key**): [PageSpeed Insights API](https://developers.google.com/speed/docs/insights/v5/get-started).
