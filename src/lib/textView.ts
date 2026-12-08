/**
 * Text view: a question shown as real text with real radio buttons instead of the page image. Pure functions only.
 * Used only when the app is confident the text is right; anything doubtful keeps the page image (the default),
 * because a misread lab value or dose can change the answer and tables lose their layout as text.
 */
import type { Exam, PageText, Question, Rect, Word } from '../types';
import { segmentRect, usesChoiceRegions } from './layout';
import { buildLines, detectColumns, type Line } from './textLines';
import { choiceWords, isJunkWord, readingOrder } from './highlights';

/** OCR'd pages qualify only when the page reads this well (mean word confidence 0–100) … */
export const OCR_PAGE_CONF = 90;
/** … and almost no word inside the question is doubtful */
export const OCR_WORD_CONF = 70;

export interface TextWord {
  /** index into the page's word array (highlights are stored by these, so they are shared with the image view) */
  i: number;
  t: string;
}
export type TextBlock = { kind: 'para'; page: number; words: TextWord[] } | { kind: 'figure'; page: number; rect: Rect; /** width of the question area on that page */ areaW: number };

export interface TextViewModel {
  blocks: TextBlock[];
  choices: { letter: string; text: string }[];
}

export type TextViewResult = { ok: true; model: TextViewModel } | { ok: false; reason: string };

const center = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const inside = (r: Rect, a: Rect) => {
  const c = center(r);
  return c.x >= a.x && c.x <= a.x + a.w && c.y >= a.y && c.y <= a.y + a.h;
};
const hasDigit = (s: string) => /\d/.test(s);
/** gap between two neighbouring words on a line that is far wider than a space: a column break */
const COL_GAP = 0.035;

/**
 * Lines that look like a table: aligned columns (wide gaps inside a line with numbers), or a block of short lines
 * each holding a number (a list of lab values). Exported for tests.
 */
export function looksLikeTable(lines: Line[], words: Word[], area: Rect): boolean {
  let columnar = 0;
  let shortNumeric = 0;
  let maxShortRun = 0;
  for (const l of lines) {
    const ws = l.idx.map((i) => words[i]);
    let wide = false;
    for (let k = 1; k < ws.length; k++) if (ws[k].x - (ws[k - 1].x + ws[k - 1].w) > COL_GAP) wide = true;
    if (wide && hasDigit(l.text)) columnar++;
    // a short line with a number in it ("Hemoglobin 13 g/dL"); prose lines run (nearly) the full width
    if (hasDigit(l.text) && l.w < area.w * 0.55 && ws.length <= 6) maxShortRun = Math.max(maxShortRun, ++shortNumeric);
    else shortNumeric = 0;
  }
  return columnar >= 2 || maxShortRun >= 3;
}

/** Pictures (page fractions) found on each page; pass what is known so far. */
export type FigureMap = Map<number, Rect[]>;

/**
 * Build the text view of a question, or say why it must stay an image. `figures` are the pictures on each page
 * (from detectFigures); words inside a picture are its labels and are left to the picture.
 */
export function buildTextView(exam: Exam, q: Question, texts: Map<number, PageText>, figures: FigureMap): TextViewResult {
  if (!usesChoiceRegions(exam, q)) return { ok: false, reason: 'answer choices were not all found' };
  const letters = (q.choices ?? []).map((c) => c.letter);
  const ct = q.choiceTexts ?? [];
  if (ct.length !== letters.length || ct.some((c, k) => c.letter !== String.fromCharCode(65 + k) || c.letter !== letters[k] || !c.text.trim()))
    return { ok: false, reason: 'the text of every choice was not read' };
  if (ct.some((c) => /[�]/.test(c.text))) return { ok: false, reason: 'unreadable characters' };

  const blocks: TextBlock[] = [];
  let stemWords = 0;
  for (const seg of q.segments) {
    const pt = texts.get(seg.page);
    if (!pt) return { ok: false, reason: 'the page has not been read yet' };
    const area = segmentRect(exam, seg, pt);
    const words = pt.words;
    const { medH } = readingOrder(words);
    const inArea = words.map((w, i) => ({ w, i })).filter(({ w }) => !isJunkWord(w, medH) && inside(w, area));
    if (pt.source === 'ocr') {
      if (pt.conf < OCR_PAGE_CONF) return { ok: false, reason: 'the page was read from an image with low confidence' };
      const doubtful = inArea.filter(({ w }) => w.c < OCR_WORD_CONF).length;
      if (doubtful > Math.max(1, inArea.length * 0.02)) return { ok: false, reason: 'some words were hard to read' };
    }
    if (detectColumns(inArea.map(({ w }) => w)).length) return { ok: false, reason: 'text in columns' };
    const figs = (figures.get(seg.page) ?? []).filter((f) => inside(f, area) || (f.y < area.y + area.h && f.y + f.h > area.y && f.x < area.x + area.w && f.x + f.w > area.x));
    const inFig = (w: Word) => figs.some((f) => inside(w, f));
    const choice = choiceWords(words, area);
    const lines = buildLines(words)
      .filter((l) => inside(l, area))
      .map((l) => ({ ...l, idx: l.idx.filter((i) => !choice.has(i) && !inFig(words[i]) && !isJunkWord(words[i], medH)) }))
      .filter((l) => l.idx.length);
    const firstChoiceY = Math.min(...[...choice].map((i) => words[i].y));
    // text below the answer choices (another question, a footer the crop missed): not safe to lay out as text
    if (lines.some((l) => l.y > firstChoiceY + medH)) return { ok: false, reason: 'text after the answer choices' };
    if (looksLikeTable(lines, words, area)) return { ok: false, reason: 'the question has a table' };
    // pictures side by side with text (text wrapping round a picture) cannot be placed inline faithfully
    for (const f of figs) if (lines.some((l) => l.y + l.h > f.y && l.y < f.y + f.h)) return { ok: false, reason: 'a picture sits beside the text' };

    // paragraphs: a new one after a gap clearly taller than a line, or after a line that stops well short
    type Item = { y: number; b: TextBlock };
    const items: Item[] = [];
    let para: TextWord[] = [];
    let prev: Line | null = null;
    let top = 0;
    const right = Math.max(...lines.map((l) => l.x + l.w), 0);
    const flush = () => {
      if (para.length) items.push({ y: top, b: { kind: 'para', page: seg.page, words: para } });
      para = [];
    };
    for (const l of lines) {
      if (prev && (l.y - (prev.y + prev.h) > medH * 0.9 || prev.x + prev.w < right - area.w * 0.25)) flush();
      if (!para.length) top = l.y;
      for (const i of l.idx) para.push({ i, t: words[i].t });
      stemWords += l.idx.length;
      prev = l;
    }
    flush();
    for (const f of figs) items.push({ y: f.y, b: { kind: 'figure', page: seg.page, rect: f, areaW: area.w } });
    items.sort((a, b) => a.y - b.y);
    blocks.push(...items.map((x) => x.b));
  }
  // drop the printed question number ("12." or "12") in front of the stem
  const first = blocks.find((b) => b.kind === 'para');
  if (first?.kind === 'para' && new RegExp(`^${q.number}[.)]?$`).test(first.words[0]?.t ?? '')) first.words.shift();
  if (stemWords < 3) return { ok: false, reason: 'no question text found' };
  return { ok: true, model: { blocks, choices: ct.map((c) => ({ ...c })) } };
}
