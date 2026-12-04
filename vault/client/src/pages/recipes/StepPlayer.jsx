import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useIcon } from '../../providers/IconProvider';
import Tooltip from '../../components/Tooltip';
import useToastStore from '../../store/toastStore';
import { ACTION_LABELS, buildPlayerSteps, formatClock } from './recipeSteps.mjs';

// One recipe step at a time, with a small animated drawing of the action (pan, pot, oven, board...). The drawings are plain
// SVG with CSS animations in the page, so there is no AI or server cost. They are the browser's own animations, so the same
// scenes could later be paused and stepped through frame by frame to make a video (server/services/htmlVideoRender.js).

const INK = 'var(--color-text)';
const FILL = 'var(--color-surface)';
const ACCENT = 'var(--color-primary)';
const FLAME = '#f59e0b';

const SCENE_CSS = `
.rsp-anim { transform-box: fill-box; }
.rsp-chop { animation: rsp-chop 0.7s ease-in-out infinite; transform-origin: center bottom; }
.rsp-piece { animation: rsp-piece 2.1s ease-out infinite; }
.rsp-stir { animation: rsp-stir 1.2s ease-in-out infinite; transform-origin: center top; }
.rsp-rise { animation: rsp-rise 1.8s ease-out infinite; }
.rsp-flicker { animation: rsp-flicker 0.5s ease-in-out infinite; transform-origin: center bottom; }
.rsp-hop { animation: rsp-hop 0.9s ease-in-out infinite; transform-origin: center bottom; }
.rsp-glow { animation: rsp-glow 1.6s ease-in-out infinite; }
.rsp-spin { animation: rsp-spin 4s linear infinite; transform-origin: center bottom; }
.rsp-twinkle { animation: rsp-twinkle 1.6s ease-in-out infinite; transform-origin: center; }
.rsp-pulse { animation: rsp-pulse 1.6s ease-out infinite; transform-origin: center; }
.rsp-enter { animation: rsp-enter 200ms ease-out; }
@keyframes rsp-chop { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-16px); } }
@keyframes rsp-piece { 0% { opacity: 0; transform: translateX(-8px); } 25%, 80% { opacity: 1; transform: translateX(0); } 100% { opacity: 0; } }
@keyframes rsp-stir { 0%, 100% { transform: rotate(-16deg); } 50% { transform: rotate(16deg); } }
@keyframes rsp-rise { 0% { opacity: 0; transform: translateY(0); } 25% { opacity: 0.9; } 100% { opacity: 0; transform: translateY(-22px); } }
@keyframes rsp-flicker { 0%, 100% { transform: scaleY(1); } 50% { transform: scaleY(0.72); } }
@keyframes rsp-hop { 0%, 100% { transform: translateY(0) rotate(0); } 40% { transform: translateY(-12px) rotate(-10deg); } }
@keyframes rsp-glow { 0%, 100% { opacity: 0.3; } 50% { opacity: 0.75; } }
@keyframes rsp-spin { to { transform: rotate(360deg); } }
@keyframes rsp-twinkle { 0%, 100% { opacity: 0; transform: scale(0.4); } 50% { opacity: 1; transform: scale(1); } }
@keyframes rsp-pulse { 0% { opacity: 0.6; transform: scale(1); } 100% { opacity: 0; transform: scale(1.6); } }
@keyframes rsp-enter { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
`;

const line = { stroke: INK, strokeWidth: 2.5, strokeLinecap: 'round', strokeLinejoin: 'round' };

function Flames({ heat, y = 112 }) {
  const count = { low: 1, medium: 2, high: 3 }[heat] || 0;
  if (!count) return null;
  const xs = { 1: [120], 2: [108, 132], 3: [98, 120, 142] }[count];
  return xs.map((x, i) => (
    <path key={x} className="rsp-anim rsp-flicker" style={{ animationDelay: `${i * 0.15}s` }}
      d={`M${x} ${y} c-6 -4 -6 -10 0 -17 c6 7 6 13 0 17 z`} fill={FLAME} />
  ));
}

function Steam({ xs, y }) {
  return xs.map((x, i) => (
    <path key={x} className="rsp-anim rsp-rise" style={{ animationDelay: `${i * 0.6}s` }}
      d={`M${x} ${y} q-5 -5 0 -10 q5 -5 0 -10`} fill="none" {...line} strokeWidth={1.8} opacity={0.6} />
  ));
}

