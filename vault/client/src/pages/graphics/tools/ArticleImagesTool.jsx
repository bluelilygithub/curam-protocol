import { useIcon } from '../../../providers/IconProvider';
import React, { useState } from 'react';
import api from '../../../utils/apiClient';
import Tooltip from '../../../components/Tooltip';
import { VoiceInput, VoiceInputProvider } from '../../../components/voiceInput/VoiceInput';
import { useGraphics } from '../GraphicsContext';
import { STYLE_PRESETS, useProcessingWhile, downloadDataUrl, CostNote } from '../shared';
import { effectiveFontSource } from '../brandSiteLogic.mjs';
import ChangePicture, { pushEarlier, putBack } from '../ChangePicture';

// Article images: paste an article (or give its URL), the AI suggests a featured image, a blog banner and in-article pictures, and each
// is drawn through the existing Graphics routes: generate -> (banner: AI fill to widen) -> smart-crop to the exact size -> (SVG style:
// vectorize) -> (optional: the post title as text). Server: routes/graphics/article.js, services/graphicsArticle.js.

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
const BANNER_KEY = 'vault_graphics_article_banner';
const GEN_W = 1024;
const GEN_H = 576;

const readBanner = () => {
  try { const [w, h] = (localStorage.getItem(BANNER_KEY) || '').split('x').map(Number); if (w >= 600 && h >= 150) return { w, h }; } catch { /* private window */ }
  return { w: 1920, h: 600 };
};
const extOf = (dataUrl) => { const m = /^data:image\/([a-z0-9+]+)/i.exec(dataUrl || ''); const e = (m?.[1] || 'png').toLowerCase(); return e === 'jpeg' ? 'jpg' : e; };
const field = { background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text)' };
const label = 'block text-xs font-medium mb-1';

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
  const [images, setImages] = useState([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const patch = (i, p) => setImages((list) => list.map((img, j) => (j === i ? { ...img, ...p } : img)));
  const sizeFor = (kind) => (kind === 'banner' ? [bannerSize.w, bannerSize.h] : kind === 'inline' ? [1200, 675] : featuredSize.split('x').map(Number));
  const setBannerDim = (k, v) => {
    const next = { ...bannerSize, [k]: Math.max(1, Math.min(4000, Number(v) || 0)) };
    setBannerSize(next);
    try { localStorage.setItem(BANNER_KEY, `${next.w}x${next.h}`); } catch { /* not remembered */ }
  };

  const readUrl = async () => {
    setBusy('Reading the article…'); setError(''); setNotice('');
    try {
      const d = await post('/api/graphics/article/read', { url: url.trim() });
      setTitle(d.title || ''); setText(d.text || ''); setNotice(d.notice || '');
      setSource('paste'); // show the text that was read, so it can be checked and edited
    } catch (err) { setError(err.message); } finally { setBusy(''); }
  };

  const plan = async () => {
    setBusy('Planning the pictures…'); setError('');
    try {
      const d = await post('/api/graphics/article/plan', { title, text, wants: { featured, banner, inline }, style });
      setImages(d.images);
      if (d.truncated) setNotice('The article is long, so only the first part was read for the suggestions.');
    } catch (err) { setError(err.message); } finally { setBusy(''); }
  };

  // One picture through the existing routes. Returns nothing; the result or the error is written onto the picture.
  const drawOne = async (i, img) => {
    const st = STYLES.find((s) => s.id === img.style) || STYLES[1];
    const preset = STYLE_PRESETS.find((p) => p.id === st.preset);
    patch(i, { error: '' });
    try {
      // The plan's descriptions are already written for the image model, so the extra refine call is skipped.
      // A banner is cut from the middle of the picture, so ask for the subject in the middle with room around it.
      const bannerWords = img.kind === 'banner' ? 'wide panoramic composition, main subject in the middle of the frame and fully visible' : '';
      const out = await post('/api/graphics/generate', { prompt: [img.description, bannerWords, preset?.suffix, 'no text, no lettering'].filter(Boolean).join(', '), width: GEN_W, height: GEN_H, skipRefine: true });
      const shaped = await toShape(img, out);
      const finished = await finish(img, shaped.imageDataUrl);
      // Drawing again keeps the old picture as an earlier version, like a change does.
      patch(i, { result: { ...finished, source: out.imageDataUrl, costUsd: (Number(out.cost?.usd) || 0) + shaped.costUsd, widened: shaped.widened }, earlier: img.result ? pushEarlier(img.earlier, { ...img.result, instruction: '(drawn again)' }) : img.earlier });
    } catch (err) {
      patch(i, { error: err.message });
    }
  };

  // Banner with "Widen with AI fill" only: trim the top and bottom first so the fill adds at most half the width again (asked to
  // invent more, it paints unrelated scenery), then widen, telling the fill what the picture shows. `pic` is { imageDataUrl, width, height }
  // as measured by the server. Otherwise the picture is returned as it is and finish() crops it.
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

  // The steps after the picture has its shape: cut to the exact size -> SVG (flat style) -> title.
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

  const changed = async (i, img, data, instruction) => {
    setBusy('Finishing the changed picture…');
    try {
      // The change edited the whole picture (result.source, the normal-shaped one), so shape and cut it again like a new drawing.
      const shaped = await toShape(img, data);
      const finished = await finish(img, shaped.imageDataUrl);
      patch(i, { error: '', result: { ...finished, source: data.imageDataUrl, costUsd: (Number(data.cost?.usd) || 0) + shaped.costUsd, widened: shaped.widened }, earlier: pushEarlier(img.earlier, { ...img.result, instruction }) });
    } finally { setBusy(''); }
  };
  const putBackVersion = (i, img, j) => { const r = putBack(img.earlier, j, img.result); patch(i, { result: r.back, earlier: r.earlier }); };

  const drawAll = async () => {
    setError('');
    for (let i = 0; i < images.length; i += 1) {
      setBusy(`Drawing picture ${i + 1} of ${images.length}…`);
      await drawOne(i, images[i]); // one at a time: the paid-tool guard allows two jobs and the banner may use both steps
    }
    setBusy('');
  };
  const redrawOne = async (i) => { setBusy('Drawing the picture again…'); await drawOne(i, images[i]); setBusy(''); };

  useProcessingWhile(busy || null);

  const runs = images.length + (images.some((im) => im.kind === 'banner') && widen && canFill ? 1 : 0);
  const wantsAny = featured || banner || inline > 0;
  const fileName = (img) => `${img.filename}-${img.result.width}x${img.result.height}.${extOf(img.result.imageDataUrl)}`;

  return (
    <VoiceInputProvider lang="en-AU">
      <section className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <h2 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Article images</h2>
            <button type="button" onClick={() => setHelpTool('articleimages')} className="hover:opacity-60 flex-shrink-0" style={{ color: 'var(--color-muted)' }}>{getIcon('help-circle', { size: 13 })}</button>
          </div>
          <span className="text-xs" style={{ color: 'var(--color-muted)' }}>AI plan + image model · paid</span>
        </div>

        <div className="grid xl:grid-cols-2 gap-6">
          {/* 1. The article */}
          <div className="rounded-2xl border p-4 space-y-3" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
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
                <Tooltip text="Fetch the page and pull out the title and article text. Free: no AI is used."><button type="button" onClick={readUrl} disabled={!url.trim() || !!busy} className="px-3 py-2 rounded-xl text-sm font-semibold text-white disabled:opacity-50 hover:opacity-90" style={{ background: 'var(--color-primary)' }}>Read</button></Tooltip>
              </div>
            ) : (
              <>
                <div>
                  <label className={label} style={{ color: 'var(--color-muted)' }}>Title</label>
                  <VoiceInput value={title} onChange={setTitle} label="Article title" placeholder="The post title (used for the suggestions, and on the image if you tick it)" />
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
          <div className="rounded-2xl border p-4 space-y-4" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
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
                <div className="pl-6 space-y-1">
                  <p className="text-[11px]" style={{ color: 'var(--color-muted)' }}>{widen && canFill ? 'The picture is drawn, its top and bottom trimmed, then AI fill paints more scene on the left and right (a second paid step). It can invent scenery that does not fit; if so, untick this and draw again.' : 'The picture is drawn with the subject in the middle, then a banner-shaped strip is cut from it. Nothing is invented; it is scaled up from 1024px, so it is slightly soft.'}</p>
                  <label className="flex items-center gap-2 text-xs" style={{ color: 'var(--color-text)' }}>
                    <Tooltip text={canFill ? 'Keep the whole picture and have AI fill paint extra scene at the sides, instead of cutting a strip. Costs a second step and can go wrong.' : 'Needs the FAL image provider.'}><input type="checkbox" checked={widen && canFill} disabled={!canFill} onChange={(e) => setWiden(e.target.checked)} /></Tooltip>
                    Widen with AI fill instead of cropping
                  </label>
                </div>
              )}
              <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--color-text)' }}>
                In-article pictures
                <Tooltip text="Pictures to place inside the article, each illustrating a different section."><select value={inline} onChange={(e) => setInline(Number(e.target.value))} className="ml-auto px-2 py-1 rounded-lg border text-xs" style={field}>
                  {[0, 1, 2, 3, 4].map((n) => <option key={n} value={n}>{n === 0 ? 'None' : n}</option>)}
                </select></Tooltip>
              </label>
            </div>
            <div>
              <label className={label} style={{ color: 'var(--color-muted)' }}>Style</label>
              <Tooltip text="One look for every picture, or let the AI pick per picture. Each picture's style can be changed after the suggestions."><select value={style} onChange={(e) => setStyle(e.target.value)} className="w-full px-3 py-2 rounded-xl border text-sm" style={field}>
                <option value="auto">Let the AI choose for each picture</option>
                {STYLES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select></Tooltip>
            </div>
            <label className="flex items-start gap-2 text-sm" style={{ color: 'var(--color-text)' }}>
              <Tooltip text="Write the post title on the featured image and banner, in your Brand Kit heading font and first brand colour if saved."><input type="checkbox" checked={titleOn} onChange={(e) => setTitleOn(e.target.checked)} className="mt-1" /></Tooltip>
              <span>Put the title on the featured image and banner<span className="block text-[11px]" style={{ color: 'var(--color-muted)' }}>Reads well when shared, but most themes also show the title above the post.</span></span>
            </label>
            <Tooltip text="The AI reads the article and suggests each picture: what it shows, alt text, a file name and a style. Nothing is drawn yet."><button type="button" onClick={plan} disabled={!!busy || !wantsAny || text.trim().length < 80} className="px-4 py-2 rounded-xl text-sm font-semibold text-white disabled:opacity-50 hover:opacity-90 inline-flex items-center gap-2" style={{ background: 'var(--color-primary)' }}>
              {getIcon('sparkles', { size: 15 })}{images.length ? 'Suggest again' : 'Suggest pictures'}
            </button></Tooltip>
          </div>
        </div>

        {error && <div className="text-sm px-3 py-2 rounded-xl" style={{ color: '#991b1b', background: '#fee2e2' }}>{error}</div>}

        {/* 3. The suggestions and results */}
        {images.length > 0 && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <Tooltip text="Draw every picture below, one after another."><button type="button" onClick={drawAll} disabled={!!busy || status?.ok === false} className="px-4 py-2 rounded-xl text-sm font-semibold text-white disabled:opacity-50 hover:opacity-90 inline-flex items-center gap-2" style={{ background: 'var(--color-primary)' }}>
                {getIcon('image', { size: 15 })}Draw {images.length === 1 ? 'the picture' : `all ${images.length} pictures`}
              </button></Tooltip>
              <CostNote tool="generate" runs={runs} refreshKey={images} />
            </div>
            <div className="grid xl:grid-cols-2 gap-4">
              {images.map((img, i) => {
                const [W, H] = sizeFor(img.kind);
                return (
                  <div key={i} className="rounded-2xl border p-4 space-y-3" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>{KIND_LABEL[img.kind]} <span className="font-normal text-xs" style={{ color: 'var(--color-muted)' }}>{W} × {H}</span></span>
                      <Tooltip text={STYLES.find((s) => s.id === img.style)?.tip || 'The look of this picture.'}><select value={img.style} onChange={(e) => patch(i, { style: e.target.value })} className="px-2 py-1 rounded-lg border text-xs" style={field}>
                        {STYLES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                      </select></Tooltip>
                    </div>
                    {img.placement && <p className="text-[11px]" style={{ color: 'var(--color-muted)' }}>Place after: “{img.placement}…”</p>}
                    <div>
                      <label className={label} style={{ color: 'var(--color-muted)' }}>What it shows</label>
                      <VoiceInput type="textarea" rows={3} append value={img.description} onChange={(v) => patch(i, { description: v })} label="What the picture shows" />
                    </div>
                    <div className="grid sm:grid-cols-2 gap-2">
                      <div><label className={label} style={{ color: 'var(--color-muted)' }}>Alt text ({img.alt.length}/125)</label><VoiceInput value={img.alt} onChange={(v) => patch(i, { alt: v })} label="Alt text" /></div>
                      <div><label className={label} style={{ color: 'var(--color-muted)' }}>File name</label><VoiceInput value={img.filename} onChange={(v) => patch(i, { filename: v.toLowerCase().replace(/[^a-z0-9-]+/g, '-') })} label="File name" /></div>
                    </div>
                    {img.error && <div className="text-sm px-3 py-2 rounded-xl" style={{ color: '#991b1b', background: '#fee2e2' }}>{img.error}</div>}
                    {img.result && (
                      <div className="space-y-2">
                        <button type="button" onClick={() => setPreviewImage(img.result)} className="block w-full rounded-xl border overflow-hidden" style={{ borderColor: 'var(--color-border)' }}>
                          <img src={img.result.imageDataUrl} alt={img.alt} className="w-full" />
                        </button>
                        <div className="flex flex-wrap items-center gap-2">
                          <Tooltip text="Save the picture with its file name."><button type="button" onClick={() => downloadDataUrl(img.result.imageDataUrl, fileName(img))} className="text-xs px-2 py-1 rounded-lg border hover:opacity-70" style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Download</button></Tooltip>
                          {img.result.svgDataUrl && <Tooltip text="Save the traced SVG version. WordPress does not accept SVG uploads without a plugin, and featured images must be PNG or JPG, so use the PNG there."><button type="button" onClick={() => downloadDataUrl(img.result.svgDataUrl, `${img.filename}.svg`)} className="text-xs px-2 py-1 rounded-lg border hover:opacity-70" style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Download SVG</button></Tooltip>}
                          <Tooltip text="Copy the alt text, ready to paste into WordPress's Alt Text box."><button type="button" onClick={() => navigator.clipboard?.writeText(img.alt)} className="text-xs px-2 py-1 rounded-lg border hover:opacity-70" style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}>Copy alt</button></Tooltip>
                          {renderSendTo(img.result.imageDataUrl, fileName(img), 'articleimages')}
                          <span className="text-[11px]" style={{ color: 'var(--color-muted)' }}>{img.result.width}×{img.result.height}{img.result.costUsd ? ` · ~$${img.result.costUsd.toFixed(3)}` : ''}{img.result.widened ? ' · widened with AI fill' : ''}</span>
                        </div>
                      </div>
                    )}
                    {img.result && <ChangePicture imageDataUrl={img.result.source} earlier={img.earlier || []} onChanged={(data, words) => changed(i, img, data, words)} onPutBack={(j) => putBackVersion(i, img, j)} disabled={!!busy} />}
                    <Tooltip text="Start this picture again from the words and style above (a new picture, not a change). The current one is kept as an earlier version."><button type="button" onClick={() => redrawOne(i)} disabled={!!busy || !img.description.trim()} className="text-xs px-3 py-1.5 rounded-lg border hover:opacity-70 disabled:opacity-50" style={{ color: 'var(--color-text)', borderColor: 'var(--color-border)' }}>{img.result ? 'Draw again' : 'Draw this one'}</button></Tooltip>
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
