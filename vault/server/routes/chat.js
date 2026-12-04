'use strict';

const express = require('express');
const router = express.Router();
const fs = require('fs');
const Anthropic = require('@anthropic-ai/sdk');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const rateLimit = require('express-rate-limit');
const { pool } = require('../db');
const bin = require('../services/recycleBin');
const { snapshotChat, removeChat, CHAT_MAX_BYTES } = require('../services/recycleBin/adapters/chats');
const noteContext = require('../services/noteContext');
const { buildTypeConfigPrompt } = require('../typePrompts');
const { calculateCost } = require('../services/costCalculator');
const { getModelsForUser, getVaultModelsConfigForUser } = require('../services/modelResolver');
const { embedTextVector } = require('../services/embeddings');
const { resolveEmbeddingConfig } = require('../services/embeddingResolver');
const { callModel } = require('../services/callModel');
const { callOllamaModel, isOllamaAvailable, isOllamaModel, normalizeOllamaModel } = require('../services/ollamaClient');
const { runtimeConfig } = require('../config/runtime');
const { FEATURE_ACCESS_DEFAULTS } = require('../config/featureAccess');
const { getStudentCardsRoutine } = require('../prompts/studentCardsRoutine');
const { requireAuth, requireFeature, loadFeatureAccess } = require('../middleware/auth');
const { getLogger } = require('../middleware/requestContext');
const chatUiCatalog = require('../services/chatUiCatalog');
const cardTools = require('../services/cards/chatTools');
const chatFigures = require('../prompts/chatFigures');
const chatData = require('../services/chatData');
const chatSearchNotice = require('../services/chatSearchNotice');

const chatLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 100,
  message: { error: 'Too many requests, please try again later.' },
});

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const BRANCH_SUMMARY_PREFIX = '[[VAULT_BRANCH_SUMMARY]]\n';

// In-process cache for user profile settings — data changes rarely, skip DB hit per message.
const profileCache = new Map(); // userId → { data, expiresAt }
const PROFILE_TTL_MS = 5 * 60 * 1000; // 5 minutes

async function getUserProfile(userId) {
  const cached = profileCache.get(userId);
  if (cached && Date.now() < cached.expiresAt) return cached.data;
  const { rows } = await pool.query(
    `SELECT key, value FROM settings WHERE "userId"=$1 AND key IN ('user_name','user_city','user_state','user_country')`,
    [userId]
  );
  const data = {};
  rows.forEach(r => { data[r.key] = r.value; });
  profileCache.set(userId, { data, expiresAt: Date.now() + PROFILE_TTL_MS });
  return data;
}

function invalidateUserProfile(userId) { profileCache.delete(userId); }

function isGemini(modelId) { return typeof modelId === 'string' && modelId.startsWith('gemini-'); }
function isDeepSeek(modelId) { return typeof modelId === 'string' && modelId.startsWith('deepseek-'); }
function isImageModelProvider(provider) { return ['fal', 'seedance'].includes(String(provider || '').trim().toLowerCase()); }
function isSearchModelProvider(provider) { return ['serper', 'serpapi'].includes(String(provider || '').trim().toLowerCase()); }
function preferLocalDefaultModel(standardModel) {
  return runtimeConfig.isLocal && isOllamaModel(standardModel);
}
function localSafeRequestedModel(requestedModel, standardModel) {
  if (!preferLocalDefaultModel(standardModel)) return requestedModel;
  return isOllamaModel(requestedModel) ? requestedModel : null;
}

async function getConfiguredModelProvider(userId, modelId) {
  try {
    const config = await getVaultModelsConfigForUser(userId);
    const model = config.models.find((m) => m.id === modelId);
    return model?.provider || null;
  } catch {
    return null;
  }
}

async function canMembersSelectModel() {
  const { rows } = await pool.query(
    "SELECT value FROM workspace_settings WHERE key = 'feature_memberModelSelection' LIMIT 1"
  );
  const rawValue = String(rows[0]?.value ?? FEATURE_ACCESS_DEFAULTS.memberModelSelection).trim().toLowerCase();
  return rawValue !== 'false' && rawValue !== '0' && rawValue !== 'off';
}

async function canAccessStudentWorkspaceFeature(user) {
  if (user?.isAdmin) return true;
  const { rows } = await pool.query(
    "SELECT value FROM workspace_settings WHERE key = 'feature_student' LIMIT 1"
  );
  const raw = String(rows[0]?.value ?? FEATURE_ACCESS_DEFAULTS.student).trim().toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'off';
}

/** System blocks for Student → Cards (no project RAG; routine is cached). */
async function buildStudentCardsSystemBlocks(userId, userTimezone) {
  const blocks = [];
  const routine = getStudentCardsRoutine();
  blocks.push({ type: 'text', text: routine, cache_control: { type: 'ephemeral' } });

  const now = new Date();
  const todayStr = userTimezone
    ? new Intl.DateTimeFormat('en-CA', { timeZone: userTimezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
    : now.toISOString().slice(0, 10);
  const tail = [`Today's date is ${todayStr}.`, 'You are in the Student / Cards area of Curam Vault. Follow your study-assistant instructions; stay in character.'];
  if (userId) {
    const profile = await getUserProfile(userId);
    const location = [profile.user_city, profile.user_state, profile.user_country].filter(Boolean).join(', ');
    if (profile.user_name || location) {
      let sentence = 'You are speaking with';
      if (profile.user_name) sentence += ` ${profile.user_name}`;
      if (location) sentence += `, located in ${location}`;
      sentence += '.';
      tail.push(sentence);
    }
  }
  blocks.push({ type: 'text', text: tail.join('\n\n') });
  return { blocks, ragFallbackActive: false };
}


function toDeepSeekMessages(systemBlocks, messages) {
  const result = [];
  const sysText = systemBlocks.map(b => b.text).join('\n\n').trim();
  if (sysText) result.push({ role: 'system', content: sysText });
  for (const m of messages) {
    const content = typeof m.content === 'string'
      ? m.content
      : Array.isArray(m.content)
        ? m.content.filter(b => b.type === 'text').map(b => b.text).join('\n')
        : String(m.content);
    result.push({ role: m.role, content });
  }
  return result;
}

// Generates a ~150-word summary of a session and stores it + its embedding.
// Fired background after each reply — uses resolver `light` model; fire-and-forget.
async function generateAndStoreSessionSummary(sid, userId, modelHint = null) {
  try {
    const { rows: msgs } = await pool.query(
      `SELECT role, content FROM messages WHERE "sessionId"=$1 ORDER BY "createdAt" ASC`,
      [sid]
    );
    if (msgs.length < 2) return;

    const transcript = msgs
      .slice(-20)
      .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.substring(0, 400)}`)
      .join('\n\n');

    const { light: lightModel } = await getModelsForUser(userId);
    // If lightModel defaults to Anthropic but the active chat used a non-Anthropic model, use that instead
    const effectiveModel = (lightModel.startsWith('claude-') && modelHint && !modelHint.startsWith('claude-'))
      ? modelHint
      : lightModel;
    const summary = await callModel(
      effectiveModel,
      `Summarise this conversation in up to 400 words for use as context in future related chats in the same project. Cover: main topics, key decisions or conclusions, important lists or rankings, important discoveries or constraints. Plain text, no bullet points.\n\n${transcript}`,
      { maxTokens: 600 }
    );
    if (!summary) return;

    const embedding = await embedTextVector(summary, { userId });
    const vectorLiteral = embedding ? `[${embedding.join(',')}]` : null;

    try {
      await pool.query(
        `UPDATE sessions SET summary=$1, "summaryEmbedding"=$2, "updatedAt"=NOW() WHERE "sessionId"=$3`,
        [summary, vectorLiteral, sid]
      );
    } catch {
      // summaryEmbedding column may not exist when pgvector is unavailable — store text only
      await pool.query(
        `UPDATE sessions SET summary=$1, "updatedAt"=NOW() WHERE "sessionId"=$2`,
        [summary, sid]
      );
    }
  } catch (err) {
    console.error('[session-summary] error:', err.message);
  }
}

// Returns { blocks, ragFallbackActive }.
// blocks — array of Anthropic system content blocks with cache_control layering.
// Stable blocks (project name, brief, files, URLs) each carry cache_control so
// Anthropic can serve them from cache across turns. The date and web-search notice
// are appended last with no cache_control so they are always evaluated fresh.
// Anthropic supports up to 4 cache breakpoints per call; we use 3:
//   [1] project name, [2] project brief, [3] file/URL context (combined).
// The date block is the 5th block and intentionally has no cache_control.
//
// Pinned files are always sent in full (no RAG selection) so the block content is
// identical across turns — required for the Anthropic cache to hit. File tokens cost
// ~10% on cache reads after the first message.
//
// Callers on the Gemini path should join blocks: blocks.map(b => b.text).join('\n')
// The chat's Essay switch (on by default for a new chat): how the reply is written, not what it says.
const ESSAY_STYLE = 'WRITING STYLE: essay. Write your answer as flowing prose in well-built paragraphs, the way a thoughtful expert writes a short essay or letter: each paragraph makes one point and leads into the next. Use headings only when a long answer has genuinely separate parts. Use a list only for steps someone will follow in order, or for many parallel short items that would be tiring as a sentence. No tables unless comparing several things across several attributes. Bold very sparingly, never as decoration. Do not open with a heading or end with a recap. Code, charts and figures are unaffected: use them as you otherwise would.';

async function buildSystemPrompt(project, sid = null, webSearch = false, userMessage = '', userId = null, userTimezone = null, visualCards = false, figures = false, dataKinds = []) {
  // Helper — only pushes non-empty blocks
  const blocks = [];
  let ragFallbackActive = false;
  function pushBlock(text, cached) {
    if (!text || !text.trim()) return;
    const block = { type: 'text', text };
    if (cached) block.cache_control = { type: 'ephemeral' };
    blocks.push(block);
  }

  // ── Block 1: Project name (cache_control) ────────────────────
  {
    const parts = [];
    if (project) parts.push(`Project: "${project.name}"`);
    pushBlock(parts.join('\n'), true);
  }

  // ── Block 2: Project brief (cache_control) ───────────────────────────────────
  if (project) {
    const parts = [];
    if (project.techStack) parts.push(`Tech stack: ${project.techStack}`);
    if (project.notes) parts.push(`Notes: ${project.notes}`);
    const typeExtra = buildTypeConfigPrompt(project.projectType, project.typeConfig);
    if (typeExtra) parts.push(typeExtra);
    pushBlock(parts.join('\n'), true);
  }

  // ── Block 4: File context + pinned URLs (cache_control) ─────────────────────
  // Pinned files are sent in full on every prompt so the block content stays
  // identical across turns — this is required for Anthropic's prompt cache to
  // hit. Stable content + cache_control means file tokens are billed at ~10%
  // after the first message in a session.
  if (project) {
    const parts = [];

    // Pinned files — always full text, no RAG selection, so content is stable
    const { rows: pinnedFiles } = await pool.query(
      'SELECT * FROM files WHERE "projectId"=$1 AND pinned=1', [project.id]
    );
    if (pinnedFiles.length > 0) {
      const fileList = pinnedFiles.map(f => `• ${f.name}`).join('\n');
      const fileBlocks = pinnedFiles.map(f =>
        f.extractedText
          ? `[Pinned file: ${f.name}]\n${f.extractedText}`
          : `[Pinned file: ${f.name} (${f.mimetype}) — no text content extracted]`
      );
      const totalChars = fileBlocks.reduce((s, b) => s + b.length, 0);
      console.log(`[pinned files] project=${project.id} files=${pinnedFiles.length} total_chars=${totalChars}`);
      parts.push(`Pinned files:\n${fileList}`);
      parts.push(fileBlocks.join('\n\n'));
    }

    // Session files — selected by the user for this session
    if (sid) {
      const { rows: sessionFileRows } = await pool.query(
        `SELECT f.name, f."extractedText"
         FROM session_files sf
         JOIN files f ON f.id = sf."fileId"
         WHERE sf."sessionId" = $1 AND f."extractedText" IS NOT NULL`,
        [sid]
      );
      if (sessionFileRows.length > 0) {
        const sfBlocks = sessionFileRows.map(f =>
          `[Session file: ${f.name}]\n${f.extractedText.substring(0, 4000)}`
        );
        parts.push(`Session files:\n${sfBlocks.join('\n\n')}`);
      }
    }

    // Pinned URLs
    const { rows: pinnedUrls } = await pool.query(
      'SELECT * FROM pinned_urls WHERE "projectId"=$1', [project.id]
    );
    if (pinnedUrls.length > 0) {
      const urlBlocks = pinnedUrls.map(u => {
        const label = u.isYoutube ? 'YouTube transcript' : 'Pinned web page';
        // Prefer the AI-generated summary for YouTube; fall back to raw transcript with limit
        const urlContent = u.isYoutube && u.transcript_summary
          ? u.transcript_summary
          : (u.content || '').substring(0, u.isYoutube ? 40000 : 4000);
        return `[${label}: ${u.url}]\nTitle: ${u.title || '(no title)'}\n${urlContent}`;
      });
      parts.push(`Web pages:\n${urlBlocks.join('\n\n')}`);
    }

    if (parts.length > 0) pushBlock(parts.join('\n\n'), true);
  }

  // ── Block 4.5: Related project conversations (RAG, no cache_control) ────────
  // Embeds the user message → cosine similarity against summarised sessions in
  // the same project → injects top-5 most semantically relevant summaries.
  // Falls back to most-recent if embeddings unavailable.
  if (project && sid) {
    try {
      let relatedSessions = [];

      if (userMessage && userId) {
        try {
          const embConfig = await resolveEmbeddingConfig(userId);
          if (embConfig.available) {
            const queryEmb = await embedTextVector(userMessage.substring(0, 500), { userId });
            if (queryEmb) {
              const vec = `[${queryEmb.join(',')}]`;
              const { rows } = await pool.query(
                `SELECT title, summary FROM sessions
                 WHERE "projectId"=$1 AND "sessionId"!=$2
                   AND "deletedAt" IS NULL
                   AND summary IS NOT NULL AND "summaryEmbedding" IS NOT NULL
                 ORDER BY "summaryEmbedding" <=> $3::vector
                 LIMIT 5`,
                [project.id, sid, vec]
              );
              relatedSessions = rows;
            }
          }
        } catch { /* pgvector unavailable — fall through to recency fallback */ }
      }

      if (relatedSessions.length === 0) {
        const { rows } = await pool.query(
          `SELECT title, summary FROM sessions
           WHERE "projectId"=$1 AND "sessionId"!=$2
             AND "deletedAt" IS NULL AND summary IS NOT NULL
           ORDER BY "updatedAt" DESC LIMIT 5`,
          [project.id, sid]
        );
        relatedSessions = rows;
      }

      if (relatedSessions.length > 0) {
        const parts = relatedSessions.map((s, i) =>
          `[Chat ${i + 1}: ${s.title || 'Untitled'}]\n${s.summary}`
        );
        pushBlock(`Related project conversations:\n\n${parts.join('\n\n')}`, false);
      }
    } catch (err) {
      console.error('[related-sessions] error:', err.message);
    }
  }

  // ── Block 5: Today's date + web search notice (no cache_control — dynamic) ──
  {
    const now = new Date();
    const todayStr = userTimezone
      ? new Intl.DateTimeFormat('en-CA', { timeZone: userTimezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
      : now.toISOString().slice(0, 10);
    const parts = [`Today's date is ${todayStr}.`];

    if (userId) {
      const profile = await getUserProfile(userId);
      const location = [profile.user_city, profile.user_state, profile.user_country].filter(Boolean).join(', ');
      if (profile.user_name || location) {
        let sentence = 'You are speaking with';
        if (profile.user_name) sentence += ` ${profile.user_name}`;
        if (location) sentence += `, located in ${location}`;
        sentence += '. Default all research, prices and recommendations to their country and currency.';
        if (userTimezone) {
          try {
            const localTimeStr = now.toLocaleString('en-AU', {
              timeZone: userTimezone,
              hour: 'numeric',
              minute: '2-digit',
              timeZoneName: 'short',
            });
            sentence += ` Their current local time is ${localTimeStr}.`;
          } catch {}
        }
        parts.push(sentence);
      }
    }

    if (webSearch) {
      // swapped for the "cannot search" line once the model is known, when its path has no search tool (chatSearchNotice.js)
      parts.push(chatSearchNotice.WEB_SEARCH_NOTICE);
    }

    // Task-tool guidance lives in this final uncached block: it changes with the flag and must
    // never add a fifth cache_control breakpoint (Anthropic allows at most four).
    if (visualCards && visualCards.length) parts.push(cardTools.guidance(visualCards));
    // Figures and charts in answers (docs/chat-figures.md): also in this uncached tail, since it changes with the flag
    if (figures) parts.push(await chatFigures.guidance());
    // Charts from the person's own Finance / Shares data (services/chatData): the read-only data tools they get
    if (dataKinds && dataKinds.length) parts.push(chatData.guidance(dataKinds));

    pushBlock(parts.join('\n\n'), false); // no cache_control
  }

  return { blocks, ragFallbackActive };
}

async function buildMessageContent(text, attachmentIds, urlAttachments, inlineImages) {
  const hasFiles = attachmentIds && attachmentIds.length > 0;
  const hasUrls = urlAttachments && urlAttachments.length > 0;
  const hasInline = inlineImages && inlineImages.length > 0;
  if (!hasFiles && !hasUrls && !hasInline) return text;

  const blocks = [];

  for (const img of (inlineImages || [])) {
    blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.data } });
  }

  for (const fileId of (attachmentIds || [])) {
    const { rows } = await pool.query('SELECT * FROM files WHERE id=$1', [fileId]);
    const file = rows[0];
    if (!file) continue;
    if (file.mimetype && file.mimetype.startsWith('image/')) {
      try {
        const data = fs.readFileSync(file.path).toString('base64');
        blocks.push({ type: 'image', source: { type: 'base64', media_type: file.mimetype, data } });
      } catch (err) {
        console.error('Could not read image file:', err.message);
      }
    } else if (file.anthropicFileId) {
      blocks.push({ type: 'document', source: { type: 'file', file_id: file.anthropicFileId } });
    } else if (file.extractedText) {
      blocks.push({ type: 'text', text: `[Attached file: ${file.name}]\n\n${file.extractedText.substring(0, 8000)}` });
    } else {
      blocks.push({ type: 'text', text: `[Attached file: ${file.name} (${file.mimetype}) — content not extractable]` });
    }
  }

  for (const ua of (urlAttachments || [])) {
    if (ua.content) {
      const label = ua.url?.startsWith('gmail://') ? 'Email thread' : 'Web page';
      blocks.push({
        type: 'text',
        text: `[${label}: ${ua.title || ua.url}]\n\n${ua.content}`,
      });
    }
  }

  blocks.push({ type: 'text', text });
  return blocks;
}

