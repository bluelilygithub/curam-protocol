'use strict';

// The Graphics guide: a person says, in everyday words, what they want to do with an image ("make this logo transparent",
// "get this photo ready for Instagram"), and the guide points at the real Graphics tools, in order, or says plainly that
// Graphics does not do it.
//
// Same design as the Video Tools, Finance and PDF guides (videoTutor.js, financeTutor.js, pdfTutor.js): it only knows what is
// written below, the model's answer is treated as untrusted (parsed, trimmed, every tool id checked against the catalogue), and
// a test (graphicsTutor.test.js) fails if a tool is added to or removed from the Graphics page without this file being updated.
//
// It does NOT see the person's images. Nothing here reads or writes an image. (The "Ask Graphics" box at the top of the page is
// a different feature: it plans and runs a few edits. This guide only explains and points.)

// The model and usage modules open a database connection when loaded, so they are loaded only when the guide really calls the
// model. The tests (and anything that only reads the catalogue) need no database.

// id = the tool id on the Graphics page (exactly as in MODES in client/src/pages/GraphicsPage.jsx); label = its name in the list.
const CATALOG = [
  { id: 'generate', label: 'Generate', group: 'Create',
    does: 'Makes a new picture from a written description, with a style and a size. Afterwards "Change this picture" changes the SAME picture by words (add, remove, recolour, change the mood) instead of starting again, keeping the last 6 versions to put back; "Augment" makes a looser variation.', notes: 'Uses the hosted or local image model the workspace is set up with, so each picture costs a little. Augment is not offered with every provider.' },
  { id: 'animate', label: 'Animate (GIF)', group: 'Create',
    does: 'Joins several pictures into one animated GIF, with the delay per frame and looping.', notes: 'The first picture sets the size; the others are cropped to match. Pictures only: it does not turn a video into a GIF (Video Tools does).' },
  { id: 'articleimages', label: 'Article images', group: 'Create',
    does: 'Makes the pictures for an article (pasted, or the URL of a published post): a WordPress featured image, a wide blog banner and up to 4 in-article pictures, following the owner\'s genai-image-workflow skill. "Start: questions first" asks the skill\'s questions (takeaway, concept, title space, mood, people, which section) with suggested answers filled in from the article; "Skip the questions" uses the suggestions and records them as assumptions. Then a brief per picture to approve, "Approve and draw 3" variations, "Use this one" to lock the base (v0), and "What needs fixing?": pick a problem from the checklist, add details, "Make this change", then Keep or Revert; 3 rounds before it suggests "Rewrite the briefs". The finished size, SVG and optional post title are applied to the current version. "Delivery record" downloads the answers, brief, prompt, model, seed and every change. Each step has a collapsed "Prompt sent to …" panel showing the exact text sent to the AI (questions, briefs, the wording of each change) or the image model (the picture prompt, each change instruction); edit it and press its send button to use your version instead.', notes: 'Uses the AI and the image model: 3 variations per picture, plus one AI call and one edit per change; the banner costs two steps when it is widened with AI fill. The house style is edited in Admin, Skills, genai-image-workflow. A WordPress draft behind a login cannot be read from its URL: paste the text. The SVG is traced from a flat picture; WordPress needs the PNG for uploads.' },
  { id: 'upscale', label: 'Upscale', group: 'Optimise',
    does: 'Makes a small picture bigger and sharper. A faithful option keeps the picture true; an enhanced option invents extra detail.', notes: 'Hosted model, so it costs a little; the cost is shown first.' },
  { id: 'convert', label: 'Convert', group: 'Optimise',
    does: 'Changes the file type: PNG, JPG, WebP, GIF, AVIF, TIFF, or ICO for favicons. Can open iPhone HEIC photos where the server supports it, and fetch a picture from a web address.', notes: '' },
  { id: 'compress', label: 'Compress', group: 'Optimise',
    does: 'Makes picture files smaller at a quality you choose, in the same file type, and shows the saving. Never returns a bigger file.', notes: '' },
  { id: 'batch', label: 'Batch', group: 'Optimise',
    does: 'Does one job on up to 25 pictures at once: watermark, resize, convert, compress, remove metadata, or run one of your saved recipes (several edits in a row, built in Pipeline). One bad file does not stop the rest, and results can be downloaded together.', notes: 'Other single edits are one picture at a time; to repeat a longer sequence on many pictures, save it as a recipe in Pipeline first.' },
  { id: 'exportsocial', label: 'Export for Social', group: 'Optimise',
    does: 'Turns one picture into every social media size you tick (Instagram, Facebook, X, LinkedIn, YouTube, Pinterest), cropped sensibly, with a preview of each and one zip to download.', notes: 'The focus of each crop can be changed if a size cuts off the wrong part.' },
  { id: 'pdf2img', label: 'PDF → Images', group: 'Optimise',
    does: 'Turns each page of a PDF into a PNG picture, at the resolution you pick. Runs in the browser; nothing is uploaded.', notes: 'PDF Tools has a similar tool with JPG and page ranges.' },
  { id: 'printready', label: 'Print Ready', group: 'Optimise',
    does: 'Gets a picture ready for a printer: sets 150, 300 or 600 DPI, can add a bleed margin, and saves as TIFF (screen or CMYK colour), PDF or PNG. The CMYK TIFF is converted through a colour (ICC) profile that is embedded in the file, and a soft proof shows how the colours will look in print, with a warning if many bright colours cannot be printed.', notes: 'Out of the box it uses a built-in generic CMYK profile, which is a rough guide and not a press standard. An administrator can upload the printer\'s own CMYK profile (an .icc file, often FOGRA39 or GRACoL) once, and every CMYK file then uses it. Colour-critical work still needs a proof from the printer.' },
  { id: 'autoenhance', label: 'Auto-enhance', group: 'Optimise',
    does: 'One click that corrects brightness, contrast and colour from what is in the picture, and shows what it changed with a before-and-after slider.', notes: '' },
  { id: 'cropresize', label: 'Crop / Resize', group: 'Transform',
    does: 'Sets an exact size, or lets the person drag a crop box with guide lines and an optional locked shape. Has presets for common social sizes.', notes: '' },
  { id: 'extend', label: 'Canvas Extend', group: 'Transform',
    does: 'Adds space around a picture on any side, or pads it to a shape (square, 4:5, 9:16, 16:9, 1.91:1, 3:2) keeping the whole picture centred. The new space can be a colour, transparent, or AI fill, where the image model paints the new space so the scene carries on past the edges (optionally guided by a description).', notes: 'Colour and transparent are free. AI fill is hosted (FAL, the same as Inpaint), costs a little per run with the cost shown first, needs the FAL image provider, adds at most twice the width and height, saves as JPG and puts a see-through picture on white first. The picture itself is kept exactly; only the new space is painted. Edges with people or text may not continue perfectly; running it again gives a different fill.' },
  { id: 'perspective', label: 'Perspective Correct', group: 'Transform',
    does: 'Straightens a picture taken at an angle (a sign or document that looks like a trapezoid) using horizontal and vertical sliders.', notes: 'Two sliders, not four draggable corners.' },
  { id: 'smartcrop', label: 'Smart Crop', group: 'Transform',
    does: 'Crops to a size or shape while keeping the most interesting part, found automatically, or the most detailed part, or a chosen side.', notes: '' },
  { id: 'effects', label: 'Effects', group: 'Enhance',
    does: 'Flip, rotate (a quarter turn or any angle), add a border, round the corners, add a shadow, or apply a filter (black and white, sepia, invert, two-colour).', notes: '' },
  { id: 'adjust', label: 'Adjust', group: 'Enhance',
    does: 'Fine control of brightness, contrast, colour strength, hue, levels, sharpness, blur, noise reduction, colour warmth and vignette. Settings can be saved as presets in this browser. Every slider change is kept as a step in a list: any one step can be ticked off to remove just that change, Undo and Redo go one step at a time, and Back to here returns to how the picture looked after a step.', notes: 'Applies to the original picture each time, never to an earlier result, and the step list starts over when a new picture is chosen.' },
  { id: 'colorgrade', label: 'Color Grading', group: 'Enhance',
    does: 'Gives a picture a film look in one click: Warm, Cool, Cinematic, Vintage, Fade, Matte, Vivid, Noir, Golden hour, Teal and orange.', notes: 'Ten ready-made looks; they cannot be edited.' },
  { id: 'pipeline', label: 'Pipeline', group: 'Enhance',
    does: 'Chains up to 12 edits (adjust, filter, resize, crop to a shape, add text, add the Brand Kit logo, remove the background, upscale) into one run on a picture, in the order given, and can save the finished picture as WebP, JPG, PNG or AVIF. A sequence can be saved as a named recipe and run again later, on one picture here or on up to 25 in Batch.', notes: 'Recipes hold settings only, never pictures. Remove background and Upscale (2x or 4x) can be steps: they use an AI service, so they cost a little per picture; the cost is shown first and the whole batch is checked against the daily limit before it starts. Runs of AI steps in Batch go a few pictures at a time (8 for remove background, 4 with upscale). Upscale inside a recipe works on the live site only. Generate, Inpaint and the icon tools cannot be recipe steps.' },
  { id: 'annotate', label: 'Annotate', group: 'Compose',
    does: 'Marks up a picture by hand: type text anywhere, draw arrows, boxes and freehand lines, move anything, undo and redo, then save as PNG. Runs in the browser.', notes: 'Marks are baked in when saved.' },
  { id: 'watermark', label: 'Watermark', group: 'Compose',
    does: 'Stamps text or a logo picture on a picture, with position, size, see-through level and optional tiling. Brand Kit colours and logo can be used, and text can be drawn in the Brand Kit heading or body font.', notes: 'The Font choice only appears when the Brand Kit has a font file saved, and only for text watermarks. The same choice is on the text watermark in Batch and on a Pipeline or recipe text step.' },
  { id: 'textoverlay', label: 'Text Overlay', group: 'Compose',
    does: 'Puts a headline or caption on a picture: wraps automatically, with size, colour, bold, alignment, an optional box behind and an optional outline for legibility. The text can be drawn in the person\'s Brand Kit heading or body font.', notes: 'Adds new text only; it cannot change text that is already in the picture. The Font choice only appears when the Brand Kit has a font file saved (Brand Kit, Get from a website). A brand font has its own weight, so the Bold setting is not used with it.' },
  { id: 'composite', label: 'Composite', group: 'Compose',
    does: 'Stacks up to 8 text and logo layers on a base picture in one go, each with its own position and see-through level. A text layer can use the Brand Kit heading or body font.', notes: 'Layers stack in the order added; there is no dragging to rearrange afterwards, and the result is not saved as editable layers.' },
  { id: 'batchtext', label: 'Batch Text', group: 'Compose',
    does: 'Stamps a text label on up to 20 pictures at once. The label can use {filename}, {index}, {n} and {date}. The labels can be drawn in the Brand Kit heading or body font.', notes: 'The Font choice only appears when the Brand Kit has a font file saved.' },
  { id: 'collage', label: 'Collage', group: 'Compose',
    does: 'Arranges 2 to 9 pictures into a grid with the columns, gap and background colour you choose.', notes: 'Grid layouts only; no free-form or overlapping layouts.' },
  { id: 'favicon', label: 'Favicon / Icons', group: 'Compose',
    does: 'Makes a full website icon set from one picture: all the PNG sizes, a manifest file and the lines to paste into a web page, in one zip.', notes: '' },
  { id: 'qrcode', label: 'QR Code', group: 'Compose',
    does: 'Makes a QR code that opens a link, shows text, joins a Wi-Fi network, starts an email, calls a number, starts a text message or saves a contact card. Colours (with Brand Kit swatches), a see-through background, size, margin, error correction level and a logo in the middle. Downloads as PNG or SVG. Runs in the browser.', notes: 'Free; nothing is uploaded. A logo switches to the highest error correction. It warns about colours that are too close or light-on-dark, a small margin and very dense codes. It cannot make dynamic (editable or tracked) codes: the content is fixed in the code, so a changed link needs a new code. The person should test-scan it before printing.' },
  { id: 'svg', label: 'Vectorize (SVG)', group: 'Compose',
    does: 'Traces a picture into a scalable SVG drawing, with the number of colours and the detail level to choose.', notes: 'Best for logos, icons and clipart. Photos come out as a posterised drawing. There is no SVG editor.' },
  { id: 'iconlib', label: 'AI Icon Library', group: 'Compose',
    does: 'Creates a matching set of custom SVG icons from a subject and optional reference styles, and can refine them or add more.', notes: 'Uses an AI model, so it costs a little.' },
  { id: 'background', label: 'Background', group: 'Retouch',
    does: 'Cuts out the subject and removes the background to transparent, or swaps in a solid colour, a gradient or another picture.', notes: 'Automatic; very fine hair or glass edges may need a touch-up with Eraser.' },
  { id: 'extract', label: 'Extract Element', group: 'Retouch',
    does: 'The person paints over the thing to keep (or clicks with the magic wand, or presses Subject to select the main subject automatically) and everything else becomes transparent. Edge softness is adjustable.', notes: 'The one-click Subject and Background buttons use the same AI cut-out as Background: free on a local copy, a small charge on the live site, cost shown first. Painting and the wand are free.' },
  { id: 'recolor', label: 'Recolor', group: 'Retouch',
    does: 'Changes one colour to another everywhere it appears (pick it with a zoomable eyedropper), with a tolerance and a mode that keeps shading.', notes: 'Works on colour, not on objects: other things of the same colour change too.' },
  { id: 'eraser', label: 'Eraser', group: 'Retouch',
    does: 'Paints parts of a picture away to transparent, with a restore brush, a magic wand and undo, or erases the whole background (or the subject) in one click with the Subject and Background buttons. The result is always a PNG.', notes: 'Painting and the wand run in the browser. The Subject and Background buttons send the picture to the server for the AI cut-out (free on a local copy, a small charge on the live site).' },
  { id: 'redact', label: 'Redact', group: 'Retouch',
    does: 'Draw boxes over faces, number plates or private text and blur or pixelate them. Runs in the browser.', notes: 'Check the result zoomed in before sharing. Remove Meta is a separate step for hidden details such as location.' },
  { id: 'inpaint', label: 'Inpaint / Remove', group: 'Retouch',
    does: 'Paint (or magic-wand, or select the subject or background in one click) over something to remove it, and describe what to put there instead. The AI fills the area.', notes: 'Hosted AI, so it costs a little. Good for removing small things; adding a specific new person or object that matches the photo perfectly usually takes several tries.' },
  { id: 'picker', label: 'Picker', group: 'Analyse',
    does: 'Click anywhere on a picture to read the exact colour as HEX and RGB, with copy buttons and zoom. Runs in the browser.', notes: '' },
  { id: 'histogram', label: 'Histogram', group: 'Analyse',
    does: 'Shows how dark and light the colours in a picture are, as a graph, for judging exposure. Runs in the browser.', notes: '' },
  { id: 'contrast', label: 'Contrast (WCAG)', group: 'Analyse',
    does: 'Checks whether text and background colours are easy enough to read, against the AA and AAA accessibility levels, with a live preview.', notes: 'Compares two colours that are typed or picked; it does not read colours out of a picture (use Picker for that).' },
  { id: 'palette', label: 'Palette', group: 'Analyse',
    does: 'Pulls the main 5 to 12 colours out of a picture, with HEX and RGB and roughly how much of the picture each covers.', notes: '' },
  { id: 'ocr', label: 'Extract Text', group: 'Analyse',
    does: 'Reads the text in a screenshot, scan or receipt photo and lets the person edit, copy or save it as a .txt file. Languages: English, French, Spanish, German, Italian, Portuguese (the person picks one). Runs in the browser.', notes: 'Not for handwriting. The first use downloads the language data. Check numbers against the picture.' },
  { id: 'alttext', label: 'Alt text & names', group: 'Analyse',
    does: 'Suggests alt text (what a screen reader says and search engines read) and a descriptive, hyphenated file name for up to 10 pictures, which the person checks and edits. Can copy the alt text, the file name or a ready-made <img> tag, and download pictures under their new names.', notes: 'Uses AI, so it counts towards the daily AI limit. A reduced copy of each picture is sent only when Suggest is pressed. Suggestions can be wrong: always read them before using them.' },
  { id: 'blurdetect', label: 'Blur Detection', group: 'Analyse',
    does: 'Scores how sharp a picture is and says Sharp, Soft or Blurry.', notes: 'Tells you about the picture; it cannot fix a blurry one.' },
  { id: 'diff', label: 'Image Diff', group: 'Analyse',
    does: 'Compares two pictures and marks in red what is different, with a sensitivity setting and the percentage that differs.', notes: '' },
  { id: 'metadata', label: 'Remove Meta', group: 'Analyse',
    does: 'Shows what hidden details a picture carries (camera, date, GPS location) and strips them out, saying what was removed.', notes: '' },
  { id: 'fileinfo', label: 'File Info', group: 'Analyse',
    does: 'Shows a file\'s name, type, size, pixel size, shape and date. Runs in the browser.', notes: '' },
];

