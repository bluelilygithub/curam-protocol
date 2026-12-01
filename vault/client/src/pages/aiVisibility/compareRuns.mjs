// Compares two saved AI Visibility audits of the same page (the "What changed" card). Pure, so
// node client/src/pages/aiVisibility/compareRuns.test.mjs can check it without a browser.

// The same page whatever the scheme, www., trailing slash or letter case.
export function urlKey(url) {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return String(url || '').trim().toLowerCase();
  }
}

const textKey = (s) => String(s || '').trim().toLowerCase();

// An assistant answer that errored was left out of the score, so it has no verdict to compare.
function verdict(a) {
  return a && a.score != null ? { named: !!a.named, cited: !!a.cited } : null;
}

// A failed search left ranking unmeasured (null); 0 means searched but not in the top 10.
function rankOf(q) {
  if (!q || !q.search || q.search.error) return null;
  return Number(q.rank) || 0;
}

// before/after are full audits ({ id, createdAt, score, report }); areas is [{ key, label }].
export function compareRuns(before, after, areas) {
  const rb = before?.report || {};
  const ra = after?.report || {};
  const sb = rb.scores || {};
  const sa = ra.scores || {};

  const areaRows = areas
    .map((a) => ({ key: a.key, label: a.label, before: sb[a.key] ?? null, after: sa[a.key] ?? null }))
    .filter((r) => r.before != null || r.after != null);

  const beforeQs = new Map((rb.queries || []).map((q) => [textKey(q.query), q]));
  const afterKeys = new Set((ra.queries || []).map((q) => textKey(q.query)));
  const questions = (ra.queries || []).map((q) => {
    const b = beforeQs.get(textKey(q.query)) || null;
    return {
      query: q.query,
      inBefore: !!b,
      rankBefore: rankOf(b),
      rankAfter: rankOf(q),
      assistants: (q.assistants || []).map((a) => ({
        id: a.id,
        label: a.label,
        before: verdict((b?.assistants || []).find((x) => x.id === a.id)),
        after: verdict(a),
      })),
    };
  });
  const droppedQuestions = (rb.queries || []).filter((q) => !afterKeys.has(textKey(q.query))).map((q) => q.query);

  const titles = (list) => new Set((list || []).map((s) => textKey(s.title)));
  const beforeTitles = titles(rb.suggestions);
  const afterTitles = titles(ra.suggestions);
  const fixed = (rb.suggestions || []).filter((s) => !afterTitles.has(textKey(s.title)));
  const added = (ra.suggestions || []).filter((s) => !beforeTitles.has(textKey(s.title)));

  return {
    before: { id: before?.id, createdAt: before?.createdAt, score: Number(before?.score) },
    after: { id: after?.id, createdAt: after?.createdAt, score: Number(after?.score) },
    scoreDelta: Number(after?.score) - Number(before?.score),
    areas: areaRows,
    questions,
    droppedQuestions,
    fixed,
    added,
  };
}
