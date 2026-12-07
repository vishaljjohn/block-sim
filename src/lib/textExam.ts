/**
 * Questions typed, pasted, or saved as .txt / .docx become an exam PDF made right here in the browser (nothing is
 * uploaded). Each numbered question starts on its own page and the text is real text, so the rest of the app (finding
 * questions and answer choices, highlighting, "Answer: C" keys after each question) works exactly as for a PDF.
 */
import type { PDFFont, PDFPage } from 'pdf-lib';

export type Block = { kind: 'p'; text: string; indent?: number } | { kind: 'img'; data: Uint8Array; type: 'png' | 'jpg' } | { kind: 'gap' };

const QSTART = /^\s*(?:q(?:uestion)?\.?\s*)?(\d{1,3})\s*[.):]\s*\S/i;
const LABEL = /^\s*\(?([A-Za-z])\s*[.):]\s/;
const ANSWER = /^\s*(?:correct\s+)?answer\s*(?:is)?\s*[:\-–]?\s*\(?[A-J]\b/i;

// ------------------------------------------------------------------ AI / Markdown clean-up
const MD_Q = /^\s*(?:#{1,6}\s*)?(?:[*_]{1,3})?\s*(?:q(?:uestion)?\.?\s*#?\s*)?(\d{1,3})\s*(?:[.):]|\s[-–—])\s*(?:[*_]{1,3})?\s*(.*)$/i;
const MD_Q_WORD = /^\s*(?:#{1,6}\s*)?(?:[*_]{1,3})?\s*question\s*#?\s*(\d{1,3})?\s*[:.\-–—]?\s*(?:[*_]{1,3})?\s*(.*)$/i;
const MD_CHOICE = /^\s*(?:[-*•]\s+)?(?:[*_]{1,3})?\s*(?:\(([A-Za-z])\)|([A-Za-z])\s*[.):]|([A-J])\s+[-–—]\s)\s*(?:[*_]{1,3})?\s*(.+)$/;
const MD_ANSWER = /^\s*(?:[-*•]\s+)?(?:(?:✅|✔️?|☑️?)\s*)?(?:[*_]{1,3})?\s*(?:correct\s+)?answer(?:\s+key)?\s*(?:is)?\s*(?:[*_]{1,3})?\s*[:\-–—]?\s*(?:[*_]{1,3})?\s*\(?([A-Za-z])\b\)?[.):]?\s*(?:[*_]{1,3})?\s*(.*)$/i;
const MD_EXPL = /^\s*(?:[-*•]\s+)?(?:[*_]{1,3})?\s*(?:explanation|rationale|reasoning|why)\s*(?:[*_]{1,3})?\s*[:\-–—]\s*(?:[*_]{1,3})?\s*(.*)$/i;
const KEY_HEAD = /^\s*(?:#{1,6}\s*)?(?:[*_]{1,3})?\s*(?:answer\s*key|answers|key|solutions?)\s*(?:[*_]{1,3})?\s*:?\s*(?:[*_]{1,3})?\s*$/i;
const KEY_PAIR = /(\d{1,3})\s*[.):\-–—]?\s*\(?([A-J])\b\)?/g;

// paired markers first, then any marker left dangling at either end ("**1. Stem**" after the number was cut off)
const stripMd = (s: string) =>
  s
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/(^|\s)[*_](\S.*?\S|\S)[*_](?=\s|$|[.,;:!?])/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[*_]{1,3}(?=\S)|(?<=\S)[*_]{1,3}\s*$/g, '');

/**
 * Questions written by a chatbot or in Markdown → the plain form the importer reads best:
 * "N. stem", "A) choice", "Answer: X" and the explanation after it. Handles "**1.**", "### Question 1",
 * "Question 1:", "- A.", "(a)", "A - text", "**Answer:** B", "Correct answer: B) text", "Explanation:", unnumbered
 * questions that start with "Question:", and an answer key at the end ("Answer key: 1. B 2. C"), which is moved under
 * each question. Text that already looks right comes out unchanged.
 */
