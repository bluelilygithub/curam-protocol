import React, { useMemo, useState } from 'react';
import useSettingsStore from '../store/settingsStore';
import { themes } from '../themes';
import { useIcon } from '../providers/IconProvider';
import CodeBlock from './CodeBlock';
import Dialog from './Dialog';
import { readFigure, themeColors, resolveFigureColors, svgDataUrl } from './figureSvg.mjs';

// A figure the model drew in its reply (```svg block, docs/chat-figures.md). Shown as an <img>, so nothing inside it can run;
// its colour names become the current theme's colours and change with the theme. "Open larger" shows the same <img> in the shared Dialog,
// never the Artifacts panel, whose frame can run scripts.
export default function ChatFigure({ code, streaming }) {
  const [open, setOpen] = useState(false);
  const theme = useSettingsStore((s) => s.theme);
  const getIcon = useIcon();
  const fig = useMemo(() => readFigure(code, { streaming }), [code, streaming]);
  const svg = useMemo(
    () => (fig.state === 'ready' ? resolveFigureColors(fig.svg, themeColors(themes[theme] || themes['warm-sand'])) : null),
    [fig, theme]
  );

  if (fig.state === 'invalid') return <CodeBlock language="svg" code={String(code || '').replace(/\n$/, '')} />;
  if (fig.state === 'drawing') {
    return (
      <div
        className="not-prose my-4 flex items-center gap-2 rounded-xl border px-4 py-6 text-xs"
        style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-muted)' }}
      >
        {getIcon('loader', { size: 12, className: 'animate-spin motion-reduce:animate-none' })}
        Drawing a figure…
      </div>
    );
  }
  return (
    <figure
      className="not-prose my-4 rounded-xl border p-3"
      style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
    >
      <img src={svgDataUrl(svg)} alt={fig.title || 'Figure'} className="block w-full h-auto max-h-[560px] object-contain" />
      <figcaption className="mt-2 flex items-center gap-2 text-xs" style={{ color: 'var(--color-muted)' }}>
        <span className="flex-1">{fig.title}</span>
        <button
          onClick={() => setOpen(true)}
          className="flex items-center gap-1 h-6 px-2 rounded-md font-medium hover:opacity-70 transition-opacity duration-200"
          style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-primary)' }}
          title="Show this figure larger"
        >
          {getIcon('external-link', { size: 10 })}
          Open larger
        </button>
      </figcaption>
      {open && (
        <Dialog title={fig.title || 'Figure'} size="2xl" surface="surface" onClose={() => setOpen(false)}>
          <img src={svgDataUrl(svg)} alt={fig.title || 'Figure'} className="block w-full h-auto max-h-[80vh] object-contain" />
        </Dialog>
      )}
    </figure>
  );
}
