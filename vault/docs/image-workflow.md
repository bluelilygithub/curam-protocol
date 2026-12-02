# Image workflow (genai-image-workflow skill in Vault)

Every Vault feature that makes or changes an AI image follows the owner's **genai-image-workflow** Claude Code skill
(`%USERPROFILE%\.claude\skills\genai-image-workflow`, built 2026-12-02). The skill is the single source of truth: it reaches Vault through
PC Link and the Skills app (every `.md` file of the skill is synced into the `skills` table, `docs/skills.md`), so editing the skill on the
PC or in **Admin → Skills** changes how Vault makes images. Code Map's **AI image workflow** rule checks every tool follows it.

## Where the skill comes from (`server/services/imageWorkflow/index.js`)

`loadSkill(userId)`, cached 60 s: the person's own synced copy (`skills` rows under `skills/genai-image-workflow/`), else the first
admin's (the owner's), else **`server/services/imageWorkflow/skill-copy/`**, a snapshot of the skill taken 2026-12-02 and shipped with
Vault so image features still work with no synced copy. Every answer says which one was used (`sourceLabel`). Refresh the snapshot by
copying the skill folder's `.md` files over it when the skill changes a lot.

## Style source (skill step 1)

`resolveStyle(userId)`. The skill's order is project style, then the house style. In Vault the **project style is the person's Graphics
Brand Kit** (its colours, and heading font name); the skill's `default-house-style.md` supplies everything else (medium, lighting, texture,
banned clichés, the no-text rule, sizes) and is the whole style when there is no Brand Kit. Placeholders (`[FILL IN …]`) are ignored and
counted; Article images tells the owner to fill them in. `banned` = the bullets under "Banned clichés"; `words` = the filled-in medium,
lighting, texture and palette as one phrase for image prompts.

## Who uses what

| Feature | How it follows the skill |
|---|---|
| **Graphics → Article images** | The whole process (below) |
| **Graphics → Generate** (`POST /api/graphics/generate`) | `applyStyle` adds the style's filled-in words to the prompt (skipped with `houseStyle: false`, which Article images sends because its briefs already hold the style) |
| **Recipes** (recipe photos), **Presentations** (placeholder pictures), any other `generateImage()` caller | The skill's **non-interactive mode**: `graphicsImageService.generateImage` adds the style itself (`houseStyle` defaults to true) |
| **Change this picture** (`POST /api/graphics/change`, Generate and Article images) | One change per call ending with the skill's preserve clause (`preserveClause`, from `edit-templates.md`); `exact: true` sends an instruction already worded from a template as it is |
| **Sketchbook** | **Exempt** (`IMG_EXEMPT` in Code Map `rules.js`): a cartoon tool with its own fixed drawing styles that the house style would fight. Its edits already follow the editing rules (one change, keep-everything-else clause, no text) |
| Video generation | Not covered: it makes video, not images |

While the house style is still all placeholders and there is no Brand Kit, `applyStyle` leaves prompts unchanged.

## Article images (`services/imageWorkflow/article.js`, `routes/graphics/article.js`, `client/src/pages/graphics/tools/ArticleImagesTool.jsx`)

1. **Start: questions first** → `POST /api/graphics/article/interview`: the skill's intakes (`intakes/blog-banner.md` for the featured
   image and banner, `intakes/inline-article.md` for in-article pictures, "which section" asked once per picture) go to the light model
   with the article; it returns every question with options and a suggested answer from the article, all in one round (step 4). The page
   pre-selects the suggestions; the person changes any.
2. **Write the briefs** → `POST /article/briefs`: one brief per picture (subject, concept, composition, lighting, palette, medium, mood,
   text space, aspect, avoid) from the answers and the style, plus the prompt for the image model (never asks for text, never lists the
   avoid items, since image models draw what they are told not to). Shown for approval (step 5).
   **Rewrite the briefs** (and "None of these" under the variations) sends `rewrite: { note, previous }`: completely new briefs with a
   new concept, never a patch (step 6).
   **Skip the questions** → `POST /article/plan`: the skill's non-interactive mode; suggested answers are used and returned as
   `assumptions`, marked in each delivery record.