function Scene({ action, heat }) {
  switch (action) {
    case 'prep':
      return (
        <>
          <rect x="45" y="92" width="150" height="12" rx="4" fill={FILL} {...line} />
          <ellipse cx="92" cy="82" rx="30" ry="10" fill={ACCENT} opacity={0.85} />
          {[0, 1, 2].map((i) => (
            <rect key={i} className="rsp-anim rsp-piece" style={{ animationDelay: `${i * 0.7}s` }}
              x={140 + i * 14} y="80" width="9" height="10" rx="2" fill={ACCENT} opacity={0.85} />
          ))}
          <g className="rsp-anim rsp-chop">
            <path d="M124 88 L124 50 L150 50 Q150 76 124 88 Z" fill={FILL} {...line} />
            <rect x="120" y="30" width="8" height="22" rx="3" fill={INK} />
          </g>
        </>
      );
    case 'mix':
      return (
        <>
          <path d="M60 64 H180 A60 40 0 0 1 60 64 Z" fill={FILL} {...line} />
          <ellipse cx="120" cy="64" rx="60" ry="7" fill={ACCENT} opacity={0.45} />
          <g className="rsp-anim rsp-stir">
            <line x1="120" y1="8" x2="120" y2="40" {...line} />
            <path d="M120 40 C106 46 108 66 120 68 C132 66 134 46 120 40 M120 40 C113 48 114 62 120 66 C126 62 127 48 120 40" fill="none" {...line} strokeWidth={2} />
          </g>
        </>
      );
    case 'boil':
      return (
        <>
          <Steam xs={[100, 122, 144]} y={44} />
          <rect x="72" y="46" width="96" height="52" rx="6" fill={FILL} {...line} />
          <line x1="58" y1="56" x2="72" y2="56" {...line} />
          <line x1="168" y1="56" x2="182" y2="56" {...line} />
          <line x1="78" y1="58" x2="162" y2="58" stroke={ACCENT} strokeWidth={2} opacity={0.7} />
          {[90, 112, 134, 150].map((x, i) => (
            <circle key={x} className="rsp-anim rsp-rise" style={{ animationDelay: `${i * 0.45}s` }}
              cx={x} cy="82" r="4" fill="none" stroke={ACCENT} strokeWidth={2} />
          ))}
          <line x1="64" y1="104" x2="176" y2="104" {...line} />
          <Flames heat={heat} y={118} />
        </>
      );
    case 'fry':
      return (
        <>
          {[96, 120, 144].map((x, i) => (
            <path key={x} className="rsp-anim rsp-rise" style={{ animationDelay: `${i * 0.3}s` }}
              d={`M${x} 64 l-3 -6 M${x + 6} 66 l2 -7`} {...line} strokeWidth={1.6} opacity={0.6} />
          ))}
          <rect className="rsp-anim rsp-hop" x="98" y="74" width="16" height="10" rx="4" fill={ACCENT} />
          <rect className="rsp-anim rsp-hop" style={{ animationDelay: '0.35s' }} x="124" y="74" width="16" height="10" rx="4" fill={ACCENT} opacity={0.8} />
          <path d="M70 84 H170 Q166 100 150 100 H90 Q74 100 70 84 Z" fill={FILL} {...line} />
          <line x1="170" y1="88" x2="212" y2="80" {...line} strokeWidth={4} />
          <line x1="64" y1="106" x2="176" y2="106" {...line} />
          <Flames heat={heat} y={120} />
        </>
      );
    case 'bake':
      return (
        <>
          <rect x="66" y="14" width="108" height="94" rx="8" fill={FILL} {...line} />
          {[90, 110, 130].map((x) => <circle key={x} cx={x} cy="26" r="3.5" fill={INK} />)}
          <rect x="80" y="40" width="80" height="52" rx="5" fill="none" {...line} strokeWidth={2} />
          <rect className="rsp-glow" x="82" y="42" width="76" height="48" rx="4" fill={FLAME} />
          <path d="M96 80 q6 -8 12 0 q6 8 12 0 q6 -8 12 0 q6 8 12 0" fill="none" {...line} strokeWidth={1.8} />
          <rect x="102" y="66" width="36" height="9" rx="3" fill={ACCENT} />
        </>
      );
    case 'rest':
      return (
        <>
          <Steam xs={[86, 104]} y={58} />
          <ellipse cx="96" cy="92" rx="46" ry="9" fill={FILL} {...line} />
          <path d="M70 88 Q96 58 122 88 Z" fill={ACCENT} opacity={0.85} />
          <circle cx="170" cy="62" r="24" fill={FILL} {...line} />
          <line x1="170" y1="62" x2="170" y2="48" {...line} />
          <line className="rsp-anim rsp-spin" x1="170" y1="62" x2="170" y2="44" stroke={ACCENT} strokeWidth={2.5} strokeLinecap="round" />
        </>
      );
    case 'serve':
      return (
        <>
          {[[78, 34], [160, 28], [176, 64], [64, 66]].map(([x, y], i) => (
            <path key={x} className="rsp-anim rsp-twinkle" style={{ animationDelay: `${i * 0.4}s` }}
              d={`M${x} ${y - 7} L${x + 2} ${y - 2} L${x + 7} ${y} L${x + 2} ${y + 2} L${x} ${y + 7} L${x - 2} ${y + 2} L${x - 7} ${y} L${x - 2} ${y - 2} Z`} fill={FLAME} />
          ))}
          <ellipse cx="120" cy="92" rx="62" ry="12" fill={FILL} {...line} />
          <path d="M88 88 Q120 44 152 88 Z" fill={ACCENT} opacity={0.85} />
          <circle cx="110" cy="72" r="3" fill={FILL} />
          <circle cx="128" cy="66" r="3" fill={FILL} />
        </>
      );
    default:
      return (
        <>
          <path d="M64 70 H176 Q172 104 150 104 H90 Q68 104 64 70 Z" fill={FILL} {...line} />
          <ellipse cx="120" cy="70" rx="56" ry="6" fill={ACCENT} opacity={0.45} />
          <g className="rsp-anim rsp-stir">
            <line x1="120" y1="14" x2="120" y2="56" {...line} strokeWidth={4} />
            <ellipse cx="120" cy="64" rx="7" ry="11" fill={ACCENT} {...line} strokeWidth={2} />
          </g>
        </>
      );
  }
}

