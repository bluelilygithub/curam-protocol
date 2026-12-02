'use strict';

// Skills app: how safe each skill is to edit from Vault, decided by where it lives under .claude (docs/skills.md "Safe to edit").
// First matching rule wins. Levels: safe (yours), caution (plugin: replaced on update, may run scripts by name), locked (edits break
// something or are overwritten: opens read-only, saving needs an explicit override), unused (Claude Code never reads it; hidden by default).
// To change a verdict or add a plugin, add a rule here; skillSafety.test.js checks every rule has a level and a reason.

const RULES = [
  {
    match: /\/\.openclaw\//,
    level: 'unused',
    reason: 'A copy for OpenClaw, a different tool. Claude Code never reads it, so editing it changes nothing.',
  },
  {
    match: /^skills\/synced\//,
    level: 'locked',
    reason: "Anthropic's own skill, synced down from your claude.ai account: the next sync overwrites any edit. Several of these (docx, pptx, xlsx, pdf, skill-creator) call dozens of scripts and file schemas by name.",
  },
  {
    match: /^plugins\/cache\/[^/]+\/understand-anything\//,
    level: 'locked',
    reason: "Part of the Understand-Anything plugin. These skills drive a pipeline of scripts and sub-agents that expect exact output formats, and Vault's Code Map (Knowledge Graph) reads that output. A plugin update also replaces edits.",
  },
  {
    match: /^plugins\/cache\/[^/]+\/ponytail\//,
    level: 'locked',
    reason: "Part of the Ponytail plugin, whose start-up hook injects ponytail/SKILL.md into every Claude Code session: an edit changes how Claude behaves everywhere, and the next plugin update replaces it.",
  },
  {
    match: /^plugins\/cache\//,
    level: 'caution',
    reason: 'Comes with a plugin: the next plugin update replaces your edits. Most plugin skills run their own scripts and read their own reference files by name, so change the wording, not script names or how they are run.',
  },
  {
    match: /^skills\//,
    level: 'safe',
    reason: 'Your own skill. Safe to edit: nothing else depends on it and no update overwrites it.',
  },
];

const LABELS = { safe: 'Safe to edit', caution: 'Edit with care', locked: 'Do not edit', unused: 'Not used' };

function classify(skillPath) {
  const rule = RULES.find((r) => r.match.test(String(skillPath || '')));
  const level = rule ? rule.level : 'caution';
  return { level, label: LABELS[level], reason: rule ? rule.reason : 'Unknown location: edit with care.' };
}

module.exports = { classify, RULES, LABELS };