const MAX_URL_TEXT_PERSIST = 120000;

/** Prepend fetched URL text so DB-stored user rows replay context (aligned with buildMessageContent labels). */
function prependUrlAttachmentsPlainText(text, urlAttachments) {
  if (!urlAttachments || !urlAttachments.length) return text;
  const parts = [];
  let total = 0;
  for (const ua of urlAttachments) {
    const raw = typeof ua.content === 'string' ? ua.content.trim() : '';
    if (!raw) continue;
    const label = ua.url?.startsWith('gmail://') ? 'Email thread' : 'Web page';
    let body = raw;
    if (total + body.length > MAX_URL_TEXT_PERSIST) {
      body = `${body.slice(0, Math.max(0, MAX_URL_TEXT_PERSIST - total))}\n\n[URL content truncated for storage]`;
    }
    total += body.length;
    parts.push(`[${label}: ${ua.title || ua.url}]\n\n${body}`);
    if (total >= MAX_URL_TEXT_PERSIST) break;
  }
  if (!parts.length) return text;
  return `${parts.join('\n\n---\n\n')}\n\n---\n\n${text}`;
}

function findLastUserIndex(messages) {
  if (!Array.isArray(messages)) return -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return i;
  }
  return -1;
}

function classifyStreamError(err) {
  const msg = err.message || '';
  const status = err.status || err.statusCode || 0;
  if (/anthropic_api_key is not configured/i.test(msg)) {
    return { code: 'auth', message: 'Anthropic API key is not configured.', hint: 'Add ANTHROPIC_API_KEY to your Railway environment variables.' };
  }
  if (/gemini_api_key is not configured/i.test(msg)) {
    return { code: 'auth', message: 'Gemini API key is not configured.', hint: 'Add GEMINI_API_KEY to your Railway environment variables.' };
  }
  if (/local ollama models are only available|ollama api error|ollama model/i.test(msg)) {
    return { code: 'auth', message: 'Local Ollama model is unavailable.', hint: 'Start Ollama locally and confirm the selected model is installed.' };
  }
  if (status === 402 || /credit.balance.is.too.low|insufficient.credit/i.test(msg)) {
    return { code: 'billing', message: 'Anthropic credit balance is too low.', hint: 'Top up your account at console.anthropic.com/settings/billing.' };
  }
  if (status === 403 && /credit|billing|payment/i.test(msg)) {
    return { code: 'billing', message: 'Anthropic billing issue — credit balance may be exhausted.', hint: 'Check your account at console.anthropic.com/settings/billing.' };
  }
  if (status === 401 || /invalid.api.key|authentication.error|api.key.not.valid|API_KEY_INVALID/i.test(msg)) {
    return { code: 'auth', message: 'API key is invalid or rejected.', hint: 'Check your ANTHROPIC_API_KEY (or GEMINI_API_KEY) in Railway environment variables.' };
  }
  if (status === 429 || /rate.limit|too.many.request|quota.exceeded|RESOURCE_EXHAUSTED/i.test(msg)) {
    return { code: 'rate_limit', message: 'Rate limit or quota exceeded.', hint: 'Wait a moment and try again, or check your API usage limits.' };
  }
  if (/model.not.found|invalid.model|does not exist|unknown model|models\/.*is not found|not supported.*model/i.test(msg)) {
    return { code: 'model', message: 'Model not found or unavailable.', hint: 'Switch to a different model using the model selector in the chat header.' };
  }
  if (/timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED/i.test(msg) || err.code === 'ETIMEDOUT') {
    return { code: 'timeout', message: 'Request timed out.', hint: 'The AI provider may be slow or unreachable. Try again in a moment.' };
  }
  return { code: 'unknown', message: 'An error occurred while generating the response.', hint: msg || 'Try again. If the problem persists, check the server logs.' };
}

// GET /api/chat/model-status — returns which providers are configured/available
router.get('/model-status', async (req, res) => {
  res.json({
    anthropic: !!process.env.ANTHROPIC_API_KEY,
    gemini: !!process.env.GEMINI_API_KEY,
    deepseek: !!process.env.DEEPSEEK_API_KEY,
    ollama: await isOllamaAvailable(),
    fal: !!process.env.FAL_API_KEY,
    serper: !!process.env.SERPER_SEARCH_API_KEY?.trim(),
    search: !!process.env.SEARCH_API_KEY?.trim(),
  });
});

// GET /api/chat/ollama-status — local Ollama reachability + installed tags for Settings
router.get('/ollama-status', async (req, res) => {
  try {
    const { listOllamaModels } = require('../services/ollamaClient');
    const status = await listOllamaModels();
    res.json(status);
  } catch (err) {
    res.status(500).json({
      available: false,
      isLocalRuntime: false,
      baseUrl: null,
      models: [],
      reason: err.message || 'Could not query Ollama',
    });
  }
});

