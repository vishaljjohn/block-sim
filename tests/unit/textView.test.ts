import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Exam, PageText, Question, Rect } from '../../src/types';
import { applyChoices } from '../../src/lib/analyze';
import { buildTextView, LIKELY_MISREAD, UNREADABLE, type FigureMap } from '../../src/lib/textView';
import { detectFigures, leftoverInk } from '../../src/lib/figures';
import { drawsInvisibleText } from '../../src/lib/pdfWords';
import { pdfPages } from './fixtures.test';

// the app's pdf module (pulled in by analyze) points the worker at a dev-server URL; use the file in node
pdfjs.GlobalWorkerOptions.workerSrc = new URL('../../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).href;

function examOf(pages: { page: number; words: PageText['words'] }[], source: 'pdf' | 'ocr' = 'pdf', conf = 100) {
  const texts = new Map<number, PageText>(pages.map((p) => [p.page, { id: `x:${p.page}`, examId: 'x', page: p.page, source, words: p.words, autoCrop: null, conf }]));
  const questions: Question[] = pages.map((p, i) => ({ id: `q${i + 1}`, number: i + 1, segments: [{ page: p.page }], answer: '', explanation: '', tags: [], choiceCount: 5 }));
  const exam: Exam = { id: 'x', schema: 2, name: 'x', subject: '', createdAt: 0, updatedAt: 0, pageCount: pages.length, questions, crop: null, autoCrop: false, keyChecked: true, textStatus: 'done' };
  exam.questions = applyChoices(exam, texts);
  return { exam, texts };
}
const stemText = (r: ReturnType<typeof buildTextView>) => (r.ok ? r.model.blocks.flatMap((b) => (b.kind === 'para' ? b.words.map((w) => w.t) : ['[figure]'])).join(' ') : '');

describe('text view', () => {

  it('a plain text question becomes text + choices; the printed number is dropped; word indices are the page\'s', async () => {
    const { exam, texts } = examOf((await pdfPages('h-text-view.pdf')).slice(0, 1));
    const r = buildTextView(exam, exam.questions[0], texts, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.model.choices.map((c) => c.letter)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(r.model.choices[0].text).toMatch(/protocol 1$/);
    const s = stemText(r);
    expect(s).toMatch(/^A \d+-year-old person/);
    expect(s).toMatch(/Which of the following is the most appropriate choice\?$/);
    expect(s).not.toMatch(/protocol/);
    // highlights are stored by page word index, so they are shared with the page-image view
    const words = texts.get(1)!.words;
    for (const b of r.model.blocks) if (b.kind === 'para') for (const w of b.words) expect(words[w.i].t).toBe(w.t);
  });

  it('a question with a lab table stays as the page image', async () => {
    const { exam, texts } = examOf((await pdfPages('h-text-view.pdf')).slice(1, 2));
    const r = buildTextView(exam, exam.questions[0], texts, new Map());
    expect(r).toEqual({ ok: false, reason: 'the question has a table' });
  });

  it('a picture is placed between the text it sits between', async () => {
    const pages = (await pdfPages('h-text-view.pdf')).slice(2, 3).map((p) => ({ ...p, page: 1 }));
    const { exam, texts } = examOf(pages);
    // the drawn picture: x 90–390 pt of 612, under the stem
    const words = texts.get(1)!.words;
    const which = words.filter((w) => w.t === 'Which').at(-1)!;
    const fig: Rect = { x: 90 / 612, y: which.y - 200 / 792, w: 300 / 612, h: 160 / 792 };
    const figures: FigureMap = new Map([[1, [fig]]]);
    const r = buildTextView(exam, exam.questions[0], texts, figures);
    expect(r.ok).toBe(true);
    expect(stemText(r)).toMatch(/^A \d+-year-old .* best next step\? \[figure\] Which of the following/);
  });

  it('falls back when choices are missing, bubbles were asked for, or the OCR is doubtful', async () => {
    const pages = (await pdfPages('h-text-view.pdf')).slice(0, 1);
    const { exam, texts } = examOf(pages);
    const q = exam.questions[0];
    expect(buildTextView(exam, { ...q, choiceTexts: q.choiceTexts!.slice(0, 4) }, texts, new Map()).ok).toBe(false);
    expect(buildTextView(exam, { ...q, choiceTexts: q.choiceTexts!.map((c, i) => (i === 2 ? { ...c, text: ' ' } : c)) }, texts, new Map()).ok).toBe(false);
    expect(buildTextView(exam, { ...q, forceBubbles: true }, texts, new Map()).ok).toBe(false);
    expect(buildTextView({ ...exam, alwaysBubbles: true }, q, texts, new Map()).ok).toBe(false);
    expect(buildTextView(exam, q, new Map(), new Map())).toEqual({ ok: false, reason: 'the page has not been read yet' });

    const low = examOf(pages, 'ocr', 80);
    expect(buildTextView(low.exam, low.exam.questions[0], low.texts, new Map())).toMatchObject({ ok: false });
    const good = examOf(pages, 'ocr', 95);
    expect(buildTextView(good.exam, good.exam.questions[0], good.texts, new Map()).ok).toBe(true);
    // a high page average with several doubtful words inside the question is still not trusted
    const shaky = examOf(pages.map((p) => ({ ...p, words: p.words.map((w, i) => (i % 5 === 0 ? { ...w, c: 40 } : w)) })), 'ocr', 95);
    expect(buildTextView(shaky.exam, shaky.exam.questions[0], shaky.texts, new Map())).toEqual({ ok: false, reason: 'some words were hard to read' });
  });

  it('a PDF whose text is drawn invisibly over a scan is not trusted', async () => {
    const { exam, texts } = examOf((await pdfPages('h-text-view.pdf')).slice(0, 1));
    expect(buildTextView(exam, exam.questions[0], texts, new Map(), { hiddenText: new Set([1]) })).toEqual({ ok: false, reason: 'the PDF is a scan with a hidden text layer' });
    const SET = 99;
    expect(drawsInvisibleText([1, SET, 2], [[], [3], []], SET)).toBe(true);
    expect(drawsInvisibleText([1, SET, 2], [[], [0], []], SET)).toBe(false);
    expect(drawsInvisibleText([1, 2], [[], []], SET)).toBe(false);
  });

  it('ink in the question that is neither text nor a found picture keeps the page', async () => {
    const { exam, texts } = examOf((await pdfPages('h-text-view.pdf')).slice(0, 1));
    const words = texts.get(1)!.words;
    const which = words.filter((w) => w.t === 'Which').at(-1)!;
    const blob: Rect = { x: 0.6, y: which.y - 0.08, w: 0.2, h: 0.06 };
    expect(buildTextView(exam, exam.questions[0], texts, new Map(), { leftover: new Map([[1, [blob]]]) })).toEqual({ ok: false, reason: 'part of the page cannot be shown as text' });
    // a strip mostly outside the question area does not count
    expect(buildTextView(exam, exam.questions[0], texts, new Map(), { leftover: new Map([[1, [{ x: 0.1, y: -0.2, w: 0.5, h: 0.21 }]]]) }).ok).toBe(true);
  });

  it('pictures below the choices are ignored; text cut off or a stray choice label keeps the page', async () => {
    const pages = (await pdfPages('h-text-view.pdf')).slice(0, 1);
    const { exam, texts } = examOf(pages);
    const q = exam.questions[0];
    const bottom = Math.max(...q.choices!.map((c) => c.y + c.h));
    expect(buildTextView(exam, q, texts, new Map([[1, [{ x: 0.2, y: bottom + 0.05, w: 0.5, h: 0.2 }]]])).ok).toBe(true);
    const cut = examOf(pages.map((p) => ({ ...p, words: p.words.map((w) => (w.t === 'choice?' ? { ...w, t: 'choice' } : w)) })));
    expect(buildTextView(cut.exam, cut.exam.questions[0], cut.texts, new Map())).toEqual({ ok: false, reason: 'the question text seems cut off' });
  });

  it('choice-icon junk after a wide gap is removed from the choice text', async () => {
    const pages = (await pdfPages('h-text-view.pdf')).slice(0, 1);
    const a = pages[0].words.find((w) => w.t === '1' && pages[0].words.some((v) => v.t === 'protocol' && Math.abs(v.y - w.y) < 0.005))!;
    const junk = ['r', '~', 'p,'].map((t, k) => ({ ...a, t, x: 0.8 + k * 0.03, w: 0.01 }));
    const { exam, texts } = examOf([{ ...pages[0], words: [...pages[0].words, ...junk] }]);
    const q = exam.questions[0];
    expect(q.choiceTexts![0].text).toMatch(/r ~ p,$/);
    const r = buildTextView(exam, q, texts, new Map());
    expect(r.ok && r.model.choices[0].text).toMatch(/protocol 1$/);
  });

  it('misread and unreadable patterns', () => {
    for (const t of ['Ib);', '|b', 'mg/dI', '1O', 'O.5', '2OO', '1l', '5rng']) expect(LIKELY_MISREAD.test(t), t).toBe(true);
    for (const t of ['lb);', 'mg/dl', 'ng/mL', 'CO2', 'PaO2', 'H2O', 'O157:H7', 'type', '10', '0.5', 'T4']) expect(LIKELY_MISREAD.test(t), t).toBe(false);
    for (const t of ['37.?°C', '2•', '~-hCG', 'am |', 'lb}', '\uFFFD']) expect(UNREADABLE.test(t), t).toBe(true);
    for (const t of ['37.5°C', 'kg/m2', 'β-hCG', 'Why?', '(Normal <500)']) expect(UNREADABLE.test(t), t).toBe(false);
  });
});

describe('picture finding for the text view', () => {
  const W = 300;
  const H = 200;
  const blank = () => new Uint8ClampedArray(W * H * 4).fill(255);
  it('a photo joined to the text by thin rules is still found', () => {
    const data = blank();
    const ws = [{ t: 'text', x: 10 / W, y: 40 / H, w: 120 / W, h: 6 / H, c: 99 }];
    for (let y = 40; y < 46; y++) for (let x = 10; x < 130; x++) if (x % 2) data.set([0, 0, 0, 255], (y * W + x) * 4);
    for (let x = 5; x < 295; x++) for (const y of [20, 21, 180, 181]) data.set([0, 0, 0, 255], (y * W + x) * 4);
    for (let y = 30; y < 160; y++) for (let x = 170; x < 280; x++) data.set([230, 170 + (x % 30), 190 + (y % 20), 255], (y * W + x) * 4);
    const f = detectFigures({ data, width: W, height: H }, ws);
    expect(f).toHaveLength(1);
    expect(f[0].x).toBeGreaterThan(160 / W);
    expect(leftoverInk({ data, width: W, height: H }, ws, f)).toEqual([]);
  });
  it('a line drawing too sparse to count as a picture is reported as leftover ink', () => {
    const data = blank();
    for (let k = 0; k < 120; k++) {
      data.set([0, 0, 0, 255], ((50 + (k % 60)) * W + 100 + k) * 4);
      data.set([0, 0, 0, 255], ((110 - (k % 60)) * W + 100 + k) * 4);
    }
    expect(detectFigures({ data, width: W, height: H }, [])).toEqual([]);
    expect(leftoverInk({ data, width: W, height: H }, [], []).length).toBeGreaterThan(0);
  });
});
