# Figures and charts in answers (chat)

Added 2026-12-04. When a picture makes an answer clearly easier to understand (a framework or 2x2 matrix, a curve, a process, a cycle,
a timeline, a hierarchy, a comparison), the chat model draws a labelled figure in its reply, below the explanation it illustrates.
Example: "Describe the Dunning-Kruger effect" gets the explanation and then a chart of perceived against actual ability by quartile;
"Explain the Eisenhower matrix" gets the four labelled quadrants. Ordinary answers ("What is the capital of France?") get none.

Feature flag **`chatFigures`**, shown as **Figures and charts in answers** (charts added 2026-12-04, same flag) in Settings → Feature Access, lifecycle `preview`, off for members by
default (admins always have it).

## Why the chat model draws it, not an image model

Image models (FAL etc.) cannot place exact text, and the owner's house style forbids text in AI images, so they cannot carry labels.
The chat model writes the figure as SVG in the same reply, so its labels match the text word for word. No extra paid call, no image
model, nothing to set up. Quality follows the chat model: Claude does this well; weaker models draw weaker figures.

## How it works

| Part | File |
|---|---|
| The instruction to the model (when to draw, size, labels, colour names, what is not allowed) | `server/prompts/chatFigures.js` (`GUIDANCE`) |
| Added to the uncached tail block of the system prompt when the person has the flag; not in Talk it through (voice) or Student cards | `server/routes/chat.js` (`buildSystemPrompt(..., figures)`) |
| A ```` ```svg ```` block in a reply is drawn as a figure instead of shown as code | `client/src/components/MessageBubble.jsx` (`markdownComponents`) |
| The figure: "Drawing a figure…" while it streams in, then the picture, its `<title>` as the caption, **Open larger** (shared `Dialog`) | `client/src/components/ChatFigure.jsx` |
| Reading the block, swapping colour names for the theme's colours, the image URL | `client/src/components/figureSvg.mjs`, test `node client/src/components/figureSvg.test.mjs` |

- **Colours.** The model may only use `var(--color-text|muted|border|primary)` and `var(--chart-1..4|gain|loss)`. The client replaces
  them with the current theme's values (`themes.js`), so a figure follows light and dark themes and changes when the theme changes.
- **Safety.** The figure is shown as an `<img>` with a `data:` URL, so scripts, links and external files in it never run or load. "Open
  larger" uses the same `<img>` in the shared `Dialog`, never the Artifacts panel (its iframe runs scripts with same-origin access).
- **Saved with the message.** The figure is part of the reply's text, so it shows again when the chat is reopened. Save to Notes, Save
  as Markdown and the Artifact button keep it as SVG code (Notes does not draw it).
- A block that is not a complete `<svg>…</svg>` once the reply has finished, or is over 150,000 characters, is shown as code as before.

## Known limits

- The model decides when a figure helps; it can occasionally skip one that would help, or add one that is not needed.
- Label placement is the model's: small misalignments happen (seen once on the Eisenhower test: column headings set slightly right).
- With the flag off, a ```` ```svg ```` block is shown as code, as before.

## Charts (added 2026-12-04)

When real numbers are central to an answer, the model writes them in a ```` ```chart ```` block (one JSON object) and Vault draws it
with the chart kit (`client/src/components/charts/`), in a `ChartCard` with title, one-line note and a **Source** line. Figures are for
ideas, charts for numbers; at most one chart per reply. The idea comes from OpenUI (thesysdev/openui): one catalog of allowed
components writes the model's instructions and checks its output. No OpenUI package is used.

| Type | For | Drawn with |
|---|---|---|
| `columns` | one value per category or period | `ColumnChart` |
| `grouped` | 2-4 series side by side | `GroupedColumns` |
| `trend` | one value over time | `AreaTrend` |
| `breakdown` | parts of a whole (all above 0) | `DonutChart` |
| `gainloss` | changes up or down, signed figures | `DivergingBars` |
| `stats` | 1-4 headline figures (two per row) | `StatTile` |

- **One catalog:** `client/src/components/charts/answerCharts.mjs`. `CHART_TYPES` (use, field limits, one example each);
  `chartGuidance()` writes the model's instructions from it; `checkChart()` / `readChart()` check what the model wrote; `formatValue()`
  words numbers (`number`, `percent`, `money` with a currency code, compact on axes from 10,000). The server loads it with `import()`
  (`server/prompts/chatFigures.js` `guidance()`, Node 20 cannot `require` an ES module), so instructions and checks cannot drift.
  Test `node client/src/components/charts/answerCharts.test.mjs` (every example passes its own checks and appears in the instructions).
- **Drawing:** `client/src/components/charts/AnswerChart.jsx`; "Drawing a chart…" while it streams; a block that fails the checks
  after the reply finishes is shown as code. Unknown extra fields are ignored; a wrong known field fails the chart.
- **Adding a type:** one entry in `CHART_TYPES` (its example must pass `checkChart`) and its drawing in `AnswerChart.jsx`.
- **Where the numbers come from (phase 1):** only the conversation (the person's messages, files, web results, notes when on) or
  well-established facts; the model is told never to invent figures, and `source` is required. Charts from Vault's own data (Finance,
  Shares) need a safe per-tool data fetch for chat: phase 2, not built.
- Seen locally 2026-12-04 with claude-sonnet-5-5: breakdown (population by state), grouped (cafe quarters, dark theme), gainloss
  (share moves), trend (website visitors; the kit thins month labels unevenly), stats (loan); no chart for a question without
  numbers; Eisenhower matrix still a figure.