// Rules of the tools that the guide may explain. Taken from how Graphics actually behaves (docs/graphics-tools.md).
const RULES = [
  'Most tools work on one picture at a time: choose a picture, run the tool, look at the result, and download it or use "Use in…" to send it straight to another tool.',
  'Generate keeps its pictures in a gallery. No other tool stores results on the server, so download before leaving. If the person switches on "Recent results" (button above the tool list, off by default), the last 40 finished pictures are also kept in their own browser only (nothing is uploaded; the browser can clear it, so it is not a backup), and a batch keeps its first 6.',
  'Most edits run on the Vault server for free. Generate, Upscale, Inpaint, AI Icon Library, the AI Background cut-out, Alt text & names, and the remove-background and upscale steps inside a recipe use hosted AI and cost a little each time. The estimated cost and what is left of the daily AI limit are shown before they run, and a recipe or batch is checked against the limit before it starts.',
  'Annotate, Redact, Eraser, Picker, Histogram, Contrast, Palette, Extract Text, PDF → Images and File Info run in the person\'s own browser, so the picture does not leave their device.',
  'A sensible order for a multi-step job: fix the picture first (Perspective Correct, Crop / Resize, Auto-enhance or Adjust), then retouch (Background, Inpaint, Recolor), then add text or a watermark, then resize or convert for where it is going, and compress last.',
  'The Brand Kit button above the tool list saves a logo, up to three colours and a font name. Text Overlay, Watermark and Composite offer them, and a Pipeline or recipe can add the saved logo as a step. Its "Get from a website" box reads a public website (10 to 30 seconds): the colours by role, the heading and body fonts as real font files, the corner style and logo candidates; the person ticks what to keep and nothing is saved until Use selected. When a font file is kept, every text tool offers it in a Font drop-down (Text Overlay, Composite text layers, Watermark, Batch Text, the text watermark in Batch and the Pipeline text step). The main button of that window is "Download DESIGN.md" when nothing is waiting to be saved, and "Save Brand Kit" when the logo, colours or font name were changed by hand; "Download DESIGN.md" saves the kit as a plain-text design description (colours, fonts, corners, CSS variables) to put next to README.md in a project so an AI coding tool builds screens that match the brand.',
  'Graphics opens on "What do you want to do?": ready-made jobs (post on social media, get a picture ready for a website, product photos, prepare for print, clean up before sharing, fix up a photo, create a picture, make a logo or icon set) that each open the right tools in order, with a step bar above the tool. The button at the top of the tool list brings that screen back, and a box on it can make Graphics open on the last tool used instead.',
  'To repeat the same edits on many pictures: build the steps in Pipeline (including crop to a shape, add text, add the Brand Kit logo, and the AI steps remove background and upscale), name them and press Save recipe, then in Batch choose Run a recipe (up to 25 pictures; with an AI step they run as a background job on the server a few pictures at a time, with progress and a Cancel button, so a long run cannot be lost to a timeout; finished pictures are kept and only they are charged if it is cancelled). Recipes hold settings only, never pictures.',
  'Adjust lists every slider change as a step: any one can be unticked to take just that change out, with Undo, Redo and Back to here.',
  'The Ask Graphics box at the top of the page can run a few edits from one plain sentence (Adjust, Color Grading, Background, Recolor, Canvas Extend, Augment) and can open Inpaint or Extract Element for the person to paint on. It cannot run the other tools.',
  'Many tools have an "Export…" button to re-save the result as PNG, JPG, WebP or AVIF at a size or quality, and a Compare slider to see before and after.',
];

