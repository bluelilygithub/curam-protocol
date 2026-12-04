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
| `columns` | one value per category or period (several series → grouped) | `ColumnChart` |
| `grouped` | 2-4 series side by side | `GroupedColumns` |
| `trend` | values over time, 1-6 lines (several: one line each with a legend, lines 5-6 dashed) | `AreaTrend` |
| `breakdown` | parts of a whole (all above 0; past 12 the smallest merge into Other) | `DonutChart` |
| `gainloss` | changes up or down, signed figures (past 30 the largest are kept) | `DivergingBars` |
| `stats` | up to 6 headline figures (two per row) | `StatTile` |

- **One catalog:** `client/src/components/charts/answerCharts.mjs`. `CHART_TYPES` (use, field limits, one example each);
  `chartGuidance()` writes the model's instructions from it; `checkChart()` / `readChart()` check what the model wrote; `formatValue()`
  words numbers (`number`, `percent`, `money` with a currency code, compact on axes from 10,000). The server loads it with `import()`
  (`server/prompts/chatFigures.js` `guidance()`, Node 20 cannot `require` an ES module), so instructions and checks cannot drift.
  Test `node client/src/components/charts/answerCharts.test.mjs` (every example passes its own checks and appears in the instructions).
- **Drawing:** `client/src/components/charts/AnswerChart.jsx`; "Drawing a chart…" while it streams; a block that fails the checks
  after the reply finishes is shown as code. Unknown extra fields are ignored; a wrong known field fails the chart.
- **Size never refuses a chart (2026-12-04):** a type's `max` is what reads well; more is shortened by `fit()` (trend thinned evenly keeping first and last, breakdown smallest merged into Other, gainloss largest kept, columns thinned, extra series or tiles left off), long text cut with an ellipsis, and a "Shortened to fit: …" line says what was cut. Only broken data (missing title or source, too few labels, values not lining up, text where a number goes) is refused. `columns` with several series draws as `grouped` and the reverse.
- **Gemini tool round (2026-12-04):** `routes/chat.js` sends Gemini whole `contents` with `generateContentStream`, not `startChat`: the old SDK's chat drops the thought signatures and search parts Gemini 3 needs replayed and sends tool answers as role `function` (refused). The model's turn is rebuilt from the raw stream chunks; web search with functions needs `toolConfig.includeServerSideToolInvocations`. Checked against gemini-3.5-flash, gemini-3-flash-preview and gemini-3.1-pro-preview by script; not yet seen in the Vault screen.
- **Adding a type:** one entry in `CHART_TYPES` (its example must pass `checkChart`) and its drawing in `AnswerChart.jsx`.
- **Where the numbers come from (phase 1):** only the conversation (the person's messages, files, web results, notes when on) or
  well-established facts; the model is told never to invent figures, and `source` is required. Charts from Vault's own data (Finance,
  Shares) need a safe per-tool data fetch for chat: phase 2, not built.
- Seen locally 2026-12-04 with claude-sonnet-5-5: breakdown (population by state), grouped (cafe quarters, dark theme), gainloss
  (share moves), trend (website visitors; the kit thins month labels unevenly), stats (loan); no chart for a question without
  numbers; Eisenhower matrix still a figure.

## Charts from your Finance and Shares data (phase 2, added 2026-12-04)

With figures and charts on, chat can read the person's **own** Finance books and share portfolio and chart them ("how have my income
and expenses gone this year?", "where is my money going?", "how are my shares doing?"). Module `server/services/chatData/index.js`,
test `node server/services/chatData/chatData.test.js`.

- **Two read-only tools**, each with a fixed list of views (no free queries, no user id the model could change):
  - `vault_finance`: `income_expenses`, `bank_balance`, `gst_quarters` (fixed windows, as the Finance Charts tab); `profit_loss`,
    `expenses_by_category`, `sales_by_client`, `purchases_by_supplier` (`from`/`to`, default this financial year to today, at most six
    years). Read through `routes/finance.js` `runReport`, the in-process report runner the FY pack uses, so the numbers are the
    Finance reports' own.
  - `vault_shares`: `allocation`, `returns`, `today`, `value_over_time` (`range` 7d/30d/90d/12m/fy/all, default 90d). Read through
    `services/sharesChartData.getChartData`, what the Shares Charts tab calls (it fetches the same live index quotes the tab does).
    When holdings exist but no prices come back, the result says so, so the model does not call it an empty portfolio.
- **Who gets them:** only with `chatFigures` on, and each only with the `finance` / `shares` feature (admins always). Not in voice mode
  or Student cards; only on the Anthropic and Gemini paths (never DeepSeek or Ollama, which are not told about them either).
  Accountant logins never reach chat. Every call uses the signed-in id.
- **Results are trimmed** for a chart: at most 12 rows (the rest summed as "Other (n)"), at most 60 points over time, AUD.
- **The tool round** in `routes/chat.js` is shared with the card tools (`runChatToolCalls`): one round, at most two data calls per reply,
  results in call order; a reply that read data gets up to 4,096 tokens for its follow-up (cards keep 1,024).
- The model is told to use only the numbers the tool returned, put "Your Vault Finance data" / "Your Vault Shares data" and the period
  in the chart's source, say plainly when nothing came back, and never give buy/sell/hold advice.
- **Seen locally 2026-12-04** (claude-sonnet-5-5, test books seeded through the Finance API): income vs expenses by month, expenses by
  category and revenue by client, each matching the Finance report to the cent. Shares: the four views ran on the real portfolio code
  with stand-in quotes (no market-data keys locally, so the values were not meaningful); in chat with no prices the model said 6
  holdings were found but no prices were available, and drew nothing. Not seen with real share prices; Gemini not tried.

**Fix 2026-12-04 (first live use):** charts from real books showed as a JSON block. The data tools return up to 12 rows (24 for share
returns and day moves) but `breakdown` took 8 and `gainloss` 12, so a real expense list or portfolio failed the checks. Limits now
fit (breakdown 12, gainloss 24, labels 60 characters), `chatData.test.js` fails if the tools' caps outgrow the catalog, and a chart that
still fails shows "This chart could not be drawn (reason)" above its data.
