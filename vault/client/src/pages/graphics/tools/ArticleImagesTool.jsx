import { useIcon } from '../../../providers/IconProvider';
import React, { useEffect, useState } from 'react';
import api from '../../../utils/apiClient';
import Tooltip from '../../../components/Tooltip';
import { VoiceInput, VoiceInputProvider } from '../../../components/voiceInput/VoiceInput';
import { useGraphics } from '../GraphicsContext';
import { STYLE_PRESETS, useProcessingWhile, downloadDataUrl, CostNote } from '../shared';
import { effectiveFontSource } from '../brandSiteLogic.mjs';
import { recordMarkdown, answersFrom, initialPicks } from '../articleRecord.mjs';
import PromptPanel from '../PromptPanel';

// Article images, following the owner's genai-image-workflow skill (docs/image-workflow.md): the skill's intake questions with suggested
// answers (or "Skip the questions": its non-interactive mode) -> a brief per picture to approve -> 3 variations -> pick one (v0) -> one
// change at a time from the skill's edit templates, each kept or reverted, 3 rounds before the brief is rewritten -> the finished size,
// SVG and title -> the delivery record. Server: routes/graphics/article.js, services/imageWorkflow/. Drawing uses the existing
// generate / change / smart-crop / expand / vectorize / text routes.

const STYLES = [
  { id: 'svg', label: 'SVG / flat graphic', preset: 'minimal', vector: true, tip: 'Flat shapes and few colours. You get a PNG for WordPress plus an SVG file.' },
  { id: 'editorial', label: 'Editorial illustration', preset: 'editorial', tip: 'A clean magazine-style illustration.' },
  { id: 'storybook', label: 'Storybook illustration', preset: 'storybook', tip: 'A warm, detailed illustrated scene.' },
  { id: 'photo', label: 'Photographic', preset: 'photo', tip: 'Looks like a real photograph.' },
  { id: 'cinematic', label: 'Cinematic', preset: 'cinematic', tip: 'Dramatic concept-art look.' },
];
const FEATURED_SIZES = [
  { id: '1200x675', label: '1200 × 675 (16:9)' },
  { id: '1200x628', label: '1200 × 628 (social card 1.91:1)' },
];
const KIND_LABEL = { featured: 'Featured image', banner: 'Blog banner', inline: 'In-article picture' };
const BRIEF_LABEL = { subject: 'Subject', concept: 'Concept', composition: 'Composition', lighting: 'Lighting', palette: 'Palette', medium: 'Medium', mood: 'Mood', textSpace: 'Text space', aspect: 'Aspect', avoid: 'Avoid' };
const BANNER_KEY = 'vault_graphics_article_banner';
const GEN_W = 1024;
const GEN_H = 576;
const VARIATIONS = 3;
const MAX_ROUNDS = 3;

const readBanner = () => {
  try { const [w, h] = (localStorage.getItem(BANNER_KEY) || '').split('x').map(Number); if (w >= 600 && h >= 150) return { w, h }; } catch { /* private window */ }
  return { w: 1920, h: 600 };
};
const extOf = (dataUrl) => { const m = /^data:image\/([a-z0-9+]+)/i.exec(dataUrl || ''); const e = (m?.[1] || 'png').toLowerCase(); return e === 'jpeg' ? 'jpg' : e; };
const field = { background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text)' };
const card = { borderColor: 'var(--color-border)', background: 'var(--color-surface)' };
const label = 'block text-xs font-medium mb-1';
const primaryBtn = 'px-4 py-2 rounded-xl text-sm font-semibold text-white disabled:opacity-50 hover:opacity-70 transition-opacity duration-200 inline-flex items-center gap-2';
const smallBtn = 'text-xs px-2 py-1 rounded-lg border hover:opacity-70 transition-opacity duration-200 disabled:opacity-50';
const promptOf = (d) => (d?.prompt ? { prompt: d.prompt, system: d.system, edited: !!d.edited } : null);