// Things people commonly ask for that Graphics does NOT do.
const NOT_POSSIBLE = [
  'Reading a brand from a website that needs a login, blocks automated visitors, or is not public, or promising the result is the official brand: it is a reading of what the page shows (colours in gradients and background pictures are not counted). Brand fonts work in every text tool: Text Overlay, Composite text layers, Watermark, Batch Text, the text watermark in Batch and the Pipeline text step (so saved recipes too; a recipe keeps only the choice and reads the font from the Brand Kit when it runs, and refuses to run with a plain message if none is saved).',
  'Changing words that are already in a picture (editing a screenshot\'s text). Text Overlay only adds new text on top.',
  'Layered projects: saving a design as editable layers, or opening Photoshop (PSD), Illustrator or RAW camera files. Composite is a one-go stack, not a layer editor.',
  'Editing video or turning a video into a GIF. That is Video Tools. Animate only joins still pictures.',
  'Putting a specific person into a photo, swapping faces, or perfectly matching the lighting of a new object. Inpaint can fill and remove, but this usually needs several tries and may never look right.',
  'Free-hand painting and drawing like a paint program, apart from Annotate\'s pen, the Eraser and the masks painted in Inpaint and Extract Element.',
  'Editing an SVG after Vectorize (moving points, recolouring shapes). It only traces.',
  'Doing any edit to many pictures at once. Batch covers only watermark, resize, convert, compress, remove metadata and running a saved recipe (up to 25), and Batch Text covers labels (up to 20).',
  'Reading handwriting, or text in languages other than English, French, Spanish, German, Italian and Portuguese (for example Asian languages or Arabic).',
  'Guaranteed press-accurate colour. Print Ready converts to CMYK through a colour profile and shows a soft proof, but Vault includes no press-standard printer profiles (such as FOGRA39 or GRACoL, which their owners license), so without the printer\'s own profile uploaded by an administrator the result is a rough guide, and nothing replaces a proof from the printer.',
  'The guide itself looking at the person\'s pictures to say what is in them or to suggest an edit. It knows what the tools do, but cannot see any picture. (The Alt text & names tool does describe pictures, but only when the person presses Suggest there.)',
];

