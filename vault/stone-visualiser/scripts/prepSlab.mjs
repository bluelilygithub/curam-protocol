// Crops each slab photo to its cropPx and writes the textures into public/slabs/.
// Usage: npm run prep            (every slab whose source photo exists)
//        npm run prep -- <id>    (one slab)
// Uses Vault's root copy of sharp, so this app adds no image dependency. Never upscales.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sharp = createRequire(path.join(app, '..', 'package.json'))('sharp');
const slabs = JSON.parse(fs.readFileSync(path.join(app, 'src/slabs/slabs.json'), 'utf8'));
const only = process.argv[2];

for (const s of slabs.filter((x) => !only || x.id === only)) {
  const src = path.join(app, s.source);
  if (!fs.existsSync(src)) { console.warn(`[prep] ${s.id}: missing ${s.source}, skipped`); continue; }
  const out = path.join(app, 'public', s.texture);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const { x, y, w, h } = s.cropPx;
  const crop = () => sharp(src).extract({ left: x, top: y, width: w, height: h });
  const fit = (n) => ({ width: n, height: n, fit: 'inside', withoutEnlargement: true });
  await crop().resize(fit(4096)).jpeg({ quality: 92, mozjpeg: true }).toFile(out);
  await crop().resize(fit(2048)).jpeg({ quality: 88, mozjpeg: true }).toFile(out.replace(/\.jpg$/, '-2048.jpg'));
  const ratioPhoto = w / h, ratioSlab = s.widthMm / s.heightMm;
  console.log(`[prep] ${s.id}: ${w}x${h}px -> ${path.relative(app, out)} (${(s.widthMm / w).toFixed(2)} mm/px; photo ratio ${ratioPhoto.toFixed(3)} vs slab ${ratioSlab.toFixed(3)})`);
}
