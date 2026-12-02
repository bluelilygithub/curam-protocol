# Review checklist

Run this after every round of images. Go top to bottom and stop at the first branch that applies.

## 1. Is the idea right?

Does at least one image show the right concept for the brief: the right subject, metaphor or scene?

- **No** → go back to concept selection (SKILL.md step 5): rewrite the brief and explore again. **Do not edit** an image whose idea is wrong;
  no number of edits fixes a wrong concept.
- **Yes** → continue.

## 2. Which one is closest?

The person picks the image closest to what they want. That image becomes the **locked base (v0)**. Record its prompt, seed, model and URL.

## 3. What needs fixing?

Tick every box that applies to the current version:

- [ ] Subject wrong (wrong object, person, pose or action)
- [ ] Background distracting
- [ ] Colours off-brand
- [ ] Too busy
- [ ] Too empty
- [ ] Mood wrong
- [ ] No room for the title
- [ ] Odd details (hands, garbled text, artifacts)
- [ ] Wrong crop or ratio

Nothing ticked → the image is done; go to Deliver (SKILL.md step 10).

## 4. Fix one at a time

Each ticked box maps to a template in `edit-templates.md` with the same name. Apply them **one per edit call**, most important first:

1. Subject wrong
2. Mood wrong
3. Colours off-brand
4. Too busy / Too empty
5. Background distracting
6. No room for the title
7. Odd details
8. Wrong crop or ratio (last: crop only after everything else is approved, see "Finish last")

After each edit: show before and after, ask keep / revert / adjust, and count the round. After 3 rounds that still are not right, stop and
go back to the brief (SKILL.md step 9).
