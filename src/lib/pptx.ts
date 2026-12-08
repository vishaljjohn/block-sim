/**
 * PowerPoint (.pptx) → PDF, so slide decks of questions go through the usual PDF import. Each slide becomes one page
 * of the slide's size with its pictures and text boxes where they were (pictures are read by OCR later, text is real
 * PDF text). Charts, shapes and animations are not drawn. Pure: no DOM, so it also runs in tests.
 */
import { unzipSync, strFromU8 } from 'fflate';
import type { PDFFont, PDFPage } from 'pdf-lib';

const EMU_PER_PT = 12700;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
type Item = { kind: 'img'; box: Box; data: Uint8Array } | { kind: 'text'; box: Box; paras: { text: string; size: number }[] };

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
}

/** rId → target path, resolved against the folder of the part that owns the relationships */
function rels(files: Record<string, Uint8Array>, part: string): Map<string, string> {
  const dir = part.slice(0, part.lastIndexOf('/'));
  const relPath = `${dir}/_rels/${part.slice(part.lastIndexOf('/') + 1)}.rels`;
  const out = new Map<string, string>();
  const xml = files[relPath] ? strFromU8(files[relPath]) : '';
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (!id || !target) continue;
    const parts = (target.startsWith('/') ? target.slice(1) : `${dir}/${target}`).split('/');
    const norm: string[] = [];
    for (const p of parts) {
      if (p === '..') norm.pop();
      else if (p !== '.') norm.push(p);
    }
    out.set(id, norm.join('/'));
  }
  return out;
}

function xfrm(xml: string): Box | null {
  // the shape's own position: <a:xfrm><a:off x y/><a:ext cx cy/></a:xfrm> (other <a:ext uri=…> tags are extensions)
  const xf = /<a:xfrm\b[^>]*>([\s\S]*?)<\/a:xfrm>/.exec(xml)?.[1] ?? '';
  const off = /<a:off\b[^>]*>/.exec(xf);
  const ext = /<a:ext\b[^>]*\bcx="[^>]*>/.exec(xf);
  if (!off || !ext) return null;
  const n = (t: string, a: string) => Number(attr(t, a) ?? 0) / EMU_PER_PT;
  return { x: n(off[0], 'x'), y: n(off[0], 'y'), w: n(ext[0], 'cx'), h: n(ext[0], 'cy') };
}

const decode = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&');

/** The slides in presentation order, each with its pictures and text boxes. */
export function readPptx(buf: ArrayBuffer | Uint8Array): { width: number; height: number; slides: Item[][] } {
  const files = unzipSync(buf instanceof Uint8Array ? buf : new Uint8Array(buf));
  const presXml = files['ppt/presentation.xml'];
  if (!presXml) throw new Error('this is not a PowerPoint (.pptx) file');
  const pres = strFromU8(presXml);
  const sz = /<p:sldSz\b[^>]*>/.exec(pres)?.[0] ?? '';
  const width = Number(attr(sz, 'cx') ?? 9144000) / EMU_PER_PT;
  const height = Number(attr(sz, 'cy') ?? 6858000) / EMU_PER_PT;
  const presRels = rels(files, 'ppt/presentation.xml');
  const order = [...pres.matchAll(/<p:sldId\b[^>]*>/g)].map((m) => presRels.get(attr(m[0], 'r:id') ?? '')).filter((p): p is string => !!p && !!files[p]);
  const slides = order.map((part) => {
    const xml = strFromU8(files[part]);
    const r = rels(files, part);
    const items: Item[] = [];
    // pictures and text shapes, in drawing order
    for (const m of xml.matchAll(/<p:(pic|sp)\b[\s\S]*?<\/p:\1>/g)) {
      const el = m[0];
      const box = xfrm(el);
      if (!box) continue;
      if (m[1] === 'pic') {
        const id = /<a:blip\b[^>]*r:embed="([^"]+)"/.exec(el)?.[1];
        const data = id ? files[r.get(id) ?? ''] : undefined;
        if (data) items.push({ kind: 'img', box, data });
      } else {
        const paras = [...el.matchAll(/<a:p>([\s\S]*?)<\/a:p>|<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)].map((p) => {
          const body = p[1] ?? p[2] ?? '';
          const text = [...body.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => decode(t[1])).join('');
          const size = Number(/<a:rPr\b[^>]*\bsz="(\d+)"/.exec(body)?.[1] ?? 1800) / 100;
          return { text, size };
        });
        if (paras.some((p) => p.text.trim())) items.push({ kind: 'text', box, paras });
      }
    }
    return items;
  });
  return { width, height, slides };
}

function imageType(d: Uint8Array): 'png' | 'jpg' | null {
  if (d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4e && d[3] === 0x47) return 'png';
  if (d[0] === 0xff && d[1] === 0xd8) return 'jpg';
  return null;
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > width) {
      out.push(line);
      line = word;
    } else line = next;
  }
  if (line) out.push(line);
  return out;
}

/** Build the PDF. fontBytes: a TrueType font with wide character coverage (the app passes the bundled one). */
export async function pptxToPdf(buf: ArrayBuffer | Uint8Array, title: string, fontBytes?: ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const { width, height, slides } = readPptx(buf);
  if (!slides.length) throw new Error('the presentation has no slides');
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  let font: PDFFont;
  if (fontBytes) {
    const fontkit = (await import('@pdf-lib/fontkit')).default;
    doc.registerFontkit(fontkit);
    font = await doc.embedFont(fontBytes, { subset: true });
  } else font = await doc.embedFont(StandardFonts.Helvetica);
  // characters the font cannot draw are left out rather than failing the whole import
  const safe = (s: string) => [...s].filter((ch) => { try { font.encodeText(ch); return true; } catch { return false; } }).join('');
  const embedded = new Map<Uint8Array, Awaited<ReturnType<typeof doc.embedPng>>>();
  for (const items of slides) {
    const page: PDFPage = doc.addPage([width, height]);
    for (const it of items) {
      const top = height - it.box.y;
      if (it.kind === 'img') {
        const t = imageType(it.data);
        if (!t) continue; // EMF/WMF/GIF pictures cannot be drawn
        let img = embedded.get(it.data);
        if (!img) {
          img = t === 'png' ? await doc.embedPng(it.data) : await doc.embedJpg(it.data);
          embedded.set(it.data, img);
        }
        page.drawImage(img, { x: it.box.x, y: top - it.box.h, width: it.box.w, height: it.box.h });
      } else {
        let y = top;
        for (const p of it.paras) {
          const size = Math.max(6, Math.min(48, p.size));
          for (const line of wrap(safe(p.text), font, size, Math.max(20, it.box.w - 4))) {
            y -= size * 1.2;
            page.drawText(line, { x: it.box.x + 2, y, size, font });
          }
          if (!p.text.trim()) y -= size * 0.6;
        }
      }
    }
  }
  return doc.save();
}
