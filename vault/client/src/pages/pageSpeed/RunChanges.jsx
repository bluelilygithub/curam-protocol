import React, { useState } from 'react';
import Tooltip from '../../components/Tooltip';
import { useIcon } from '../../providers/IconProvider';

// Page speed "What changed": this run against the previous run of the same address (or one picked in Compare with), for the chosen
// device. The comparison and its likely causes come from the server (server/services/htmlRunCompare.js, GET /api/html/audits/:id/compare).
// docs/html-agent.md "What changed".

const GOOD = '#166534';
const BAD = '#ef4444';
const WARN = '#f59e0b';

/** Same page? Host without www, path without a trailing slash, query kept (matches urlKey in htmlRunCompare.js). */
export function urlKey(u) {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^www\./, '').toLowerCase()}${x.pathname.replace(/\/+$/, '') || ''}${x.search}`;
  } catch {
    return String(u || '').toLowerCase();
  }
}

function runDate(d, withTime = false) {
  if (!d) return '';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString('en-AU', withTime
    ? { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }
    : { day: 'numeric', month: 'short', year: 'numeric' });
}

const BOX = { borderColor: 'var(--color-border)', background: 'var(--color-surface)' };
const INNER = { borderColor: 'var(--color-border)', background: 'var(--color-bg)' };

function Evidence({ items }) {
  if (!items?.length) return null;
  return (
    <ul className="mt-1 space-y-0.5 pl-4">
      {items.map((e, i) => (
        <li key={i} className="text-xs leading-relaxed break-words list-disc" style={{ color: 'var(--color-muted)' }}>{e}</li>
      ))}
    </ul>
  );
}

function SmallTitle({ children, tip }) {
  const inner = <p className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--color-muted)' }}>{children}</p>;
  return tip ? <Tooltip text={tip}><div className="inline-block cursor-help">{inner}</div></Tooltip> : inner;
}

export default function RunChanges({
  audit, device, compare, loading, sameUrlRuns, compareWith, onCompareWith, explanation, onExplain, onDownloadSource,
}) {
  const getIcon = useIcon();
  const d = compare?.devices?.[device] || null;
  const [open, setOpen] = useState(null); // null = follow "significant"
  const expanded = open == null ? !!d?.significant : open;
  const otherDate = compare ? runDate(compare.before.id === audit.id ? compare.after.createdAt : compare.before.createdAt) : '';
  const isNewer = compare ? compare.after.id === audit.id : true;

  const picker = sameUrlRuns.length > 0 ? (
    <Tooltip text="Choose which saved run of this same address to compare with. Previous run is the one just before this run.">
      <select
        value={compareWith || ''}
        onChange={(e) => onCompareWith(e.target.value ? Number(e.target.value) : null)}
        className="px-2 py-1 rounded-lg border text-xs"
        style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' }}
        aria-label="Compare with"
      >
        <option value="">Previous run</option>
        {sameUrlRuns.map((r) => (
          <option key={r.id} value={r.id}>{runDate(r.createdAt, true)} · Perf {r.score}</option>
        ))}
      </select>
    </Tooltip>
  ) : null;

  const sourceButton = audit.hasSource ? (
    <Tooltip text="Download the HTML Vault saved from this page when it was tested, as a text file. Kept for the last 5 runs of each address.">
      <button
        type="button"
        onClick={onDownloadSource}
        data-guide="page-source"
        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs border transition-opacity duration-200 hover:opacity-70"
        style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
      >
        {getIcon('file-code', { size: 13 })}
        Page source
      </button>
    </Tooltip>
  ) : null;

  if (loading && !compare) {
    return <div className="rounded-2xl border p-4 text-xs" style={{ ...BOX, color: 'var(--color-muted)' }}>Comparing with the previous run…</div>;
  }

  if (!compare) {
    return (
      <div className="rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-3" style={BOX} data-guide="changes">
        <p className="text-xs leading-relaxed" style={{ color: 'var(--color-muted)' }}>
          <strong style={{ color: 'var(--color-text)' }}>What changed:</strong> this is the first saved run of this address. Run it again after a change to the site to see what moved and why.
        </p>
        {sourceButton}
      </div>
    );
  }

  const tone = !d ? 'var(--color-muted)' : !d.significant ? 'var(--color-muted)' : d.worse ? BAD : GOOD;
  const verdict = !d
    ? `The ${device} test is missing from one of these runs.`
    : !d.significant
      ? 'No significant change: nothing moved past normal test-to-test drift.'
      : d.worse
        ? 'Significant change, at least one thing got worse.'
        : 'Significant improvement.';

  return (
    <div className="rounded-2xl border p-4 space-y-3" style={BOX} data-guide="changes">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>
            {isNewer ? `What changed since ${otherDate}` : `What changed by the later run of ${otherDate}`}
            <span className="font-normal" style={{ color: 'var(--color-muted)' }}> · {device === 'mobile' ? 'Mobile' : 'Desktop'}</span>
          </p>
          <p className="text-xs mt-0.5" style={{ color: tone }}>{verdict}</p>
          {!compare.sameUrl ? <p className="text-xs" style={{ color: WARN }}>These runs are of different addresses.</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {picker}
          <Tooltip text="Ask the AI to explain these changes and their likely causes in plain English, from the figures below. Costs a few cents each time.">
            <button
              type="button"
              onClick={onExplain}
              data-guide="explain-changes"
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs border transition-opacity duration-200 hover:opacity-70"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
            >
              {getIcon('sparkles', { size: 13 })}
              Explain in plain English
            </button>
          </Tooltip>
          {sourceButton}
          {d ? (
            <Tooltip text={expanded ? 'Hide the detail of this comparison.' : 'Show every score and timing change, the likely causes and what changed in the page.'}>
              <button
                type="button"
                onClick={() => setOpen(!expanded)}
                className="px-3 py-1 rounded-lg text-xs transition-opacity duration-200 hover:opacity-70"
                style={{ color: 'var(--color-primary)' }}
                aria-expanded={expanded}
              >
                {expanded ? 'Hide detail' : 'Show detail'}
              </button>
            </Tooltip>
          ) : null}
        </div>
      </div>

      {explanation ? (
        <div className="rounded-xl border p-3 text-sm leading-relaxed whitespace-pre-wrap" style={{ ...INNER, color: 'var(--color-text)' }}>
          {explanation}
          <p className="text-[10px] mt-2" style={{ color: 'var(--color-muted)' }}>Written by AI from the figures below. Check it against the detail.</p>
        </div>
      ) : null}

      {d && expanded ? (
        <>
          {d.warnings.map((w) => <p key={w} className="text-xs leading-relaxed" style={{ color: WARN }}>{w}</p>)}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {d.scores.map((s) => (
              <Tooltip key={s.key} text={`${s.label}: ${s.before ?? '—'} on the older run, ${s.after ?? '—'} on the newer one. A move of ${compare.thresholds.score} points or more counts as significant.`}>
                <div className="rounded-xl border p-2.5 cursor-help" style={INNER}>
                  <p className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--color-muted)' }}>{s.label}</p>
                  <p className="text-sm tabular-nums mt-0.5" style={{ color: 'var(--color-text)' }}>
                    {s.before ?? '—'} → {s.after ?? '—'}
                    {s.delta ? (
                      <span className="ml-1.5 text-xs font-semibold" style={{ color: s.significant ? (s.delta > 0 ? GOOD : BAD) : 'var(--color-muted)' }}>
                        {s.delta > 0 ? '+' : '−'}{Math.abs(s.delta)}
                      </span>
                    ) : null}
                  </p>
                </div>
              </Tooltip>
            ))}
          </div>

          {d.metrics.length > 0 && (
            <div className="space-y-1">
              <SmallTitle tip="Lab timings from the two runs. Each counts as significant only past a set size (LCP 500 ms, FCP 300 ms, TBT 200 ms, CLS 0.05, Speed Index 750 ms), because one test drifts a little on its own.">Timings</SmallTitle>
              <ul className="space-y-0.5">
                {d.metrics.map((m) => (
                  <li key={m.id}>
                    <Tooltip text={`${m.title}: ${m.plain}.`}>
                      <div className="flex flex-wrap justify-between gap-2 text-xs cursor-help">
                        <span style={{ color: 'var(--color-text)' }}>{m.title}</span>
                        <span className="tabular-nums" style={{ color: m.significant ? (m.worse ? BAD : GOOD) : 'var(--color-muted)' }}>
                          {m.beforeText} → {m.afterText}
                          {m.significant ? ` (${m.worse ? '+' : '−'}${m.deltaText})` : ' · normal drift'}
                        </span>
                      </div>
                    </Tooltip>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(d.causes.length > 0 || d.scoreNotes.length > 0) && (
            <div className="space-y-2">
              <SmallTitle tip="Each significant change matched to what changed in the files the page loaded and in the page itself. These are likely causes found by fixed rules, not proof.">Likely causes</SmallTitle>
              {d.causes.map((c) => (
                <div key={c.metric} className="rounded-xl border p-3" style={INNER}>
                  <p className="text-sm font-medium" style={{ color: c.worse ? BAD : GOOD }}>{c.headline}</p>
                  <ul className="mt-1 space-y-1.5">
                    {c.reasons.map((r, i) => (
                      <li key={i} className="text-xs leading-relaxed" style={{ color: 'var(--color-text)' }}>
                        {r.text.charAt(0).toUpperCase() + r.text.slice(1)}
                        <Evidence items={r.evidence} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {d.scoreNotes.map((n) => (
                <div key={n.key} className="rounded-xl border p-3" style={INNER}>
                  <p className="text-sm font-medium" style={{ color: 'var(--color-text)' }}>{n.text}</p>
                  <Evidence items={n.evidence} />
                </div>
              ))}
            </div>
          )}

          {!d.hasDetail ? (
            <p className="text-xs leading-relaxed" style={{ color: 'var(--color-muted)' }}>
              One of these runs was saved before Vault kept the cause detail (files, scripts, server time), so only scores, timings and checks can be compared. Runs from 30 Nov 2026 on have it.
            </p>
          ) : null}

          {d.other.length > 0 && (
            <div className="space-y-1">
              <SmallTitle>Other changes in what the page loads</SmallTitle>
              {d.other.map((o) => (
                <div key={o.text} className="text-xs" style={{ color: 'var(--color-text)' }}>{o.text}<Evidence items={o.evidence} /></div>
              ))}
            </div>
          )}

          {(d.checks.fixed.length > 0 || d.checks.added.length > 0) && (
            <div className="grid gap-3 sm:grid-cols-2">
              {[['Now passing', d.checks.fixed, GOOD], ['Now failing', d.checks.added, BAD]].map(([label, list, colour]) => (
                <div key={label}>
                  <SmallTitle tip="Google's checks that were flagged on one run and not the other.">{label} ({list.length})</SmallTitle>
                  <ul className="mt-1 space-y-0.5">
                    {list.slice(0, 20).map((a) => (
                      <li key={a.id} className="text-xs" style={{ color: colour }}>{a.title}</li>
                    ))}
                    {list.length === 0 ? <li className="text-xs" style={{ color: 'var(--color-muted)' }}>None</li> : null}
                  </ul>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1">
            <SmallTitle tip="What changed in the page's own HTML between the two runs: scripts, stylesheets, loading hints, images, embeds, tracking tags. Vault fetched it a moment before Google's test, so it can rarely differ from what Google saw.">Changes in the page source</SmallTitle>
            {compare.source.status === 'ok' ? (
              compare.source.changes.length ? (
                <ul className="space-y-0.5">
                  {compare.source.changes.map((c, i) => (
                    <li key={i} className="text-xs leading-relaxed break-words" style={{ color: 'var(--color-text)' }}>
                      <span style={{ color: 'var(--color-muted)' }}>{c.area}: </span>{c.text}
                    </li>
                  ))}
                </ul>
              ) : <p className="text-xs" style={{ color: 'var(--color-muted)' }}>No change in the scripts, styles, images or tags of the page.</p>
            ) : (
              <p className="text-xs leading-relaxed" style={{ color: 'var(--color-muted)' }}>{compare.source.note}</p>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
