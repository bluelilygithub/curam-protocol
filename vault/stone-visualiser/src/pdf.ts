// Build the design PDF in the browser from the scene snapshot and the design facts (pdf-lib, Helvetica so nothing is left off). The email
// envelope posts the same bytes to the Vault page that frames this, which sends them to the person's own address.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { PROFILES } from './geometry';
import type { Design } from './designCode';
import type { Slab as SlabSize } from './mapping';

type Slab = SlabSize & { name: string; bundle: string; thicknessMm: number };

const LIGHT: Record<string, string> = { daylight: 'Soft daylight', evening: 'Warm evening', raking: 'Raking spotlight', low: 'Lights low' };
const VIEW: Record<string, string> = { front: 'Front', corner: 'Corner', edge: 'Edge close-up', top: 'Top' };
const FINISH: Record<string, string> = { honed: 'Honed', polished: 'Polished' };
const fmt = (n: number) => n.toLocaleString('en-AU');

async function pngBytes(dataUrl: string): Promise<Uint8Array> {
  const res = await fetch(dataUrl);
  return new Uint8Array(await res.arrayBuffer());
}

export async function buildDesignPdf(d: Design, slab: Slab, snapshot: string, link: string) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([842, 595]); // A4 landscape
  const { height } = page.getSize();
  const ink = rgb(0.17, 0.15, 0.13), grey = rgb(0.42, 0.39, 0.35);

  const img = await doc.embedPng(await pngBytes(snapshot));
  const w = Math.min(500, img.width), h = (w / img.width) * img.height;
  page.drawImage(img, { x: 40, y: (height - h) / 2, width: w, height: h });

  let y = height - 60;
  page.drawText('Stone design', { x: 560, y, size: 22, font: bold, color: ink });
  page.drawText(slab.name, { x: 560, y: y - 22, size: 13, font: bold, color: ink });
  const rows: [string, string][] = [
    ['Slab', `${slab.bundle} · ${slab.thicknessMm} mm · ${fmt(slab.widthMm)} × ${fmt(slab.heightMm)} mm`],
    ['Template', d.kind === 'island' ? `Waterfall island · ${fmt(d.L)} mm` : 'Edge studio'],
    ['Edge', PROFILES[d.edge].label],
    ['Corner', d.radius ? `${d.radius} mm radius` : 'Square'],
    ['Finish', FINISH[d.finish]],
    ['Light', LIGHT[d.light]],
    ['View', VIEW[d.view]],
  ];
  if (d.kind === 'island' && d.bookmatch) rows.push(['Bookmatch', 'On']);
  y -= 60;
  for (const [k, v] of rows) {
    page.drawText(k, { x: 560, y, size: 10, font: bold, color: grey });
    page.drawText(v, { x: 660, y, size: 10, font, color: ink });
    y -= 20;
  }
  page.drawText('Colours are indicative. See the slab in person.', { x: 560, y: 40, size: 9, font, color: grey });
  page.drawText(link, { x: 560, y: 24, size: 8, font, color: grey });

  return doc.save();
}

export async function designPdfBytes(d: Design, slab: Slab, snapshot: string, link: string) {
  const bytes = await buildDesignPdf(d, slab, snapshot, link);
  return new Uint8Array(bytes);
}
