# Edit templates

One template per item in `review-checklist.md`. Fill the `{slots}`, send **one** template per edit call, and keep the preserve clause at
the end exactly as written: it is what stops the model changing things nobody asked it to.

## Subject wrong

"Change the {subject element} to {correct subject}, in the same position and size. Keep everything else the same: the background,
composition, lighting and colours."

## Background distracting

"Replace the background with {new background}. Keep the subject, pose, lighting, composition and colour grade exactly the same."

## Colours off-brand

"Shift the colour palette towards {palette, with hex codes}. Keep the subject, composition, lighting direction and every detail the same;
change only the colours."

## Too busy

"Remove {elements to remove} and simplify the {area} to plain {surface or colour}. Keep the subject, composition, lighting and colours
the same."

## Too empty

"Add {element} in the {position}, small and in the same style as the rest of the image. Keep the subject, composition, lighting and
colours the same."

## Mood wrong

"Make the mood feel {target mood} by {one concrete change: e.g. warmer light, softer shadows, a brighter sky}. Keep the subject,
composition and all details the same."

## No room for the title

"Extend the empty space on the {side} so a third of the frame is clean and uncluttered, suitable for a headline. Keep the subject and
all other details the same."

## Odd details

"Fix the {detail: e.g. left hand, the sign on the wall, the artifact near the top right} so it looks {natural / plain / removed}. Keep
everything else the same: subject, composition, lighting, colours." Use a mask or region on just that area if the model supports it.

## Wrong crop or ratio

Do this only after the image is otherwise approved ("Finish last").
"Recompose to a {ratio} frame with the subject {position: e.g. on the right third}, extending the scene naturally where needed. Keep the
subject, lighting, colours and style the same." Prefer the model's outpaint / expand feature, or a plain crop when nothing needs adding.

## Preserve clause (for any other edit)

End every instruction with: "Keep everything else the same: subject, composition, lighting, colours."
