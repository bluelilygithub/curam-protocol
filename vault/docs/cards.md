# Visual cards: the shared card kit

Added 2026-11-30. A **visual card** is a small, strictly checked description of one Vault item (today: one task) that a page draws as a
card with buttons. Kinds today: **task**, **ticket**, **plan step** and **ticket proposal** (2026-11-30). Chat was the first tool to show them (the `vault_task` tool, `docs/chat-ui-tools.md`); the kit lets any tool show the
same cards and lets every card's buttons work through one route. Feature switch: `chatVisualCards` (shown as **Visual cards**; the
internal key is unchanged), preview, admins always.

## The pieces

| Piece | File |
|---|---|
| card shape and strict checks (unchanged, so cards already stored in chats stay valid) | `server/services/chatUiCatalog.js`, browser mirror `client/src/components/cards/cardCatalog.mjs` |
| the kit: kinds, `validate`, `recordCard`, `act` | `server/services/cards/index.js` |
| a kind (what its buttons do) | `server/services/cards/kinds/task.js`, `kinds/ticket.js`, `kinds/planStep.js` |
| the ticket card's shape and checks | `server/services/cards/ticketCard.js`, browser copy `client/src/components/cards/ticketCard.mjs` (edit both; the shared helpers live here too) |
| the ticket proposal card (Tickets' Fill in with AI) | `server/services/cards/ticketProposalCard.js` + browser copy `ticketProposalCard.mjs`, kind `kinds/ticketProposal.js` (`issue` records it), card part `VaultTicketProposalCard.jsx`, used in `client/src/pages/tickets/NewTicketModal.jsx` |
| the plan-step card's shape and checks | `server/services/cards/planStepCard.js`, browser copy `client/src/components/cards/planStepCard.mjs` (edit both) |
| the chat tools, per person | `server/services/cards/chatTools.js` (which tools a person gets, guidance, one card per reply); `vault_ticket` in `server/services/cards/ticketTool.js`, `vault_plan_step` in `planStepTool.js` |
| every card issued, from any tool | table `vault_cards` (`"userId"`, `"surfaceId"` unique per person, `host`, `"hostRef"`, `kind`, `envelope`) in `server/db.js` |
| one action route | `POST /api/cards/action { surfaceId, actionName, context }` in `server/routes/cards.js`, behind `requireFeature('chatVisualCards')` |
| the card on a page | `client/src/components/cards/CardSurface.jsx` (+ `VaultTaskCard.jsx`, `VaultTicketCard.jsx`, `VaultPlanStepCard.jsx`, `VaultButton.jsx`); props `uiData`, `enabled`, optional `onChange`; `validateCard` in `cardCatalog.mjs` checks any kind |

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
- **The plan-step card.** Chat tool `vault_plan_step` (add, change or look up one step; no listing) is offered only to people who can use
  Plans (admins, or the `plans` feature on for them). Plans are private, so the step must be in the person's own plan, never a template.
  The model names the plan and step in words: an exact title wins, else every word of the name must be in the title; when more than one
  matches, the tool names up to five and the model asks which one; when none matches it says so. It never guesses. Adding a step goes
  through Plans' `addStepWithDeps` (length, milestone, waits-on by step name, all in one transaction); a change goes through `updateStep`.
  Plans' own refusals (the 60-step cap, a loop of dependencies) are passed back in plain words. The card shows the step, its plan, its
  length and where the schedule puts it. Buttons: **Start** (to do), **Mark done**, **Reopen** (once done), always **Open plan**
  (`/plans/<id>`). A step that has been sent to Tasks takes its status from its task, so for those a status change ticks the task through
  `changeTaskStatus` (task log "(from a plan card)") and the step follows; other steps change through `updateStep`. The context must name
  both the card's step and its plan.
- **The first card outside chat: the ticket proposal.** Tickets' Fill in with AI, for people with Visual cards on, returns the draft as a
  card recorded with host `tickets`, shown above the New ticket form. **Confirm** creates the ticket through `tickets.create` from the
  draft stored in `vault_cards` when the card was issued (the request names only the card, with an empty context), once: it locks the
  card row and saves the new ticket's number on it in the same transaction, so a second press or tab gets the same ticket. **Edit in
  form** is a page-only button (`LOCAL_ACTIONS`, handled through `CardSurface`'s `localActions` prop, refused by the server), and fills
  the form as Fill in with AI did before. `onActed(actionName, state)` tells the page after a server action. This follows the
  "propose, then Confirm" rule for cards outside chat.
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
2. `server/services/cards/kinds/<kind>.js`: `name`, `componentType`, `actions`, `validate`, `contextOk` (envelope, context, actionName), `run` (through the tool's own
   service; it gets the card row as a fifth argument), `applyState`; register it in `server/services/cards/index.js`.
3. Its card part in `client/src/components/cards/` and the `REGISTRY` in `CardSurface.jsx`.
4. The AI tool that makes it, added to `TOOLS` in `server/services/cards/chatTools.js` (offered only to Claude and Gemini; the guidance
   is removed for models without the tools).

## Tests

`node server/services/cards/cards.test.js` (parity, kinds), `node client/src/components/cards/cardCatalog.test.mjs`,
`node server/services/chatUiCatalog.test.js`, `DATABASE_URL=… node server/routes/cards.db.test.js` (adoption, ownership, refused buttons
and contexts, a card from another tool, the plan step following; the ticket tool and the ticket card's buttons through Tickets),
`DATABASE_URL=… node server/routes/chatA2uiAction.db.test.js`, `DATABASE_URL=… node server/routes/chatVisualCards.test.js` (includes a
`vault_ticket` call and a `vault_plan_step` call from chat, and a member with Tickets and Plans off offered neither).
The database card tests also cover plan steps: two plans matching (asks), templates and other people's plans never found, a new step's
dates after what it waits on, Start and Mark done through Plans, and a step in Tasks ticked through its task.
