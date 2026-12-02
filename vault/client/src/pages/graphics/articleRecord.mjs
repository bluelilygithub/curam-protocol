// Article images: the delivery record the genai-image-workflow skill asks for (SKILL.md "Delivery record"), as Markdown, so any version
// can be reproduced. Pure; tested by articleRecord.test.mjs.

const FIELD_LABEL = {
  subject: 'Subject', concept: 'Concept', composition: 'Composition', lighting: 'Lighting', palette: 'Palette', medium: 'Medium',
  mood: 'Mood', textSpace: 'Text space', aspect: 'Aspect ratio', avoid: 'Avoid',
};
const KIND_LABEL = { featured: 'Featured image', banner: 'Blog banner', inline: 'In-article picture' };

/**
 * @param {object} p { title, styleSource, skillSource, answers: [{ intake, question, answer, assumed }], image, now }
 *   image: { kind, brief, description, alt, filename, locked: { prompt, seed, model }, versions: [{ v, instruction, model, from, kept }], result }
 */
export function recordMarkdown({ title = '', styleSource = '', skillSource = '', answers = [], image, now = new Date() }) {
  const lines = [];
  lines.push(`# Delivery record: ${KIND_LABEL[image.kind] || image.kind}${title ? ` for "${title}"` : ''}`, '');
  lines.push(`Made ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC in Vault (Graphics, Article images), following ${skillSource || 'the genai-image-workflow skill'}.`, '');
  lines.push(`- **Style source:** ${styleSource || 'unknown'}`);
  lines.push(`- **Intake:** ${image.kind === 'inline' ? 'inline-article' : 'blog-banner'}`, '');
  if (answers.length) {
    lines.push('## Answers', '');
    for (const a of answers) lines.push(`- ${a.question} **${a.answer}**${a.assumed ? ' _(assumed: nobody was asked)_' : ''}`);
    lines.push('');
  }
  lines.push('## Brief', '');
  for (const [k, label] of Object.entries(FIELD_LABEL)) if (image.brief?.[k]) lines.push(`- **${label}:** ${image.brief[k]}`);
  lines.push('');
  lines.push('## v0 (locked base)', '');
  lines.push(`- **Prompt:** ${image.locked?.prompt || image.description || ''}`);
  lines.push(`- **Model:** ${image.locked?.model || 'unknown'}`);
  lines.push(`- **Seed:** ${image.locked?.seed ?? 'unknown'}`, '');
  const versions = image.versions || [];
  if (versions.length) {
    lines.push('## Edits', '', '| Version | From | Instruction | Model | Kept |', '|---|---|---|---|---|');
    for (const v of versions) lines.push(`| v${v.v} | v${v.from} | ${String(v.instruction || '').replace(/\|/g, '/')} | ${v.model || ''} | ${v.kept ? 'yes' : 'reverted'} |`);
    lines.push('');
  }
  lines.push('## Final', '');
  const r = image.result || {};
  lines.push(`- **Version:** v${image.current ?? 0}`);
  lines.push(`- **Size:** ${r.width || '?'} × ${r.height || '?'}`);
  lines.push(`- **File:** ${image.filename || ''}`);
  lines.push(`- **Alt text:** ${image.alt || ''}`);
  return `${lines.join('\n')}\n`;
}

/** The answers the person gave (or the suggestions, in non-interactive mode) as a flat list for the briefs and the record. */
export function answersFrom(groups, picked) {
  const out = [];
  for (const g of groups || []) {
    for (const q of g.questions) {
      const p = picked[`${g.intake}:${q.id}`] || {};
      const chosen = [...(p.choices || []), p.other ? String(p.other).trim() : ''].filter(Boolean);
      // the person saw every suggestion and confirmed by writing the briefs, so nothing here is an assumption
      out.push({ intake: g.intake, question: q.question, answer: chosen.join(' + ') || q.suggested.join(' + '), assumed: false });
    }
  }
  return out.filter((a) => a.answer);
}

/** The starting picks: each question's suggested answer(s), pre-filled. */
export function initialPicks(groups) {
  const out = {};
  for (const g of groups || []) {
    for (const q of g.questions) {
      const inOptions = q.suggested.filter((s) => q.options.includes(s));
      out[`${g.intake}:${q.id}`] = q.options.length
        ? { choices: inOptions.length ? inOptions : [], other: inOptions.length ? '' : q.suggested.join(' + '), touched: false }
        : { choices: [], other: q.suggested.join(' + '), touched: false };
    }
  }
  return out;
}
