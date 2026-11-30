# Visual cards: the shared card kit

Added 2026-11-30. A **visual card** is a small, strictly checked description of one Vault item (today: one task) that a page draws as a
card with buttons. Kinds today: **task** and **ticket** (2026-11-30). Chat was the first tool to show them (the `vault_task` tool, `docs/chat-ui-tools.md`); the kit lets any tool show the
same cards and lets every card's buttons work through one route. Feature switch: `chatVisualCards` (shown as **Visual cards**; the
internal key is unchanged), preview, admins always.

## The pieces

| Piece | File |
|---|---|
| card shape and strict checks (unchanged, so cards already stored in chats stay valid) | `server/services/chatUiCatalog.js`, browser mirror `client/src/components/cards/cardCatalog.mjs` |
| the kit: kinds, `validate`, `recordCard`, `act` | `server/services/cards/index.js` |
| a kind (what its buttons do) | `server/services/cards/kinds/task.js`, `kinds/ticket.js` |
| the ticket card's shape and checks | `server/services/cards/ticketCard.js`, browser copy `client/src/components/cards/ticketCard.mjs` (edit both) |
| the chat tools, per person | `server/services/cards/chatTools.js` (which tools a person gets, guidance, one card per reply); `vault_ticket` in `server/services/cards/ticketTool.js` |
| every card issued, from any tool | table `vault_cards` (`"userId"`, `"surfaceId"` unique per person, `host`, `"hostRef"`, `kind`, `envelope`) in `server/db.js` |
| one action route | `POST /api/cards/action { surfaceId, actionName, context }` in `server/routes/cards.js`, behind `requireFeature('chatVisualCards')` |
| the card on a page | `client/src/components/cards/CardSurface.jsx` (+ `VaultTaskCard.jsx`, `VaultTicketCard.jsx`, `VaultButton.jsx`); props `uiData`, `enabled`, optional `onChange`; `validateCard` in `cardCatalog.mjs` checks any kind |

## Rules

- **A kind acts through its tool's own service, never raw SQL.** The task kind changes status through `changeTaskStatus` in
  `routes/tasks.js`, so a card tick does everything a tick in Tasks does (activity log "(from a chat card)", the next repeat, contract
  obligations, fitness sessions, the linked ticket, a plan step sent to Tasks).
- **The ticket card.** Chat tool `vault_ticket` (create, update or look up one ticket; no listing) is offered only to people who can use
  Tickets (admins, or the `tickets` feature on for them), beside `vault_task`, on the Claude and Gemini paths. It writes through Tickets'
  own `create` and `update`, so the history, closed date and client rules apply. The card shows title, number, status, type, priority,
  due date and client. Buttons follow the status: **Start** (open or waiting → in progress), **Mark done**, **Reopen** (once done), and
  always **Open ticket** (goes to `/tickets/<id>`). Tickets are shared, so a ticket card's check is "can use Tickets", not ownership; the
  card must still be the person's own in `vault_cards`. Its components must be exactly what its status gives (compared ignoring key
  order, since Postgres JSONB reorders keys), and after a button the server rebuilds the whole card.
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

1. Its shape and checks, server and browser copies (like `ticketCard.js` / `ticketCard.mjs`), with a parity check in `cards.test.js`;
   add it to `validateCard` in `cardCatalog.mjs`.
2. `server/services/cards/kinds/<kind>.js`: `name`, `componentType`, `actions`, `validate`, `contextOk`, `run` (through the tool's own
   service), `applyState`; register it in `server/services/cards/index.js`.
3. Its card part in `client/src/components/cards/` and the `REGISTRY` in `CardSurface.jsx`.
4. The AI tool that makes it, added to `TOOLS` in `server/services/cards/chatTools.js` (offered only to Claude and Gemini; the guidance
   is removed for models without the tools).

## Tests

`node server/services/cards/cards.test.js` (parity, kinds), `node client/src/components/cards/cardCatalog.test.mjs`,
`node server/services/chatUiCatalog.test.js`, `DATABASE_URL=… node server/routes/cards.db.test.js` (adoption, ownership, refused buttons
and contexts, a card from another tool, the plan step following; the ticket tool and the ticket card's buttons through Tickets),
`DATABASE_URL=… node server/routes/chatA2uiAction.db.test.js`, `DATABASE_URL=… node server/routes/chatVisualCards.test.js` (includes a
`vault_ticket` call from chat, and a member with Tickets off not offered it).