3. **Approve and draw 3** (step 6): 3 variations per picture through `/api/graphics/generate` (`skipRefine`, `houseStyle: false`), each
   with its seed and model.
4. **Use this one** locks **v0** (step 7) and records its prompt, seed and model. "Finish last": the exact size (smart crop, or AI fill
   for a widened banner), the SVG trace and the optional post title are applied to whichever version is current, never in the middle of
   the chain (the chain always edits the unfinished picture).
5. **What needs fixing?** (step 8): the checklist from `review-checklist.md` ("Wrong crop or ratio" left out: sizes are set above) plus
   "Something else". `POST /article/edit-instruction { item, detail }` fills the item's template from `edit-templates.md` with the
   person's words (light model) and guarantees the preserve clause at the end; then `/api/graphics/change` with `exact: true` on the
   **current kept version**. The result is shown next to the current version with **Keep** / **Revert**; only Keep makes it current.
   Versions v0, v1… can be gone back to. After 3 review rounds the page says the concept is probably the problem (step 9).
6. **Delivery record** (step 10): a Markdown file per picture from `client/src/pages/graphics/articleRecord.mjs`: style source, intake,
   answers (assumptions marked), brief, v0 prompt/model/seed, every edit (from, instruction, model, kept or reverted), final size, file
   name and alt text.

**See and edit the prompts (added 2026-12-03).** Every AI step shows the exact text it sent in a collapsed panel (`client/src/pages/graphics/PromptPanel.jsx`): the questions prompt, the briefs prompt, each change's wording prompt (text AI, with the fixed system message shown read-only), plus the prompt each set of variations was drawn from and the instruction each change sent (image model). Any of them can be edited and sent instead: `interview`, `briefs` and `edit-instruction` accept `{ prompt }` and use that text as given (capped at 60,000 characters, `chosenPrompt`), returning `{ prompt, system, edited }`; the image prompt redraws 3 variations; an edited instruction redoes the change with `exact: true` and no wording call. An edited prompt that drops the JSON reply format gets a plain "could not be read" message. The delivery record's v0 prompt is whatever was actually sent.

The AI routes are behind Graphics' paid-tool guard (daily limit) and use the light model, logged as `graphics_article`.
`GET /article/workflow` (free) tells the page which skill copy and style source are in use and returns the checklist.

## Tests

- `node server/services/imageWorkflow/imageWorkflow.test.js`: which copy is used, reading the house style / checklist / templates /
  preserve clause, style source with and without a Brand Kit, interview and brief prompts and cleaning, rewrite, non-interactive
  assumptions, edit instructions always ending with the preserve clause, the change route's prompt (database and model are stand-ins).
- `node client/src/pages/graphics/articleRecord.test.mjs`: the delivery record and the interview's answers.
- Code Map rule `imageWorkflow` in `server/services/codeMap/codeMap.test.js`.

## Adding an image feature

Call `generateImage()` (style added) or `applyStyle()` before your own model call; word edits with `preserveClause()` (or the
article workflow's `editInstruction()`); for an interactive tool, reuse `article.js`'s interview / brief pattern with the matching intake
(`social-post.md`, `general.md`). Code Map flags a tool that calls an image model directly without any of these. If a tool must not use
the workflow, add it to `IMG_EXEMPT` in `server/services/codeMap/rules.js` with the reason.

## Not built

The interactive interview only in Article images (Generate keeps its quick prompt box, with the style added). No multi-reference style
lock across a set (the image model in use takes one image). No masks for local fixes. No stored delivery records for Recipes and
Presentations (their prompt, model and seed are not kept). The skill's drift check is a question to the person, not an automatic
comparison.
