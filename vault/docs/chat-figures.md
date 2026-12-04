# Figures in answers (chat)

Added 2026-12-04. When a picture makes an answer clearly easier to understand (a framework or 2x2 matrix, a curve, a process, a cycle,
a timeline, a hierarchy, a comparison), the chat model draws a labelled figure in its reply, below the explanation it illustrates.
Example: "Describe the Dunning-Kruger effect" gets the explanation and then a chart of perceived against actual ability by quartile;
"Explain the Eisenhower matrix" gets the four labelled quadrants. Ordinary answers ("What is the capital of France?") get none.

Feature flag **`chatFigures`**, shown as **Figures in answers** in Settings → Feature Access, lifecycle `preview`, off for members by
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
