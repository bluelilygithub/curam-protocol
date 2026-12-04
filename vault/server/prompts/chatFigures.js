'use strict';

// Figures and charts in answers (docs/chat-figures.md): told to the chat model when the person has the chatFigures flag.
// The client (client/src/components/ChatFigure.jsx) draws a ```svg block as a figure and swaps the colour names below for the theme's.
// The chart instructions are written from the chart catalog the browser also checks charts with (client/.../charts/answerCharts.mjs).

const path = require('path');
const { pathToFileURL } = require('url');
const { getLogger } = require('../middleware/requestContext');

const GUIDANCE = `FIGURES IN YOUR ANSWERS
This chat shows a figure you draw inside your reply. Add one ONLY when a picture makes the answer clearly easier to understand: a model or framework (for example a 2x2 matrix or four quadrants), a curve or the relationship between two things, a process or flow, a cycle, a timeline, a hierarchy, or a side-by-side comparison. Never add one to an ordinary answer, a short reply, a code answer, or when the person asked for no pictures, and never for numbers (those are charts, below). At most one figure per reply.

How to add it:
- Explain in words first, as you normally would. Then put the figure after the explanation it illustrates, in a fenced code block whose language is svg (\`\`\`svg ... \`\`\`).
- One complete <svg> element with xmlns="http://www.w3.org/2000/svg" and a viewBox about 720 wide (height to suit, usually 360 to 520). No width or height attributes.
- Its first child is <title> with a short caption; it is shown under the figure.
- The figure must carry the meaning: label every region, axis, step or point with the SAME names your text uses. Keep labels short; split longer ones over lines with <tspan>. Leave margin so nothing is cut off, and make sure no text overlaps another text or a line.
- Text: font-family="system-ui, sans-serif", font-size 13 to 18 (titles of regions may be bold), never below 12.
- Colours: use ONLY these names, written exactly like this, so the figure follows the person's light or dark theme: var(--color-text) for text and main lines, var(--color-muted) for secondary text and axes, var(--color-border) for gridlines and outlines, var(--color-primary) for the one thing to emphasise, var(--chart-1) var(--chart-2) var(--chart-3) var(--chart-4) for regions and series (filled regions behind text get fill-opacity between 0.12 and 0.3), var(--chart-gain) and var(--chart-loss) for good and bad. No other colours, and no rectangle filling the whole figure as a background (the page supplies it).
- Not allowed: <script>, on* attributes, <foreignObject>, <image>, links, external fonts or files, animation.
- In your text call it "the figure"; never mention SVG or code.`;

const CATALOG = path.join(__dirname, '../../client/src/components/charts/answerCharts.mjs');
let chartText = null;

/** Figure and chart instructions together. The catalog is an ES module (shared with the browser), so it is loaded with import(). */
async function guidance() {
  if (chartText === null) {
    try {
      chartText = (await import(pathToFileURL(CATALOG).href)).chartGuidance();
    } catch (err) {
      getLogger().error({ err: err.message }, '[chatFigures] chart catalog not loaded; figures only');
      return GUIDANCE;
    }
  }
  return `${GUIDANCE}

${chartText}`;
}

module.exports = { GUIDANCE, guidance };
