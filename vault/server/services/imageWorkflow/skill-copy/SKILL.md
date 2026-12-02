---
name: genai-image-workflow
description: Use whenever generating, editing, or refining AI images with any image model or API (FAL, Google AI Studio, Gemini image models, Imagen, Flux, Seedream, GPT Image, etc.), or when writing prompts for them, including blog banners, featured images, article illustrations, and social graphics.
---

# Generative AI image workflow

The process every agent follows when it makes or changes an image with an AI model. The goal: images that match the brief and the
house style, reached in few rounds, and a record good enough to reproduce or recover any version.

This file is the overview. Read the other files only at the step that needs them:

| File | Read it when |
|---|---|
| `default-house-style.md` | Step 1, only if the project has no style of its own |
| `intakes/*.md` | Step 2 and 4: the interview questions for the job |
| `review-checklist.md` | After each round of images, to decide what happens next |
| `edit-templates.md` | Step 8, to word each edit |

## The process

1. **Resolve the style source.** Use the first one that exists:
   a. an `image-style.md` file in the current project root;
   b. an "Image style" section in the project's `CLAUDE.md`;
   c. `default-house-style.md` in this skill.
   Project style always overrides the default. Say which source is in use, in one line, before going further.

2. **Pick the intake.** Choose the matching file in `intakes/`:
   - `blog-banner.md`: a featured image or WordPress banner for a post;
   - `inline-article.md`: supporting images inside an article;
   - `social-post.md`: LinkedIn, Instagram or X images;
   - `general.md`: anything that does not fit the above.
   If you are unsure which fits, ask the person.

3. **Read the source material.** The article, brief or description the image is for. Read it properly. Never generate anything straight
   from raw pasted content; the image must come from an understanding of what the material says.

4. **Run the intake interview.** Ask the intake's questions, each with a suggested answer already filled in from the source material, so
   the person only confirms or changes it. Prefer multiple choice. Ask **all** the questions in one round; never drip-feed them.

5. **Write the brief.** Turn the answers plus the style into a plain-English brief covering: subject, concept, composition, lighting,
   palette, medium, mood, text space, aspect ratio, and things to avoid (the style's banned clichés included). Show it and get approval
   **before** calling any image API.

6. **Explore.** Generate 3–4 variations from the brief with a text-to-image model. If the person rejects the concept, rewrite the whole
   brief and generate again. Never append corrections to the old prompt.

7. **Lock a base image.** The person picks the closest one. Record its prompt, seed, model and URL. This is **v0**.

8. **Refine by editing, not regenerating.** Use the model's edit or image-to-image endpoint with the current version as input. One change
   per call, worded with `edit-templates.md`. Every edit instruction ends with a preserve clause:
   "Keep everything else the same: subject, composition, lighting, colours."

9. **Limit edits to 3 rounds.** If it still is not right after 3 rounds of review, stop. Say plainly that the concept is the problem and
   go back to step 5 with a rewritten brief.

10. **Deliver.** Hand over the final image with a delivery record: the brief, the final prompt, model, seed, and the list of edits
    (see "Delivery record" below), so it can be reproduced.

### Non-interactive mode

If no person is available (an automated pipeline, a scheduled run, a batch job): skip the interview and use the suggested answers. Write
every assumption into the delivery record. Generate 3 variations, pick the best one against the brief yourself, and continue through the
steps. Never block waiting for input.

## Iterative editing rules

- **Number the versions.** v0 is the locked base; each kept edit makes v1, v2, and so on.
- **Chain from the latest approved version.** Each edit takes the most recent version the person approved as its input: not the original
  v0, and not a rejected attempt.
- **Show before and after.** After each edit, show the new version next to the previous one and ask: keep, revert, or adjust? Only a
  "keep" makes it the new current version.
- **Revert instead of correcting.** If an edit makes things worse or changes things it should not, go back to the previous version and
  retry with a more specific instruction. Never stack a fix on top of a bad edit.
- **One change per call.** If the person asks for several changes at once, split them, put them in order (biggest change first, fine
  details last) and confirm the order before starting.
- **Watch for drift.** After each edit, compare against v0 for unwanted changes to a face or identity, the colour grade, sharpness, or
  small details. If drift builds up over several edits, say so, and offer either to re-apply the accepted changes in one clean edit from
  v0, or to go back to the last good version.
- **Use masks or regions when the model supports them.** For small local fixes (a hand, a logo area, one object), use the model's mask or
  region feature so the rest of the image cannot change.
- **Multi-turn chat models.** With a chat-based image model (for example Gemini image models in a multi-turn session), keep the same
  session for the whole edit chain so the model keeps the image in context. If the session is lost, start again by passing the current
  version in as the input image.
- **Finish last.** Upscale, crop to final sizes and export formats only after the person approves the final version, never in the middle
  of the chain.
- **Log every step** in the delivery record: for each version, the instruction, model, seed, input version and output URL, so any version
  can be recovered or reproduced.
- The 3-round limit counts **rounds of review** (one round can include a revert and a retry), not individual API calls.

## Model guidance

- Use **text-to-image** models for exploration (step 6) and **edit / image-to-image** models for refinement (step 8).
- With **multi-reference** models, pass the locked image as the style reference when making the other images of a set (banner, inline
  images, social crops), so the set stays consistent.
- If an API has **no edit endpoint**, say so and suggest one that does, rather than regenerating from a changed prompt.
- Do not hard-code model IDs in prompts or records you hand to others: name the model the project's settings chose.

## Delivery record

Hand this over with the final image (as Markdown or JSON, whichever the project uses):

```
Style source:    image-style.md | CLAUDE.md "Image style" | default-house-style.md
Intake:          blog-banner | inline-article | social-post | general
Answers:         <each intake answer; mark the ones assumed in non-interactive mode>
Brief:           <the approved brief>
v0:              prompt, model, seed, URL
v1..vn:          instruction, model, seed, input version, output URL, kept/reverted
Final:           version, size(s), format(s), alt text
```