// POST /api/chat/test-model — quick non-streaming test of a single model
router.post('/test-model', async (req, res) => {
  const { modelId } = req.body;
  if (!modelId) return res.status(400).json({ ok: false, error: 'modelId required' });
  try {
    const configuredProvider = await getConfiguredModelProvider(req.user?.id, modelId);
    if (isImageModelProvider(configuredProvider)) {
      if (!process.env.FAL_API_KEY) return res.json({ ok: false, code: 'auth', error: 'FAL_API_KEY is not configured.' });
      res.json({ ok: true, response: 'FAL API key configured. This model is available for Graphics generation.' });
    } else if (isSearchModelProvider(configuredProvider)) {
      if (configuredProvider === 'serper') {
        if (!process.env.SERPER_SEARCH_API_KEY?.trim()) {
          return res.json({ ok: false, code: 'auth', error: 'SERPER_SEARCH_API_KEY is not configured.' });
        }
        res.json({ ok: true, response: 'Serper API key configured. Used for Recipes grocery prices.' });
      } else {
        if (!process.env.SEARCH_API_KEY?.trim()) {
          return res.json({ ok: false, code: 'auth', error: 'SEARCH_API_KEY is not configured.' });
        }
        res.json({ ok: true, response: 'SerpAPI key configured. Used for Recipes grocery prices.' });
      }
    } else if (isOllamaModel(modelId, configuredProvider)) {
      if (!await isOllamaAvailable()) return res.json({ ok: false, code: 'auth', error: 'Ollama is not available locally.' });
      const text = await callModel(modelId.startsWith('ollama:') ? modelId : `ollama:${modelId}`, 'Reply with only the word "ok".', { maxTokens: 10 });
      res.json({ ok: true, response: text });
    } else if (isGemini(modelId)) {
      const geminiApiKey = process.env.GEMINI_API_KEY;
      if (!geminiApiKey) return res.json({ ok: false, code: 'auth', error: 'GEMINI_API_KEY is not configured.' });
      const { GoogleGenerativeAI } = require('@google/generative-ai');
      const genai = new GoogleGenerativeAI(geminiApiKey);
      const gModel = genai.getGenerativeModel({ model: modelId });
      const result = await gModel.generateContent('Reply with only the word "ok".');
      const text = result.response.text().trim();
      res.json({ ok: true, response: text });
    } else if (isDeepSeek(modelId)) {
      const dsKey = process.env.DEEPSEEK_API_KEY;
      if (!dsKey) return res.json({ ok: false, code: 'auth', error: 'DEEPSEEK_API_KEY is not configured.' });
      const dsRes = await fetch('https://api.deepseek.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${dsKey}` },
        body: JSON.stringify({ model: modelId, messages: [{ role: 'user', content: 'Reply with only the word "ok".' }], max_tokens: 10 }),
      });
      const dsData = await dsRes.json();
      if (!dsRes.ok) return res.json({ ok: false, code: 'auth', error: dsData.error?.message || `DeepSeek error ${dsRes.status}` });
      const text = dsData.choices?.[0]?.message?.content?.trim() || '';
      res.json({ ok: true, response: text });
    } else {
      if (!process.env.ANTHROPIC_API_KEY) return res.json({ ok: false, code: 'auth', error: 'ANTHROPIC_API_KEY is not configured.' });
      const response = await anthropic.messages.create({
        model: modelId,
        max_tokens: 10,
        messages: [{ role: 'user', content: 'Reply with only the word "ok".' }],
      });
      const text = response.content[0]?.text?.trim() || '';
      res.json({ ok: true, response: text });
    }
  } catch (err) {
    const classified = classifyStreamError(err);
    res.json({ ok: false, code: classified.code, error: classified.message, hint: classified.hint });
  }
});

