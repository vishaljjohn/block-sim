import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Exam, PageText, Question, Rect } from '../../src/types';
import { applyChoices } from '../../src/lib/analyze';
import { buildTextView, type FigureMap } from '../../src/lib/textView';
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
    expect(stemText(r)).toMatch(/^3\. A \d+-year-old .* best next step\? \[figure\] Which of the following/);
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
});
