import React, { useEffect } from 'react';
import Tooltip from '../../components/Tooltip';
import { loadGoogleFontPreview } from '../fonts/loadGoogleFontPreview';

// Design Lifter's Overview tab: the design's tokens drawn as swatches, a type specimen in the (swapped) Google Fonts, a spacing ruler,
// corner and shadow samples, layout and motion, and the font swap notes. ⚠️ marks every value when the tokens were estimated from pictures.

const CARD = { borderColor: 'var(--color-border)', background: 'var(--color-surface)' };
const SAMPLE = 'The quick brown fox jumps over the lazy dog';
// the database (JSONB) does not keep key order, so the display order is fixed here
const ROLE_ORDER = ['background', 'surface', 'text', 'muted', 'primary', 'primary-contrast', 'accent', 'border'];
const SCALE_ORDER = ['display', 'h1', 'h2', 'h3', 'h4', 'body', 'small'];
const RADIUS_ORDER = ['sm', 'md', 'lg'];
const TEXT_ROLES = new Set(['text', 'muted', 'primary', 'primary-contrast', 'accent']); // colours used for text or on text: contrast matters
const ordered = (obj, order) => Object.entries(obj || {}).sort(([a], [b]) => {
  const [i, j] = [order.indexOf(a), order.indexOf(b)];
  return (i < 0 ? 99 : i) - (j < 0 ? 99 : j) || a.localeCompare(b);
});

function contrastBadge(ratio) {
  if (ratio == null) return null;
  const [label, colour, tip] = ratio >= 7 ? ['AAA', '#16a34a', 'Passes WCAG AAA for body text (7:1 or more).']
    : ratio >= 4.5 ? ['AA', '#16a34a', 'Passes WCAG AA for body text (4.5:1 or more).']
      : ratio >= 3 ? ['AA large', '#f59e0b', 'Only passes for large text (3:1 or more); too low for body text.']
        : ['low', '#ef4444', 'Below 3:1: too low for text.'];
  return (
    <Tooltip text={`${ratio}:1. ${tip}`}>
      <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ background: colour, color: '#fff' }}>{ratio}:1 {label}</span>
    </Tooltip>
  );
}

function Section({ title, tip, children }) {
  return (
    <section className="rounded-2xl border p-4 space-y-3" style={CARD}>
      <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>
        {tip ? <Tooltip text={tip}><span>{title}</span></Tooltip> : title}
      </h3>
      {children}
    </section>
  );
}