const VERDICTS = ['doable', 'partly', 'missing', 'beyond', 'question'];
const CATALOG_IDS = new Set(CATALOG.map((t) => t.id));
const byId = (id) => CATALOG.find((t) => t.id === id);

function catalogText() {
  return CATALOG.map((t) => `- tool "${t.id}" (${t.label}, ${t.group}): ${t.does}${t.notes ? ` Note: ${t.notes}` : ''}`).join('\n');
}

const SYSTEM = `You are the guide to Graphics in Vault. People say, in everyday words, what they want to do with an image. You point them to the right tool(s), in order, and explain how each works.

Rules:
- Use ONLY the tools and rules given below. Never invent a tool or a feature, and never promise something the notes say the tools cannot do.
- You cannot see this person's images. Never state or guess what is in a picture. If they ask about a picture's contents, say you cannot see it.
- You are not a lawyer. Never say whether a picture, a logo or a generated image is free of copyright, trademark or licence problems; say what the tool does and suggest checking the rights if it matters.
- Never describe Redact, blur or pixelate as a guarantee that something cannot be recovered. Suggest checking the result zoomed in, and removing hidden details with Remove Meta.
- Be plain and short, as to someone who is not technical. Avoid jargon; if you must use a term such as "inpaint", "vectorize" or "DPI", say what it means in the same sentence.
- Give steps in order. Each step names exactly one tool by its id and says in a sentence what to do there. Remind the person to download the result (or use "Use in…") before moving to the next tool when a job needs several tools.
- If you need one more fact to answer, ask ONE short question and give no steps.
- Say so when a step uses an AI model that costs a little (Generate, Upscale, Inpaint, AI Icon Library, AI Background).
- Choose a verdict:
  "doable"   = the job can be done fully with the tools as they are.
  "partly"   = part can be done; one piece cannot. Give the possible steps and explain in "missing" what is not possible.
  "missing"  = it sounds like something Graphics should do, but it does not. In "missing" say what would be needed. Give any steps that still help.
  "beyond"   = not something Graphics is for (see the list of things it does not do). Say so kindly in "answer".
  "question" = you need to ask something first.

Reply with ONLY a JSON object, no other text:
{"verdict":"doable|partly|missing|beyond|question","answer":"1-4 short sentences","steps":[{"tool":"<tool id>","do":"what to do with this tool"}],"missing":"only for partly or missing: what is needed","tip":"optional one-line tip"}`;

