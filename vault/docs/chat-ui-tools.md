# Chat visual cards: live task tool (Milestone 2)

How a chat reply turns into a real `VaultTaskCard` A2UI envelope. This is the successor to the
Milestone 1 fenced-JSON-in-prose trigger, which is **retired** in `server/routes/chat.js`.
`chatUiCatalog.extractTaskCard()` remains as a legacy helper and is still covered by its unit
test, but the chat route no longer calls it.

Implementation: `server/services/chatUiTools.js` (tool definitions, validation, execution) and
`server/routes/chat.js` (system prompt, provider streams, SSE, persistence). The client renderer is
unchanged: `docs/key-files.md` has the catalog/renderer/action-route map.

---

## The tool

Since 2026-11-30 chat also offers `vault_ticket` (one ticket, to people who can use Tickets) and `vault_plan_step` (one step of one of the
person's own plans, to people who can use Plans); see `docs/cards.md`. The list of tools a
person gets is `server/services/cards/chatTools.js`.

One strict native tool, `vault_task`, scoped to **one specific task**:

| Action | Required fields | Optional fields |
|---|---|---|
| `create` | `title` (1–200 chars) | `notes` (≤1000), `priority` (`high`/`medium`/`low`), `dueDate` (`YYYY-MM-DD`) |
| `update` | `taskId` (positive integer) | at least one of `title`, `notes`, `priority`, `dueDate`, `completed` (boolean) |
| `lookup` | `taskId` | — |

There is deliberately **no listing/search action**. Unknown keys, wrong types, an id on
`create`, and extra fields on `lookup` are all refused before any DB work. `normalizeToolInput()`
never throws — malformed arguments produce a generic refusal for the model.

Every statement is filtered on `tasks."userId" = <authenticated user>`. `create` assigns the
caller's id on insert; `update` and `lookup` can neither see nor change another user's task.
A foreign id is indistinguishable from a missing task: the model gets `{"ok":false,"error":"Task
not found."}` and no card is built. At most **one** tool call per turn is executed; later calls
get a bounded refusal.

---

## Feature gate

`chatVisualCards` (workspace setting `feature_chatVisualCards`, narrowed by per-user
`featureOverrides`; admins always have it) controls all three parts:

1. **Tool exposure** — the definition is added to the provider request only when the flag is on.
2. **Prompt guidance** — a short paragraph is appended to the final, uncached tail block of
   `buildSystemPrompt()`. It tells the model to call the tool only when creating, modifying or
   showing *one* actionable task, never for general prose, summaries or task lists, and never to
   guess an id. No new `cache_control` breakpoint is added — Anthropic's maximum of four is
   already in use.
3. **Card output** — `uiData` is written and the `a2ui` SSE event is emitted only when a
   successful tool call produced a validated card.

The tool is **never** offered on Ollama, DeepSeek or Student Cards paths, regardless of the flag.
On Anthropic it coexists with `web_search_20250305`; on Gemini it sits alongside `googleSearch`
in the same `tools` array.

Model ids are never hardcoded for this feature: the model resolved by
`getModelsForUser(userId)` / request precedence is the one that receives the tool.

---

## Request flow

### Anthropic

1. `anthropicToolDefinition()` is appended to `streamParams.tools` (after any web-search tool).
2. The first stream sends ordinary text deltas as before. After it ends, `stream.finalMessage()`
   supplies the assistant content blocks; `tool_use` blocks named `vault_task` are collected.
3. Tool calls are executed **after** the stream, with ownership checks. The first successful
   card becomes `taskCard`.
4. One bounded follow-up turn is sent with `tool_result` blocks for every call. `tools` is
   omitted from this turn so a second tool round is impossible. Its text deltas go through the
   same `data: {"delta": ...}` SSE events, and its token usage is added to the first turn's.

### Gemini

1. `geminiToolDeclaration()` is added to `geminiConfig.tools.functionDeclarations`.
2. The streamed chunks produce text deltas; `streamResult.response` is inspected for
   `functionCall` parts named `vault_task`.
3. Calls are executed once, then `chat.sendMessageStream()` receives one `functionResponse` per
   call on the same chat. The follow-up's text is streamed as the final prose. There is no loop.

### Persistence and SSE

The assistant row is inserted with the complete prose (including any fenced JSON the model may
still write — it is now just text). If a tool produced a card, the envelope is built with
`chatUiCatalog.buildTaskCardEnvelope({ sessionId, messageId, card })`, re-validated with
`validateEnvelope()`, and stored in `messages."uiData"` using the **real** inserted message id.
Only then is exactly one event written:

```
data: {"a2ui": <envelope>}\n\n
```

It is followed by the usual `usage` event and `data: [DONE]`, which is always emitted. A tool
failure emits no card and stores no `uiData`, but the prose and text deltas are preserved.
Logs use `getLogger()` and record only `{ action, status }` — never titles, notes, ids, task
content or error bodies; there are no `console.*` calls in the new code.

---

## Button tooltips and accessible names

Both catalogs add an `@accessibility.description` to the buttons: `Mark this task complete` /
`Reopen this task` for the toggle, and `Open this task in Tasks` for the link. `VaultButton.jsx`
uses that description for its `Tooltip` and `aria-label`, with an action-aware fallback for older
stored envelopes that only have a short label. `applyActionState()` updates the description with
the completed state, so the tooltip follows a toggle in the current view and after a reload.

---

## Tests (direct `node` commands — no npm script, no package.json change)

```powershell
$env:DATABASE_URL='postgresql://vault@127.0.0.1:15433/vault_local'; node server/routes/chatVisualCards.test.js
$env:DATABASE_URL='postgresql://vault@127.0.0.1:15433/vault_local'; node server/routes/chatA2uiAction.db.test.js
node server/services/chatUiCatalog.test.js
node client/src/components/cards/cardCatalog.test.mjs
node server/config/featureAccess.test.js
```

`chatVisualCards.test.js` stubs both SDKs and drives the real `/api/chat` route against local
Postgres. It verifies create / update / lookup with ownership, validated a2ui SSE, stored
`uiData` and streamed text deltas for both providers; no tool and no card with the flag off;
a fenced-JSON prose block producing no card; and cross-user task ids refused without leaking
task titles into the tool result or the client. `chatA2uiAction.db.test.js` still covers the
button action route and its transaction.