export default function TokenOverview({ tokens, swaps }) {
  const t = tokens;
  const est = t.method === 'estimated';
  const mark = est ? ' ⚠️' : '';
  const heading = t.typography.fonts.heading;
  const body = t.typography.fonts.body;
  useEffect(() => { loadGoogleFontPreview(heading.family); loadGoogleFontPreview(body.family); }, [heading.family, body.family]);
  const fontOf = (key) => (['body', 'small'].includes(key) ? body : heading);
  const page = t.colors.background.value;
  const ink = (t.colors.text || {}).value || '#111';

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
      <Section title={`Colours${mark}`} tip={est ? 'Estimated from the pictures by the AI: check them against the source.' : 'Measured from the pages, ranked by how much of the page each covers. Contrast is against the background (primary-contrast against primary).'}>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {ordered(t.colors, ROLE_ORDER).map(([role, c]) => (
            <div key={role} className="space-y-1">
              <div className="h-14 rounded-lg border" style={{ background: c.value, borderColor: 'var(--color-border)' }} />
              <div className="text-xs font-medium" style={{ color: 'var(--color-text)' }}>{role}</div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <code className="text-[11px]" style={{ color: 'var(--color-muted)' }}>{c.value}</code>
                {TEXT_ROLES.has(role) ? contrastBadge(c.contrast) : null}
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section title={`Type${mark}`} tip={`Scale ratio ${t.typography.ratio}. Shown in the free Google Fonts the pages will use.`}>
        <p className="text-xs" style={{ color: 'var(--color-muted)' }}>
          Headings: <strong>{heading.family}</strong>{heading.swappedFrom ? ` (instead of ${heading.swappedFrom})` : ''} · Body: <strong>{body.family}</strong>{body.swappedFrom ? ` (instead of ${body.swappedFrom})` : ''} · ratio {t.typography.ratio} · line height {t.typography.lineHeight.heading} / {t.typography.lineHeight.body}
        </p>
        <div className="rounded-lg p-3 space-y-2 overflow-x-auto" style={{ background: page, color: ink }}>
          {ordered(t.typography.scale, SCALE_ORDER).map(([key, size]) => {
            const f = fontOf(key);
            return (
              <div key={key} className="flex items-baseline gap-3 whitespace-nowrap">
                <span className="text-[10px] w-16 shrink-0 font-mono opacity-70">{key} {size}px</span>
                <span style={{ fontFamily: `"${f.family}", ${f.fallback}`, fontSize: size, lineHeight: ['body', 'small'].includes(key) ? t.typography.lineHeight.body : t.typography.lineHeight.heading, fontWeight: ['body', 'small'].includes(key) ? t.typography.weights.body : t.typography.weights.heading }}>
                  {['body', 'small'].includes(key) ? SAMPLE : 'Design that feels calm'}
                </span>
              </div>
            );
          })}
        </div>
      </Section>

      <Section title={`Spacing${mark}`} tip={`Base unit ${t.spacing.base}px; the steps the pages are built on.`}>
        <div className="space-y-1.5">
          {t.spacing.scale.map((v, i) => (
            <div key={v} className="flex items-center gap-3">
              <code className="text-[11px] w-20 shrink-0" style={{ color: 'var(--color-muted)' }}>--space-{i + 1}</code>
              <div className="h-3 rounded" style={{ width: Math.min(v, 400), background: 'var(--color-primary)' }} />
              <span className="text-xs" style={{ color: 'var(--color-text)' }}>{v}px</span>
            </div>
          ))}
        </div>
      </Section>

      <Section title={`Corners and shadows${mark}`}>
        <div className="flex flex-wrap gap-4">
          {ordered(t.radius, RADIUS_ORDER).filter(([k]) => k !== 'pill').map(([k, v]) => (
            <div key={k} className="text-center space-y-1">
              <div className="w-16 h-16 border-2" style={{ borderRadius: v, borderColor: 'var(--color-primary)' }} />
              <div className="text-[11px]" style={{ color: 'var(--color-muted)' }}>{k} {v}px</div>
            </div>
          ))}
          {ordered(t.shadow, ['sm', 'md', 'lg']).map(([k, v]) => (
            <div key={k} className="text-center space-y-1">
              <div className="w-24 h-16 rounded-lg" style={{ boxShadow: v, background: page }} />
              <div className="text-[11px]" style={{ color: 'var(--color-muted)' }}>shadow {k}</div>
            </div>
          ))}
          {!Object.keys(t.shadow || {}).length && <p className="text-xs self-center" style={{ color: 'var(--color-muted)' }}>No shadows: the design is flat.</p>}
        </div>
      </Section>

      <Section title={`Layout and motion${mark}`}>
        <ul className="text-sm space-y-1" style={{ color: 'var(--color-text)' }}>
          <li>Content width {t.layout.container}px, gutter {t.layout.gutter}px, {t.layout.columns} columns</li>
          <li>Breakpoints {Object.entries(t.layout.breakpoints).map(([k, v]) => `${k} ${v}px`).join(', ')}{t.layout.breakpointsGuessed && <Tooltip text="The site's own breakpoints could not be read, so common defaults are used."><span style={{ color: '#f59e0b' }}> ⚠️ defaults</span></Tooltip>}</li>
          <li>Transitions {t.motion.duration}ms, {t.motion.easing}</li>
        </ul>
      </Section>

      <Section title="Font swaps" tip="Fonts that are not free Google Fonts are swapped for the closest one, so the pages can use them anywhere.">
        {swaps && swaps.length ? (
          <ul className="text-sm space-y-2" style={{ color: 'var(--color-text)' }}>
            {swaps.map((s) => (
              <li key={s.role}><strong>{s.role}</strong>: {s.from} → <strong>{s.to}</strong>. <span style={{ color: 'var(--color-muted)' }}>{s.reason}{s.alternatives && s.alternatives.length ? ` Also close: ${s.alternatives.join(', ')}.` : ''}</span></li>
            ))}
          </ul>
        ) : <p className="text-sm" style={{ color: 'var(--color-muted)' }}>None: the fonts are already free Google Fonts.</p>}
      </Section>
    </div>
  );
}