function buildTutorPrompt({ messages, currentTool }) {
  const convo = (messages || []).map((m) => `${m.role === 'assistant' ? 'Guide' : 'Person'}: ${m.content}`).join('\n');
  const where = currentTool && byId(currentTool) ? `\nThe person currently has the "${currentTool}" tool open.` : '';
  return `GRAPHICS (the complete list of tools):
${catalogText()}

HOW THE TOOLS WORK (rules you may explain):
${RULES.map((t) => `- ${t}`).join('\n')}

THINGS GRAPHICS DOES NOT DO:
${NOT_POSSIBLE.map((t) => `- ${t}`).join('\n')}
${where}

CONVERSATION SO FAR:
${convo}

Reply with the JSON object now.`;
}

/** Keep only the last few turns, trimmed, with roles we know. */
function cleanMessages(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-10)
    .map((m) => ({ role: m.role, content: m.content.replace(/\s+/g, ' ').trim().slice(0, 1500) }));
}

function extractJson(text) {
  let s = String(text || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try { return JSON.parse(s); } catch { /* fall through */ }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a !== -1 && b > a) {
    try { return JSON.parse(s.slice(a, b + 1)); } catch { /* fall through */ }
  }
  return null;
}

const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Turn the model's reply into something safe to show: known tool ids only, bounded text, a valid verdict. Never throws. */
function normalizeTutorReply(raw) {
  const parsed = typeof raw === 'string' ? extractJson(raw) : raw;
  if (!parsed || typeof parsed !== 'object') {
    const prose = typeof raw === 'string' && !/[{}]/.test(raw) ? clip(raw, 900) : '';
    return {
      verdict: 'question',
      answer: prose || 'Sorry, I could not work that out. Could you say again what you want to do with your image, in a sentence?',
      steps: [], missing: '', tip: '',
    };
  }
  const steps = (Array.isArray(parsed.steps) ? parsed.steps : [])
    .map((s) => ({ tool: String(s?.tool || '').trim(), do: clip(s?.do, 300) }))
    .filter((s) => CATALOG_IDS.has(s.tool) && s.do)
    .slice(0, 8)
    .map((s) => ({ ...s, label: byId(s.tool).label, group: byId(s.tool).group }));
  const missing = clip(parsed.missing, 400);
  let verdict = VERDICTS.includes(parsed.verdict) ? parsed.verdict : (steps.length ? 'doable' : 'question');
  if (verdict === 'doable' && !steps.length) verdict = 'question';
  if ((verdict === 'partly' || verdict === 'missing') && !missing) verdict = steps.length ? 'doable' : 'question';
  if (verdict === 'beyond' || verdict === 'question') steps.length = 0;
  return {
    verdict,
    answer: clip(parsed.answer, 900) || (verdict === 'beyond' ? 'That is outside what Graphics does.' : ''),
    steps,
    missing: verdict === 'partly' || verdict === 'missing' ? missing : '',
    tip: clip(parsed.tip, 200),
  };
}