async function post(path, body) {
  const res = await api.post(path, body);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

export default function ArticleImagesTool({ active }) {
  const getIcon = useIcon();
  const { renderSendTo, setHelpTool, setPreviewImage, brandKit, status } = useGraphics();
  const canFill = status?.provider === 'fal';

  const [source, setSource] = useState('paste');
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  const [featured, setFeatured] = useState(true);
  const [featuredSize, setFeaturedSize] = useState('1200x675');
  const [banner, setBanner] = useState(false);
  const [widen, setWiden] = useState(false); // banner: widen with AI fill instead of cropping (off: cropping invents nothing)
  const [bannerSize, setBannerSize] = useState(readBanner);
  const [inline, setInline] = useState(0);
  const [style, setStyle] = useState('auto');
  const [titleOn, setTitleOn] = useState(false);
  const [workflow, setWorkflow] = useState(null);    // which skill and style are in use, and the review checklist
  const [interview, setInterview] = useState(null);  // { groups, takeaway } while questions are open
  const [picks, setPicks] = useState({});
  const [answers, setAnswers] = useState([]);        // what the briefs were written from (assumed:true in non-interactive mode)
  const [images, setImages] = useState([]);
  const [rewriteNote, setRewriteNote] = useState(null); // "Rewrite the briefs": null closed, else the reason being typed
  const [prompts, setPrompts] = useState({});      // the exact text the AI steps were sent: { interview, briefs } as { prompt, system, edited }
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!active || workflow) return;
    api.get('/api/graphics/article/workflow').then((r) => r.json()).then((d) => { if (d && !d.error) setWorkflow(d); }).catch(() => {});
  }, [active, workflow]);

  const patch = (i, p) => setImages((list) => list.map((img, j) => (j === i ? { ...img, ...p } : img)));
  const sizeFor = (kind) => (kind === 'banner' ? [bannerSize.w, bannerSize.h] : kind === 'inline' ? [1200, 675] : featuredSize.split('x').map(Number));
  const sizes = { featured: featuredSize.replace('x', ' x '), banner: `${bannerSize.w} x ${bannerSize.h}`, inline: '1200 x 675' };
  const wants = { featured, banner, inline };
  const setBannerDim = (k, v) => {
    const next = { ...bannerSize, [k]: Math.max(1, Math.min(4000, Number(v) || 0)) };
    setBannerSize(next);
    try { localStorage.setItem(BANNER_KEY, `${next.w}x${next.h}`); } catch { /* not remembered */ }
  };
  const run = async (what, fn) => { setBusy(what); setError(''); try { await fn(); } catch (err) { setError(err.message); } finally { setBusy(''); } };

  const readUrl = () => run('Reading the article…', async () => {
    const d = await post('/api/graphics/article/read', { url: url.trim() });
    setTitle(d.title || ''); setText(d.text || ''); setNotice(d.notice || '');
    setSource('paste'); // show the text that was read, so it can be checked and edited
  });

  // Skill steps 2-4: the intake questions, all at once, each with a suggested answer
  const startInterview = () => run('Reading the article and preparing the questions…', async () => {
    const d = await post('/api/graphics/article/interview', { title, text, wants });
    setInterview(d); setPicks(initialPicks(d.groups)); setImages([]); setAnswers([]); setPrompts({ interview: promptOf(d) });
    setWorkflow((w) => ({ ...(w || {}), styleSource: d.styleSource, skillSource: d.skillSource }));
    if (d.truncated) setNotice('The article is long, so only the first part was read.');
  });

  const resendInterview = (edited) => run('Sending your prompt for the questions…', async () => {
    const d = await post('/api/graphics/article/interview', { title, text, wants, prompt: edited });
    setInterview(d); setPicks(initialPicks(d.groups)); setPrompts((p) => ({ ...p, interview: promptOf(d) }));
  });

  // Step 5: one brief per picture from the answers (or a rewrite with a new concept: never a patch on the old one)
  const writeBriefs = (rewrite = null) => run(rewrite ? 'Writing new briefs with a different concept…' : 'Writing the briefs…', async () => {
    const a = rewrite ? answers : answersFrom(interview.groups, picks);
    const d = await post('/api/graphics/article/briefs', { title, text, wants, answers: a, style, sizes, rewrite });
    setAnswers(a); setImages(d.images.map((img) => ({ ...img, approved: false }))); setInterview(null); setRewriteNote(null);
    setPrompts((p) => ({ ...p, briefs: promptOf(d) }));
  });
  const resendBriefs = (edited) => run('Sending your prompt for the briefs…', async () => {
    const d = await post('/api/graphics/article/briefs', { title, text, wants, answers, style, sizes, prompt: edited });
    setImages(d.images.map((img) => ({ ...img, approved: false }))); setPrompts((p) => ({ ...p, briefs: promptOf(d) }));
  });

  // The skill's non-interactive mode: suggested answers, listed as assumptions in the record
  const skipQuestions = () => run('Planning the pictures with the suggested answers…', async () => {
    const d = await post('/api/graphics/article/plan', { title, text, wants, style, sizes });
    setAnswers(d.assumptions || []); setImages(d.images.map((img) => ({ ...img, approved: false }))); setInterview(null);
    setPrompts({ interview: d.interviewPrompt ? { prompt: d.interviewPrompt, system: d.system, edited: false } : null, briefs: promptOf(d) });
    setWorkflow((w) => ({ ...(w || {}), styleSource: d.styleSource, skillSource: d.skillSource }));
  });

  const rewriteBriefs = () => writeBriefs({ note: rewriteNote, previous: images.map((im) => `${KIND_LABEL[im.kind]}: ${im.brief?.concept || im.description}`).join('; ') });

  // Step 6: 3 variations from the brief (text to image)
  const drawVariations = async (i, img, editedPrompt) => {
    const st = STYLES.find((s) => s.id === img.style) || STYLES[1];
    const preset = STYLE_PRESETS.find((p) => p.id === st.preset);
    const bannerWords = img.kind === 'banner' ? 'wide panoramic composition, main subject in the middle of the frame and fully visible' : '';
    const prompt = editedPrompt || [img.description, bannerWords, preset?.suffix, 'no text, no lettering'].filter(Boolean).join(', ');
    const out = [];
    for (let n = 0; n < VARIATIONS; n += 1) {
      setBusy(`Drawing ${KIND_LABEL[img.kind].toLowerCase()} variation ${n + 1} of ${VARIATIONS}…`);
      const d = await post('/api/graphics/generate', { prompt, width: GEN_W, height: GEN_H, skipRefine: true, houseStyle: false });
      out.push({ imageDataUrl: d.imageDataUrl, width: d.width, height: d.height, seed: d.seed, model: d.model, prompt, costUsd: Number(d.cost?.usd) || 0 });
    }
    patch(i, { approved: true, variations: out, imagePrompt: prompt, imagePromptEdited: !!editedPrompt, locked: null, result: null, versions: [], history: [], current: 0, rounds: 0, candidate: null, error: '' });
  };
  const redrawWithPrompt = (i, edited) => run('Drawing variations from your prompt…', () => drawVariations(i, images[i], edited));
  const approveAndDraw = (i) => run('Drawing variations…', () => drawVariations(i, images[i]));
  const approveAll = () => run('Drawing variations…', async () => { for (let i = 0; i < images.length; i += 1) await drawVariations(i, images[i]); });

  // Banner with "Widen with AI fill" only: trim the top and bottom first so the fill adds at most half the width again, then widen.
  const toShape = async (img, pic) => {
    const [W, H] = sizeFor(img.kind);
    const target = W / H;
    const gw = pic.width || GEN_W;
    const gh = pic.height || GEN_H;
    if (img.kind !== 'banner' || !widen || !canFill || gw / gh >= target) return { imageDataUrl: pic.imageDataUrl, costUsd: 0, widened: false };
    let src = pic.imageDataUrl;
    let h = gh;
    const r0 = target / 1.5;
    if (gw / gh < r0) {
      h = Math.round(gw / r0);
      src = (await post('/api/graphics/smart-crop', { imageDataUrl: src, width: gw, height: h, focus: 'attention' })).imageDataUrl;
    }
    const extra = Math.max(0, Math.round(h * target) - gw);
    const out = await post('/api/graphics/expand', {
      imageDataUrl: src, left: Math.floor(extra / 2), right: Math.ceil(extra / 2), top: 0, bottom: 0,
      prompt: `Continue this scene naturally beyond its left and right edges, matching its lighting, colours and style. The scene: ${img.description}`.slice(0, 600),
    });
    return { imageDataUrl: out.imageDataUrl, costUsd: Number(out.cost?.usd) || 0, widened: true };
  };

  // "Finish last": cut to the exact size -> SVG (flat style) -> title, on the current version only
  const finish = async (img, sourceDataUrl) => {
    const st = STYLES.find((s) => s.id === img.style) || STYLES[1];
    const [W, H] = sizeFor(img.kind);
    let out = await post('/api/graphics/smart-crop', { imageDataUrl: sourceDataUrl, width: W, height: H, focus: 'attention' });
    const base = out.imageDataUrl;
    const svgDataUrl = st.vector ? (await post('/api/graphics/vectorize', { imageDataUrl: base, colors: 16, detail: 'smooth' })).imageDataUrl : null;
    if (titleOn && img.kind !== 'inline' && title.trim()) {
      const fontSource = effectiveFontSource(brandKit, 'brand-heading');
      out = await post('/api/graphics/text', {
        imageDataUrl: base, text: title.trim(), position: 'center', align: 'center', maxWidth: 80,
        fontSize: Math.round(Math.min(W, H * 2) * 0.05), color: '#ffffff', backgroundColor: brandKit?.colors?.[0] || '#000000',
        ...(fontSource !== 'standard' ? { fontSource } : {}),
      });
    }
    return { imageDataUrl: out.imageDataUrl, width: out.width || W, height: out.height || H, svgDataUrl };
  };
  const finished = async (img, pic) => {
    const shaped = await toShape(img, pic);
    return { ...(await finish(img, shaped.imageDataUrl)), source: pic.imageDataUrl, widened: shaped.widened, costUsd: shaped.costUsd };
  };

  // Step 7: lock the base image (v0)
  const lock = (i, v) => run('Finishing the chosen picture…', async () => {
    const img = images[i];
    const result = await finished(img, v);
    patch(i, { locked: { prompt: v.prompt, seed: v.seed, model: v.model }, history: [{ v: 0, pic: v, result }], current: 0, result, versions: [], rounds: 0 });
  });

  // Step 8: one change, worded from the skill's template, applied to the latest kept version; shown next to it to keep or revert
  // again: { prompt } = send this wording prompt to the AI instead; { instruction } = send this instruction to the image model directly
  const makeChange = (i, again = null) => run('Making the change…', async () => {
    const img = images[i];
    const ed = again ? { item: img.candidate.item, detail: img.candidate.detail } : (img.edit || {});
    let worded = { instruction: again?.instruction, prompt: again?.instruction ? img.candidate.wordingPrompt : null };
    if (!again?.instruction) {
      const w = await post('/api/graphics/article/edit-instruction', { item: ed.item || 'Something else', detail: ed.detail || '', prompt: again?.prompt });
      worded = { instruction: w.instruction, prompt: promptOf(w) };
    }
    const cur = img.history.find((h) => h.v === img.current);
    const d = await post('/api/graphics/change', { imageDataUrl: cur.pic.imageDataUrl, instruction: worded.instruction, exact: true });
    const pic = { imageDataUrl: d.imageDataUrl, width: d.width, height: d.height };
    patch(i, {
      candidate: { pic, instruction: worded.instruction, instructionEdited: !!again?.instruction, wordingPrompt: worded.prompt, item: ed.item, detail: ed.detail, model: d.model, result: await finished(img, pic), from: img.current },
      edit: { item: ed.item, detail: '' },
    });
  });
  const decide = (i, keep) => {
    const img = images[i];
    const c = img.candidate;
    const v = Math.max(0, ...img.history.map((h) => h.v), ...img.versions.map((x) => x.v)) + 1;
    const versions = [...img.versions, { v, from: c.from, instruction: c.instruction, model: c.model, kept: keep }];
    if (keep) patch(i, { history: [...img.history, { v, pic: c.pic, result: c.result }], current: v, result: c.result, versions, candidate: null, rounds: img.rounds + 1 });
    else patch(i, { versions, candidate: null, rounds: img.rounds + 1 });
  };
  const goBack = (i, v) => { const h = images[i].history.find((x) => x.v === v); patch(i, { current: v, result: h.result, candidate: null }); };

  const downloadRecord = (img) => {
    const md = recordMarkdown({ title, styleSource: workflow?.styleSource, skillSource: workflow?.skillSource, answers, image: img });
    downloadDataUrl(`data:text/markdown;charset=utf-8,${encodeURIComponent(md)}`, `${img.filename}-record.md`);
  };

  useProcessingWhile(busy || null);

  const wantsAny = featured || banner || inline > 0;
  const fileName = (img) => `${img.filename}-${img.result.width}x${img.result.height}.${extOf(img.result.imageDataUrl)}`;
  const checklist = [...(workflow?.checklist || []).filter((c) => c.item !== 'Wrong crop or ratio'), { item: 'Something else', hint: 'say it in your own words' }];
  const pickKey = (g, q) => `${g.intake}:${q.id}`;
  const setPick = (key, p) => setPicks((all) => ({ ...all, [key]: { ...all[key], ...p, touched: true } }));

  return (
    <VoiceInputProvider lang="en-AU">
      <section className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <h2 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Article images</h2>
            <button type="button" onClick={() => setHelpTool('articleimages')} aria-label="How Article images works" className="hover:opacity-60 flex-shrink-0" style={{ color: 'var(--color-muted)' }}>{getIcon('help-circle', { size: 13 })}</button>
          </div>
          <span className="text-xs" style={{ color: 'var(--color-muted)' }}>AI questions and briefs + image model · paid</span>
        </div>

        {workflow && (
          <div className="text-xs rounded-xl border px-3 py-2" style={{ ...card, color: 'var(--color-muted)' }}>
            Following <strong style={{ color: 'var(--color-text)' }}>{workflow.skillSource}</strong>. Style: {workflow.styleSource}.
            {workflow.placeholders > 0 && <span style={{ color: '#f59e0b' }}> Fill in the house style (Admin → Skills → genai-image-workflow → default-house-style.md) so pictures match your brand.</span>}
          </div>
        )}

        <div className="grid xl:grid-cols-2 gap-6">
          {/* 1. The article */}
          <div className="rounded-2xl border p-4 space-y-3" style={card}>
            <div className="flex gap-1.5">
              {[['paste', 'Paste the text'], ['url', 'From a URL']].map(([id, text_]) => (
                <Tooltip key={id} text={id === 'url' ? 'Read a published (public) post from its address. A WordPress draft behind a login cannot be read: paste it instead.' : 'Paste the article text, or check and edit what was read from a URL.'}>
                  <button type="button" onClick={() => setSource(id)} className="px-3 py-1.5 rounded-lg text-xs font-medium border transition-opacity duration-200 hover:opacity-70" style={{ background: source === id ? 'var(--color-primary)' : 'transparent', color: source === id ? 'var(--color-on-primary, #fff)' : 'var(--color-text)', borderColor: 'var(--color-border)' }}>{text_}</button>
                </Tooltip>
              ))}
            </div>
            {source === 'url' ? (
              <div className="flex gap-2 items-end">
                <div className="flex-1"><VoiceInput value={url} onChange={setUrl} label="Article address" placeholder="https://yoursite.com/your-post" /></div>
                <Tooltip text="Fetch the page and pull out the title and article text. Free: no AI is used."><button type="button" onClick={readUrl} disabled={!url.trim() || !!busy} className={primaryBtn} style={{ background: 'var(--color-primary)' }}>Read</button></Tooltip>
              </div>
            ) : (
              <>
                <div>
                  <label className={label} style={{ color: 'var(--color-muted)' }}>Title</label>
                  <VoiceInput value={title} onChange={setTitle} label="Article title" placeholder="The post title (used for the questions, and on the image if you tick it)" />
                </div>
                <div>
                  <label className={label} style={{ color: 'var(--color-muted)' }}>Article text {text ? `· ${text.trim().split(/\s+/).length} words` : ''}</label>
                  <VoiceInput type="textarea" rows={10} append value={text} onChange={setText} label="Article text" placeholder="Paste the article here…" />
                </div>
              </>
            )}
            {notice && <p className="text-xs" style={{ color: '#f59e0b' }}>{notice}</p>}
          </div>

          {/* 2. What to make */}
          <div className="rounded-2xl border p-4 space-y-4" style={card}>
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--color-text)' }}>
                <Tooltip text="The WordPress featured image: the post thumbnail, blog lists and the preview card when the post is shared."><input type="checkbox" checked={featured} onChange={(e) => setFeatured(e.target.checked)} /></Tooltip>
                Featured image
                <Tooltip text="16:9 suits most themes. 1.91:1 matches Facebook and LinkedIn share cards exactly."><select value={featuredSize} onChange={(e) => setFeaturedSize(e.target.value)} disabled={!featured} className="ml-auto px-2 py-1 rounded-lg border text-xs disabled:opacity-50" style={field}>
                  {FEATURED_SIZES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select></Tooltip>
              </label>
              <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--color-text)' }}>
                <Tooltip text="A wide header across the top of the post. Themes differ: set your theme's size; it is remembered."><input type="checkbox" checked={banner} onChange={(e) => setBanner(e.target.checked)} /></Tooltip>
                Blog banner
                <span className="ml-auto flex items-center gap-1 text-xs">
                  <Tooltip text="Banner width in pixels."><input type="number" value={bannerSize.w} onChange={(e) => setBannerDim('w', e.target.value)} disabled={!banner} className="w-20 px-2 py-1 rounded-lg border disabled:opacity-50" style={field} /></Tooltip>
                  ×
                  <Tooltip text="Banner height in pixels."><input type="number" value={bannerSize.h} onChange={(e) => setBannerDim('h', e.target.value)} disabled={!banner} className="w-20 px-2 py-1 rounded-lg border disabled:opacity-50" style={field} /></Tooltip>
                </span>
              </label>
              {banner && (
                <label className="flex items-center gap-2 text-xs pl-6" style={{ color: 'var(--color-text)' }}>
                  <Tooltip text={canFill ? 'Keep the whole picture and have AI fill paint extra scene at the sides, instead of cutting a strip. Costs a second step and can go wrong.' : 'Needs the FAL image provider.'}><input type="checkbox" checked={widen && canFill} disabled={!canFill} onChange={(e) => setWiden(e.target.checked)} /></Tooltip>
                  Widen with AI fill instead of cropping
                </label>
              )}
              <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--color-text)' }}>
                In-article pictures
                <Tooltip text="Pictures to place inside the article, each illustrating a different section."><select value={inline} onChange={(e) => setInline(Number(e.target.value))} className="ml-auto px-2 py-1 rounded-lg border text-xs" style={field}>
                  {[0, 1, 2, 3, 4].map((n) => <option key={n} value={n}>{n === 0 ? 'None' : n}</option>)}
                </select></Tooltip>
              </label>
            </div>
            <div>
              <label className={label} style={{ color: 'var(--color-muted)' }}>Look</label>
              <Tooltip text="The kind of picture. The house style's palette, lighting and banned clichés apply on top of it."><select value={style} onChange={(e) => setStyle(e.target.value)} className="w-full px-3 py-2 rounded-xl border text-sm" style={field}>
                <option value="auto">Let the AI choose for each picture</option>
                {STYLES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select></Tooltip>
            </div>
            <label className="flex items-start gap-2 text-sm" style={{ color: 'var(--color-text)' }}>
              <Tooltip text="Write the post title on the finished featured image and banner, in your Brand Kit heading font and first brand colour if saved."><input type="checkbox" checked={titleOn} onChange={(e) => setTitleOn(e.target.checked)} className="mt-1" /></Tooltip>
              <span>Put the title on the featured image and banner<span className="block text-[11px]" style={{ color: 'var(--color-muted)' }}>Added at the very end, as real text. The pictures themselves never contain text.</span></span>
            </label>
            <div className="flex flex-wrap gap-2">
              <Tooltip text="The AI reads the article and asks the skill's questions, each with a suggested answer you confirm or change. Nothing is drawn yet.">
                <button type="button" onClick={startInterview} disabled={!!busy || !wantsAny || text.trim().length < 80} className={primaryBtn} style={{ background: 'var(--color-primary)' }}>{getIcon('sparkles', { size: 15 })}{images.length || interview ? 'Start again' : 'Start: questions first'}</button>
              </Tooltip>
              <Tooltip text="Use the suggested answers without asking (the skill's non-interactive mode). They are listed as assumptions in each delivery record.">
                <button type="button" onClick={skipQuestions} disabled={!!busy || !wantsAny || text.trim().length < 80} className="px-4 py-2 rounded-xl text-sm border hover:opacity-70 transition-opacity duration-200 disabled:opacity-50" style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}>Skip the questions</button>
              </Tooltip>
            </div>
          </div>
        </div>

        {error && <div role="alert" className="text-sm px-3 py-2 rounded-xl" style={{ color: '#991b1b', background: '#fee2e2' }}>{error}</div>}

        {/* 3. The interview: all questions in one round, suggested answers filled in */}
        {interview && (
          <div className="rounded-2xl border p-4 space-y-4" style={card}>
            <div>
              <h3 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>A few questions first</h3>
              <p className="text-xs" style={{ color: 'var(--color-muted)' }}>Each answer is filled in from the article. Change any that are wrong, then write the briefs.</p>
            </div>
            {interview.groups.map((g) => (
              <div key={g.intake} className="space-y-3">
                <div className="text-xs uppercase tracking-wide" style={{ color: 'var(--color-muted)' }}>{g.title}</div>
                {g.questions.map((q) => {
                  const key = pickKey(g, q);
                  const p = picks[key] || { choices: [], other: '' };
                  return (
                    <div key={key} className="space-y-1">
                      <div className="text-sm" style={{ color: 'var(--color-text)' }}>{q.question}</div>
                      {q.options.length > 0 && (
                        <div className="flex flex-wrap gap-1.5" role="group" aria-label={q.question}>
                          {q.options.map((o) => {
                            const on = p.choices.includes(o);
                            return (
                              <button key={o} type="button" aria-pressed={on}
                                onClick={() => setPick(key, { choices: q.multi ? (on ? p.choices.filter((x) => x !== o) : [...p.choices, o]) : (on ? [] : [o]), other: q.multi ? p.other : '' })}
                                className="text-xs px-2.5 py-1 rounded-full border hover:opacity-70 transition-opacity duration-200"
                                style={{ borderColor: on ? 'var(--color-primary)' : 'var(--color-border)', background: on ? 'var(--color-primary)' : 'transparent', color: on ? 'var(--color-on-primary, #fff)' : 'var(--color-text)' }}>
                                {o}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      <VoiceInput value={p.other} onChange={(v) => setPick(key, { other: v, choices: q.options.length && !q.multi && v ? [] : p.choices })} label={q.question}
                        placeholder={q.options.length ? 'Or your own answer' : 'Your answer'} />
                      {q.note && <p className="text-[11px]" style={{ color: 'var(--color-muted)' }}>Suggested because: {q.note}</p>}
                    </div>
                  );
                })}
              </div>
            ))}
            <PromptPanel title="Prompt sent to the AI for these questions" {...(prompts.interview || {})} disabled={!!busy}
              sendLabel="Send this prompt" sendTip="Ask for the questions again with your version of the prompt. Your answers above are replaced. One AI call."
              note="Keep the reply-format part (the JSON example) so the page can read the answer." onSend={resendInterview} />
            <Tooltip text="Turn the answers and your style into a plain-English brief for each picture. You approve each brief before anything is drawn.">
              <button type="button" onClick={() => writeBriefs()} disabled={!!busy} className={primaryBtn} style={{ background: 'var(--color-primary)' }}>Write the briefs</button>
            </Tooltip>
          </div>
        )}

        {/* 4. Briefs -> variations -> locked base -> one change at a time */}
        {images.length > 0 && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              {images.some((im) => !im.approved) && (
                <Tooltip text={`Approve every brief below and draw ${VARIATIONS} variations of each to choose from.`}>
                  <button type="button" onClick={approveAll} disabled={!!busy || status?.ok === false} className={primaryBtn} style={{ background: 'var(--color-primary)' }}>
                    {getIcon('image', { size: 15 })}Approve all and draw {VARIATIONS} of each
                  </button>
                </Tooltip>
              )}
              <CostNote tool="generate" runs={images.filter((im) => !im.approved).length * VARIATIONS} refreshKey={images.length} />
              {rewriteNote === null ? (
                <Tooltip text="The concept is wrong: write completely new briefs (the skill never patches a rejected brief).">
                  <button type="button" onClick={() => setRewriteNote('')} disabled={!!busy} className={smallBtn} style={{ color: 'var(--color-text)', borderColor: 'var(--color-border)' }}>Rewrite the briefs</button>
                </Tooltip>
              ) : (
                <span className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="w-72"><VoiceInput value={rewriteNote} onChange={setRewriteNote} label="What is wrong with the concept" placeholder="What is wrong with the concept?" /></span>
                  <button type="button" onClick={rewriteBriefs} disabled={!!busy || !rewriteNote.trim()} className={smallBtn} style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Write new briefs</button>
                  <button type="button" onClick={() => setRewriteNote(null)} className={smallBtn} style={{ color: 'var(--color-text)', borderColor: 'var(--color-border)' }}>Cancel</button>
                </span>
              )}
            </div>
            {prompts.interview && !interview && answers.some((a) => a.assumed) && (
              <PromptPanel title="Prompt sent to the AI for the questions (answered automatically)" {...prompts.interview} disabled={!!busy}
                sendLabel="Ask these questions instead" sendTip="Open the questions with your version of this prompt, to answer them yourself. One AI call." onSend={resendInterview} />
            )}
            <PromptPanel title="Prompt sent to the AI for the briefs" {...(prompts.briefs || {})} disabled={!!busy}
              sendLabel="Send this prompt" sendTip="Write the briefs again from your version of the prompt. Every brief below is replaced (pictures already drawn too). One AI call."
              note="Keep the reply-format part (the JSON example) so the page can read the answer." onSend={resendBriefs} />
            {answers.some((a) => a.assumed) && (
              <p className="text-xs" style={{ color: '#f59e0b' }}>The questions were skipped: the suggested answers were used and are listed as assumptions in each delivery record.</p>
            )}
            <div className="grid xl:grid-cols-2 gap-4">
              {images.map((img, i) => {
                const [W, H] = sizeFor(img.kind);
                return (
                  <div key={i} className="rounded-2xl border p-4 space-y-3" style={card}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>{KIND_LABEL[img.kind]} <span className="font-normal text-xs" style={{ color: 'var(--color-muted)' }}>{W} × {H}</span></span>
                      <Tooltip text={STYLES.find((s) => s.id === img.style)?.tip || 'The look of this picture.'}><select value={img.style} onChange={(e) => patch(i, { style: e.target.value })} disabled={img.approved} className="px-2 py-1 rounded-lg border text-xs disabled:opacity-50" style={field}>
                        {STYLES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                      </select></Tooltip>
                    </div>
                    {img.placement && <p className="text-[11px]" style={{ color: 'var(--color-muted)' }}>Place after: “{img.placement}…”</p>}

                    {/* the brief */}
                    <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-0.5 text-xs">
                      {Object.entries(BRIEF_LABEL).filter(([k]) => img.brief?.[k]).map(([k, lab]) => (
                        <React.Fragment key={k}><dt style={{ color: 'var(--color-muted)' }}>{lab}</dt><dd style={{ color: 'var(--color-text)' }}>{img.brief[k]}</dd></React.Fragment>
                      ))}
                    </dl>
                    {!img.approved && (
                      <>
                        <div>
                          <label className={label} style={{ color: 'var(--color-muted)' }}>What the image AI is asked</label>
                          <VoiceInput type="textarea" rows={3} append value={img.description} onChange={(v) => patch(i, { description: v })} label="What the image AI is asked" />
                        </div>
                        <Tooltip text={`Approve this brief and draw ${VARIATIONS} variations to choose from.`}>
                          <button type="button" onClick={() => approveAndDraw(i)} disabled={!!busy || !img.description.trim() || status?.ok === false} className={primaryBtn} style={{ background: 'var(--color-primary)' }}>Approve and draw {VARIATIONS}</button>
                        </Tooltip>
                      </>
                    )}
                    <div className="grid sm:grid-cols-2 gap-2">
                      <div><label className={label} style={{ color: 'var(--color-muted)' }}>Alt text ({img.alt.length}/125)</label><VoiceInput value={img.alt} onChange={(v) => patch(i, { alt: v })} label="Alt text" /></div>
                      <div><label className={label} style={{ color: 'var(--color-muted)' }}>File name</label><VoiceInput value={img.filename} onChange={(v) => patch(i, { filename: v.toLowerCase().replace(/[^a-z0-9-]+/g, '-') })} label="File name" /></div>
                    </div>
                    {img.error && <div role="alert" className="text-sm px-3 py-2 rounded-xl" style={{ color: '#991b1b', background: '#fee2e2' }}>{img.error}</div>}

                    {img.approved && img.imagePrompt && (
                      <PromptPanel title="Prompt sent to the image model" prompt={img.imagePrompt} edited={img.imagePromptEdited} disabled={!!busy}
                        sendLabel={`Draw ${VARIATIONS} from this prompt`} sendTip={`Draw ${VARIATIONS} new variations from your version of the prompt. The current pictures for this image are replaced.`}
                        note="This goes to the image model as it is (the brief's prompt plus the look and banner words)." onSend={(t) => redrawWithPrompt(i, t)} />
                    )}
                    {/* step 6-7: pick the closest variation */}
                    {img.approved && !img.locked && img.variations?.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-xs" style={{ color: 'var(--color-text)' }}>Is the idea right? Pick the closest one; it becomes the base everything else is changed from.</p>
                        <div className="grid grid-cols-3 gap-2">
                          {img.variations.map((v, n) => (
                            <div key={n} className="space-y-1">
                              <button type="button" onClick={() => setPreviewImage(v)} className="block w-full rounded-lg border overflow-hidden" style={{ borderColor: 'var(--color-border)' }} aria-label={`Variation ${n + 1}, larger`}><img src={v.imageDataUrl} alt={`Variation ${n + 1}`} className="w-full" /></button>
                              <Tooltip text="Lock this one as the base (v0). Its prompt, seed and model are recorded."><button type="button" onClick={() => lock(i, v)} disabled={!!busy} className={smallBtn} style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Use this one</button></Tooltip>
                            </div>
                          ))}
                        </div>
                        <Tooltip text="None of them shows the right idea: no edit fixes a wrong concept. Write new briefs instead.">
                          <button type="button" onClick={() => setRewriteNote('')} className={smallBtn} style={{ color: 'var(--color-text)', borderColor: 'var(--color-border)' }}>None of these: rewrite the briefs</button>
                        </Tooltip>
                      </div>
                    )}

                    {/* the current version */}
                    {img.result && (
                      <div className="space-y-2">
                        <div className={img.candidate ? 'grid grid-cols-2 gap-2' : ''}>
                          <div>
                            {img.candidate && <div className="text-[11px] mb-0.5" style={{ color: 'var(--color-muted)' }}>Now (v{img.current})</div>}
                            <button type="button" onClick={() => setPreviewImage(img.result)} className="block w-full rounded-xl border overflow-hidden" style={{ borderColor: 'var(--color-border)' }}>
                              <img src={img.result.imageDataUrl} alt={img.alt} className="w-full" />
                            </button>
                          </div>
                          {img.candidate && (
                            <div>
                              <div className="text-[11px] mb-0.5" style={{ color: 'var(--color-muted)' }}>After the change</div>
                              <button type="button" onClick={() => setPreviewImage(img.candidate.result)} className="block w-full rounded-xl border overflow-hidden" style={{ borderColor: 'var(--color-primary)' }}>
                                <img src={img.candidate.result.imageDataUrl} alt={`${img.alt} (changed)`} className="w-full" />
                              </button>
                            </div>
                          )}
                        </div>
                        {img.candidate ? (
                          <div className="space-y-1.5">
                            <p className="text-[11px]" style={{ color: 'var(--color-muted)' }}>Asked: {img.candidate.instruction}</p>
                            {img.candidate.wordingPrompt && (
                              <PromptPanel title="Prompt sent to the AI to word this change" {...img.candidate.wordingPrompt} disabled={!!busy}
                                sendLabel="Word it again and redo" sendTip="Send your version of this prompt, then make the change again from the same version. One AI call and one edit." onSend={(t) => makeChange(i, { prompt: t })} />
                            )}
                            <PromptPanel title="Instruction sent to the image model" prompt={img.candidate.instruction} edited={img.candidate.instructionEdited} disabled={!!busy}
                              sendLabel="Redo with this instruction" sendTip="Make the change again from the same version with exactly this instruction (no AI wording step). One edit."
                              note="End it with the keep-everything-else sentence so nothing else changes." onSend={(t) => makeChange(i, { instruction: t })} />
                            <p className="text-xs" style={{ color: 'var(--color-text)' }}>Did anything change that should not have (faces, colours, sharpness, small details)?</p>
                            <div className="flex gap-2">
                              <Tooltip text="Keep the change: it becomes the version the next change starts from."><button type="button" onClick={() => decide(i, true)} className={smallBtn} style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Keep</button></Tooltip>
                              <Tooltip text="Throw the change away and go back to the version before it. Then try again with more specific words."><button type="button" onClick={() => decide(i, false)} className={smallBtn} style={{ color: 'var(--color-text)', borderColor: 'var(--color-border)' }}>Revert</button></Tooltip>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center gap-2">
                              <Tooltip text="Save the picture with its file name."><button type="button" onClick={() => downloadDataUrl(img.result.imageDataUrl, fileName(img))} className={smallBtn} style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Download</button></Tooltip>
                              {img.result.svgDataUrl && <Tooltip text="Save the traced SVG version. WordPress needs a plugin for SVG, and featured images must be PNG or JPG."><button type="button" onClick={() => downloadDataUrl(img.result.svgDataUrl, `${img.filename}.svg`)} className={smallBtn} style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Download SVG</button></Tooltip>}
                              <Tooltip text="Copy the alt text, ready to paste into WordPress's Alt Text box."><button type="button" onClick={() => navigator.clipboard?.writeText(img.alt)} className={smallBtn} style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Copy alt</button></Tooltip>
                              <Tooltip text="The brief, the answers, the base prompt, model and seed, and every change: enough to make it again."><button type="button" onClick={() => downloadRecord(img)} className={smallBtn} style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Delivery record</button></Tooltip>
                              {renderSendTo(img.result.imageDataUrl, fileName(img), 'articleimages')}
                              <span className="text-[11px]" style={{ color: 'var(--color-muted)' }}>v{img.current} · {img.result.width}×{img.result.height}{img.result.widened ? ' · widened with AI fill' : ''}</span>
                            </div>

                            {/* step 8-9: one change at a time, 3 rounds */}
                            <div className="rounded-xl border p-3 space-y-2" style={{ borderColor: 'var(--color-border)' }}>
                              <div className="flex items-center justify-between text-xs">
                                <span style={{ color: 'var(--color-text)' }}>What needs fixing? One change at a time.</span>
                                <span style={{ color: img.rounds >= MAX_ROUNDS ? '#f59e0b' : 'var(--color-muted)' }}>Round {Math.min(img.rounds + 1, MAX_ROUNDS)} of {MAX_ROUNDS}</span>
                              </div>
                              {img.rounds >= MAX_ROUNDS && (
                                <p className="text-xs" style={{ color: '#f59e0b' }}>Three rounds and still not right: the concept is probably the problem. Rewrite the briefs rather than keep editing.</p>
                              )}
                              <div className="flex flex-wrap gap-1.5" role="group" aria-label="What needs fixing">
                                {checklist.map((c) => {
                                  const on = (img.edit?.item || '') === c.item;
                                  return (
                                    <Tooltip key={c.item} text={c.hint || c.item}>
                                      <button type="button" aria-pressed={on} onClick={() => patch(i, { edit: { ...(img.edit || {}), item: c.item } })}
                                        className="text-xs px-2.5 py-1 rounded-full border hover:opacity-70 transition-opacity duration-200"
                                        style={{ borderColor: on ? 'var(--color-primary)' : 'var(--color-border)', background: on ? 'var(--color-primary)' : 'transparent', color: on ? 'var(--color-on-primary, #fff)' : 'var(--color-text)' }}>{c.item}</button>
                                    </Tooltip>
                                  );
                                })}
                              </div>
                              <VoiceInput value={img.edit?.detail || ''} onChange={(v) => patch(i, { edit: { ...(img.edit || {}), detail: v } })} label="The change in your words"
                                placeholder={img.edit?.item && img.edit.item !== 'Something else' ? 'Details (e.g. "a plain pale sky")' : 'Say what should change'} />
                              <Tooltip text="Worded with the skill's edit template for that problem, ending with 'keep everything else the same'. Applied to the current version.">
                                <button type="button" onClick={() => makeChange(i)} disabled={!!busy || !img.edit?.item || (img.edit.item === 'Something else' && !img.edit.detail?.trim())} className={smallBtn} style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Make this change</button>
                              </Tooltip>
                              {img.history?.length > 1 && (
                                <div className="flex flex-wrap items-center gap-1.5 text-[11px]" style={{ color: 'var(--color-muted)' }}>
                                  Versions:
                                  {img.history.map((h) => (
                                    <Tooltip key={h.v} text={h.v === 0 ? 'The locked base.' : img.versions.find((x) => x.v === h.v)?.instruction || ''}>
                                      <button type="button" onClick={() => goBack(i, h.v)} disabled={h.v === img.current} className="underline hover:opacity-70 transition-opacity duration-200 disabled:no-underline" style={{ color: h.v === img.current ? 'var(--color-text)' : 'var(--color-primary)' }}>v{h.v}</button>
                                    </Tooltip>
                                  ))}
                                </div>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    )}
                    {img.approved && (
                      <Tooltip text={`Draw ${VARIATIONS} new variations from the same brief (a new start, not a change).`}>
                        <button type="button" onClick={() => approveAndDraw(i)} disabled={!!busy} className={smallBtn} style={{ color: 'var(--color-text)', borderColor: 'var(--color-border)' }}>Draw {VARIATIONS} new variations</button>
                      </Tooltip>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </VoiceInputProvider>
  );
}
