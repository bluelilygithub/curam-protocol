// Line drawings for the panel tiles and buttons. Edge icons are drawn from the real profile shapes (PROFILES), so a new
// profile gets an accurate icon with no extra work. The rest are small hand-drawn glyphs (this app has no icon library).
import { profile, T, type EdgeId } from './geometry';

const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke' } as const;

/** The profile's true cross-section: the slab to the left, the edge on the right. */
export function ProfileIcon({ id }: { id: EdgeId }) {
  const pts = profile(id), maxD = Math.max(T + 4, ...pts.map((p) => p.d));
  const poly = [[-42, 0], ...pts.map((p) => [p.o, p.d]), [-42, T]].map(([o, d]) => `${o},${d}`).join(' ');
  return (
    <svg viewBox={`-44 -3 50 ${maxD + 6}`} width={40} height={28} preserveAspectRatio="xMidYMid meet" aria-hidden>
      <polygon points={poly} {...line} fill="rgba(0,0,0,0.04)" />
    </svg>
  );
}

/** A benchtop corner in plan with the given radius (0, 50, 300 mm), scaled to the icon. */
export function CornerIcon({ radius }: { radius: number }) {
  const r = radius === 0 ? 0 : radius <= 50 ? 5 : 16;
  return (
    <svg viewBox="0 0 32 32" width={28} height={28} aria-hidden>
      <path d={`M6 28 V${6 + r} ${r ? `A${r} ${r} 0 0 1 ${6 + r} 6` : ''} H28`} {...line} />
    </svg>
  );
}

export function TemplateIcon({ kind }: { kind: 'island' | 'studio' }) {
  return (
    <svg viewBox="0 0 48 32" width={48} height={32} aria-hidden>
      {kind === 'island'
        ? <path d="M4 10 L12 4 H44 L36 10 Z M4 10 V12 H36 V10 M36 12 V28 L44 22 V4 M36 10 L44 4" {...line} />
        : <path d="M6 12 L16 6 H42 L32 12 Z M6 12 V15 H32 V12 M32 15 L42 9 V6 M10 15 V28 H30 V15 M30 28 L40 22 V10" {...line} />}
    </svg>
  );
}

/** A swatch for the finish: honed is flat, polished has a highlight. */
export function FinishIcon({ polished }: { polished: boolean }) {
  return (
    <svg viewBox="0 0 40 16" width={40} height={16} aria-hidden>
      <defs><linearGradient id={`g${polished}`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#d9d6d1" /><stop offset={polished ? 0.45 : 1} stopColor={polished ? '#ffffff' : '#d9d6d1'} /><stop offset="1" stopColor="#cfcbc5" />
      </linearGradient></defs>
      <rect x="1" y="1" width="38" height="14" fill={`url(#g${polished})`} stroke="#c9c4bd" strokeWidth="0.8" />
    </svg>
  );
}

const GLYPHS: Record<string, string> = {
  daylight: 'M8 3v1.5M8 11.5V13M3 8h1.5M11.5 8H13M4.5 4.5l1 1M10.5 10.5l1 1M4.5 11.5l1-1M10.5 5.5l1-1M8 6a2 2 0 1 0 0 4a2 2 0 1 0 0-4',
  evening: 'M6 3h4l1 4H5zM8 7v3M5 13h6M3 13l2-3h6l2 3',
  raking: 'M6 3h4v3l-1 2H7L6 6zM7 8v2h2V8M5 13l3-3l3 3',
  low: 'M11 10a4 4 0 0 1-5-6a4.5 4.5 0 1 0 5 6z',
  front: 'M4 4h8v8H4z',
  corner: 'M8 2l5 3v6l-5 3l-5-3V5zM8 8l5-3M8 8v6M8 8L3 5',
  edge: 'M7 3a4 4 0 1 0 0 8a4 4 0 1 0 0-8M10 10l3 3M5 7h4M7 5v4',
  top: 'M3 3h10v10H3zM8 3v10M3 8h10',
  fit: 'M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3',
  rotL: 'M4 8a4 4 0 1 0 1.2-2.8M4 3v2.5h2.5',
  rotR: 'M12 8a4 4 0 1 1-1.2-2.8M12 3v2.5H9.5',
  centre: 'M8 3a5 5 0 1 0 0 10a5 5 0 1 0 0-10M8 1v3M8 12v3M1 8h3M12 8h3',
  link: 'M7 9l2-2M6 7L4.5 8.5a2 2 0 0 0 3 3L9 10M10 9l1.5-1.5a2 2 0 0 0-3-3L7 6',
  book: 'M3 3h10v10H3zM8 3v10',
  copy: 'M6 6h7v7H6zM9 3h6v6M9 6V3h3l3 3v6',
  pdf: 'M4 3h5l3 3v7H4zM8 3v3h3M6 9h4M6 11h3',
  email: 'M2 4h12v8H2zM2 5l6 4l6-4',
  tour: 'M8 2a4 4 0 0 0 0 8M8 6a2 2 0 1 0 0 4a2 2 0 1 0 0-4M3 3l10 10M13 3L3 13',
  info: 'M8 2a6 6 0 1 0 0 12a6 6 0 1 0 0-12M8 7v4M8 5v.5',
  decor: 'M5 2h6l-.5 4a2.5 2.5 0 0 1-5 0zM8 8.5v5M5.5 14h5',
  chat: 'M2 4h12a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H8l-4 3v-3H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M5 8h6M5 10h4',
};
export function Glyph({ name, size = 14 }: { name: keyof typeof GLYPHS; size?: number }) {
  return <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden><path d={GLYPHS[name]} {...line} /></svg>;
}