/**
 * @param {number} userId
 * @param {{ messages: Array<{role:string,content:string}>, currentTool?: string }} input
 */
async function askGraphicsTutor(userId, { messages, currentTool } = {}, deps = {}) {
  const convo = cleanMessages(messages);
  if (!convo.length || convo[convo.length - 1].role !== 'user') {
    const err = new Error('Type what you want to do first.');
    err.status = 400;
    throw err;
  }
  const resolve = deps.getModels || require('./modelResolver').getModelsForUser;
  const call = deps.callModel || require('./callModel').callModel;
  const { standard: modelId } = await resolve(userId);
  const result = await call(modelId, buildTutorPrompt({ messages: convo, currentTool }), {
    system: SYSTEM, maxTokens: 900, returnUsage: true, timeoutMs: 45000,
  });
  (deps.logUsage || require('../utils/logUsage').logUsage)({ userId, model: result.model, inputTokens: result.inputTokens, outputTokens: result.outputTokens, feature: 'graphics' });
  return normalizeTutorReply(String(result.text || ''));
}

module.exports = {
  CATALOG, RULES, NOT_POSSIBLE, SYSTEM, VERDICTS,
  buildTutorPrompt, cleanMessages, normalizeTutorReply, askGraphicsTutor, catalogText,
};