// POST /api/chat
router.post('/', chatLimiter, async (req, res) => {
  const { messages, projectId, sessionId, attachmentIds, urlAttachments, inlineImages, model: reqModel, temperature: reqTemp, reasoning, webSearch, useNotes, voiceMode, replyStyle, userTimezone, studentCards: bodyStudentCards } = req.body;
  if (!messages || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'messages array required' });
  }

  const studentCards = !!bodyStudentCards;
  if (studentCards && !(await canAccessStudentWorkspaceFeature(req.user))) {
    return res.status(403).json({ error: 'Feature disabled for member accounts' });
  }

  const pid = studentCards ? null : (projectId != null && projectId !== '' ? Number(projectId) : null);

  // Async setup — runs before SSE headers are set so errors return JSON 500
  const { rows: projRows } = pid
    ? await pool.query('SELECT * FROM projects WHERE id=$1', [pid])
    : { rows: [] };
  const project = projRows[0] || null;
  const sid = sessionId || `session-${Date.now()}`;
  // Visual cards are opt-in per workspace/user (admins always have the flag, as with requireFeature).
  let chatVisualCards = false;
  let figuresAccess = false;
  let financeAccess = false;
  let sharesAccess = false;
  let ticketsAccess = false;
  let plansAccess = false;
  if (req.user?.id) {
    try {
      const access = req.user.isAdmin ? null : await loadFeatureAccess(req.user.id);
      chatVisualCards = !!req.user.isAdmin || access.chatVisualCards === true;
      figuresAccess = !!req.user.isAdmin || access.chatFigures === true;
      financeAccess = !!req.user.isAdmin || access.finance === true;
      sharesAccess = !!req.user.isAdmin || access.shares === true;
      ticketsAccess = !!req.user.isAdmin || access.tickets === true;
      plansAccess = !!req.user.isAdmin || access.plans === true;
    } catch { chatVisualCards = false; figuresAccess = false; financeAccess = false; sharesAccess = false; }
  }
  // the card tools this person gets: tasks with Visual cards, tickets / plan steps too when they can use Tickets / Plans (services/cards/chatTools.js)
  const cardKinds = cardTools.enabledKinds({ visualCards: chatVisualCards, tickets: ticketsAccess, plans: plansAccess });
  // read-only Finance / Shares data tools for charts: with figures and charts on, for the tools this person can open (services/chatData)
  const dataKinds = chatData.enabledKinds({ figures: figuresAccess && voiceMode !== true && !studentCards, finance: financeAccess, shares: sharesAccess });
  const { light: lightModel, standard: standardModel } = await getModelsForUser(req.user?.id);

  // Extract plain text from the last user message for RAG query
  const lastMsg = messages[messages.length - 1];
  const userMessage = typeof lastMsg?.content === 'string'
    ? lastMsg.content
    : Array.isArray(lastMsg?.content)
      ? lastMsg.content.filter(b => b.type === 'text').map(b => b.text).join(' ')
      : '';

  const effectiveWebSearch = studentCards ? false : !!webSearch;

  // Check session metadata before building prompt context so deleted chats cannot
  // continue streaming or participate in project RAG.
  const { rows: sessionRows } = await pool.query('SELECT * FROM sessions WHERE "sessionId"=$1', [sid]);
  const sessionMeta = sessionRows[0] || null;
  if (sessionMeta?.deletedAt) {
    return res.status(410).json({ error: 'This chat is deleted. Restore it from Chat History before continuing.' });
  }

  // Array of { type, text, cache_control? } blocks — used directly by Anthropic;
  // joined to a plain string for Gemini (which does not support content-block system params).
  let { blocks: systemBlocks, ragFallbackActive } = studentCards
    ? await buildStudentCardsSystemBlocks(req.user?.id ?? null, userTimezone || null)
    : await buildSystemPrompt(project, sid, effectiveWebSearch, userMessage, req.user?.id ?? null, userTimezone || null, cardKinds, figuresAccess && voiceMode !== true, dataKinds);

  // Essay style (the chat's Essay / Decorative switch): prose over headings and bullets. Before today's date, never cached; voice mode has its own.
  if (replyStyle === 'essay' && voiceMode !== true && !studentCards) {
    systemBlocks.splice(Math.max(0, systemBlocks.length - 1), 0, { type: 'text', text: ESSAY_STYLE });
  }

  // Talk it through (docs/talk.md): the reply will be read aloud, so it is asked for as speech, not as a document. Added before today's date, never cached.
  if (voiceMode === true && !studentCards) {
    const spoken = { type: 'text', text: 'The person is TALKING to you and will HEAR your reply read aloud by a voice. Reply the way you would speak: short, natural sentences, usually two to four of them, no more than a short paragraph unless they ask for detail. No lists, headings, tables, code, markdown symbols or links; say numbers, money and dates the way a person says them aloud. Do not say that you are being read aloud. If you need one thing from them to answer well, ask one short question.' };
    systemBlocks.splice(Math.max(0, systemBlocks.length - 1), 0, spoken);
  }

  // "Use my notes" (off unless the person switched it on for this chat): the notes that match this message go in with it, and which ones
  // are reported back so the screen can show them. See services/noteContext.js.
  let notesUsed = null;
  if (useNotes === true && !studentCards && req.user?.id) {
    const found = await noteContext.findNotesForChat(req.user.id, userMessage);
    notesUsed = noteContext.forScreen(found);
    systemBlocks.splice(0, systemBlocks.length, ...noteContext.withNotesBlock(systemBlocks, noteContext.buildNotesBlock(found)));
  }

  // Load all project Files API documents (PDFs uploaded to Anthropic) for persistent context
  const projectFileBlocks = [];
  if (pid) {
    const { rows: apiFiles } = await pool.query(
      'SELECT id, name, "anthropicFileId" FROM files WHERE "projectId"=$1 AND "anthropicFileId" IS NOT NULL',
      [pid]
    );
    for (const f of apiFiles) {
      projectFileBlocks.push({ type: 'document', source: { type: 'file', file_id: f.anthropicFileId } });
    }
  }

  let apiMessages;
  if (sessionMeta?.isSummarized && sessionMeta?.summaryContent) {
    let postSummaryMsgs = [];
    if (sessionMeta.summarizedAt) {
      const { rows } = await pool.query(
        'SELECT role, content FROM messages WHERE "sessionId"=$1 AND "createdAt" > $2 ORDER BY "createdAt" ASC',
        [sid, sessionMeta.summarizedAt]
      );
      postSummaryMsgs = rows;
    }

    const lastUserIdx = findLastUserIndex(messages);
    const lastUserMsg = lastUserIdx >= 0 ? messages[lastUserIdx] : null;
    apiMessages = [
      { role: 'user', content: `[Summary of previous conversation]\n\n${sessionMeta.summaryContent}` },
      { role: 'assistant', content: 'OK.' },
      ...postSummaryMsgs,
    ];
    if (lastUserMsg?.role === 'user' && (attachmentIds?.length || urlAttachments?.length || inlineImages?.length)) {
      apiMessages.push({ role: 'user', content: await buildMessageContent(lastUserMsg.content, attachmentIds, urlAttachments, inlineImages) });
    } else if (lastUserMsg) {
      apiMessages.push({ role: lastUserMsg.role, content: lastUserMsg.content });
    }
  } else {
    const lastUserIdx = findLastUserIndex(messages);
    apiMessages = await Promise.all(messages.map(async (m, i) => {
      if (i === lastUserIdx && m.role === 'user' && (attachmentIds?.length || urlAttachments?.length || inlineImages?.length)) {
        return { role: 'user', content: await buildMessageContent(m.content, attachmentIds, urlAttachments, inlineImages) };
      }
      return { role: m.role, content: m.content };
    }));
  }

  // Inject persistent project file blocks into the last user message (dedup against explicitly attached)
  if (projectFileBlocks.length > 0 && apiMessages.length > 0) {
    const lastMsg = apiMessages[apiMessages.length - 1];
    if (lastMsg.role === 'user') {
      const existingFileIds = new Set(
        Array.isArray(lastMsg.content)
          ? lastMsg.content.filter(b => b?.source?.type === 'file').map(b => b.source.file_id)
          : []
      );
      const newBlocks = projectFileBlocks.filter(b => !existingFileIds.has(b.source.file_id));
      if (newBlocks.length > 0) {
        if (Array.isArray(lastMsg.content)) {
          lastMsg.content = [...newBlocks, ...lastMsg.content];
        } else {
          lastMsg.content = [...newBlocks, { type: 'text', text: lastMsg.content }];
        }
      }
    }
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  let fullContent = '';
  // Set only by a successful native tool call (never by parsing assistant prose).
  let taskCard = null; // { kind, data } from services/cards/chatTools

  try {
    const canSelectChatModel = req.user?.isAdmin || await canMembersSelectModel();
    const safeReqModel = localSafeRequestedModel(reqModel, standardModel);
    const projectModel = preferLocalDefaultModel(standardModel) ? null : project?.model;
    const model = canSelectChatModel
      ? (safeReqModel || (studentCards ? standardModel : projectModel) || standardModel)
      : (studentCards ? standardModel : projectModel || standardModel);
    if (!model) {
      throw new Error('No model configured. Ask an admin to configure models in Settings.');
    }
    const configuredProvider = await getConfiguredModelProvider(req.user?.id, model);
    if (isImageModelProvider(configuredProvider)) {
      throw new Error('FAL models are image-generation models. Select a text model for chat, or use the Graphics agent.');
    }
    const useOllama = isOllamaModel(model, configuredProvider);
    // DeepSeek and local Ollama get no search tool: never tell them they can search, or DeepSeek writes its own tool-call markup as the answer
    if (effectiveWebSearch && !chatSearchNotice.pathHasSearch({ deepSeek: isDeepSeek(model), ollama: useOllama })) {
      systemBlocks = chatSearchNotice.withoutWebSearch(systemBlocks);
    }
    // The native task tool follows the same flag as visual cards. It is only offered on the
    // Anthropic and Gemini function-calling paths, never on Ollama or DeepSeek.
    const uiToolsEnabled = chatVisualCards && !studentCards && !useOllama && !isDeepSeek(model);
    // ...and a model not given the tool is not told about it either, or DeepSeek writes the tool call out as markup
    if (!uiToolsEnabled && cardKinds.length) systemBlocks = chatSearchNotice.withoutNotice(systemBlocks, cardTools.guidance(cardKinds));
    // the data tools follow the same rule: only on the Anthropic and Gemini paths, and not mentioned to a model without them
    const dataToolsEnabled = dataKinds.length > 0 && !studentCards && !useOllama && !isDeepSeek(model);
    if (!dataToolsEnabled && dataKinds.length) systemBlocks = chatSearchNotice.withoutNotice(systemBlocks, chatData.guidance(dataKinds));
    const toolRound = uiToolsEnabled || dataToolsEnabled;
    // One reply's tool calls, card and data together; results in call order (a call to a tool not offered gets a refusal)
    const runChatToolCalls = async (calls) => {
      const cardNames = uiToolsEnabled ? cardTools.names(cardKinds) : [];
      const dataNames = dataToolsEnabled ? chatData.names(dataKinds) : [];
      const cardCalls = calls.filter((c) => cardNames.includes(c.name));
      const dataCalls = calls.filter((c) => dataNames.includes(c.name));
      const cardOut = cardCalls.length ? await cardTools.runToolCalls(cardCalls, req.user?.id, cardKinds) : { results: [], card: null };
      if (cardOut.card) taskCard = cardOut.card;
      const dataOut = dataCalls.length ? await chatData.runToolCalls(dataCalls, req.user?.id, dataKinds) : [];
      return calls.map((c) => {
        const ci = cardCalls.indexOf(c);
        if (ci >= 0) return cardOut.results[ci];
        const di = dataCalls.indexOf(c);
        return di >= 0 ? dataOut[di] : { ok: false, error: 'Not available.' };
      });
    };
    const temperature = typeof reqTemp === 'number' ? Math.max(0, Math.min(1, reqTemp)) : 0.7;

    let inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheCreationTokens = 0;

    if (useOllama) {
      // ── Local Ollama path ────────────────────────────────────────────────────
      if (!await isOllamaAvailable()) throw new Error('Ollama API error: local Ollama server is not available');
      const ollamaMessages = toDeepSeekMessages(systemBlocks, apiMessages);
      const ollamaResponse = await callOllamaModel(model, ollamaMessages, {
        stream: true,
        maxTokens: 8096,
        temperature,
      });

      const reader = ollamaResponse.body.getReader();
      const decoder = new TextDecoder();
      let ollamaBuf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        ollamaBuf += decoder.decode(value, { stream: true });
        const lines = ollamaBuf.split('\n');
        ollamaBuf = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            const text = parsed.message?.content || '';
            if (text) {
              fullContent += text;
              res.write(`data: ${JSON.stringify({ delta: text, sessionId: sid })}\n\n`);
            }
            if (parsed.done) {
              inputTokens = parsed.prompt_eval_count || inputTokens;
              outputTokens = parsed.eval_count || outputTokens;
            }
          } catch {}
        }
      }

    } else if (isGemini(model)) {
      // ── Gemini path ──────────────────────────────────────────────────────────
      const geminiApiKey = process.env.GEMINI_API_KEY;
      if (!geminiApiKey) throw new Error('GEMINI_API_KEY is not configured');

      // Gemini does not support content-block system params — flatten to a string
      const systemPrompt = systemBlocks.map(b => b.text).join('\n\n');

      const genai = new GoogleGenerativeAI(geminiApiKey);
      const geminiConfig = {
        model,
        systemInstruction: systemPrompt,
        generationConfig: { temperature, maxOutputTokens: 8192 },
      };
      // Web search and the single-task function can coexist in one tools array.
      const geminiTools = [];
      if (effectiveWebSearch) geminiTools.push({ googleSearch: {} });
      const geminiFunctions = [
        ...(uiToolsEnabled ? cardTools.geminiDeclarations(cardKinds) : []),
        ...(dataToolsEnabled ? chatData.geminiDeclarations(dataKinds) : []),
      ];
      if (geminiFunctions.length) geminiTools.push({ functionDeclarations: geminiFunctions });
      if (geminiTools.length > 0) geminiConfig.tools = geminiTools;
      // Gemini 3 refuses Google Search alongside functions without this (400 "enable tool_config.include_server_side_tool_invocations")
      if (effectiveWebSearch && geminiFunctions.length) geminiConfig.toolConfig = { includeServerSideToolInvocations: true };
      const gModel = genai.getGenerativeModel(geminiConfig);

      const history = apiMessages.slice(0, -1).map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }],
      }));

      const lastMsg = apiMessages[apiMessages.length - 1];
      let lastParts;
      if (Array.isArray(lastMsg?.content)) {
        lastParts = lastMsg.content.map(block => {
          if (block.type === 'image') {
            return { inlineData: { mimeType: block.source.media_type, data: block.source.data } };
          }
          return { text: block.text || '' };
        });
      } else {
        lastParts = [{ text: lastMsg?.content || '' }];
      }

      // Contents are sent whole rather than through startChat: the SDK's chat joins streamed parts and drops the thought
      // signatures and search parts Gemini 3 needs replayed, and sends tool answers as role 'function', which it refuses.
      const contents = [...history, { role: 'user', parts: lastParts }];
      const streamResult = await gModel.generateContentStream({ contents });
      const modelParts = []; // the model's turn as streamed, for the tool follow-up

      for await (const chunk of streamResult.stream) {
        for (const part of chunk.candidates?.[0]?.content?.parts || []) {
          const last = modelParts[modelParts.length - 1];
          const plainText = (p) => p && typeof p.text === 'string' && Object.keys(p).length === 1;
          if (plainText(part) && plainText(last)) last.text += part.text; else modelParts.push({ ...part });
        }
        const text = chunk.text();
        if (text) {
          fullContent += text;
          res.write(`data: ${JSON.stringify({ delta: text, sessionId: sid })}\n\n`);
        }
      }

      const finalResponse = await streamResult.response;
      inputTokens = finalResponse.usageMetadata?.promptTokenCount || 0;
      outputTokens = finalResponse.usageMetadata?.candidatesTokenCount || 0;

      // One bounded tool round: execute, send function responses back on the same chat, then
      // stream only the model's final prose. No loop, so a model cannot chain more tool calls.
      if (toolRound) {
        const offered = [...(uiToolsEnabled ? cardTools.names(cardKinds) : []), ...(dataToolsEnabled ? chatData.names(dataKinds) : [])];
        const calls = modelParts
          .filter((part) => offered.includes(part?.functionCall?.name))
          .map((part) => ({ name: part.functionCall.name, id: part.functionCall.id, args: part.functionCall.args || {} }));
        if (calls.length > 0) {
          const results = await runChatToolCalls(calls);
          const functionResponseParts = results.map((result, i) => ({
            functionResponse: { name: calls[i].name, ...(calls[i].id ? { id: calls[i].id } : {}), response: result },
          }));
          const followup = await gModel.generateContentStream({
            contents: [...contents, { role: 'model', parts: modelParts }, { role: 'user', parts: functionResponseParts }],
          });
          for await (const chunk of followup.stream) {
            const text = chunk.text();
            if (text) {
              fullContent += text;
              res.write(`data: ${JSON.stringify({ delta: text, sessionId: sid })}\n\n`);
            }
          }
          const followupFinal = await followup.response;
          inputTokens += followupFinal?.usageMetadata?.promptTokenCount || 0;
          outputTokens += followupFinal?.usageMetadata?.candidatesTokenCount || 0;
        }
      }

    } else if (isDeepSeek(model)) {
      // ── DeepSeek path ────────────────────────────────────────────────────────
      const dsKey = process.env.DEEPSEEK_API_KEY;
      if (!dsKey) throw new Error('DEEPSEEK_API_KEY is not configured');

      const dsMessages = toDeepSeekMessages(systemBlocks, apiMessages);
      const dsResponse = await fetch('https://api.deepseek.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${dsKey}` },
        body: JSON.stringify({ model, messages: dsMessages, stream: true, max_tokens: 8096, temperature }),
      });

      if (!dsResponse.ok) {
        const errText = await dsResponse.text();
        throw new Error(`DeepSeek API error ${dsResponse.status}: ${errText}`);
      }

      const reader = dsResponse.body.getReader();
      const decoder = new TextDecoder();
      let dsBuf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        dsBuf += decoder.decode(value, { stream: true });
        const lines = dsBuf.split('\n');
        dsBuf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const raw = line.slice(6).trim();
          if (raw === '[DONE]') continue;
          try {
            const parsed = JSON.parse(raw);
            const text = parsed.choices?.[0]?.delta?.content;
            if (text) {
              fullContent += text;
              res.write(`data: ${JSON.stringify({ delta: text, sessionId: sid })}\n\n`);
            }
            if (parsed.usage) {
              inputTokens = parsed.usage.prompt_tokens || 0;
              outputTokens = parsed.usage.completion_tokens || 0;
            }
          } catch {}
        }
      }

    } else {
      // ── Anthropic path ───────────────────────────────────────────────────────
      if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not configured');
      const useReasoning = reasoning && (model.includes('sonnet') || model.includes('opus'));
      const streamParams = {
        model,
        max_tokens: useReasoning ? 16000 : 8096,
        // systemBlocks is an array of { type, text, cache_control? } — Anthropic accepts
        // this directly and uses the cache_control markers for prompt caching.
        system: systemBlocks,
        messages: apiMessages,
      };
      // The current Claude models refuse `temperature` and `thinking: enabled` with a 400; reasoning is `adaptive` (the model decides how much)
      if (useReasoning) streamParams.thinking = { type: 'adaptive' };
      const streamTools = [];
      if (effectiveWebSearch) streamTools.push({ type: 'web_search_20250305', name: 'web_search', max_uses: 3 });
      if (uiToolsEnabled) streamTools.push(...cardTools.anthropicDefinitions(cardKinds));
      if (dataToolsEnabled) streamTools.push(...chatData.anthropicDefinitions(dataKinds));
      if (streamTools.length > 0) streamParams.tools = streamTools;
      // Build beta header — combine features that require it
      const hasFileRefs = apiMessages.some(m =>
        Array.isArray(m.content) && m.content.some(b => b?.source?.type === 'file')
      );
      const hasCacheControl = systemBlocks.some(b => b.cache_control);
      const betaFeatures = [];
      if (hasCacheControl) betaFeatures.push('prompt-caching-2024-07-31');
      if (hasFileRefs) betaFeatures.push('files-api-2025-04-14');
      if (effectiveWebSearch) betaFeatures.push('web-search-2025-03-05');
      const streamOptions = betaFeatures.length > 0
        ? { headers: { 'anthropic-beta': betaFeatures.join(',') } }
        : {};

      // Text deltas from both turns go through the same SSE events. The follow-up adds its
      // token usage rather than replacing the first turn's counts.
      const consumeStream = async (stream, addUsage) => {
        for await (const chunk of stream) {
          if (chunk.type === 'message_start') {
            const usage = chunk.message?.usage || {};
            if (addUsage) {
              inputTokens += usage.input_tokens || 0;
              cacheReadTokens += usage.cache_read_input_tokens || 0;
              cacheCreationTokens += usage.cache_creation_input_tokens || 0;
            } else {
              inputTokens = usage.input_tokens || 0;
              cacheReadTokens = usage.cache_read_input_tokens || 0;
              cacheCreationTokens = usage.cache_creation_input_tokens || 0;
            }
          }
          if (chunk.type === 'message_delta' && chunk.usage) {
            if (addUsage) outputTokens += chunk.usage.output_tokens || 0;
            else outputTokens = chunk.usage.output_tokens || 0;
          }
          // Notify client when the model initiates a web search
          if (chunk.type === 'content_block_start' && chunk.content_block?.type === 'server_tool_use') {
            res.write(`data: ${JSON.stringify({ searching: true, sessionId: sid })}\n\n`);
          }
          if (chunk.type === 'content_block_delta') {
            if (chunk.delta?.type === 'thinking_delta') {
              res.write(`data: ${JSON.stringify({ thinkingDelta: chunk.delta.thinking, sessionId: sid })}\n\n`);
            } else if (chunk.delta?.type === 'text_delta') {
              const text = chunk.delta.text;
              fullContent += text;
              res.write(`data: ${JSON.stringify({ delta: text, sessionId: sid })}\n\n`);
            }
          }
        }
        return typeof stream.finalMessage === 'function' ? stream.finalMessage() : null;
      };

      const stream = anthropic.messages.stream(streamParams, streamOptions);
      const finalMessage = await consumeStream(stream, false);

      // Execute tool calls only after the first stream has ended, then send one bounded
      // follow-up turn with tool_result so the assistant can finish its prose. A second tool
      // round is impossible because `tools` is omitted from the follow-up request.
      if (toolRound) {
        const assistantBlocks = finalMessage?.content || [];
        const toolUses = assistantBlocks
          .filter((block) => block?.type === 'tool_use')
          .map((block) => ({ name: block.name, id: block.id, args: block.input }));
        if (toolUses.length > 0) {
          const results = await runChatToolCalls(toolUses);
          const toolResults = results.map((result, i) => ({
            type: 'tool_result',
            tool_use_id: toolUses[i].id,
            content: JSON.stringify(result),
          }));
          const followupParams = {
            ...streamParams,
            // a data call is followed by an explanation and usually a chart, so it gets more room than a card's one line
            max_tokens: Math.min(toolUses.some((t) => chatData.names(dataKinds).includes(t.name)) ? 4096 : 1024, streamParams.max_tokens),
            messages: [
              ...apiMessages,
              { role: 'assistant', content: assistantBlocks },
              { role: 'user', content: toolResults },
            ],
          };
          // keep web_search: the first turn's search blocks are replayed above and the API refuses them without the tool; only our own tools go
          const searchTool = streamTools.filter((t) => t.name === 'web_search');
          if (searchTool.length) followupParams.tools = searchTool; else delete followupParams.tools;
          await consumeStream(anthropic.messages.stream(followupParams, streamOptions), true);
        }
      }
    }

    // Cards can only come from a successful native tool call. Prose is never parsed into a
    // card: the Milestone 1 fenced-JSON trigger is retired, so a model writing ```vault-task-card
    // in an ordinary answer just produces ordinary text.
    const assistantContent = fullContent;

    let visualEnvelope = null;
    // Persist messages — wrapped separately so errors don't write to an ended response
    try {
      if (messages.length > 0) {
        const lastUserIdx = findLastUserIndex(messages);
        const lastUser = lastUserIdx >= 0 ? messages[lastUserIdx] : null;
        if (lastUser && lastUser.role === 'user') {
          let storedContent = lastUser.content;
          if (urlAttachments?.length) {
            storedContent = prependUrlAttachmentsPlainText(storedContent, urlAttachments);
          }
          if (attachmentIds?.length) {
            const names = await Promise.all(attachmentIds.map(async id => {
              const { rows } = await pool.query('SELECT name FROM files WHERE id=$1', [id]);
              return rows[0] ? rows[0].name : `file#${id}`;
            }));
            storedContent = `[Files: ${names.join(', ')}]\n${storedContent}`;
          }
          if (inlineImages?.length) {
            storedContent = `[Pasted image${inlineImages.length > 1 ? 's' : ''}: ${inlineImages.length}]\n${storedContent}`;
          }
          await pool.query(
            'INSERT INTO messages ("sessionId","projectId",role,content) VALUES ($1,$2,$3,$4)',
            [sid, pid, 'user', storedContent]
          );
          const { rows: assistantRows } = await pool.query(
            'INSERT INTO messages ("sessionId","projectId",role,content) VALUES ($1,$2,$3,$4) RETURNING id',
            [sid, pid, 'assistant', assistantContent]
          );
          const assistantMessageId = assistantRows[0]?.id;
          if (taskCard && Number.isInteger(assistantMessageId)) {
            const checked = require('../services/cards').validate(cardTools.envelopeFor(taskCard, sid, assistantMessageId));
            if (checked.ok) {
              visualEnvelope = checked.value;
              await pool.query('UPDATE messages SET "uiData"=$1 WHERE id=$2', [JSON.stringify(visualEnvelope), assistantMessageId]);
              // the shared card kit keeps every card, so its buttons work through one route (docs/cards.md)
              try { await require('../services/cards').recordCard(pool, { userId: req.user.id, host: 'chat', hostRef: `${sid}:${assistantMessageId}`, envelope: visualEnvelope }); } catch (err) { getLogger().warn({ err: err.message }, '[chat] card not recorded'); }
            }
          }
          if (pid) {
            await pool.query(
              'INSERT INTO search_index(type,"projectId",title,body) VALUES ($1,$2,$3,$4)',
              ['message', String(pid), `Chat: ${sid}`, assistantContent.substring(0, 500)]
            );
          }

          // Update token counts for session
          if (inputTokens || outputTokens) {
            const { rows: existRows } = await pool.query('SELECT "sessionId" FROM sessions WHERE "sessionId"=$1', [sid]);
            if (existRows[0]) {
              await pool.query(
                'UPDATE sessions SET "inputTokens"="inputTokens"+$1,"outputTokens"="outputTokens"+$2 WHERE "sessionId"=$3',
                [inputTokens, outputTokens, sid]
              );
            } else {
              await pool.query(
                'INSERT INTO sessions ("sessionId","projectId","userId","inputTokens","outputTokens") VALUES ($1,$2,$3,$4,$5)',
                [sid, pid, req.user?.id ?? null, inputTokens, outputTokens]
              );
            }
          }

          // Log token usage
          if ((inputTokens || outputTokens) && req.user?.id) {
            const cost = calculateCost(model, inputTokens, outputTokens);
            pool.query(
              `INSERT INTO usage_logs (user_id, session_id, model_id, input_tokens, output_tokens, estimated_cost_usd, feature, cache_read_tokens, cache_creation_tokens)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [req.user.id, sid, model, inputTokens, outputTokens, cost, studentCards ? 'student_cards' : 'chat', cacheReadTokens, cacheCreationTokens]
            ).catch(err => console.error('[usage] log error:', err.message));
          }

          // Auto-title new sessions (first message pair only)
          const { rows: countRows } = await pool.query('SELECT COUNT(*) as cnt FROM messages WHERE "sessionId"=$1', [sid]);
          const msgCount = Number(countRows[0]?.cnt || 0);
          if (msgCount <= 2 && !sessionMeta?.title) {
            const userSnippet = lastUser.content.substring(0, 300);
            const aiSnippet = assistantContent.substring(0, 300);
            const titleModel = (lightModel.startsWith('claude-') && !model.startsWith('claude-')) ? model : lightModel;
            const titleHint = studentCards
              ? 'This is a Student study session (flashcards/slides/summaries). '
              : '';
            callModel(
              titleModel,
              `${titleHint}Generate a concise 4-6 word title for this conversation. Return only the title, no punctuation, no quotes.\n\nUser: ${userSnippet}\n\nAssistant: ${aiSnippet}`,
              { maxTokens: 20 }
            ).then(title => {
              if (title) {
                pool.query(
                  `INSERT INTO sessions ("sessionId","projectId","userId",title) VALUES ($1,$2,$3,$4)
                   ON CONFLICT ("sessionId") DO UPDATE SET
                     title=EXCLUDED.title,
                     "userId"=COALESCE(sessions."userId", EXCLUDED."userId")`,
                  [sid, pid, req.user?.id ?? null, title]
                ).catch(() => {});
              }
            }).catch(() => {});
          }

          // Background: regenerate session summary for project-level RAG
          if (pid) {
            generateAndStoreSessionSummary(sid, req.user?.id ?? null, model).catch(() => {});
          }
        }
      }
    } catch (persistErr) {
      getLogger().error({ err: persistErr.message }, '[chat] persistence failed');
    }

    // The card travels on the same SSE channel as the text deltas. It is emitted after the
    // assistant row has an id so surfaceId can be globally unique: vault-<sessionId>-<messageId>.
    if (visualEnvelope && !res.writableEnded) {
      res.write(`data: ${JSON.stringify({ a2ui: visualEnvelope })}\n\n`);
    }
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ usage: { inputTokens, outputTokens, model, ragFallbackActive, ...(notesUsed ? { notesUsed } : {}) } })}\n\n`);
      res.write(`data: [DONE]\n\n`);
      res.end();
    }
  } catch (err) {
    const classified = classifyStreamError(err);
    console.error(`[chat] Stream error — model: ${reqModel || 'default'}, code: ${classified.code} —`, err.message);
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ streamError: classified })}\n\n`);
      res.end();
    }
  }
});

// POST /api/chat/sessions/seed — create a new session pre-seeded with an assistant message (branch feature)
router.post('/sessions/seed', async (req, res) => {
  const { projectId, title, content } = req.body;
  if (!projectId || !title || !content) return res.status(400).json({ error: 'projectId, title, and content required' });
  const sid = `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await pool.query(
      'INSERT INTO sessions ("sessionId","projectId","userId",title) VALUES ($1,$2,$3,$4)',
      [sid, projectId, req.user.id, title]
    );
    await pool.query(
      'INSERT INTO messages ("sessionId","projectId",role,content) VALUES ($1,$2,$3,$4)',
      [sid, projectId, 'assistant', content]
    );
    res.json({ sessionId: sid });
  } catch (err) {
    console.error('[seed]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/chat/sessions/branch-from-followup — create a new session seeded with AI content
// based on a follow-up question, the parent session's conversation, and the project brief.
router.post('/sessions/branch-from-followup', async (req, res) => {
  const { projectId, title, parentSessionId } = req.body;
  if (!projectId || !title) return res.status(400).json({ error: 'projectId and title required' });

  try {
    const { rows: projRows } = await pool.query('SELECT * FROM projects WHERE id=$1', [projectId]);
    const project = projRows[0];
    if (!project) return res.status(404).json({ error: 'Project not found' });

    // Parent session context — last 10 messages
    let parentContext = '';
    if (parentSessionId) {
      const { rows: msgs } = await pool.query(
        'SELECT role, content FROM messages WHERE "sessionId"=$1 ORDER BY "createdAt" DESC LIMIT 10',
        [parentSessionId]
      );
      parentContext = msgs.reverse()
        .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.substring(0, 600)}`)
        .join('\n\n');
    }

    // Project brief
    const briefParts = [];
    if (project.techStack) briefParts.push(`Tech stack: ${project.techStack}`);
    if (project.notes) briefParts.push(`Notes: ${project.notes}`);
    const brief = briefParts.join('\n');

    const promptParts = [
      `You are starting a new focused conversation in the project "${project.name}".`,
      brief ? `\nProject context:\n${brief}` : '',
      parentContext ? `\nRecent conversation this is branching from:\n${parentContext}` : '',
      `\nThe user wants to explore this specific topic: "${title}"`,
      '\nWrite a substantive, focused opening response (3–5 paragraphs) that dives directly into this topic. Draw on the project context and conversation above to make it specific and grounded. Do not introduce yourself or explain what you are doing — just begin the conversation.',
    ].filter(Boolean).join('\n');

    const { standard: standardModel } = await getModelsForUser(req.user?.id);
    let content = '';

    if (isGemini(standardModel)) {
      const geminiApiKey = process.env.GEMINI_API_KEY;
      if (!geminiApiKey) return res.status(500).json({ error: 'GEMINI_API_KEY not configured' });
      const genai = new GoogleGenerativeAI(geminiApiKey);
      const gModel = genai.getGenerativeModel({ model: standardModel, generationConfig: { maxOutputTokens: 2000 } });
      const result = await gModel.generateContent(promptParts);
      content = result.response.text().trim();
    } else if (isDeepSeek(standardModel)) {
      const dsKey = process.env.DEEPSEEK_API_KEY;
      if (!dsKey) return res.status(500).json({ error: 'DEEPSEEK_API_KEY not configured' });
      const dsRes = await fetch('https://api.deepseek.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${dsKey}` },
        body: JSON.stringify({ model: standardModel, messages: [{ role: 'user', content: promptParts }], max_tokens: 2000 }),
      });
      const dsData = await dsRes.json();
      content = dsData.choices?.[0]?.message?.content?.trim() || '';
    } else {
      if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'ANTHROPIC_API_KEY not configured' });
      const response = await anthropic.messages.create({
        model: standardModel,
        max_tokens: 2000,
        messages: [{ role: 'user', content: promptParts }],
      });
      content = response.content[0]?.text?.trim() || '';
    }

    if (!content) return res.status(500).json({ error: 'Failed to generate branch content' });

    const sid = `branch-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO sessions ("sessionId","projectId","userId",title,"branchedFrom") VALUES ($1,$2,$3,$4,$5)',
        [sid, projectId, req.user?.id ?? null, title, parentSessionId || null]
      );
      await client.query(
        'INSERT INTO messages ("sessionId","projectId",role,content) VALUES ($1,$2,$3,$4)',
        [sid, projectId, 'assistant', content]
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    res.json({ sessionId: sid });

    // Background: embed the generated content so this session appears in project RAG
    // Use title + opening content as the summary — no extra LLM call needed.
    const summaryText = `${title}\n\n${content.substring(0, 600)}`;
    embedTextVector(summaryText, { userId: req.user.id }).then((embedding) => {
      if (!embedding) return;
      const vec = `[${embedding.join(',')}]`;
      pool.query(
        `UPDATE sessions SET summary=$1, "summaryEmbedding"=$2 WHERE "sessionId"=$3`,
        [summaryText, vec, sid]
      ).catch(err => console.error('[branch-from-followup] summary embed error:', err.message));
    }).catch(() => {});

  } catch (err) {
    console.error('[branch-from-followup]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/chat/sessions/:sessionId/project — move an existing chat into a project
router.patch('/sessions/:sessionId/project', async (req, res) => {
  const { projectId } = req.body || {};
  const targetProjectId = projectId != null && projectId !== '' ? Number(projectId) : null;
  if (!targetProjectId) return res.status(400).json({ error: 'projectId required' });

  try {
    const { rows: projectRows } = await pool.query(
      'SELECT id, name FROM projects WHERE id=$1 AND "userId"=$2 AND "archived_at" IS NULL',
      [targetProjectId, req.user.id]
    );
    const project = projectRows[0];
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const { rows: sessionRows } = await pool.query(
      `SELECT s."sessionId", s."projectId", s.title, s."userId", p."userId" AS "projectOwnerId"
       FROM sessions s
       LEFT JOIN projects p ON p.id=s."projectId"
       WHERE s."sessionId"=$1
         AND s."deletedAt" IS NULL
         AND (s."userId"=$2 OR (s."projectId" IS NOT NULL AND p."userId"=$2))`,
      [req.params.sessionId, req.user.id]
    );
    const session = sessionRows[0];
    if (!session) return res.status(404).json({ error: 'Chat not found' });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'UPDATE sessions SET "projectId"=$1, "updatedAt"=NOW() WHERE "sessionId"=$2',
        [targetProjectId, req.params.sessionId]
      );
      await client.query(
        'UPDATE messages SET "projectId"=$1 WHERE "sessionId"=$2',
        [targetProjectId, req.params.sessionId]
      );
      await client.query(
        `DELETE FROM search_index WHERE type='message' AND title=$1`,
        [`Chat: ${req.params.sessionId}`]
      );
      const { rows: assistantRows } = await client.query(
        `SELECT content FROM messages WHERE "sessionId"=$1 AND role='assistant' ORDER BY "createdAt" ASC`,
        [req.params.sessionId]
      );
      for (const msg of assistantRows) {
        await client.query(
          'INSERT INTO search_index(type,"projectId",title,body) VALUES ($1,$2,$3,$4)',
          ['message', String(targetProjectId), `Chat: ${req.params.sessionId}`, String(msg.content || '').substring(0, 500)]
        );
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    res.json({ ok: true, session: { ...session, projectId: targetProjectId, projectName: project.name } });
    generateAndStoreSessionSummary(req.params.sessionId, req.user?.id ?? null).catch(() => {});
  } catch (err) {
    console.error('[move-session-project]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/chat/sessions/:sessionId/branch-response — create a project chat
// from the latest assistant response, preceded by a collapsible source summary.
router.post('/sessions/:sessionId/branch-response', async (req, res) => {
  const { projectId, title, messageIndex, messages: clientMessages } = req.body || {};
  const targetProjectId = projectId != null && projectId !== '' ? Number(projectId) : null;
  const branchTitle = String(title || '').trim();
  if (!targetProjectId || !branchTitle) return res.status(400).json({ error: 'projectId and title required' });

  try {
    const { rows: projectRows } = await pool.query(
      'SELECT id, name FROM projects WHERE id=$1 AND "userId"=$2 AND "archived_at" IS NULL',
      [targetProjectId, req.user.id]
    );
    const project = projectRows[0];
    if (!project) return res.status(404).json({ error: 'Project not found' });

    let sourceSession = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const { rows: sessionRows } = await pool.query(
        `SELECT s."sessionId", s."projectId", s.title, p."userId" AS "projectOwnerId"
         FROM sessions s
         LEFT JOIN projects p ON p.id=s."projectId"
         WHERE s."sessionId"=$1
           AND s."deletedAt" IS NULL
           AND (s."userId"=$2 OR (s."projectId" IS NOT NULL AND p."userId"=$2))`,
        [req.params.sessionId, req.user.id]
      );
      sourceSession = sessionRows[0] || null;
      if (sourceSession) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    if (!sourceSession) return res.status(404).json({ error: 'Source chat not found' });

    const { rows: dbMessages } = await pool.query(
      'SELECT role, content FROM messages WHERE "sessionId"=$1 ORDER BY "createdAt" ASC',
      [req.params.sessionId]
    );
    const suppliedMessages = Array.isArray(clientMessages)
      ? clientMessages
          .filter(m => m && (m.role === 'user' || m.role === 'assistant'))
          .map(m => ({ role: m.role, content: String(m.content || '') }))
      : [];
    const sourceMessages = suppliedMessages.length >= dbMessages.length ? suppliedMessages : dbMessages;
    if (sourceMessages.length === 0) return res.status(400).json({ error: 'No source messages to branch' });

    const selectedMessage = sourceMessages[Number(messageIndex)];
    if (!selectedMessage || selectedMessage.role !== 'assistant' || !selectedMessage.content.trim()) {
      return res.status(400).json({ error: 'Selected response not found' });
    }

    const transcript = sourceMessages
      .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
      .join('\n\n');
    const { standard: standardModel } = await getModelsForUser(req.user?.id);
    if (!standardModel) {
      return res.status(400).json({ error: 'No model configured. Ask an admin to configure models in Settings.' });
    }
    const summary = await callModel(
      standardModel,
      `Summarise this entire source conversation for a new branch chat. Capture the user's goals, important context, decisions, constraints, and any unresolved next steps. Keep it concise but complete. Plain text only.\n\n${transcript}`,
      { maxTokens: 1600 }
    );
    if (!summary) return res.status(500).json({ error: 'Failed to generate branch summary' });

    const newSessionId = `branch-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const summaryContent = `${BRANCH_SUMMARY_PREFIX}${summary.trim()}`;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO sessions ("sessionId","projectId","userId",title,"branchedFrom",summary) VALUES ($1,$2,$3,$4,$5,$6)',
        [newSessionId, targetProjectId, req.user?.id ?? null, branchTitle, req.params.sessionId, summary.trim()]
      );
      await client.query(
        'INSERT INTO messages ("sessionId","projectId",role,content,"createdAt") VALUES ($1,$2,$3,$4,NOW())',
        [newSessionId, targetProjectId, 'assistant', summaryContent]
      );
      await client.query(
        `INSERT INTO messages ("sessionId","projectId",role,content,"createdAt")
         VALUES ($1,$2,$3,$4,NOW() + INTERVAL '1 millisecond')`,
        [newSessionId, targetProjectId, 'assistant', selectedMessage.content]
      );
      await client.query(
        'INSERT INTO search_index(type,"projectId",title,body) VALUES ($1,$2,$3,$4)',
        ['message', String(targetProjectId), `Chat: ${newSessionId}`, `${summary}\n\n${selectedMessage.content}`.substring(0, 500)]
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    res.json({ sessionId: newSessionId, projectId: targetProjectId });

    embedTextVector(summary, { userId: req.user.id }).then((embedding) => {
      if (!embedding) return;
      const vec = `[${embedding.join(',')}]`;
      pool.query(
        `UPDATE sessions SET "summaryEmbedding"=$1 WHERE "sessionId"=$2`,
        [vec, newSessionId]
      ).catch(err => console.error('[branch-response] summary embed error:', err.message));
    }).catch(() => {});
  } catch (err) {
    console.error('[branch-response]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/chat/recent — cross-workspace recents for home Continue list
router.get('/recent', async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 25, 1), 50);
    const { rows } = await pool.query(`
      SELECT
        m."sessionId",
        MIN(s.title) as title,
        MIN(m."projectId") as "projectId",
        MIN(p.name) as "projectName",
        MAX(m."createdAt") as "lastAt",
        (SELECT content FROM messages m2 WHERE m2."sessionId" = m."sessionId" AND m2.role = 'user' ORDER BY m2."createdAt" ASC LIMIT 1) as "firstUserMsg",
        (SELECT content FROM messages m2 WHERE m2."sessionId" = m."sessionId" AND m2.role = 'assistant' ORDER BY m2."createdAt" DESC LIMIT 1) as "lastMsg"
      FROM messages m
      LEFT JOIN sessions s ON s."sessionId" = m."sessionId"
      LEFT JOIN projects p ON p.id = m."projectId"
      WHERE s."deletedAt" IS NULL
        AND (s."userId" = $1 OR (m."projectId" IS NOT NULL AND p."userId" = $1))
      GROUP BY m."sessionId"
      ORDER BY MAX(m."createdAt") DESC
      LIMIT $2
    `, [req.user.id, limit]);
    res.json(rows);
  } catch (err) {
    console.error('[recent]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/chat/sessions/general — sessions with no project (must be before :projectId)
router.get('/sessions/general', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT m."sessionId", MIN(m."createdAt") as "startedAt",
        MAX(m."createdAt") as "lastAt",
        s.title, COALESCE(s."isSummarized", 0) as "isSummarized",
        COALESCE(s.starred, 0) as starred,
        COALESCE(s."inputTokens", 0) as "inputTokens",
        COALESCE(s."outputTokens", 0) as "outputTokens",
        (SELECT content FROM messages m2 WHERE m2."sessionId" = m."sessionId" AND m2.role = 'user' ORDER BY m2."createdAt" ASC LIMIT 1) as "firstUserMsg"
      FROM messages m
      LEFT JOIN sessions s ON s."sessionId" = m."sessionId"
      WHERE m."projectId" IS NULL AND s."userId"=$1 AND s."deletedAt" IS NULL
      GROUP BY m."sessionId", s."sessionId"
      ORDER BY MAX(m."createdAt") DESC
      LIMIT 100
    `, [req.user.id]);
    res.json(rows);
  } catch (err) {
    console.error('[sessions/general]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/chat/all-history?from=ISO&to=ISO — all sessions across all projects
router.get('/all-history', async (req, res) => {
  try {
    const { from, to } = req.query;
    const fromDate = from || '2000-01-01';
    const toDate = to || '2099-12-31';
    const { rows } = await pool.query(`
      SELECT
        m."sessionId",
        MIN(s.title) as title,
        MIN(m."projectId") as "projectId",
        MIN(p.name) as "projectName",
        MAX(m."createdAt") as "lastAt",
        COALESCE(MAX(s.starred), 0) as starred,
        (SELECT content FROM messages m2 WHERE m2."sessionId" = m."sessionId" AND m2.role = 'user' ORDER BY m2."createdAt" ASC LIMIT 1) as "firstUserMsg",
        (SELECT content FROM messages m2 WHERE m2."sessionId" = m."sessionId" AND m2.role = 'assistant' ORDER BY m2."createdAt" DESC LIMIT 1) as "lastMsg"
      FROM messages m
      LEFT JOIN sessions s ON s."sessionId" = m."sessionId"
      LEFT JOIN projects p ON p.id = m."projectId"
      WHERE m."createdAt" >= $1 AND m."createdAt" <= $2
        AND s."deletedAt" IS NULL
        AND (s."userId" = $3 OR (m."projectId" IS NOT NULL AND p."userId" = $3))
      GROUP BY m."sessionId"
      ORDER BY MAX(m."createdAt") DESC
      LIMIT 300
    `, [fromDate, toDate, req.user.id]);
    res.json(rows);
  } catch (err) {
    console.error('[all-history]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/chat/deleted-history?from=ISO&to=ISO — restorable deleted sessions
router.get('/deleted-history', async (req, res) => {
  try {
    const { from, to } = req.query;
    const fromDate = from || '2000-01-01';
    const toDate = to || '2099-12-31';
    const { rows } = await pool.query(`
      SELECT
        s."sessionId",
        s.title,
        s."projectId",
        p.name as "projectName",
        COALESCE(MAX(m."createdAt"), s."updatedAt", s."createdAt") as "lastAt",
        s."deletedAt",
        (SELECT content FROM messages m2 WHERE m2."sessionId" = s."sessionId" AND m2.role = 'assistant' ORDER BY m2."createdAt" DESC LIMIT 1) as "lastMsg"
      FROM sessions s
      LEFT JOIN messages m ON m."sessionId" = s."sessionId"
      LEFT JOIN projects p ON p.id = s."projectId"
      WHERE s."deletedAt" IS NOT NULL
        AND s."deletedAt" >= $1 AND s."deletedAt" <= $2
        AND (s."userId" = $3 OR (s."projectId" IS NOT NULL AND p."userId" = $3))
      GROUP BY s."sessionId", p.name
      ORDER BY s."deletedAt" DESC
      LIMIT 300
    `, [fromDate, toDate, req.user.id]);
    res.json(rows);
  } catch (err) {
    console.error('[deleted-history]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/chat/sessions/:projectId — list sessions for a project
router.get('/sessions/:projectId', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT m."sessionId", MIN(m."createdAt") as "startedAt",
        MAX(m."createdAt") as "lastAt",
        s.title, COALESCE(s."isSummarized", 0) as "isSummarized",
        COALESCE(s.starred, 0) as starred,
        COALESCE(s."inputTokens", 0) as "inputTokens",
        COALESCE(s."outputTokens", 0) as "outputTokens",
        (SELECT content FROM messages m2 WHERE m2."sessionId" = m."sessionId" AND m2.role = 'user' ORDER BY m2."createdAt" ASC LIMIT 1) as "firstUserMsg"
      FROM messages m
      LEFT JOIN sessions s ON s."sessionId" = m."sessionId"
      LEFT JOIN projects p ON p.id = m."projectId"
      WHERE m."projectId"=$1 AND p."userId"=$2 AND s."deletedAt" IS NULL
      GROUP BY m."sessionId", s."sessionId"
      ORDER BY MAX(m."createdAt") DESC
    `, [req.params.projectId, req.user.id]);
    res.json(rows);
  } catch (err) {
    console.error('[sessions/:projectId]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/chat/history/:sessionId
router.get('/history/:sessionId', async (req, res) => {
  try {
    const { rows: sessionRows } = await pool.query(
      `SELECT s."sessionId", s."deletedAt"
       FROM sessions s
       LEFT JOIN projects p ON p.id = s."projectId"
       WHERE s."sessionId"=$1
         AND (s."userId"=$2 OR (s."projectId" IS NOT NULL AND p."userId"=$2))`,
      [req.params.sessionId, req.user.id]
    );
    const session = sessionRows[0];
    if (!session) {
      const { rows: fallbackRows } = await pool.query(
        `SELECT m.*
         FROM messages m
         LEFT JOIN projects p ON p.id = m."projectId"
         WHERE m."sessionId"=$1
           AND m."projectId" IS NOT NULL
           AND p."userId"=$2
         ORDER BY m."createdAt" ASC`,
        [req.params.sessionId, req.user.id]
      );
      if (!fallbackRows.length) return res.status(404).json({ error: 'Chat not found' });
      return res.json(fallbackRows);
    }
    if (session.deletedAt) return res.status(410).json({ error: 'This chat is deleted. Restore it from Chat History before opening.' });

    const { rows } = await pool.query(
      'SELECT * FROM messages WHERE "sessionId"=$1 ORDER BY "createdAt" ASC',
      [req.params.sessionId]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The ownership rule every session-scoped chat route must apply: the caller owns the session, or
// owns the project it lives in. A chat with no saved session row yet is the caller's only if its
// messages sit in one of the caller's projects (so an unsaved chat can't be claimed by id alone).
async function ownsSession(userId, sessionId) {
  const { rows } = await pool.query(
    `SELECT 1
     WHERE EXISTS (
       SELECT 1 FROM sessions s LEFT JOIN projects p ON p.id = s."projectId"
       WHERE s."sessionId" = $1 AND (s."userId" = $2 OR (s."projectId" IS NOT NULL AND p."userId" = $2))
     )
     OR (
       NOT EXISTS (SELECT 1 FROM sessions WHERE "sessionId" = $1)
       AND EXISTS (SELECT 1 FROM messages m JOIN projects p ON p.id = m."projectId" WHERE m."sessionId" = $1 AND p."userId" = $2)
     )`,
    [sessionId, userId]
  );
  return rows.length > 0;
}

/**
 * POST /api/chat/a2ui/action — the only write path a visual chat card can reach.
 * A button sends an allowlisted action name and its card context; the server checks the session,
 * the stored envelope and the task all belong to this user before mutating anything. No user
 * content (title, context, error bodies) is logged.
 */
router.post('/a2ui/action', requireAuth, requireFeature('chatVisualCards'), async (req, res) => {
  // Older chat cards post here; the shared card kit does the work (POST /api/cards/action is the same thing for any tool).
  const checked = chatUiCatalog.validateActionRequest(req.body);
  if (!checked.ok) return res.status(400).json({ error: checked.error });
  const { surfaceId, messageId, actionName, context } = checked.value;
  const surface = chatUiCatalog.parseSurfaceId(surfaceId);
  if (!surface || surface.messageId !== messageId) return res.status(400).json({ error: 'Invalid surfaceId' });
  try {
    if (!await ownsSession(req.user.id, surface.sessionId)) return res.status(404).json({ error: 'Chat not found' });
    const cards = require('../services/cards');
    try {
      const out = await cards.act(pool, req.user.id, { surfaceId, actionName, context });
      return res.json({ ...out, messageId });
    } catch (err) {
      if (err instanceof cards.CardError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  } catch (err) {
    getLogger().error({ err: err.message, actionName }, '[chat/a2ui] action failed');
    return res.status(500).json({ error: 'Could not complete the action' });
  }
});

// GET /api/chat/sessions/:sessionId/summary
router.get('/sessions/:sessionId/summary', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT s."isSummarized", s."summaryContent",
              (s."userId" = $2 OR (s."projectId" IS NOT NULL AND p."userId" = $2)) AS mine
       FROM sessions s LEFT JOIN projects p ON p.id = s."projectId"
       WHERE s."sessionId"=$1`,
      [req.params.sessionId, req.user.id]
    );
    const session = rows[0];
    // A chat that exists but isn't yours: never reveal its summary. (No row at all = a new chat,
    // which legitimately has nothing yet.)
    if (session && !session.mine) return res.status(404).json({ error: 'Chat not found' });
    res.json({
      isSummarized: session?.isSummarized ? true : false,
      summaryContent: session?.summaryContent || null,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/chat/sessions/:sessionId/title
router.patch('/sessions/:sessionId/title', async (req, res) => {
  try {
    const { title } = req.body;
    const { rows } = await pool.query('SELECT "sessionId" FROM sessions WHERE "sessionId"=$1', [req.params.sessionId]);
    if (rows[0]) {
      if (!(await ownsSession(req.user.id, req.params.sessionId))) return res.status(404).json({ error: 'Chat not found' });
      await pool.query('UPDATE sessions SET title=$1,"updatedAt"=NOW() WHERE "sessionId"=$2', [title || '', req.params.sessionId]);
    } else {
      await pool.query('INSERT INTO sessions ("sessionId","userId",title) VALUES ($1,$2,$3)', [req.params.sessionId, req.user?.id ?? null, title || '']);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/chat/sessions/:sessionId/summary — revert to full thread
router.delete('/sessions/:sessionId/summary', async (req, res) => {
  try {
    if (!(await ownsSession(req.user.id, req.params.sessionId))) return res.status(404).json({ error: 'Chat not found' });
    await pool.query(
      'UPDATE sessions SET "isSummarized"=0,"summaryContent"=NULL,"summarizedAt"=NULL WHERE "sessionId"=$1',
      [req.params.sessionId]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/chat/sessions/:sessionId/summarize
router.post('/sessions/:sessionId/summarize', async (req, res) => {
  const { sessionId } = req.params;
  if (!(await ownsSession(req.user.id, sessionId))) return res.status(404).json({ error: 'Chat not found' });
  const { rows: msgs } = await pool.query(
    'SELECT * FROM messages WHERE "sessionId"=$1 ORDER BY "createdAt" ASC',
    [sessionId]
  );
  if (msgs.length === 0) return res.status(400).json({ error: 'No messages to summarize' });

  const conversationText = msgs
    .map(m => `${m.role === 'user' ? 'User' : 'Claude'}: ${m.content}`)
    .join('\n\n');

  const { standard: standardModel } = await getModelsForUser(req.user?.id);

  try {
    const summary = await callModel(
      standardModel,
      `Summarise this conversation. Capture all decisions, context, facts, next steps. This replaces the full thread as context — be complete:\n\n${conversationText}`,
      { maxTokens: 2000 }
    );
    const { rows: existing } = await pool.query('SELECT "sessionId" FROM sessions WHERE "sessionId"=$1', [sessionId]);
    if (existing[0]) {
      await pool.query(
        'UPDATE sessions SET "isSummarized"=1,"summaryContent"=$1,"summarizedAt"=NOW() WHERE "sessionId"=$2',
        [summary, sessionId]
      );
    } else {
      const pid = msgs[0]?.projectId;
      await pool.query(
        'INSERT INTO sessions ("sessionId","projectId","userId","isSummarized","summaryContent","summarizedAt") VALUES ($1,$2,$3,1,$4,NOW())',
        [sessionId, pid, req.user?.id ?? null, summary]
      );
    }
    res.json({ summary });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Messages this user may delete: those in a session they own, or in a project they own — the
// same ownership rule the other chat routes use.
async function ownedMessageIds(userId, ids) {
  const { rows } = await pool.query(
    `SELECT m.id
     FROM messages m
     JOIN sessions s ON s."sessionId" = m."sessionId"
     LEFT JOIN projects p ON p.id = s."projectId"
     WHERE m.id = ANY($1::int[])
       AND (s."userId" = $2 OR (s."projectId" IS NOT NULL AND p."userId" = $2))`,
    [ids, userId]
  );
  return rows.map((r) => r.id);
}

// DELETE /api/chat/messages/pair — delete a user+assistant pair by position.
// Legacy (position-based); the chat UI now uses the id-based routes below. Still checks the
// caller owns the session — it previously deleted from any session id it was given.
router.delete('/messages/pair', async (req, res) => {
  try {
    const { sessionId, startIndex } = req.body;
    if (!sessionId || startIndex == null) return res.status(400).json({ error: 'sessionId and startIndex required' });
    const { rows: own } = await pool.query(
      `SELECT 1 FROM sessions s LEFT JOIN projects p ON p.id = s."projectId"
       WHERE s."sessionId"=$1 AND (s."userId"=$2 OR (s."projectId" IS NOT NULL AND p."userId"=$2))`,
      [sessionId, req.user.id]
    );
    if (!own.length) return res.status(404).json({ error: 'Session not found' });
    const { rows: msgs } = await pool.query('SELECT id FROM messages WHERE "sessionId"=$1 ORDER BY id ASC', [sessionId]);
    const toDelete = [msgs[startIndex], msgs[startIndex + 1]].filter(Boolean);
    for (const msg of toDelete) await pool.query('DELETE FROM messages WHERE id=$1', [msg.id]);
    res.json({ deleted: toDelete.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/chat/messages — body { ids: number[] }. HARD delete: the rows are removed, not
// flagged. Because every reply is built from the stored messages, a deleted message also stops
// influencing later replies; its bookmark (if any) goes with it (ON DELETE CASCADE). All-or-
// nothing: if any id isn't one of the caller's messages, nothing is deleted.
// (Session summaries/titles already generated are not rewritten.)
router.delete('/messages', async (req, res) => {
  try {
    const raw = req.body?.ids;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) {
      return res.status(400).json({ error: 'ids must be an array of 1-50 message ids' });
    }
    const ids = [...new Set(raw.map(Number))];
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) return res.status(400).json({ error: 'ids must be positive integers' });
    const owned = await ownedMessageIds(req.user.id, ids);
    if (owned.length !== ids.length) return res.status(404).json({ error: 'Message not found' });
    const { rowCount } = await pool.query('DELETE FROM messages WHERE id = ANY($1::int[])', [ids]);
    res.json({ deleted: rowCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/chat/messages/:id — hard delete one message.
router.delete('/messages/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid message id' });
    const owned = await ownedMessageIds(req.user.id, [id]);
    if (!owned.length) return res.status(404).json({ error: 'Message not found' });
    await pool.query('DELETE FROM messages WHERE id=$1', [id]);
    res.json({ deleted: 1 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/chat/sessions/:sessionId/restore — restore a soft-deleted session
router.post('/sessions/:sessionId/restore', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE sessions s
       SET "deletedAt"=NULL, "updatedAt"=NOW()
       WHERE s."sessionId"=$1
         AND s."deletedAt" IS NOT NULL
         AND (
           s."userId"=$2
           OR EXISTS (SELECT 1 FROM projects p WHERE p.id=s."projectId" AND p."userId"=$2)
         )
       RETURNING "sessionId", "projectId", title`,
      [req.params.sessionId, req.user.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Deleted chat not found' });
    res.json({ ok: true, session: rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/chat/sessions/:sessionId — the chat goes to the shared 30-day recycle bin (docs/recycle-bin.md): the session, its messages,
// bookmarks, attached files and linked study decks are kept whole and Undo / Settings -> Recycle bin puts it back. Nothing is hidden by a
// deletedAt flag any more. A chat too big for the bin (over 25 MB of text) falls back to the old Deleted list in Chat History instead of
// being refused. Chats already in that list stay there and can still be restored from it.
router.delete('/sessions/:sessionId', async (req, res) => {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const snap = await snapshotChat(db, req.user.id, req.params.sessionId);
    if (!snap) { await db.query('ROLLBACK'); return res.status(404).json({ error: 'Chat not found' }); }
    let binId;
    try {
      binId = await bin.moveToBin(db, { userId: req.user.id, type: 'chat', id: req.params.sessionId, title: snap.title, detail: snap.detail, payload: snap.payload, maxBytes: CHAT_MAX_BYTES });
    } catch (err) {
      if (err.code !== 'TOO_LARGE') throw err;
      await db.query('ROLLBACK');
      await pool.query(`UPDATE sessions SET "deletedAt"=NOW(), "updatedAt"=NOW() WHERE "sessionId"=$1`, [req.params.sessionId]);
      return res.json({ ok: true, binId: null, legacy: true });
    }
    await removeChat(db, req.params.sessionId);
    await db.query('COMMIT');
    res.json({ ok: true, binId, retentionDays: bin.RETENTION_DAYS });
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    console.error('[chat delete]', err);
    res.status(500).json({ error: 'The chat could not be deleted. Try again.' });
  } finally {
    db.release();
  }
});

// PATCH /api/chat/sessions/:sessionId/star — toggle starred
router.patch('/sessions/:sessionId/star', async (req, res) => {
  try {
    // Only the session's owner (or the owner of its project) may pin it — this used to toggle
    // any session id it was handed.
    const { rows } = await pool.query(
      `SELECT s.starred, s."userId", s."projectId", p."userId" AS "projectOwnerId"
       FROM sessions s LEFT JOIN projects p ON p.id = s."projectId"
       WHERE s."sessionId"=$1`,
      [req.params.sessionId]
    );
    if (rows[0]) {
      const r = rows[0];
      const mine = r.userId === req.user.id || (r.projectId != null && r.projectOwnerId === req.user.id);
      if (!mine) return res.status(404).json({ error: 'Session not found' });
      const newVal = r.starred ? 0 : 1;
      await pool.query('UPDATE sessions SET starred=$1 WHERE "sessionId"=$2', [newVal, req.params.sessionId]);
      res.json({ starred: !!newVal });
    } else {
      // Pinning a chat that has no saved session row yet: create it, owned by the caller.
      await pool.query('INSERT INTO sessions ("sessionId","userId",starred) VALUES ($1,$2,1)', [req.params.sessionId, req.user.id]);
      res.json({ starred: true });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/chat/sessions/:sessionId/branch — copy messages up to an index into a new session
router.post('/sessions/:sessionId/branch', async (req, res) => {
  try {
    const { messageIndex } = req.body;
    if (messageIndex == null) return res.status(400).json({ error: 'messageIndex required' });
    // Branching copies the conversation into a new chat — only from a chat the caller may read.
    if (!(await ownsSession(req.user.id, req.params.sessionId))) return res.status(404).json({ error: 'Chat not found' });

    const { rows: msgs } = await pool.query(
      'SELECT * FROM messages WHERE "sessionId"=$1 ORDER BY "createdAt" ASC',
      [req.params.sessionId]
    );
    const toKeep = msgs.slice(0, messageIndex + 1);
    if (toKeep.length === 0) return res.status(400).json({ error: 'No messages to branch' });

    const { rows: sessionRows } = await pool.query('SELECT * FROM sessions WHERE "sessionId"=$1', [req.params.sessionId]);
    const session = sessionRows[0];
    const newSessionId = `branch-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO sessions ("sessionId","projectId","userId",title,"branchedFrom") VALUES ($1,$2,$3,$4,$5)',
        [
          newSessionId,
          session?.projectId || toKeep[0]?.projectId || null,
          req.user?.id ?? null,
          session?.title ? `Branch of: ${session.title}` : 'Branched chat',
          req.params.sessionId,
        ]
      );
      for (const msg of toKeep) {
        await client.query(
          'INSERT INTO messages ("sessionId","projectId",role,content,"createdAt") VALUES ($1,$2,$3,$4,$5)',
          [newSessionId, msg.projectId, msg.role, msg.content, msg.createdAt]
        );
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    res.json({ newSessionId });
  } catch (err) {
    console.error('[branch]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/chat/suggestions — generate follow-up suggestions via resolver `light` model
router.post('/suggestions', async (req, res) => {
  const { sessionId, messages: clientMessages, model: activeModel } = req.body;
  if (!sessionId) return res.status(400).json({ suggestions: [] });

  let msgs = [];

  // Prefer client-provided messages (avoids race condition where DB hasn't persisted yet)
  if (Array.isArray(clientMessages) && clientMessages.length > 0) {
    msgs = clientMessages;
  } else {
    const { rows: msgRows } = await pool.query(
      'SELECT role, content FROM messages WHERE "sessionId"=$1 ORDER BY "createdAt" DESC LIMIT 6',
      [sessionId]
    );
    msgs = msgRows.reverse();
  }

  if (msgs.length === 0) return res.json({ suggestions: [] });

  const conversationSnippet = msgs
    .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.content || '').substring(0, 400)}`)
    .join('\n\n');

  const { light: lightModel } = await getModelsForUser(req.user?.id);

  try {
    const text = await callModel(
      lightModel,
      `You must respond with ONLY a JSON array of exactly 3 follow-up questions (max 8 words each). No explanation, no markdown, no code blocks — just the raw JSON array.\n\nExample: ["Question one?", "Question two?", "Question three?"]\n\n${conversationSnippet}`,
      { maxTokens: 300 }
    );
    const match = text.match(/\[[\s\S]*\]/);
    let suggestions = [];
    try { suggestions = match ? JSON.parse(match[0]) : []; } catch { suggestions = []; }
    res.json({ suggestions: Array.isArray(suggestions) ? suggestions.slice(0, 3) : [] });
  } catch (err) {
    console.error('[suggestions] error:', err.message);
    res.json({ suggestions: [] });
  }
});


// ── POST /api/chat/analyse-prompt — Smart Model Advisor pre-send classifier ────
router.post('/analyse-prompt', async (req, res) => {
  const FALLBACK_MODELS = [
    { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5', emoji: '⚡' },
    { id: 'claude-sonnet-4-6',         name: 'Claude Sonnet 4.6', emoji: '🎯' },
    { id: 'claude-opus-4-6',           name: 'Claude Opus 4.6',   emoji: '🧠' },
    { id: 'gemini-2.0-flash',                     name: 'Gemini 2.0 Flash', emoji: '⚡' },
    { id: 'gemini-2.5-pro-preview-05-06',         name: 'Gemini 2.5 Pro',   emoji: '🌟' },
  ];

  const TIER_HINTS = {
    light:    ['haiku', 'flash'],
    standard: ['sonnet', 'flash'],
    premium:  ['opus', 'pro'],
    image:    ['studio', 'imagen'],
  };

  try {
    const { prompt, currentModelId } = req.body;
    console.log('[ModelAdvisor] analyse-prompt hit', { currentModelId, prompt: prompt?.slice(0, 50) });

    // Fetch live model list from settings, fall back to defaults
    let enabledModels = FALLBACK_MODELS;
    try {
      const { rows } = await pool.query(
        "SELECT value FROM settings WHERE \"userId\"=$1 AND key='vault_models'",
        [req.user.id]
      );
      if (rows[0]?.value) {
        const parsed = JSON.parse(rows[0].value);
        if (Array.isArray(parsed) && parsed.length > 0) enabledModels = parsed;
      }
    } catch { /* use fallback */ }

    const { light: lightModel, standard: standardModel } = await getModelsForUser(req.user?.id);
    if (preferLocalDefaultModel(standardModel) && currentModelId && !isOllamaModel(currentModelId)) {
      const localModel = enabledModels.find((m) => m.id === standardModel) || { id: standardModel, name: normalizeOllamaModel(standardModel), emoji: '🖥️' };
      return res.json({
        complexity: null,
        needsImage: false,
        reason: 'Local mode is configured to use Ollama.',
        suggestedTier: null,
        mismatch: true,
        suggestedModels: [{ id: localModel.id, name: localModel.name, emoji: localModel.emoji || '🖥️' }],
      });
    }
    // Use active chat model's provider when light defaults to Anthropic but user is on another provider
    const classifyModel = (lightModel.startsWith('claude-') && currentModelId && !currentModelId.startsWith('claude-'))
      ? currentModelId
      : lightModel;

    // Classify the prompt complexity
    let classification;
    try {
      const rawText = await callModel(
        classifyModel,
        String(prompt || '').slice(0, 2000),
        {
          maxTokens: 256,
          system: `You are a prompt complexity classifier. Analyse the user's message and return ONLY valid JSON with no preamble, explanation, or markdown.\n\nReturn this exact shape:\n{\n  "complexity": "simple" | "moderate" | "complex",\n  "needsImage": true | false,\n  "reason": "one sentence plain English explanation",\n  "suggestedTier": "light" | "standard" | "premium"\n}\n\nRules:\n- "simple": casual questions, short factual lookups, quick rewrites, greetings, single-sentence tasks\n- "moderate": multi-step explanations, summarisation, short code tasks, structured output\n- "complex": long-form code, architecture, deep analysis, multi-document reasoning, debugging, legal/financial content\n- "needsImage": true only if the user is explicitly asking to generate, create, draw, or produce an image or visual\n- "suggestedTier": "light" for simple, "standard" for moderate, "premium" for complex\n- If needsImage is true, set suggestedTier to "image" regardless of complexity`,
        }
      );
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      classification = JSON.parse(jsonMatch ? jsonMatch[0] : rawText);
    } catch (classifyErr) {
      console.log('[ModelAdvisor] classify failed', classifyErr?.message);
      return res.json({ mismatch: false });
    }

    const { complexity, needsImage, reason, suggestedTier } = classification;

    // Image generation — always a mismatch; AI Studio is external
    if (needsImage) {
      return res.json({
        complexity,
        needsImage: true,
        reason: reason || 'This prompt is asking for image generation.',
        suggestedTier: 'image',
        mismatch: true,
        suggestedModels: [],
      });
    }

    if (runtimeConfig.isLocal && isOllamaModel(currentModelId)) {
      return res.json({ mismatch: false });
    }

    // Check whether the current model already satisfies the suggested tier
    const tierHints = TIER_HINTS[suggestedTier] || [];
    const currentMatchesTier = tierHints.some(hint => (currentModelId || '').toLowerCase().includes(hint));
    if (currentMatchesTier) {
      return res.json({ mismatch: false });
    }

    // Build the suggested model list from the live-fetched model list
    const suggestedModels = enabledModels
      .filter(m => tierHints.some(hint => (m.id || '').toLowerCase().includes(hint)))
      .map(m => ({ id: m.id, name: m.name, emoji: m.emoji || '🤖' }));

    const mismatch = suggestedModels.length > 0;
    console.log('[ModelAdvisor] result', { mismatch, suggestedTier, complexity });
    return res.json({
      complexity,
      needsImage: false,
      reason,
      suggestedTier,
      mismatch,
      suggestedModels,
    });
  } catch (err) {
    console.error('[analyse-prompt]', err);
    return res.json({ mismatch: false });
  }
});

module.exports = router;