function useCountdown(onDone) {
  const [timer, setTimer] = useState(null); // { step, endsAt, left, paused }
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => {
    if (!timer || timer.paused) return undefined;
    const id = window.setInterval(() => {
      const left = Math.round((timer.endsAt - Date.now()) / 1000);
      if (left <= 0) {
        window.clearInterval(id);
        setTimer(null);
        doneRef.current(timer.step);
      } else {
        setTimer((t) => (t ? { ...t, left } : t));
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [timer?.endsAt, timer?.paused]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    timer,
    start: (step, minutes) => setTimer({ step, endsAt: Date.now() + minutes * 60000, left: minutes * 60, paused: false }),
    togglePause: () => setTimer((t) => (t.paused ? { ...t, paused: false, endsAt: Date.now() + t.left * 1000 } : { ...t, paused: true })),
    stop: () => setTimer(null),
  };
}

const smallBtn = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium hover:opacity-70 transition-opacity duration-200 disabled:opacity-40';

export default function StepPlayer({ steps, stepDetails, ingredients, onActiveUsesChange }) {
  const getIcon = useIcon();
  const addToast = useToastStore((s) => s.addToast);
  const items = useMemo(() => buildPlayerSteps(steps, stepDetails, ingredients), [steps, stepDetails, ingredients]);
  const [index, setIndex] = useState(0);
  const { timer, start, togglePause, stop } = useCountdown((step) => {
    addToast(`Step ${step + 1} timer is done`, 'success');
    if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
  });

  useEffect(() => { setIndex(0); }, [steps]);
  const safeIndex = Math.min(index, Math.max(0, items.length - 1));
  const step = items[safeIndex];

  useEffect(() => {
    if (onActiveUsesChange) onActiveUsesChange(step?.uses || []);
  }, [step, onActiveUsesChange]);
  useEffect(() => () => onActiveUsesChange?.([]), [onActiveUsesChange]);

  if (!step) return null;
  const last = items.length - 1;
  const go = (i) => setIndex(Math.max(0, Math.min(last, i)));
  const onKeyDown = (e) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); go(safeIndex + 1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(safeIndex - 1); }
  };

  return (
    <div tabIndex={0} onKeyDown={onKeyDown} aria-label="Recipe steps, one at a time. Left and right arrow keys move between steps."
      className="rounded-xl border p-4 space-y-3" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
      <style>{SCENE_CSS}</style>
      <div key={safeIndex} className="rsp-enter grid gap-4 sm:grid-cols-[minmax(0,220px)_1fr] items-start">
        <div className="rounded-lg border" style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)' }}>
          <svg viewBox="0 0 240 124" className="w-full h-auto block" role="img" aria-label={`${ACTION_LABELS[step.action]} step`}>
            <Scene action={step.action} heat={step.heat} />
          </svg>
          <p className="text-[10px] text-center pb-1.5" style={{ color: 'var(--color-muted)' }}>
            {ACTION_LABELS[step.action]}{step.heat !== 'none' ? ` · ${step.heat} heat` : ''}
          </p>
        </div>
        <div className="space-y-2 min-w-0">
          <p className="text-xs font-medium" style={{ color: 'var(--color-muted)' }}>Step {safeIndex + 1} of {items.length}</p>
          <p className="text-sm leading-relaxed" style={{ color: 'var(--color-text)' }}>{step.text}</p>
          {step.uses.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {step.uses.map((u) => (
                <span key={u} className="text-[11px] px-2 py-0.5 rounded-full border" style={{ borderColor: 'var(--color-primary)', color: 'var(--color-text)' }}>{u}</span>
              ))}
            </div>
          )}
          {step.minutes && (!timer || timer.step !== safeIndex) && (
            <Tooltip text={`Count down ${step.minutes} minutes for this step. It keeps running if you move to another step.`}>
              <button type="button" onClick={() => start(safeIndex, step.minutes)} className={smallBtn}
                style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}>
                {getIcon('clock', { size: 13 })} Start {step.minutes} min timer
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      {timer && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2" role="timer"
          style={{ borderColor: 'var(--color-primary)', background: 'var(--color-bg)' }}>
          <span style={{ color: 'var(--color-primary)' }}>{getIcon('clock', { size: 14 })}</span>
          <span className="text-sm font-semibold tabular-nums" style={{ color: 'var(--color-text)' }}>{formatClock(timer.left)}</span>
          <span className="text-xs" style={{ color: 'var(--color-muted)' }}>left on step {timer.step + 1}{timer.paused ? ' (paused)' : ''}</span>
          <span className="flex-1" />
          <Tooltip text={timer.paused ? 'Carry on counting down' : 'Pause the timer'}>
            <button type="button" onClick={togglePause} aria-label={timer.paused ? 'Resume timer' : 'Pause timer'}
              className="p-1 rounded hover:opacity-70 transition-opacity duration-200" style={{ color: 'var(--color-text)' }}>
              {getIcon(timer.paused ? 'play' : 'pause', { size: 14 })}
            </button>
          </Tooltip>
          <Tooltip text="Stop and clear the timer">
            <button type="button" onClick={stop} aria-label="Stop timer"
              className="p-1 rounded hover:opacity-70 transition-opacity duration-200" style={{ color: 'var(--color-muted)' }}>
              {getIcon('square', { size: 14 })}
            </button>
          </Tooltip>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Tooltip text="Previous step (left arrow)">
          <button type="button" onClick={() => go(safeIndex - 1)} disabled={safeIndex === 0} className={smallBtn}
            style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}>
            {getIcon('chevron-left', { size: 14 })} Back
          </button>
        </Tooltip>
        <div className="flex-1 flex flex-wrap justify-center gap-1.5">
          {items.map((s, i) => (
            <Tooltip key={i} text={`Step ${i + 1}: ${ACTION_LABELS[s.action]}`}>
              <button type="button" onClick={() => go(i)} aria-label={`Go to step ${i + 1}`} aria-current={i === safeIndex ? 'step' : undefined}
                className="w-2.5 h-2.5 rounded-full transition-opacity duration-200 hover:opacity-70"
                style={{ background: i === safeIndex ? 'var(--color-primary)' : 'var(--color-border)' }} />
            </Tooltip>
          ))}
        </div>
        <Tooltip text="Next step (right arrow)">
          <button type="button" onClick={() => go(safeIndex + 1)} disabled={safeIndex === last} className={smallBtn}
            style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)', borderColor: 'var(--color-primary)' }}>
            Next {getIcon('chevron-right', { size: 14 })}
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
