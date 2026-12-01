# Design Lifter

Reads the design system of a website the owner likes and (in later milestones) writes it out as a portable `design.md`, then builds example pages in that style. **Code measures, the AI describes, the person judges**: tokens come from the rendered page, never from a model.

Built milestone by milestone from **`docs/design-lifter-brief.md`** (M1 to M6). Flag `designLifter`, lifecycle `preview`, **off by default** (so admin-only in practice). Route `/design-lifter`, nav entry in Web & SEO, API `/api/design-lifter`.

## Status

| Milestone | State |
|---|---|
| M1 Capture | Done (2026-12-01): site capture job, screenshot upload, design list, rename, delete to the recycle bin |
| M2 Tokens and design.md | Not started |
| M3 Homepage builder | Not started |
| M4 Internal pages and images | Not started |
| M5 GitHub and Plans | Not started |
| M6 Help and docs | Not started (the (i) box exists; no tour or guide chat yet) |

## How capture works (M1)

**From a site.** `POST /designs/from-url { url, pages, name? }`. The homepage is normalised and checked with `checkSsrf`; up to 4 internal pages (full addresses or paths such as `/about`) must be on the same registrable domain (`registrableDomain` from `services/dnsLookup/whoHosts.js`, so `shop.example.com.au` counts as the same site as `www.example.com.au`). The route answers 202 with the design id and the job runs in the background (`services/designLifter/jobs.js`, on the Geo-check pattern):