export function normalizeQuestionText(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  // an answer key section at the end
  const endKey = new Map<number, string>();
  let keyStart = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (KEY_HEAD.test(lines[i])) {
      const pairs = [...lines.slice(i + 1).join(' ').matchAll(KEY_PAIR)];
      if (pairs.length >= 2) {
        keyStart = i;
        for (const m of pairs) endKey.set(Number(m[1]), m[2].toUpperCase());
      }
      break;
    }
  }
  const out: string[] = [];
  let n = 0;
  let inQ = false;
  let sawChoices = false;
  let answered = false;
  // a header with no text ("### Question 1"): the stem on the next line joins it
  let joinNext = false;
  const flushKey = () => {
    if (inQ && !answered && endKey.has(n)) out.push(`Answer: ${endKey.get(n)}`);
  };
  for (let i = 0; i < keyStart; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line || /^[-*_=]{3,}$/.test(line)) {
      if (joinNext) continue;
      out.push('');
      continue;
    }
    let m: RegExpExecArray | null;
    if (joinNext) {
      joinNext = false;
      if (!MD_CHOICE.exec(line) && !MD_ANSWER.exec(line)) {
        out[out.length - 1] += ' ' + stripMd(line).trim();
        continue;
      }
    }
    // a numbered question (the next number in order), or "Question:" / "Question 3" headers
    if ((m = MD_Q.exec(line)) && Number(m[1]) === n + 1) {
      flushKey();
      n++;
      inQ = true;
      sawChoices = answered = false;
      out.push(`${n}. ${stripMd(m[2] ?? '').trim()}`.trimEnd());
      joinNext = !stripMd(m[2] ?? '').trim();
      continue;
    }
    if ((m = MD_Q_WORD.exec(line)) && (!m[1] || Number(m[1]) === n + 1) && (m[1] || /^\s*(?:#{1,6}\s*)?(?:[*_]{1,3})?\s*question\s*#?\s*\d*\s*[:.\-–—]/i.test(line))) {
      flushKey();
      n++;
      inQ = true;
      sawChoices = answered = false;
      out.push(`${n}. ${stripMd(m[2] ?? '').trim()}`.trimEnd());
      joinNext = !stripMd(m[2] ?? '').trim();
      continue;
    }
    if (inQ && (m = MD_ANSWER.exec(line)) && (sawChoices || /answer/i.test(line))) {
      answered = true;
      out.push(`Answer: ${m[1].toUpperCase()}`);
      const rest = stripMd(m[2] ?? '').replace(/^[-–—:]\s*/, '').trim();
      // "Answer: B) Aspirin. Because…" — the choice text is dropped, the reasoning kept
      if (rest) out.push(rest);
      continue;
    }
    if (inQ && (m = MD_EXPL.exec(line))) {
      out.push(stripMd(m[1]).trim() || '');
      continue;
    }
    if (inQ && !answered && (m = MD_CHOICE.exec(line))) {
      const L = (m[1] ?? m[2] ?? m[3]).toUpperCase();
      // choices go A, B, C… : anything else is a sentence that happens to start with a letter
      const expect = sawChoices ? null : 'A';
      if (!expect || L === expect) {
        sawChoices = true;
        out.push(`${L}) ${stripMd(m[4]).trim()}`);
        continue;
      }
    }
    out.push(stripMd(raw.replace(/^\s*#{1,6}\s+/, '')).trimEnd());
  }
  flushKey();
  return out.join('\n');
}

/** Plain text → blocks: every line is kept; blank lines become spacing. */
export function textToBlocks(text: string): Block[] {
  const out: Block[] = [];
  for (const raw of normalizeQuestionText(text).split('\n')) {
    const line = raw.replace(/\t/g, '    ').split('').filter((c) => c.charCodeAt(0) >= 32 || c === '\n').join('').trimEnd();
    if (!line.trim()) {
      if (out.length && out[out.length - 1].kind !== 'gap') out.push({ kind: 'gap' });
    } else out.push({ kind: 'p', text: line.trim(), indent: /^\s{2,}/.test(line) ? 1 : 0 });
  }
  return out;
}

/** How many answers like "Answer: C" the text has (to suggest the "after each question" key option). */
export function countInlineAnswers(blocks: Block[]): number {
  return blocks.filter((b) => b.kind === 'p' && ANSWER.test(b.text)).length;
}

/** Number of questions the text seems to hold (lines that start with 1., 2., … in order). */
export function countQuestions(blocks: Block[]): number {
  let n = 0;
  for (const b of blocks) if (b.kind === 'p' && Number(QSTART.exec(b.text)?.[1]) === n + 1) n++;
  return n;
}

const decodeDataUrl = (src: string): { data: Uint8Array; type: string } | null => {
  const m = /^data:([^;]+);base64,(.*)$/.exec(src);
  if (!m) return null;
  const bin = atob(m[2]);
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  return { data, type: m[1] };
};

/** Any picture the browser can draw (gif, bmp, webp…) → PNG, so it can go into the PDF. */
async function toPng(data: Uint8Array, type: string): Promise<Uint8Array | null> {
  try {
    const bmp = await createImageBitmap(new Blob([data as BlobPart], { type }));
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    c.getContext('2d')!.drawImage(bmp, 0, 0);
    const blob: Blob | null = await new Promise((r) => c.toBlob(r, 'image/png'));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/**
 * Word (.docx) → blocks, keeping pictures in place. Word's automatic numbering is lost when reading the file, so long
 * list items are numbered as questions and the short ones under them lettered as answer choices.
 */
export async function docxToBlocks(buf: ArrayBuffer): Promise<Block[]> {
  const mammoth = (await import('mammoth/mammoth.browser.js')) as unknown as { convertToHtml: (i: { arrayBuffer: ArrayBuffer }) => Promise<{ value: string }> };
  const { value } = await mammoth.convertToHtml({ arrayBuffer: buf });
  const html = new DOMParser().parseFromString(`<div>${value}</div>`, 'text/html');
  const out: Block[] = [];
  let q = 0;
  let letter = 0;
  const text = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const pushText = (raw: string, indent = 0) => {
    const t = stripMd(raw);
    if (!t) return;
    const m = QSTART.exec(t);
    if (m && Number(m[1]) === q + 1) {
      q++;
      letter = 0;
    } else if (LABEL.test(t)) letter = t.replace(/^\s*\(?/, '').toUpperCase().charCodeAt(0) - 64;
    out.push({ kind: 'p', text: t, indent });
  };
  const images = async (el: Element) => {
    for (const img of el.querySelectorAll('img')) {
      const d = decodeDataUrl(img.getAttribute('src') ?? '');
      if (!d) continue;
      if (d.type === 'image/png') out.push({ kind: 'img', data: d.data, type: 'png' });
      else if (d.type === 'image/jpeg') out.push({ kind: 'img', data: d.data, type: 'jpg' });
      else {
        const png = await toPng(d.data, d.type);
        if (png) out.push({ kind: 'img', data: png, type: 'png' });
      }
    }
  };
  const list = async (ol: Element, depth: number): Promise<void> => {
    const own = (li: Element) =>
      [...li.childNodes]
        .filter((n) => !(n instanceof Element && /^(ol|ul)$/i.test(n.tagName)))
        .map((n) => n.textContent ?? '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
    const items = [...ol.children];
    const lens = items.map((li) => own(li).length);
    // the whole list is either questions or the answer choices of the question above it: a nested list, or a list
    // right after a question, holds choices unless its items are as long as question stems
    const avg = lens.reduce((a, b) => a + b, 0) / Math.max(1, lens.length);
    const asQuestions = depth === 0 && (q === 0 || avg > 160);
    for (const li of items) {
      const t = own(li);
      if (t) {
        if (QSTART.test(t) || LABEL.test(t)) pushText(t, depth);
        else if (asQuestions) pushText(`${q + 1}. ${t}`, 0);
        else pushText(`${String.fromCharCode(65 + Math.min(letter, 25))}) ${t}`, 1);
      }
      await images(li);
      for (const sub of [...li.children]) if (/^(ol|ul)$/i.test(sub.tagName)) await list(sub, depth + 1);
    }
  };
  const walk = async (el: Element): Promise<void> => {
    for (const ch of [...el.children]) {
      const tag = ch.tagName.toLowerCase();
      if (tag === 'ol' || tag === 'ul') await list(ch, 0);
      else if (tag === 'table') {
        for (const tr of ch.querySelectorAll('tr')) pushText([...tr.children].map(text).join('    '), 1);
        out.push({ kind: 'gap' });
      } else if (/^(p|h[1-6])$/.test(tag)) {
        const t = text(ch);
        if (t) pushText(t);
        else if (!ch.querySelector('img') && out.length && out[out.length - 1].kind !== 'gap') out.push({ kind: 'gap' });
        await images(ch);
      } else await walk(ch);
    }
  };
  await walk(html.body.firstElementChild!);
  return out;
}

// ------------------------------------------------------------------ PDF
const PAGE_W = 612;
const PAGE_H = 792;
const M = 54;
const SIZE = 11.5;
const LINE = 16;

function wrap(font: PDFFont, text: string, size: number, max: number): string[] {
  const out: string[] = [];
  let line = '';
  // a word wider than the line (a long link, a run of dashes) is split so it never runs off the page
  const words: string[] = [];
  for (const w of text.split(/\s+/)) {
    let rest = w;
    while (rest.length > 1 && font.widthOfTextAtSize(rest, size) > max) {
      let n = rest.length - 1;
      while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > max) n--;
      words.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    words.push(rest);
  }
  for (const word of words) {
    const t = line ? line + ' ' + word : word;
    if (line && font.widthOfTextAtSize(t, size) > max) {
      out.push(line);
      line = word;
    } else line = t;
  }
  if (line) out.push(line);
  return out;
}

/** Keep only characters the font can draw. */
const charsets = new WeakMap<PDFFont, Set<number>>();
function drawable(font: PDFFont, text: string): string {
  let ok = charsets.get(font);
  if (!ok) charsets.set(font, (ok = new Set(font.getCharacterSet())));
  const map: Record<string, string> = { '≤': '<=', '≥': '>=', '→': '->', '←': '<-', '↑': '^', '↓': 'v', '…': '...' };
  let out = '';
  for (const ch of text) out += ok.has(ch.codePointAt(0)!) ? ch : (map[ch] ?? (/\s/.test(ch) ? ' ' : '?'));
  return out;
}

/** Blocks → PDF bytes. Each question (1., 2., …) starts a new page. */
export async function blocksToPdf(blocks: Block[], title: string): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const fontkit = (await import('@pdf-lib/fontkit')).default;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(title);
  const fontBytes = await fetch(`${import.meta.env.BASE_URL}vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf`).then((r) => r.arrayBuffer());
  const font = await doc.embedFont(fontBytes, { subset: true });
  let page: PDFPage | null = null;
  let y = 0;
  const newPage = () => {
    page = doc.addPage([PAGE_W, PAGE_H]);
    y = PAGE_H - M;
  };
  const used = () => page && y < PAGE_H - M - 1;
  let qn = 0;
  // where each question's page starts: at its number, or at the pictures right above it
  const breakAt = new Set<number>();
  {
    let n = 0;
    blocks.forEach((b, i) => {
      if (b.kind !== 'p' || Number(QSTART.exec(b.text)?.[1]) !== n + 1) return;
      n++;
      let k = i;
      while (k > 0 && (blocks[k - 1].kind === 'img' || blocks[k - 1].kind === 'gap')) k--;
      while (k < i && blocks[k].kind === 'gap') k++;
      breakAt.add(k);
    });
  }
  for (const [bi, b] of blocks.entries()) {
    if (breakAt.has(bi) && used()) newPage();
    if (b.kind === 'gap') {
      if (page) y -= LINE * 0.6;
      continue;
    }
    if (b.kind === 'p') {
      if (!page) newPage();
      const indent = (b.indent ?? 0) * 18;
      // the forms the app reads best: "12. " for a question, "C) " for a choice
      let t = b.text;
      const qm = QSTART.exec(t);
      if (qm && Number(qm[1]) === qn + 1) {
        qn++;
        t = t.replace(/^\s*(?:q(?:uestion)?\.?\s*)?\d{1,3}\s*[.):]\s*/i, `${qn}. `);
      } else if (LABEL.test(t)) t = t.replace(/^\s*\(?([A-Za-z])\s*[.):]\s*/, (_, L: string) => `${L.toUpperCase()}) `);
      const lines = wrap(font, drawable(font, t), SIZE, PAGE_W - 2 * M - indent);
      for (const l of lines) {
        if (y - LINE < M) newPage();
        page!.drawText(l, { x: M + indent, y: y - SIZE, size: SIZE, font });
        y -= LINE;
      }
      y -= 3;
      continue;
    }
    // picture: as wide as fits, never taller than half a page
    const img = b.type === 'png' ? await doc.embedPng(b.data).catch(() => null) : await doc.embedJpg(b.data).catch(() => null);
    if (!img) continue;
    if (!page) newPage();
    const scale = Math.min(1, (PAGE_W - 2 * M) / img.width, (PAGE_H * 0.5) / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    if (y - h < M) newPage();
    page!.drawImage(img, { x: M, y: y - h, width: w, height: h });
    y -= h + 8;
  }
  if (!doc.getPageCount()) newPage();
  return doc.save();
}
