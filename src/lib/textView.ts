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
/** … and no word shown (stem or choices) is doubtful */
export const OCR_WORD_CONF = 75;

export interface TextWord {
  /** index into the page's word array (highlights are stored by these, so they are shared with the image view) */
  i: number;
  t: string;
  /** small and raised against its line (kg/m², 10³): shown as a superscript, joined to the word before */
  sup?: boolean;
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
/**
 * Characters a PDF's text layer gives for glyphs it could not map (a digit shown as "?", a symbol as "~" or "•"),
 * and the replacement character. Exported for tests.
 */
export const UNREADABLE = /[\uFFFD•~¢©®§¥€■|{}]|\d\?|\?\d|\.\?/;

/**
 * Typical OCR misreads that confidence scores do not catch: "Ib" (capital I) for lb, "mg/dI", O for 0 or l/I for 1 next to
 * digits, "rn" for m in units, a stray "|". On an OCR'd page any of these keeps the original page. Exported for tests.
 */
export const LIKELY_MISREAD = /^\(?\d*\s*[I|]bs?\b|\/[dmµu]?[I|]\b|\d[Oo]\d|\d[Oo]{2}|^\(?\d+[Oo]\b|\b[Oo]\.\d|\d[lI|]\b|\d[lI|]\d|\b[lI|]\d|\brn[glL]\b|\d+rn[glL]?\b|^\|$/;
/** exam-software controls caught inside the question area ("Item 3 of 40", "Question Id", "Mark") */
/** words of test-screen buttons that can sit under the choices in a screenshot */
const SCREEN_BUTTON = /^(Proceed|to|Next|Item|Previous|Submit|Review|Help|Pause|Lab|Values|Calculator|Notes|End|Block|Mark|Feedback|Suspend|Exit|Screen|Clipping|AM|PM)$/i;
/** other noise under the choices: stray marks, single letters from smudges, links, dates and times */
const SCREEN_NOISE = /^([\W_]+|\w[\W_]*|https?:\/\/\S+|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{1,2}:\d{2}(:\d{2})?)$/;
/** one or two characters that are not a word: icons read as text */
const ICON_JUNK = /^(?![A-Za-z0-9]{2}$)\S{1,2}$/;
const SCREEN_CHROME = /\bItem \d+ of \d+\b|\bQuestion Id\b|\bBlock \d+ of \d+\b|\bTime Remaining\b|^\W*Mark\W*$/i;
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
export interface PageChecks {
  /** pages whose PDF text is drawn invisibly over a scan (a scanner app's OCR layer) */
  hiddenText?: Set<number>;
  /** ink on each page that is neither text nor a found picture (from leftoverInk) */
  leftover?: FigureMap;
}

export function buildTextView(exam: Exam, q: Question, texts: Map<number, PageText>, figures: FigureMap, checks: PageChecks = {}): TextViewResult {
  const hiddenText = checks.hiddenText ?? new Set<number>();
  if (!usesChoiceRegions(exam, q)) return { ok: false, reason: 'answer choices were not all found' };
  const letters = (q.choices ?? []).map((c) => c.letter);
  const ct = q.choiceTexts ?? [];
  if (ct.length !== letters.length || ct.some((c, k) => c.letter !== String.fromCharCode(65 + k) || c.letter !== letters[k] || !c.text.trim()))
    return { ok: false, reason: 'the text of every choice was not read' };

  const choices = ct.map((c) => ({ ...c }));
  const blocks: TextBlock[] = [];
  let stemWords = 0;
  for (const seg of q.segments) {
    const pt = texts.get(seg.page);
    if (!pt) return { ok: false, reason: 'the page has not been read yet' };
    // invisible text over a scan reads like PDF text but has the scan's misreads, with no confidence to go by
    if (pt.source === 'pdf' && hiddenText.has(seg.page)) return { ok: false, reason: 'the PDF is a scan with a hidden text layer' };
    const area = segmentRect(exam, seg, pt);
    const words = pt.words;
    const { medH } = readingOrder(words);
    const inArea = words.map((w, i) => ({ w, i })).filter(({ w }) => !isJunkWord(w, medH) && inside(w, area));
    if (pt.source === 'ocr') {
      if (pt.conf < OCR_PAGE_CONF) return { ok: false, reason: 'the page was read from an image with low confidence' };
    }
    if (detectColumns(inArea.map(({ w }) => w)).length) return { ok: false, reason: 'text in columns' };
    // the answer choices on this page (page fractions): pictures and text below them are not part of the question
    const cs = (q.choices ?? []).filter((c) => c.page === seg.page);
    const choiceTop = cs.length ? Math.min(...cs.map((c) => c.y)) : Infinity;
    const choiceBottom = cs.length ? Math.max(...cs.map((c) => c.y + c.h)) : Infinity;
    // pictures mostly inside the question area, clipped to it (one mostly outside is mostly hidden on the page too)
    const touching = (figures.get(seg.page) ?? [])
      .map((f) => {
        const x = Math.max(f.x, area.x);
        const y = Math.max(f.y, area.y);
        const r = { x, y, w: Math.min(f.x + f.w, area.x + area.w) - x, h: Math.min(f.y + f.h, area.y + area.h) - y };
        return r.w > 0 && r.h > 0 && r.w * r.h >= f.w * f.h * 0.5 ? r : null;
      })
      .filter((r): r is Rect => !!r);
    // board-style exhibits come before the choices; a "picture" wholly below them is screen background or a mark
    const figs = touching.filter((f) => f.y < choiceBottom - medH * 0.3);
    if (figs.some((f) => f.y + f.h > choiceTop + medH * 0.3)) return { ok: false, reason: 'a picture sits beside the answer choices' };
    // anything drawn in the question that is neither text nor a picture we can cut out would be lost as text
    // (mostly inside the question: a toolbar strip just touching the edge of the crop does not count)
    const overlaps = (r: Rect) => {
      const w = Math.min(r.x + r.w, area.x + area.w) - Math.max(r.x, area.x);
      const h = Math.min(r.y + r.h, area.y + area.h, choiceBottom) - Math.max(r.y, area.y);
      return w > 0 && h > 0 && w * h >= r.w * r.h * 0.5;
    };
    if ((checks.leftover?.get(seg.page) ?? []).some(overlaps)) return { ok: false, reason: 'part of the page cannot be shown as text' };
    const inFig = (w: Word) => figs.some((f) => inside(w, f));
    const choice = choiceWords(words, area);
    const lines = buildLines(words)
      .filter((l) => inside(l, area))
      .map((l) => ({ ...l, idx: l.idx.filter((i) => !choice.has(i) && !inFig(words[i]) && !isJunkWord(words[i], medH)) }))
      .filter((l) => l.idx.length)
      // a line of only test-screen buttons, a screenshot caption or stray marks ("Proceed to Next Item")
      .filter((l) => !l.idx.every((i) => SCREEN_BUTTON.test(words[i].t) || SCREEN_NOISE.test(words[i].t) || /^[‐–-]$/.test(words[i].t)));
    // a line in the stem labelled like a choice ("F. …"): the choice list was not read in full
    // (the label can come after the page's radio button read as "0" or "O")
    if (lines.some((l) => l.idx.length > 1 && l.idx.slice(0, 2).some((i) => /^[A-Z][.)]$/.test(words[i].t) && words[i].t.charCodeAt(0) >= 65 + ct.length)))
      return { ok: false, reason: 'a choice was found outside the choice list' };
    const choiceLines = buildLines(words).filter((l) => inside(l, area) && l.idx.some((i) => choice.has(i)));
    // a screenshot's strike-out icons read as text ("r ~ ~ p,") after a wide gap at the end of a choice line: drop
    // them from the end of that choice's text
    const iconJunk = new Set<number>();
    for (const l of choiceLines) {
      const ws = l.idx.map((i) => words[i]);
      const k = ws.findIndex((w, j) => j >= 2 && w.x - (ws[j - 1].x + ws[j - 1].w) > COL_GAP && ws.slice(j).every((x) => ICON_JUNK.test(x.t)));
      if (k < 0) continue;
      const tail = ' ' + ws.slice(k).map((w) => w.t).join(' ');
      const c = choices.find((x) => x.text.endsWith(tail));
      if (c) {
        c.text = c.text.slice(0, -tail.length).trim();
        for (const w of l.idx.slice(k)) iconJunk.add(w);
      }
    }
    // leftover label punctuation in front ("。 Relapse") and icons read as a lone symbol at the end ("… &")
    for (const c of choices) c.text = c.text.replace(/^[\s.,:;)\]]+/, '').replace(/(\s+[&@#*•|<>{}[\]_=+~]{1,2})+$/, '').trim();
    if (pt.source === 'ocr') {
      const shown = [...lines.flatMap((l) => l.idx), ...[...choice].filter((i) => !iconJunk.has(i) && words[i].y + words[i].h / 2 >= choiceTop - medH && words[i].y + words[i].h / 2 <= choiceBottom)];
      if (shown.some((i) => words[i].c < OCR_WORD_CONF)) return { ok: false, reason: 'some words were hard to read' };
    }
    const firstChoiceY = Math.min(...[...choice].map((i) => words[i].y));
    // words under the last choice that are not part of any choice: only test-screen buttons may be left out
    const after = [...choice].filter((i) => words[i].y > choiceBottom + medH * 0.3 && !inFig(words[i]));
    if (after.some((i) => !SCREEN_BUTTON.test(words[i].t) && !SCREEN_NOISE.test(words[i].t))) return { ok: false, reason: 'text after the answer choices' };
    // text below the answer choices (another question, a footer the crop missed): not safe to lay out as text
    if (lines.some((l) => l.y > firstChoiceY + medH)) return { ok: false, reason: 'text after the answer choices' };
    if (lines.some((l) => SCREEN_CHROME.test(l.idx.map((i) => words[i].t).join(' ')))) return { ok: false, reason: 'test-screen controls in the question area' };
    // (a PDF's own text layer can be hidden OCR text from a scanner app, so this applies to every page)
    if (lines.some((l) => l.idx.some((i) => LIKELY_MISREAD.test(words[i].t))) || choices.some((c) => c.text.split(/\s+/).some((t) => LIKELY_MISREAD.test(t))))
      return { ok: false, reason: 'a likely misread in the text' };
    // a lone lowercase letter (other than "a" or "x") is a word the text layer split ("w ith", "sti l")
    const split = (t: string) => /^[b-wyz]$/.test(t);
    if (lines.some((l) => l.idx.some((i) => split(words[i].t))) || choices.some((c) => c.text.split(/\s+/).some(split))) return { ok: false, reason: 'words split apart in the text' };
    if (lines.some((l) => l.idx.some((i) => UNREADABLE.test(words[i].t))) || choices.some((c) => UNREADABLE.test(c.text))) return { ok: false, reason: 'unreadable characters' };
    // answer choices laid out as table rows (several columns per choice)
    const gapsAfterLabel = (l: Line) => {
      const ws = l.idx.map((i) => words[i]);
      let n = 0;
      for (let k = 2; k < ws.length; k++) if (ws[k].x - (ws[k - 1].x + ws[k - 1].w) > COL_GAP) n++;
      return n;
    };
    if (choiceLines.filter((l) => gapsAfterLabel(l) > 0).length >= 2) return { ok: false, reason: 'the question has a table' };
    // a header row of a table: several wide gaps in one line
    if (lines.some((l) => gapsAfterLabel(l) >= 2)) return { ok: false, reason: 'the question has a table' };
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
      const lh = l.idx.map((i) => words[i].h).sort((a, b) => a - b)[Math.floor(l.idx.length / 2)];
      const lc = l.y + l.h / 2;
      for (const i of l.idx) {
        const w = words[i];
        const sup = l.idx.length > 1 && w.h < lh * 0.8 && w.y + w.h / 2 < lc - lh * 0.12 && /^[\d+−-]{1,3}[.,;:)]?$/.test(w.t);
        para.push(sup ? { i, t: w.t, sup } : { i, t: w.t });
      }
      stemWords += l.idx.length;
      prev = l;
    }
    flush();
    for (const f of figs) items.push({ y: f.y, b: { kind: 'figure', page: seg.page, rect: f, areaW: area.w } });
    items.sort((a, b) => a.y - b.y);
    blocks.push(...items.map((x) => x.b));
  }
  // drop the printed question number in front of the stem: "12." / "12)" (it can differ from the question's own
  // number when a file restarts or skips), or a bare "12" when it is this question's number
  const first = blocks.find((b) => b.kind === 'para');
  if (first?.kind === 'para') {
    const ws = first.words;
    // a number the text layer split in two ("4 7.")
    // a number the text layer split in two ("4 7.", "21 .")
    const n2 = ws.length > 2 && ((/^\d$/.test(ws[0].t) && /^\d{1,2}[.)]$/.test(ws[1].t)) || (/^\d{1,3}$/.test(ws[0].t) && /^[.)]$/.test(ws[1].t))) ? 2 : 0;
    const lead = ws[0]?.t ?? '';
    // "12." / "12)", this question's number, or a bare number in front of a capitalised word ("44 A 4-year-old")
    const n1 = /^\d{1,3}[.)]$/.test(lead) || lead === String(q.number) || (/^\d{1,3}$/.test(lead) && /^[A-Z]/.test(ws[1]?.t ?? '')) ? 1 : 0;
    const drop = n2 || n1;
    // the number alone on its own line is a paragraph of its own: drop the paragraph
    if (drop && ws.length === drop) blocks.splice(blocks.indexOf(first), 1);
    else if (drop) ws.splice(0, drop);
  }
  // the question must end as a sentence: otherwise it is cut off, or a footer or page label follows it
  const lastPara = [...blocks].reverse().find((b) => b.kind === 'para');
  if (lastPara?.kind === 'para' && !/[?:.)"”’]$/.test(lastPara.words[lastPara.words.length - 1].t)) return { ok: false, reason: 'the question text seems cut off' };
  if (stemWords < 3) return { ok: false, reason: 'no question text found' };
  if (choices.some((c) => !c.text)) return { ok: false, reason: 'the text of every choice was not read' };
  return { ok: true, model: { blocks, choices } };
}