- one site capture at a time server-wide (each is a Chromium); at most 10 an hour per person;
- one browser per design; each page is opened once at 1440 x 900, then resized to 390 x 844 (`capture.js`). At each width it scrolls through (Geo-check's `scrollThrough`), waits for `document.fonts.ready` (5 s cap), runs the style collector and takes a full-page JPEG (cut at 8000 px, like Geo-check);
- a cookie banner is clicked away when a simple rule finds it (OneTrust and Cookiebot ids, or an Accept / Agree / OK / Got it button inside something whose id or class says cookie, consent or gdpr). Nothing harder than that;
- the browser context uses `guardContext` from `restyle/renderPage.js` (every request checked with `checkSsrf`; final address checked again). Unlike `renderPage`, **fonts load** (we are measuring type); video and sound do not;
- a failed internal page is kept as a capture row with a plain error and the design still finishes; a failed homepage fails the design. Playwright's own messages (which repeat the address and call log) never reach the person;
- the homepage's text samples (headline, subhead, button label, first paragraph of 60+ characters) are kept in `dl_designs."textSamples"`, each at most 160 characters. Nothing longer is stored.

**From screenshots.** `POST /designs/from-screenshots` (multipart `files`, 1 to 10, 10 MB each). Each file is checked with `sharp(...).metadata()` and must really be PNG, JPEG or WebP. Stored straight away; status `ready`. Values read from them later (M2) will be marked estimated. Before upload the browser shrinks each picture (`client/src/pages/designLifter/compressScreenshot.js`): at most 1600 px wide, high-quality WebP, the original kept when that is not smaller or the browser cannot read it. Four high-resolution 2880 px python.org screenshots went from 5.9 MB to 1.2 MB in about 3 seconds. The page shows the shared ProcessingModal with a step per picture and the upload percentage (`api.postForm` with `onUploadProgress`, which uses XHR because fetch cannot report upload progress). Before this, four 5 MB PNGs took about 5 minutes to upload with only a button label as feedback.

**The style collector** (`services/designLifter/collector.js`, runs inside the page): colours (background, text, border) with area weights, normalised through a canvas to `#rrggbb` / `rgba()`; text styles by role (h1-h6, nav, button, small, body) with character counts; spacing, radius, shadow, transition and animation values with counts; centred containers and grid column counts; `@font-face` families with the hosts their files come from, plus the font files the page downloaded and the families that loaded; `(min|max)-width` media queries (em and rem as 16 px) from readable sheets (cross-origin sheets counted in `blockedSheets`); component candidates (header, nav, hero, up to 6 distinct buttons as filled or outline, up to 3 card groups of 3+ like siblings, up to 4 inputs, footer) with page-coordinate boxes and computed styles. `<html>` and `<body>` are included (the page background usually lives there) but never count as the hero. The hero rule is simple (first element at least 90% of the window wide and 250 px tall, starting below the header and above the fold) and gets it wrong on some sites (python.org's real hero is inside its header): the Captures overlay shows what was found.

## Data

- `dl_designs`: one per source (`sourceKind` `url` or `screenshots`), `status` (`pending`, `capturing`, `measuring`, `analysing`, `ready`, `failed`), `stage`, `progress`, and the M2 columns already in place (`tokens`, `analysis`, `fontSwaps`, `designMd`, `tokensCss`). A restart marks anything still running as failed (`server/db.js`).
- `dl_captures`: one per page per width, or one per uploaded screenshot; `computed` holds the collector output; the picture is an attachment (`entityType` `dl-capture`, folder `design-lifter-<designId>`), so it counts toward the person's 500 MB. A full space fails the capture with a plain message.
- **Ids are integers** (SERIAL), not the UUIDs the brief sketched: `attachments."entityId"` is an INTEGER and every other Vault tool uses SERIAL ids. The later tables (`dl_projects`, `dl_pages`, `dl_page_versions`, `dl_assets`) should follow suit.

## API (M1)

`GET /config` (is the browser installed), `GET /designs?search=`, `POST /designs/from-url`, `POST /designs/from-screenshots`, `GET /designs/:id/status` (polled every 2 s by the page), `GET /designs/:id` (captures without the raw collector output, but with each component's kind and box for the overlay), `PATCH /designs/:id` (rename), `DELETE /designs/:id` (recycle bin, refused while running), `GET /captures/:id/image`. Every query filters on `"userId"`; another person's id answers 404. No model calls yet, so no `aiLimiter`; it goes on the model routes in M2, never on the status route.

## Recycle bin

Kind `design-lifter-design` (`services/recycleBin/adapters/designLifter.js`): the design and its captures. The screenshots stay on disk while it waits and are removed by `discard`. When projects arrive (M3) they must travel in the same payload.

## Page

`client/src/pages/DesignLifterPage.jsx`: the tool menu (`ToolSidebar`), the job screen (`JobStart`, two jobs so far) with Recent designs under it, Capture a site, From screenshots, Your designs (search, rename, inline delete with Undo), and the design view (progress while it runs; the screenshots at both widths with a switch that draws the measured component boxes over them). Screenshots are fetched with the sign-in and shown from object URLs (the Geo-check pattern). Icon `designLifter` (Lucide Pipette).

## Tests

- `node server/services/designLifter/collector.test.js`: the real capture in Chromium against three offline fixture pages (`fixtures/light.html`, `dark.html`, `plain.html`). Skips when Chromium is missing.
- `DATABASE_URL=... node server/routes/designLifter.db.test.js`: the job with a fake browser, same-site and private-address refusals, screenshots (real pictures only, at most 10), ownership (404 for another person), rename, recycle bin delete / restore / delete forever.

## Known limits

- Sites that block headless browsers or hide behind a cookie wall: the capture may measure the wall. The Captures tab shows what was seen.
- Sites that refuse automated browsers outright. Many shared hosts (SiteGround is a confirmed case, 2026-12-01) drop the connection for headless browsers and for visits from data-centre addresses such as Railway. python.org captured fine on Railway, so Railway itself works. The capture stops after the homepage with one plain message, and the page opens a dialog (CaptureFailedDialog in DesignLifterPage.jsx) that explains this and offers "Use screenshots instead". Design Lifter does not try to get round the refusal: no other browser identity, no stealth browser (Camoufox was considered and declined). The fix is screenshots, or whoever runs the site loosening its bot protection.
- One capture at a time server-wide; a second person gets "try again in a few minutes".
- Pages behind a sign-in cannot be captured (by design).
