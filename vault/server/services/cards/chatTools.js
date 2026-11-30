'use strict';

// The card tools chat offers (docs/cards.md): vault_task for everyone with Visual cards, vault_ticket also for people who can use Tickets,
// vault_plan_step also for people who can use Plans.
// Chat asks this module which tools to offer, what to tell the model about them, and how to run the calls. Still one card per reply:
// only the first call in a reply runs; any other gets a short refusal.

const taskTool = require('../chatUiTools');
const ticketTool = require('./ticketTool');
const chatUiCatalog = require('../chatUiCatalog');
const ticketCard = require('./ticketCard');
const planStepTool = require('./planStepTool');
const planStepCard = require('./planStepCard');

const TOOLS = {
  task: {
    name: taskTool.TOOL_NAME, guidance: taskTool.SYSTEM_GUIDANCE, anthropic: taskTool.anthropicToolDefinition, gemini: taskTool.geminiToolDeclaration,
    run: async (userId, args) => { const o = await taskTool.executeVaultTask({ userId, input: args }); return { ok: o.ok, card: o.card, result: o.result }; },
    envelope: (sessionId, messageId, card) => chatUiCatalog.buildTaskCardEnvelope({ sessionId, messageId, card }),
  },
  ticket: {
    name: ticketTool.TOOL_NAME, guidance: ticketTool.SYSTEM_GUIDANCE, anthropic: ticketTool.anthropicToolDefinition, gemini: ticketTool.geminiToolDeclaration,
    run: (userId, args) => ticketTool.execute({ userId, input: args }),
    envelope: (sessionId, messageId, ticket) => ticketCard.buildTicketCardEnvelope({ sessionId, messageId, ticket }),
  },
  planStep: {
    name: planStepTool.TOOL_NAME, guidance: planStepTool.SYSTEM_GUIDANCE, anthropic: planStepTool.anthropicToolDefinition, gemini: planStepTool.geminiToolDeclaration,
    run: (userId, args) => planStepTool.execute({ userId, input: args }),
    envelope: (sessionId, messageId, step) => planStepCard.buildPlanStepCardEnvelope({ sessionId, messageId, step }),
  },
};
/** Every tool's guidance, so it can be removed for a model that is not given the tools. */
const ALL_GUIDANCE = Object.values(TOOLS).map((t) => t.guidance);

/** Which tools this person gets: task with Visual cards; ticket and plan step too when they can use Tickets / Plans. */
function enabledKinds({ visualCards, tickets, plans }) {
  if (!visualCards) return [];
  return ['task', ...(tickets ? ['ticket'] : []), ...(plans ? ['planStep'] : [])];
}
const guidance = (kinds) => kinds.map((k) => TOOLS[k].guidance).join('\n\n');
const names = (kinds) => kinds.map((k) => TOOLS[k].name);
const anthropicDefinitions = (kinds) => kinds.map((k) => TOOLS[k].anthropic());
const geminiDeclarations = (kinds) => kinds.map((k) => TOOLS[k].gemini());
const kindOfName = (name, kinds) => kinds.find((k) => TOOLS[k].name === name) || null;

/**
 * Run a reply's tool calls ({ name, args }) for this person. Only the first call runs; later ones are refused (one card per reply).
 * Returns { results (one per call, in order), card: { kind, data } | null }.
 */
async function runToolCalls(calls, userId, kinds) {
  const list = (Array.isArray(calls) ? calls : []).filter((c) => kindOfName(c && c.name, kinds));
  const results = [];
  let card = null;
  for (let i = 0; i < list.length; i += 1) {
    if (i >= 1) { results.push({ ok: false, error: 'Only one card action per reply.' }); continue; }
    const kind = kindOfName(list[i].name, kinds);
    const outcome = await TOOLS[kind].run(userId, list[i].args);
    results.push(outcome.result);
    if (outcome.ok && outcome.card) card = { kind, data: outcome.card };
  }
  return { results, card, calls: list };
}

/** The card for a reply's message. Always validated by the caller (services/cards validate). */
const envelopeFor = (card, sessionId, messageId) => TOOLS[card.kind].envelope(sessionId, messageId, card.data);

module.exports = { TOOLS, ALL_GUIDANCE, enabledKinds, guidance, names, anthropicDefinitions, geminiDeclarations, runToolCalls, envelopeFor };
