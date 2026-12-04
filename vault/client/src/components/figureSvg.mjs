// Figures in chat replies (docs/chat-figures.md): the model draws an SVG in a ```svg block using the theme's colour names;
// these helpers read it and swap the names for the person's theme colours, so it can be shown as a plain <img> (nothing in it runs).

const MAX_CHARS = 150000;

const COLOR_KEYS = {
  '--color-bg': 'bg', '--color-surface': 'surface', '--color-border': 'border', '--color-primary': 'primary',
  '--color-on-primary': 'onPrimary', '--color-text': 'text', '--color-muted': 'muted',
};
const CHART_KEYS = {
  '--chart-1': 'c1', '--chart-2': 'c2', '--chart-3': 'c3', '--chart-4': 'c4', '--chart-gain': 'gain', '--chart-loss': 'loss',
  '--chart-warn': 'warn', '--chart-neutral': 'neutral', '--chart-grid': 'grid', '--chart-ink': 'ink',
};

/** { '--color-text': '#1A1A1A', ... } for one theme object from themes.js. */
export function themeColors(theme) {
  const out = {};
  for (const [name, key] of Object.entries(COLOR_KEYS)) if (theme?.[key]) out[name] = theme[key];
  for (const [name, key] of Object.entries(CHART_KEYS)) if (theme?.chart?.[key]) out[name] = theme.chart[key];
  if (!out['--color-on-primary']) out['--color-on-primary'] = '#FFFFFF';
  return out;
}

/** Replace every var(--name) / var(--name, fallback) with the theme colour; an unknown name uses its fallback or the text colour. */
export function resolveFigureColors(svg, colors) {
  return String(svg).replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)/g, (m, name, fallback) => (
    colors[name] || (fallback && fallback.trim()) || colors['--color-text'] || '#888888'
  ));
}

function decodeEntities(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
}

/**
 * Read the text of a ```svg block.
 * state: 'ready' (a whole <svg>…</svg>), 'drawing' (still arriving), 'invalid' (show it as code instead).
 */
export function readFigure(code, { streaming = false } = {}) {
  const text = String(code || '');
  if (text.length > MAX_CHARS) return { state: 'invalid' };
  const start = text.search(/<svg[\s>]/i);
  const end = text.toLowerCase().lastIndexOf('</svg>');
  if (start === -1 || end === -1 || end < start) return { state: streaming ? 'drawing' : 'invalid' };
  let svg = text.slice(start, end + 6);
  // an <img> only draws an SVG that names its namespace
  if (!/^<svg[^>]*\sxmlns=/i.test(svg)) svg = svg.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(svg);
  return { state: 'ready', svg, title: t ? decodeEntities(t[1]).trim() : '' };
}

export const svgDataUrl = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
