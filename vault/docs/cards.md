# Visual cards: the shared card kit

Added 2026-11-30. A **visual card** is a small, strictly checked description of one Vault item (today: one task) that a page draws as a
card with buttons. Chat was the first tool to show them (the `vault_task` tool, `docs/chat-ui-tools.md`); the kit lets any tool show the
same cards and lets every card's buttons work through one route. Feature switch: `chatVisualCards` (shown as **Visual cards**; the
internal key is unchanged), preview, admins always.

## The pieces

| Piece | File |
|---|---|
| card shape and strict checks (unchanged, so cards already stored in chats stay valid) | `server/services/chatUiCatalog.js`, browser mirror `client/src/components/cards/cardCatalog.mjs` |
| the kit: kinds, `validate`, `recordCard`, `act` | `server/services/cards/index.js` |
| a kind (what its buttons do) | `server/services/cards/kinds/task.js` |
| every card issued, from any tool | table `vault_cards` (`"userId"`, `"surfaceId"` unique per person, `host`, `"hostRef"`, `kind`, `envelope`) in `server/db.js` |
| one action route | `POST /api/cards/action { surfaceId, actionName, context }` in `server/routes/cards.js`, behind `requireFeature('chatVisualCards')` |
| the card on a page | `client/src/components/cards/CardSurface.jsx` (+ `VaultTaskCard.jsx`, `VaultButton.jsx`); props `uiData`, `enabled`, optional `onChange` |

## Rules

- **A kind acts through its tool's own service, never raw SQL.** The task kind changes status through `changeTaskStatus` in
  `routes/tasks.js`, so a card tick does everything a tick in Tasks does (activity log "(from a chat card)", the next repeat, contract
  obligations, fitness sessions, the linked ticket, a plan step sent to Tasks).
- **Every button is checked on the server:** the card must be the person's (`vault_cards."userId"`), still valid, of a known kind, the
  button one that kind allows, and the button's context its own item (a task card's `taskId` must be the card's task). Anything else is
  refused before a change; another person's card is "not found".
- **Recording:** a tool that shows a card calls `recordCard(db, { userId, host, hostRef, envelope })` (hosts: `chat`, `tickets`, `notes`,
  `home`, `plans`). Chat records each card it makes (host `chat`, `hostRef` `"<sessionId>:<messageId>"`) and still keeps it on the message
  (`messages."uiData"`) for display; `act` saves a chat card's new state in both places. A chat card made before `vault_cards` existed is
  **adopted** on first use, after the same chat ownership check as before.
- **The older route** `POST /api/chat/a2ui/action` stays for cards already in chats: it keeps its strict request check and the chat
  ownership check, then calls the same `act`.
- **The browser and the server must agree** on the allowlists: `node server/services/cards/cards.test.js` fails if they drift.
- **Outside chat (when it comes):** a card is a proposal with a Confirm button; the AI never creates or changes anything there until the
  person presses it. Chat keeps creating a task when asked (asking is the confirmation).

## Adding a kind

1. Its shape and checks (next to the task card's in `chatUiCatalog.js` and `cardCatalog.mjs`, with tests on both sides).
2. `server/services/cards/kinds/<kind>.js`: `name`, `componentType`, `actions`, `validate`, `contextOk`, `run` (through the tool's own
   service), `applyState`; register it in `server/services/cards/index.js`.
3. Its card part in `client/src/components/cards/` and the `REGISTRY` in `CardSurface.jsx`.
4. The AI tool that makes it, offered only to Claude and Gemini (the guidance is removed for models without the tool, `chatSearchNotice.js`).

## Tests

`node server/services/cards/cards.test.js` (parity, kinds), `node client/src/components/cards/cardCatalog.test.mjs`,
`node server/services/chatUiCatalog.test.js`, `DATABASE_URL=… node server/routes/cards.db.test.js` (adoption, ownership, refused buttons
and contexts, a card from another tool, the plan step following), `DATABASE_URL=… node server/routes/chatA2uiAction.db.test.js`.
