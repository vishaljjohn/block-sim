// LOCAL ONLY (skipped unless TVAUDIT is set): run the text-view decision on every audited real exam
// (/private-results/audit/<id>/exam.json, made with WORDS=1) and write what it would show to /private-results/textview.
// Never commit the output. TVAUDIT=1 runs all; TVAUDIT=1-3,2-5 runs those.
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import type { Exam, PageText, Rect } from '../../src/types';
import { buildTextView } from '../../src/lib/textView';
import { detectFigures, leftoverInk } from '../../src/lib/figures';
import { drawsInvisibleText } from '../../src/lib/pdfWords';

const AUDIT = path.resolve('private-results/audit');
const OUT = path.resolve('private-results/textview');
const ROOT = path.resolve('private-test');

function pdfFor(id: string): string | null {
  const [d, n] = id.split('-');
  const dir = fs.readdirSync(ROOT).find((x) => x.split(' ')[0] === d);
  if (!dir) return null;
  const f = fs.readdirSync(path.join(ROOT, dir)).find((x) => new RegExp(`^${n}\\s*Q\\.pdf$`, 'i').test(x));
  return f ? path.join(ROOT, dir, f) : null;
}

it.skipIf(!process.env.TVAUDIT)('text view audit', async () => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).href;
  const { createCanvas } = await import('@napi-rs/canvas');
  fs.mkdirSync(OUT, { recursive: true });
  const only = process.env.TVAUDIT === '1' ? null : process.env.TVAUDIT!.split(',');
  const summary: Record<string, { questions: number; text: number; reasons: Record<string, number> }> = {};
  for (const id of fs.readdirSync(AUDIT).sort()) {
    if (only && !only.includes(id)) continue;
    const f = path.join(AUDIT, id, 'exam.json');
    if (!fs.existsSync(f)) continue;
    const dump = JSON.parse(fs.readFileSync(f, 'utf8')) as { exam: Exam; pages: (PageText & { words: PageText['words'] })[] };
    if (!dump.pages[0]?.words) continue;
    const exam = dump.exam;
    const texts = new Map<number, PageText>(dump.pages.map((p) => [p.page, { ...p, id: `${exam.id}:${p.page}`, examId: exam.id }]));
    const file = pdfFor(id);
    const doc = file ? await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise : null;
    const figCache = new Map<number, Rect[]>();
    const leftover = new Map<number, Rect[]>();
    const figuresOf = async (page: number) => {
      if (figCache.has(page)) return figCache.get(page)!;
      let out: Rect[] = [];
      if (doc && texts.get(page)) {
        const pg = await doc.getPage(page);
        const vp0 = pg.getViewport({ scale: 1 });
        const vp = pg.getViewport({ scale: 600 / vp0.width });
        const c = createCanvas(Math.round(vp.width), Math.round(vp.height));
        const g = c.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        await pg.render({ canvasContext: g as never, viewport: vp, canvas: c as never }).promise;
        const img = g.getImageData(0, 0, c.width, c.height);
        const px = { data: img.data as unknown as Uint8ClampedArray, width: img.width, height: img.height };
        out = detectFigures(px, texts.get(page)!.words);
        leftover.set(page, leftoverInk(px, texts.get(page)!.words, out));
      }
      figCache.set(page, out);
      return out;
    };
    const hidden = new Set<number>();
    if (doc)
      for (const p of dump.pages) {
        if (p.source !== 'pdf') continue;
        const ops = await (await doc.getPage(p.page)).getOperatorList();
        if (drawsInvisibleText(ops.fnArray, ops.argsArray, pdfjs.OPS.setTextRenderingMode)) hidden.add(p.page);
      }
    const rows: unknown[] = [];
    const reasons: Record<string, number> = {};
    let n = 0;
    for (const q of exam.questions) {
      // figures only make the decision stricter, so look for them only when the text alone qualifies
      let r = buildTextView(exam, q, texts, new Map(), { hiddenText: hidden });
      if (r.ok) {
        const pages = [...new Set(q.segments.map((s) => s.page))];
        const figs = new Map<number, Rect[]>();
        for (const p of pages) figs.set(p, await figuresOf(p));
        r = buildTextView(exam, q, texts, figs, { hiddenText: hidden, leftover });
      }
      if (r.ok) {
        n++;
        rows.push({
          n: q.number,
          pages: q.segments.map((s) => s.page),
          stem: r.model.blocks.map((b) => (b.kind === 'para' ? b.words.map((w) => w.t).join(' ') : `[PICTURE ${[b.rect.x, b.rect.y, b.rect.w, b.rect.h].map((v) => v.toFixed(3)).join(',')}]`)),
          choices: r.model.choices.map((c) => `${c.letter}. ${c.text}`),
        });
      } else {
        reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
        rows.push({ n: q.number, pages: q.segments.map((s) => s.page), image: r.reason, ...(r.reason.startsWith('part of') ? { leftover: q.segments.map((s) => leftover.get(s.page)) } : {}) });
      }
    }
    summary[id] = { questions: exam.questions.length, text: n, reasons };
    fs.writeFileSync(path.join(OUT, `${id}.json`), JSON.stringify(rows, null, 1));
  }
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
}, 3_600_000);
