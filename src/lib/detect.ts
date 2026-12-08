/**
 * Page understanding from positioned words (PDF text or OCR). Pure functions: no DOM, no pdf.js.
 *  - question starts ("1.", "1)", "Q1", "Question 1", or an "Item N of M" header)
 *  - answer choices ("A)", "A.", "(A)", "a.", … through Z) → clickable regions
 *  - inline answers ("Answer: C" after a question) → hidden from the question, used as the key
 */
import type { ChoiceRegion, Rect, Word } from '../types';
import { ANSWER_RE, ITEM_OF_RE } from './keyParser';
import { buildLines, type Line } from './textLines';

export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Optional radio-button glyph that OCR reads in front of a choice letter. */
// radio glyph read by OCR in front of the label: "O", "Q", "©", "(®", "©)", "(O" (glued: "(OE)"), "()", "[]"
const RADIO = '(?:[^\\w\\s]{0,2}[O0oQ©®○◯●◉◎@¤][^\\w\\s]{0,2}\\s*(?=\\(?[A-Za-z]\\s?[.)])|[CDGU](?=[A-Z][.)]\\s)|[^\\w\\s]{1,3}\\s*|[(\\[]\\s*[)\\]]\\s*)?';
// OCR sometimes reads the period after the letter as a comma ("A, Aspirin")
const CHOICE_RE = new RegExp(`^${RADIO}(?:\\(([A-Za-z0])\\)|([A-Za-z0])\\s?[.):]|([A-Z]),(?=\\s))(?:\\s+|$)(.*)$`);
const START_RES = [/^(?:(?:[^\w\s]{1,3}|[^\w\s]?[IlXx|✓✗][^\w\s]?)\s*(?=\d))?(?:Q(?:uestion)?\s*#?\s*)?(\d{1,3})\s*(?:[.):]|,(?=\s+[A-Z]))\s*(\S.*)?$/i, /^Question\s*#?\s*(\d{1,3})\b(.*)$/i, /^Q\s*(\d{1,3})\b(.*)$/, /^(?:Case|Item|Problem)\s*#?\s*(\d{1,3})\s*(?:\([^)]{0,20}\))?\s*[:.)]\s*(\S.*)?$/i];

export function matchChoiceLabel(text: string): { letter: string; rest: string } | null {
  const m = CHOICE_RE.exec(text.trim());
  if (!m) return null;
  // OCR reads the letter O as a zero
  const letter = (m[1] ?? m[2] ?? m[3]).toUpperCase().replace('0', 'O');
  return { letter, rest: (m[4] ?? '').trim() };
}

// junk in front: symbols, or the letters/digits a radio circle is misread as ("JE)", "lC)")
const GLUED_LABEL = /^(?:[^A-Za-z0-9\s]|[IlJ1|]){1,3}\(?([A-Z])([.)])$/;
const PURE_LABEL = /^\(?[A-Z][.)]$/;

/**
 * Clean OCR words before use. Screenshots of a test screen put a radio circle in front of every choice letter; OCR
 * reads it as junk glued to the label ("~'D)") or as a separate token ("~", "1", "A"), and the label's confidence
 * collapses, so a plain confidence filter throws the label away and the choice disappears.
 *  - junk glued in front of a label is cut off ("~'D)" → "D)", box trimmed from the left)
 *  - labels are kept at any confidence; other words need the usual confidence
 *  - a short token right before a label at the start of a line (the circle itself) is dropped
 */
/**
 * Vertical strips (a screenshot's question list down the side, icons) are sometimes read as "words" many lines tall.
 * One such box joins every line it crosses into one, scrambling the text: drop boxes far taller than the usual line
 * and taller than they are wide.
 */
export function dropTallJunk(words: Word[]): Word[] {
  if (words.length < 10) return words;
  const hs = words.map((w) => w.h).sort((a, b) => a - b);
  const med = hs[Math.floor(hs.length / 2)];
  return words.filter((w) => !(w.h > Math.max(med * 4, 0.05) && w.h > w.w * 1.5));
}

export function tidyOcrWords(ws: Word[]): Word[] {
  const fixed = ws.map((w) => {
    const m = GLUED_LABEL.exec(w.t);
    if (!m) return w;
    const t = m[1] + m[2];
    const cut = (w.t.length - t.length) / w.t.length;
    return { ...w, t, x: w.x + w.w * cut, w: w.w * (1 - cut), c: Math.max(w.c, 40) };
  });
  const kept = fixed.filter((w) => PURE_LABEL.test(w.t) || w.c >= 35 || (w.t.length > 1 && w.c >= 20));
  const sameLine = (a: Word, b: Word) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > Math.min(a.h, b.h) * 0.5;
  return kept.filter((w) => {
    if (w.t.length > 2 || PURE_LABEL.test(w.t)) return true;
    // the next word to the right on this line
    let next: Word | null = null;
    for (const o of kept) if (o !== w && o.x > w.x && sameLine(o, w) && (!next || o.x < next.x)) next = o;
    if (!next || !PURE_LABEL.test(next.t) || next.x - (w.x + w.w) > next.h * 2.5) return true;
    // only when nothing stands to its left on the line (it starts the line)
    return kept.some((o) => o !== w && o.x + o.w <= w.x && sameLine(o, w) && w.x - (o.x + o.w) < w.h * 3);
  });
}

export function matchQuestionStart(text: string): number | null {
  // OCR often reads 1 as l, I or |, and 0 as O, in a number at the start of a line
  // a check mark or flag in front of the number read as a letter or digit ("1 44. Item 1 of 2", "Vv 7. A …")
  const t = text.trim().replace(/^[1lI|vVxXyY¥4*+]{1,2}\s+(?=\d{1,3}[.)]\s)/, '').replace(/^((?:[^\w\s]{1,3}|[^\w\s]?[IlXx|✓✗][^\w\s]?)\s+)?([\dlI|O]{1,3})(?=[.),]\s)/, (_m, pre: string | undefined, num: string) => (/\d/.test(num) || num.length === 1 ? (pre ?? '') + num.replace(/[lI|]/g, '1').replace(/O/g, '0') : _m));
  for (const re of START_RES) {
    const m = re.exec(t);
    if (m) {
      const n = parseInt(m[1], 10);
      // "1. A) …" is a choice line, "12.5 mg" is a number
      if (/^(?:[^\w\s]{1,3}\s*)?\d{1,3}\.\d/.test(t)) return null;
      return n >= 1 ? n : null;
    }
  }
  return null;
}

export interface PageLines {
  page: number;
  words: Word[];
  lines: Line[];
  /** left edge of each column (fraction of page width) */
  colLeft: number[];
  colRight: number[];
  /** content area of the page (auto-crop), if known */
  content: Rect | null;
  /** text of the lines above the content area (toolbars), for "Item N of M" */
  header?: string;
  /** share of the page height with ink (pictures count), if known */
  ink?: number;
}

function itemHint(p: PageLines): RegExpExecArray | null {
  return p.lines.map((l) => ITEM_OF_RE.exec(l.text)).find(Boolean) ?? (p.header ? ITEM_OF_RE.exec(p.header) : null);
}

export function pageLines(page: number, words: Word[], content: Rect | null = null): PageLines {
  const all = buildLines(words);
  const lines = all.filter((l) => !content || inside(l, content, 0.5));
  // page furniture above the content area (a screenshot's toolbar): kept only to read "Item N of M" from it
  const header = content ? all.filter((l) => l.y + l.h / 2 < content.y).map((l) => l.text).join(' | ') : '';
  const cols = new Map<number, { l: number; r: number }>();
  for (const l of lines) {
    const c = cols.get(l.column) ?? { l: 1, r: 0 };
    c.l = Math.min(c.l, l.x);
    c.r = Math.max(c.r, l.x + l.w);
    cols.set(l.column, c);
  }
  const n = Math.max(0, ...lines.map((l) => l.column + 1));
  const colLeft = Array.from({ length: n }, (_, i) => cols.get(i)?.l ?? 0);
  const colRight = Array.from({ length: n }, (_, i) => cols.get(i)?.r ?? 1);
  return { page, words, lines, colLeft, colRight, content, header };
}

function inside(r: Rect, c: Rect, frac: number): boolean {
  const cx = r.x + r.w * frac;
  const cy = r.y + r.h / 2;
  return cx >= c.x && cx <= c.x + c.w && cy >= c.y && cy <= c.y + c.h;
}

/** Reading-order sort of words (column, line, x); stored this way so word ranges map to text order. */
export function readingOrder(words: Word[]): Word[] {
  return buildLines(words).flatMap((l) => l.idx.map((i) => words[i]));
}

// --------------------------------------------------------------------------- choices
export interface ChoiceDetection {
  choices: ChoiceRegion[];
  texts: { letter: string; text: string }[];
  confidence: number;
}

/**
 * Find the answer choices among the lines of one question region.
 * Rules: a run of choice lines lettered A, B, C… in order, top to bottom, with left-aligned labels.
 * The last such run in the region wins (choices come after the stem).
 */
/**
 * Choices set in two side-by-side columns ("A) … G) …" on one text line): split each such line into a left and a
 * right part so both columns are found. Right parts get their own column number.
 */
function splitChoiceColumns(lines: Line[], words: Word[]): Line[] {
  const label = /^(?:\(?[A-Za-z0]\)|[A-Za-z0][.)]|[1l|]\))$/;
  const radio = /^[O0oQ©®○◯●◉◎@¤]$/;
  const out: Line[] = [];
  for (const l of lines) {
    if (!matchChoiceLabel(l.text) || l.idx.length < 4) {
      out.push({ ...l, column: l.column * 2 });
      continue;
    }
    let cut = -1;
    for (let k = 2; k < l.idx.length; k++) {
      const w = words[l.idx[k]];
      const prev = words[l.idx[k - 1]];
      if (!label.test(w.t)) continue;
      const gap = w.x - (prev.x + prev.w);
      const afterRadio = radio.test(prev.t) && k - 1 >= 2;
      if (gap > 0.03 || afterRadio) {
        cut = afterRadio ? k - 1 : k;
        break;
      }
    }
    if (cut < 0) {
      out.push({ ...l, column: l.column * 2 });
      continue;
    }
    const part = (idx: number[], column: number): Line => {
      const ws = idx.map((i) => words[i]);
      const x = Math.min(...ws.map((w) => w.x));
      const y = Math.min(...ws.map((w) => w.y));
      return { text: ws.map((w) => w.t).join(' '), idx, x, y, w: Math.max(...ws.map((w) => w.x + w.w)) - x, h: Math.max(...ws.map((w) => w.y + w.h)) - y, column, conf: Math.min(...ws.map((w) => w.c)) / 100 };
    };
    out.push(part(l.idx.slice(0, cut), l.column * 2), part(l.idx.slice(cut), l.column * 2 + 1));
  }
  return out;
}

export function detectChoices(lines: Line[], page: number, region: Rect | null = null, words?: Word[], radios?: Rect[]): ChoiceDetection {
  const ls = (words ? splitChoiceColumns(lines, words) : lines).filter((l) => !region || inside(l, region, 0.02)).sort((a, b) => a.column - b.column || a.y - b.y);
  // OCR reads the label "I)" as "1)", "l)" or "|)": counted as I only where the run expects I (see below)
  const iLike = (t: string) => {
    const m = /^(?:[^\w\s]{1,3}\s*)?[1l|][.)]\s+(\S.*)$/.exec(t.trim());
    return m ? { letter: 'I', rest: m[1], iLike: true } : null;
  };
  // a radio circle read as a label in front of the real one ("J) E) No further management")
  const doubled = (t: string) => {
    const m = /^(?:\S{1,2}[)\]]\s+|\(?[O0o©®]\(?)([A-Z])[.)]\s+(\S.*)$/.exec(t.trim());
    return m ? { letter: m[1], rest: m[2] } : null;
  };
  const cands = ls.map((l, i) => ({ i, l, m: doubled(l.text) ?? matchChoiceLabel(l.text) ?? iLike(l.text) })).filter((c) => c.m);
  let best: typeof cands = [];
  for (let s = 0; s < cands.length; s++) {
    if (cands[s].m!.letter !== 'A') continue;
    const run = [cands[s]];
    for (let k = s + 1; k < cands.length; k++) {
      const prev = run[run.length - 1];
      const c = cands[k];
      const want = LETTERS[run.length];
      if ((c.m as { iLike?: boolean }).iLike && want !== 'I') continue;
      if (c.m!.letter !== want) {
        if (c.m!.letter === 'A') break;
        // one label unreadable (OCR): a line between, aligned with the other labels, is that choice
        if (c.m!.letter === LETTERS[run.length + 1]) {
          const colFirst0 = run.find((r) => r.l.column === c.l.column);
          const gap = ls.slice(prev.i + 1, c.i).find((l) => l.column === c.l.column && colFirst0 && Math.abs(l.x - colFirst0.l.x) < 0.03);
          if (gap) {
            run.push({ i: ls.indexOf(gap), l: gap, m: { letter: want, rest: gap.text.replace(/^\S{1,4}\s+/, '') }, inferred: true } as (typeof cands)[number]);
          } else continue;
        } else continue; // a stray line (e.g. continuation) that happens to look like a label
      }
      const sameCol = c.l.column === prev.l.column;
      // labels line up with the first label in the same column
      const colFirst = run.find((r) => r.l.column === c.l.column) ?? c;
      const aligned = Math.abs(c.l.x - colFirst.l.x) < 0.035 || !sameCol;
      const below = !sameCol || c.l.y > prev.l.y + prev.l.h * 0.5;
      // choices are close together: a big gap means it is something else
      const gapOk = !sameCol || c.l.y - (prev.l.y + prev.l.h) < Math.max(0.12, prev.l.h * 8);
      if (!aligned || !below || !gapOk) break;
      run.push(c);
    }
    if (run.length >= 2 && run.length >= best.length * 0.6) best = run;
  }
  if (best.length < 2) {
    // the "A)" label lost to OCR: a run from B whose line above lines up (one choice-step up) starts with A
    const runB = bestRunFromB(cands, ls);
    if (runB) best = runB;
  }
  if (best.length < 2) return { choices: [], texts: [], confidence: 0 };
  extendLostLastLabel(best, ls);

  const choices: ChoiceRegion[] = [];
  const texts: { letter: string; text: string }[] = [];
  const lineH = median(best.map((c) => c.l.h));
  best.forEach((c, k) => {
    const next = best[k + 1];
    const labelX = c.l.x;
    // continuation lines: indented under the label, before the next choice
    const members = [c.l];
    for (let j = c.i + 1; j < ls.length; j++) {
      const l = ls[j];
      if (next && j >= next.i) break;
      if (l.column !== c.l.column) break;
      const last = members[members.length - 1];
      if (l.y - (last.y + last.h) > lineH * 1.1) break;
      if (l.x < labelX + 0.004) break;
      members.push(l);
    }
    const top = c.l.y - lineH * 0.22;
    const bottom = Math.max(...members.map((m) => m.y + m.h)) + lineH * 0.22;
    const right = Math.max(...members.map((m) => m.x + m.w));
    const reg: ChoiceRegion = { letter: c.m!.letter, page, x: labelX - 0.004, y: top, w: right - labelX + 0.012, h: bottom - top };
    // the page's own radio circle (OCR reads it as "O", "©", …): our selection is drawn on top of it
    const first = words && c.l.idx.length > 1 ? words[c.l.idx[0]] : undefined;
    if (first && /^[O0oQ©®○◯●◉◎@¤]$/.test(first.t) && first.w < lineH * 2.2) {
      const size = Math.max(first.w, first.h * 0.8);
      reg.radio = { x: first.x + first.w / 2 - size / 2, y: first.y + first.h / 2 - size / 2, w: size, h: size };
      reg.x = Math.min(reg.x, first.x - 0.004);
      reg.w = right - reg.x + 0.012;
    }
    // a circle found in the page pixels beats an OCR guess: same line, just left of the label
    const pix = radios?.filter((r) => r.y + r.h / 2 >= c.l.y - lineH * 0.2 && r.y + r.h / 2 <= c.l.y + lineH * 1.2 && r.x + r.w / 2 < labelX + lineH * 1.2 && r.x + r.w / 2 > labelX - lineH * 3).sort((a, b) => b.x - a.x)[0];
    if (pix) {
      reg.radio = pix;
      reg.x = Math.min(reg.x, pix.x - 0.004);
      reg.w = right - reg.x + 0.012;
    }
    choices.push(reg);
    texts.push({ letter: c.m!.letter, text: [c.m!.rest, ...members.slice(1).map((m) => m.text)].join(' ').trim() });
  });
  // one circle measured unlike the rest (merged with a neighbouring mark, or guessed from an OCR glyph, which is square
  // in page fractions and so too wide on a landscape page): give it the set's usual size, in the set's column
  const rs = choices.filter((c) => c.radio).map((c) => c.radio!);
  if (rs.length >= 2) {
    const uw = median(rs.map((r) => r.w));
    const uh = median(rs.map((r) => r.h));
    const ucx = median(rs.map((r) => r.x + r.w / 2));
    for (const c of choices) {
      const r = c.radio;
      if (!r) continue;
      const off = (v: number, u: number) => v > u * 1.25 || v < u * 0.75;
      if (!off(r.w, uw) && !off(r.h, uh)) continue;
      const cx = Math.abs(r.x + r.w / 2 - ucx) < 0.02 ? ucx : r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      c.radio = { x: cx - uw / 2, y: cy - uh / 2, w: uw, h: uh };
    }
  }
  // regions must not overlap; trim to the midpoint if they do
  for (let k = 0; k + 1 < choices.length; k++) {
    const a = choices[k];
    const b = choices[k + 1];
    if (a.page === b.page && Math.abs(a.x - b.x) < 0.05 && a.y + a.h > b.y) {
      const mid = (a.y + a.h + b.y) / 2;
      a.h = mid - a.y;
      b.h = b.y + b.h - mid;
      b.y = mid;
    }
  }
  // OCR confidence of the label lines (mean, so one smudged line does not sink a clean set)
  const conf = best.reduce((sum, c) => sum + c.l.conf, 0) / best.length;
  let confidence = best.length >= 3 ? 0.95 : 0.75;
  if (conf < 0.5) confidence -= 0.25;
  else if (conf < 0.7) confidence -= 0.1;
  confidence -= Math.min(0.3, 0.1 * texts.filter((t) => !t.text).length);
  confidence -= 0.1 * best.filter((c) => (c as { inferred?: boolean }).inferred).length;
  return { choices, texts, confidence: Math.max(0, confidence) };
}

function bestRunFromB<T extends { i: number; l: Line; m: { letter: string; rest: string } | null }>(cands: T[], ls: Line[]): T[] | null {
  for (let s = 0; s < cands.length; s++) {
    if (cands[s].m!.letter !== 'B') continue;
    const run = [cands[s]];
    for (let k = s + 1; k < cands.length && run.length < 9; k++) {
      const c = cands[k];
      const prev = run[run.length - 1];
      if (c.m!.letter !== LETTERS[run.length + 1] || c.l.column !== prev.l.column || Math.abs(c.l.x - run[0].l.x) > 0.035) break;
      run.push(c);
    }
    if (run.length < 3) continue;
    const step = median(run.slice(1).map((c, k) => c.l.y - run[k].l.y));
    const b = run[0].l;
    const above = ls.slice(0, run[0].i).reverse().find((l) => l.column === b.column);
    if (!above) continue;
    const dy = b.y - above.y;
    if (dy < step * 0.75 || dy > step * 1.3 || above.x < b.x - 0.01 || above.x > b.x + 0.035) continue;
    const t = above.text.trim();
    if (t.length > 160 || /\?\s*$/.test(t)) continue;
    const rest = above.x - b.x < 0.008 ? t.replace(/^\S{1,3}\s*/, '') : t;
    return [{ i: ls.indexOf(above), l: above, m: { letter: 'A', rest }, inferred: true } as unknown as T, ...run];
  }
  return null;
}

/**
 * The last choice's label lost to OCR ("E)" dropped, or read as "F\\"): the next line, one choice-step below the last
 * choice and lined up with the labels or with the choice text, is the next choice. Needs a clear step between
 * choices (bigger than a wrapped line) so a choice's second line is never taken for a new choice.
 */
function extendLostLastLabel(best: { i: number; l: Line; m: { letter: string; rest: string } | null }[], ls: Line[]): void {
  if (best.length < 3 || best.length >= 10) return;
  const last = best[best.length - 1];
  const sameCol = best.filter((c) => c.l.column === last.l.column);
  if (sameCol.length < 3) return;
  const steps = sameCol.slice(1).map((c, k) => c.l.y - sameCol[k].l.y);
  const step = median(steps);
  const lineH = median(sameCol.map((c) => c.l.h));
  if (step < lineH * 1.6 || Math.max(...steps) > step * 1.4 || Math.min(...steps) < step * 0.7) return;
  const l = ls[last.i + 1];
  if (!l || l.column !== last.l.column) return;
  const dy = l.y - last.l.y;
  if (dy < step * 0.75 || dy > step * 1.3) return;
  const labelX = median(sameCol.map((c) => c.l.x));
  if (l.x < labelX - 0.01 || l.x > labelX + 0.035) return;
  const t = l.text.trim();
  if (t.length > 160 || t.length < 2 || ANSWER_RE.test(t) || /proceed|correct|answer|item \d/i.test(t)) return;
  // a line of its own that is a full sentence ending the stem is not a choice; choices rarely end with "?"
  if (/\?\s*$/.test(t)) return;
  const rest = l.x - labelX < 0.008 ? t.replace(/^\S{1,3}\s*/, '') : t;
  best.push({ i: last.i + 1, l, m: { letter: LETTERS[best.length], rest }, inferred: true } as (typeof best)[number]);
}

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)] ?? 0.02;
}

// --------------------------------------------------------------------------- layout
export interface DetectedSegment {
  page: number;
  rect: Rect | undefined;
}
export interface DetectedQuestion {
  number: number;
  segments: DetectedSegment[];
  /** "Answer: C" found after the question */
  inlineAnswer?: string;
  inlineExplanation?: string;
  /** the answer choices repeated at the start of the explanation, where the right one is marked (shaded) */
  answerList?: { page: number; choices: ChoiceRegion[] };
}

export interface LayoutResult {
  questions: DetectedQuestion[];
  /** fraction of text pages that got a question start (how sure we are) */
  confidence: number;
  multiPerPage: boolean;
}

interface Start {
  page: number;
  column: number;
  y: number;
  n: number;
  hint: boolean;
}

/**
 * Work out which part of which page belongs to which question, by reading question numbers in sequence.
 * Pages with text but no new question continue the previous question (multi-page questions).
 */
export function detectLayout(pages: PageLines[], opts: { inlineAnswers?: boolean } = {}): LayoutResult {
  // 1. candidates on every page: numbered lines at the left margin, "Item N of M" headers, and pages that
  //    hold a full set of choices (a question whose number could not be read)
  interface Cand {
    page: number;
    column: number;
    y: number;
    n: number | null;
    kind: 'num' | 'hint' | 'choices';
    /** a number alone on its line above the stem ("18"): could also be a page number, so it scores a little less */
    bare?: boolean;
  }
  const perPage: Cand[][] = [];
  let textPages = 0;
  for (const p of pages) {
    const cands: Cand[] = [];
    if (p.lines.length >= 1) {
      textPages++;
      const ordered = [...p.lines].sort((a, b) => a.column - b.column || a.y - b.y);
      for (let li = 0; li < ordered.length; li++) {
        const l = ordered[li];
        if (l.x > (p.colLeft[l.column] ?? 0) + 0.06) continue;
        const n = matchQuestionStart(l.text);
        if (n != null) {
          cands.push({ page: p.page, column: l.column, y: l.y, n, kind: 'num' });
          continue;
        }
        const bare = /^(\d{1,3})$/.exec(l.text.trim());
        const below = ordered[li + 1];
        if (bare && below && below.column === l.column && below.y - (l.y + l.h) < l.h * 2 && below.text.length > 30 && /^[A-Z]/.test(below.text))
          cands.push({ page: p.page, column: l.column, y: l.y, n: parseInt(bare[1], 10), kind: 'num', bare: true });
      }
      const top = Math.min(...p.lines.map((l) => l.y));
      const hint = itemHint(p);
      if (hint) {
        cands.push({ page: p.page, column: 0, y: top, n: parseInt(hint[1], 10), kind: 'hint' });
        // "item20of50" may be item 2 (see hintNumber): offer both readings, the numbering decides
        const n = parseInt(hint[1], 10);
        if (n >= 10 && n % 10 === 0) cands.push({ page: p.page, column: 0, y: top, n: n / 10, kind: 'hint' });
      }
      if (detectChoices(p.lines, p.page, null, p.words).choices.length >= 3) cands.push({ page: p.page, column: 0, y: top, n: null, kind: 'choices' });
    }
    perPage.push(cands);
  }

  // 2. the best numbering: 1, 2, 3… in page order, allowing an unreadable number now and then.
  //    Dynamic programming over (page, last number) so one stray "1." can never derail the rest.
  // fresh: the current question started on a page with no choices (its stem) and has not shown its choices yet
  type State = { score: number; prev: State | null; starts: Start[]; last: number; qChoices: boolean; fresh?: boolean };
  // qChoices: the current question already showed its answer choices, so a new set of choices means a new question
  let states = new Map<string, State>([['0:1', { score: 0, prev: null, starts: [], last: 0, qChoices: true }]]);
  // when the questions are numbered, a set of choices with no number (an explanation that repeats the choices)
  // must not count as a new question; it may still stand in for a number that could not be read
  const numberedPages = perPage.filter((cs) => cs.some((c) => c.kind === 'num')).length;
  const unnumbered = numberedPages < Math.max(3, textPages * 0.15);
  // "Item N of 50" headers give the number of questions: an unnumbered start never goes past it
  const totals = new Map<number, number>();
  for (const p of pages) {
    const t = itemHint(p)?.[2];
    if (t) totals.set(Number(t), (totals.get(Number(t)) ?? 0) + 1);
  }
  const topTotal = [...totals.entries()].sort((a, b) => b[1] - a[1])[0];
  const maxN = topTotal && topTotal[1] >= 3 && topTotal[1] >= pages.length * 0.2 ? topTotal[0] : Infinity;
  const choiceStartScore = unnumbered ? 0.8 : 0.3;
  // screenshots with no question numbers at all and no explanations in between: a page with no choices after a
  // complete question is the next question's stem
  const stemPages = !opts.inlineAnswers && numberedPages <= textPages * 0.05 && textPages >= 6;
  for (let pi = 0; pi < pages.length; pi++) {
    const cands = perPage[pi];
    const pageChoices = cands.some((c) => c.kind === 'choices');
    const next = new Map<string, State>();
    const keep = (st: State) => {
      const k = `${st.last}:${st.qChoices ? 1 : 0}`;
      const cur = next.get(k);
      if (!cur || st.score > cur.score) next.set(k, st);
    };
    for (const st of states.values()) {
      // the last page of a two-part set shows both items again ("25. Item 1 of 2", "26. Item 2 of 2"): the current
      // question's number followed by the next one confirms that this path's numbering is right
      const nums = cands.filter((c) => c.kind === 'num').map((c) => c.n);
      const at = nums.indexOf(st.last);
      const repeat = st.last > 0 && at >= 0 && nums.indexOf(st.last + 1) > at ? 0.9 : 0;
      // a question that started on its stem page shows its choices on this page: that is the expected shape
      const shape = st.fresh && pageChoices ? 0.15 : 0;
      // A: this page starts no question (it continues the current one)
      keep({ ...st, score: st.score + repeat + shape, prev: st, starts: [], qChoices: st.qChoices || pageChoices, fresh: st.fresh && !pageChoices });
      // B: numbered starts on this page in reading order: last+1, last+2, …
      let last = st.last;
      const taken: Start[] = [];
      let score = st.score + repeat;
      for (const c of cands) {
        if (c.kind !== 'num') continue;
        if (c.n === last + 1) {
          taken.push({ page: c.page, column: c.column, y: c.y, n: c.n, hint: false });
          last = c.n;
          // a hair more for earlier pages: when a number is printed on two pages (a two-part item repeats the first
          // part), the question starts where it first appears
          score += (c.bare ? 0.8 : 1) - pi * 1e-6;
        } else if (c.n === last + 2 && taken.length === 0) {
          // one question number was unreadable (it is counted, but scores less)
          taken.push({ page: c.page, column: c.column, y: c.y, n: c.n, hint: false });
          last = c.n;
          score += 0.4;
        } else if (c.n != null && c.n > last + 2 && c.n <= last + 6 && taken.length === 0) {
          // several numbers in a row were unreadable: re-sync (barely scores, so stray numbers do not win)
          taken.push({ page: c.page, column: c.column, y: c.y, n: c.n, hint: false });
          last = c.n;
          score += 0.1;
        }
      }
      if (taken.length) keep({ score, prev: st, starts: taken, last, qChoices: pageChoices });
      // a page that prints the current question's number again continues it: no unnumbered start here
      const repeatsCurrent = cands.some((c) => c.kind === 'num' && c.n === st.last);
      // a number in sequence beats a header; a skipped or re-synced number does not (the header may be right)
      if (taken.length && taken[0].n === st.last + 1) continue;
      // C: an "Item N of M" header starts the next question
      const hint = cands.find((c) => c.kind === 'hint' && c.n === st.last + 1);
      if (hint) keep({ score: st.score + 0.9, prev: st, starts: [{ page: hint.page, column: 0, y: hint.y, n: st.last + 1, hint: true }], last: st.last + 1, qChoices: pageChoices });
      // D: a new full set of choices after the current question already had its choices (unnumbered screenshots)
      const ch = cands.find((c) => c.kind === 'choices');
      if (ch && st.qChoices && !taken.length && st.last < maxN) keep({ score: st.score + choiceStartScore, prev: st, starts: [{ page: ch.page, column: 0, y: ch.y, n: st.last + 1, hint: true }], last: st.last + 1, qChoices: true });
      // E: unnumbered screenshots: a page of text with no choices after a question that showed its choices is the
      // next question's stem (its choices follow on the next page)
      if (!ch && st.qChoices && stemPages && !repeatsCurrent && !taken.length && st.last < maxN && pages[pi].lines.length >= 3) {
        const top = Math.min(...pages[pi].lines.map((l) => l.y));
        keep({ score: st.score + 0.2, prev: st, starts: [{ page: pages[pi].page, column: 0, y: top, n: st.last + 1, hint: true }], last: st.last + 1, qChoices: false, fresh: true });
      }
    }
    // keep the state space small
    states = new Map([...next.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 60));
  }
  const best = [...states.values()].sort((a, b) => b.score - a.score || b.last - a.last)[0];
  const starts: Start[] = [];
  const pageStarts = new Map<number, Start[]>();
  for (let st: State | null = best; st; st = st.prev) {
    if (st.starts.length) {
      starts.unshift(...st.starts);
      pageStarts.set(st.starts[0].page, st.starts);
    }
  }
  if (starts.length === 0) return { questions: [], confidence: 0, multiPerPage: false };

  const byPage = new Map(pages.map((p) => [p.page, p]));
  const questions: DetectedQuestion[] = [];
  const st: { cur: DetectedQuestion | null } = { cur: null };
  let multi = false;
  const PAD = 0.008;
  for (const p of pages) {
    const ps = (pageStarts.get(p.page) ?? []).sort((a, b) => a.column - b.column || a.y - b.y);
    if (ps.length > 1) multi = true;
    const top = p.content?.y ?? 0;
    const bottom = p.content ? p.content.y + p.content.h : 1;
    // one question starting at the left of the page: use the whole width (labels in a picture beside the text, such
    // as ECG leads, can look like extra columns)
    const ncols = ps.length === 1 && ps[0].column === 0 ? 1 : Math.max(1, p.colLeft.length);
    const colRect = (c: number, y0: number, y1: number): Rect => {
      // whole width when the page has one column, else that column's extent
      if (ncols === 1) {
        const x0 = p.content?.x ?? 0;
        const x1 = p.content ? p.content.x + p.content.w : 1;
        return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
      const l = Math.max(0, p.colLeft[c] - 0.015);
      const r = Math.min(1, (p.colRight[c] ?? 1) + 0.015);
      return { x: l, y: y0, w: r - l, h: y1 - y0 };
    };
    if (!ps.length) {
      // a page with no new question continues the current one, also when it holds only a picture (an x-ray page)
      if (st.cur && (p.lines.length >= 1 || (p.ink ?? 0) > 0.05)) st.cur.segments.push({ page: p.page, rect: undefined });
      continue;
    }
    for (let c = 0; c < ncols; c++) {
      const inCol = ncols === 1 ? ps : ps.filter((s) => s.column === c);
      const colTop = Math.min(...p.lines.filter((l) => l.column === c).map((l) => l.y), bottom);
      // part of the column before its first start continues the previous question
      const first = inCol[0];
      // text above the first new question continues the previous one; pictures with no text above it belong to
      // the new question (exhibits are often placed above the stem) and must never be cut off
      // (labels inside a picture, like ECG leads or "R" / "L", are not text of the previous question: that needs a
      // sentence, a question mark or an answer choice)
      // a page whose own "Item N of M" header names the question starting on it belongs wholly to that question
      const pageHint = itemHint(p);
      const ownPage = !!first && !!pageHint && parseInt(pageHint[1], 10) === first.n;
      const textAbove = first && !ownPage
        ? p.lines.filter((l) => (ncols === 1 || l.column === c) && l.y + l.h <= first.y - 0.004).filter((l, _, all) => all.length > 6 || l.text.trim().split(/\s+/).length >= 5 || /\?\s*$/.test(l.text) || !!matchChoiceLabel(l.text))
        : [];
      // numbering starts at 2 with real text above it: question 1 is there, its number unreadable (a small picture
      // of the question, a smudge). Without it every later question would be numbered one too low.
      if (!st.cur && first && first.n === 2 && questions.length === 0 && textAbove.length >= 2) {
        st.cur = { number: 1, segments: [] };
        questions.push(st.cur);
      }
      if (st.cur && (!first || textAbove.length > 0)) {
        const y1 = first ? first.y - PAD : bottom;
        if (y1 - colTop > 0.01) st.cur.segments.push({ page: p.page, rect: clampRect(colRect(c, Math.max(top, colTop - PAD), y1)) });
      }
      inCol.forEach((s, k) => {
        const next = inCol[k + 1];
        const y0 = k === 0 && textAbove.length === 0 ? top : Math.max(top, s.y - PAD);
        const y1 = next ? next.y - PAD : bottom;
        st.cur = { number: s.n, segments: [{ page: p.page, rect: clampRect(colRect(c, y0, y1)) }] };
        questions.push(st.cur);
      });
      if (ncols === 1) break;
    }
  }
  // a question that fills its whole page needs no rectangle: the page crop applies
  for (const q of questions) {
    for (const s of q.segments) {
      const p = byPage.get(s.page);
      if (!s.rect || !p) continue;
      const starts = pageStarts.get(s.page) ?? [];
      const onlyThis = starts.length <= 1 && (p.colLeft.length <= 1 || starts.every((x) => x.column === 0));
      const startsAtTop = s.rect.y <= (p.content?.y ?? 0) + 0.05 || p.lines.every((l) => l.y >= s.rect!.y - 0.01);
      const reachesBottom = s.rect.y + s.rect.h >= (p.content ? p.content.y + p.content.h : 1) - 0.01;
      if (onlyThis && startsAtTop && reachesBottom) s.rect = undefined;
    }
  }

  moveSharedLeadIns(questions, byPage);
  if (opts.inlineAnswers) applyInlineAnswers(questions, byPage);
  const pagesWithStart = pageStarts.size;
  return { questions, confidence: textPages ? pagesWithStart / textPages : 0, multiPerPage: multi };
}

/** "The following vignette applies to the next 2 items", "Questions 40 and 41 refer to the following". */
export const LEAD_IN_RE = /^(?:\W{0,3})(?:the\s+)?following\s+(?:vignette|passage|case|information|scenario|stem|description)s?\s+(?:applies|apply|relates?|refers?|is\s+for)\s+(?:to\s+)?(?:the\s+)?next\s+(?:\d+|two|three|four|five)\s+(?:items|questions)|^(?:\W{0,3})questions?\s+\d{1,3}\s*(?:and|-|–|through|to)\s*\d{1,3}\s+(?:refer|are\s+based|relate)|^(?:\W{0,3})(?:the\s+)?(?:response|answer)\s+options\s+for\s+the\s+next\s+(?:\d+|two|three|four|five)\s+items|^(?:\W{0,3})for\s+each\s+(?:patient|child|woman|man|person|item|question|description)\b.{0,80}?\bselect\s+the\b/i;

/**
 * A shared vignette introduced at the end of one question ("The following vignette applies to the next 2 items")
 * belongs to the question after it: move that part of the page to the start of the next question.
 */
function moveSharedLeadIns(questions: DetectedQuestion[], byPage: Map<number, PageLines>) {
  for (let qi = 0; qi + 1 < questions.length; qi++) {
    const q = questions[qi];
    for (let si = 0; si < q.segments.length; si++) {
      const s = q.segments[si];
      const p = byPage.get(s.page);
      if (!p) continue;
      const area = s.rect ?? p.content ?? { x: 0, y: 0, w: 1, h: 1 };
      // a lead-in at the very top of a later page (a matching set's shared option list above the next stem) takes
      // the whole segment with it; on the question's first page it must be below the question's own start
      const minY = si === 0 ? area.y + 0.03 : area.y - 0.01;
      const lead = p.lines.find((l) => LEAD_IN_RE.test(l.text) && l.y > minY && l.y < area.y + area.h - 0.02 && l.x + l.w / 2 > area.x && l.x + l.w / 2 < area.x + area.w);
      if (!lead) continue;
      if (si > 0 && lead.y - area.y < 0.03) {
        questions[qi + 1].segments = [...q.segments.slice(si), ...questions[qi + 1].segments];
        q.segments = q.segments.slice(0, si);
        break;
      }
      const cut = lead.y - 0.008;
      const moved: DetectedSegment[] = [{ page: s.page, rect: clampRect({ x: area.x, y: cut, w: area.w, h: area.y + area.h - cut }) }, ...q.segments.slice(si + 1)];
      s.rect = clampRect({ ...area, h: cut - area.y });
      q.segments = q.segments.slice(0, si + 1);
      questions[qi + 1].segments = [...moved, ...questions[qi + 1].segments];
      break;
    }
  }
}

function clampRect(r: Rect): Rect {
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  return { x, y, w: Math.min(1, r.x + r.w) - x, h: Math.min(1, r.y + r.h) - y };
}

/** Find "Answer: C" in each question, take it as the key, and cut it (and what follows) out of the visible question. */
function applyInlineAnswers(questions: DetectedQuestion[], byPage: Map<number, PageLines>) {
  for (const q of questions) {
    let found = false;
    const expl: string[] = [];
    const keep: DetectedSegment[] = [];
    for (const s of q.segments) {
      const p = byPage.get(s.page);
      if (!p) {
        keep.push(s);
        continue;
      }
      if (found) {
        // whole segment is explanation
        for (const l of linesIn(p, s.rect)) expl.push(l.text);
        continue;
      }
      const ls = linesIn(p, s.rect);
      const idx = ls.findIndex((l) => {
        const m = ANSWER_RE.exec(l.text.trim());
        return !!m && m[1] === m[1].toUpperCase();
      });
      if (idx < 0) {
        keep.push(s);
        continue;
      }
      found = true;
      const m = ANSWER_RE.exec(ls[idx].text.trim())!;
      q.inlineAnswer = m[1].toUpperCase();
      if (m[2]) expl.push(m[2]);
      for (const l of ls.slice(idx + 1)) expl.push(l.text);
      const base = s.rect ?? p.content ?? { x: 0, y: 0, w: 1, h: 1 };
      const cut = ls[idx].y - 0.006;
      if (cut - base.y > 0.02) keep.push({ page: s.page, rect: { ...base, h: cut - base.y } });
    }
    if (found) {
      q.segments = keep.length ? keep : q.segments.slice(0, 1);
      q.inlineExplanation = expl.join('\n').replace(/\n(?=[a-z])/g, ' ').trim();
    } else splitAtRepeatedChoices(q, byPage);
  }
}

/**
 * Explanations that start by repeating the answer choices with the right one shaded (no "Answer: C" text): the
 * question ends where its choice list starts again (A after the first list ran A, B…); that repeated list is kept
 * so the shading can be read from the page pixels.
 */
function splitAtRepeatedChoices(q: DetectedQuestion, byPage: Map<number, PageLines>) {
  const lines: { s: DetectedSegment; l: Line; p: PageLines }[] = [];
  for (const s of q.segments) {
    const p = byPage.get(s.page);
    // (page furniture at the very top or bottom edge, like a link printed on every page, is not part of it)
    if (p) for (const l of linesIn(p, s.rect)) if (l.y > 0.035 && l.y + l.h < 0.965) lines.push({ s, l, p });
  }
  // the text of a line without its label, table bars or punctuation
  const norm = (t: string) =>
    (matchChoiceLabel(t)?.rest ?? t.replace(/^[|[\]>\s]*(?:\(?[A-Z]\)?\s*[|\]]+\s*)?/, ''))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const ns = lines.map((x) => norm(x.l.text));
  // where the choices appear a second time: two of the next three lines repeat earlier lines
  let at = -1;
  for (let i = 1; i < lines.length && at < 0; i++) {
    const earlier = new Set(ns.slice(0, i).filter((n) => n.length >= 3));
    if (!earlier.has(ns[i])) continue;
    const next = ns.slice(i + 1, i + 3).filter((n) => earlier.has(n)).length;
    if (next >= 1) at = i;
  }
  // fallback when the first list was read too poorly to compare: a new A), B), C) run after the question
  // already showed choices (or asked its "?" question)
  let byLabel = false;
  if (at < 0) {
    const L = (i: number) => (i < lines.length ? matchChoiceLabel(lines[i].l.text)?.letter : undefined);
    const shown = (i: number) => lines.slice(0, i).some((x) => /\?\s*$/.test(x.l.text) || !!matchChoiceLabel(x.l.text));
    for (let i = 1; i < lines.length - 2 && at < 0; i++) if (L(i) === 'A' && L(i + 1) === 'B' && L(i + 2) === 'C' && shown(i) && lines.slice(0, i).some((x) => x.s.page !== lines[i].s.page || x.l.y < lines[i].l.y - 0.1)) at = i;
    if (at < 0) return;
    byLabel = true;
  }
  // the first list: lines after the question's last "?" line, up to the repeat
  // (no "?" line: from the first line that is repeated)
  const later = new Set(ns.slice(at, at + 30));
  const ask = ns.slice(0, at).map((_, k) => k).filter((k) => /\?\s*$/.test(lines[k].l.text)).pop() ?? ns.findIndex((n, k) => k < at && later.has(n)) - 1;
  // one entry per choice: a line without a label that sits right under the previous one is its wrapped second line
  const block: { n: string; x: (typeof lines)[number] }[] = [];
  for (let k = ask + 1; k < at; k++) {
    const x = lines[k];
    if (ns[k].length < 2) continue;
    const prev = block[block.length - 1]?.x;
    const wrap = prev && !matchChoiceLabel(x.l.text) && x.s === prev.s && x.l.y - (prev.l.y + prev.l.h) < Math.max(prev.l.h, x.l.h) * 0.6 && x.l.x >= prev.l.x - 0.01;
    if (wrap) continue;
    block.push({ n: ns[k], x });
  }
  if (!byLabel && (block.length < 2 || block.length > 26)) return;
  // the repeated rows on the page where the repeat starts, each matched to its place in the first list
  const start = lines[at];
  const found: { k: number; l: Line }[] = [];
  for (let i = at; i < lines.length && lines[i].s.page === start.s.page; i++) {
    const lab = byLabel ? matchChoiceLabel(lines[i].l.text)?.letter : undefined;
    const k = byLabel ? (lab ? lab.charCodeAt(0) - 65 : -1) : block.findIndex((b) => b.n === ns[i]);
    if (k >= 0) found.push({ k, l: lines[i].l });
    else if (found.length && i - at > found.length + 2) break;
  }
  // keep matches that sit where the row spacing puts that row (a later heading can repeat a choice's words);
  // rows are compared by their centre lines (a line read with its table border is taller)
  const cy = (l: Line) => l.y + l.h / 2;
  {
    const seenK = new Set<number>();
    const uniq = found.filter((f) => !seenK.has(f.k) && seenK.add(f.k));
    uniq.sort((a, b) => cy(a.l) - cy(b.l));
    const steps: number[] = [];
    for (let i = 1; i < uniq.length; i++) if (uniq[i].k > uniq[i - 1].k) steps.push((cy(uniq[i].l) - cy(uniq[i - 1].l)) / (uniq[i].k - uniq[i - 1].k));
    const step = steps.sort((a, b) => a - b)[Math.floor(steps.length / 2)] ?? 0.04;
    const kept: typeof found = [];
    for (const f of uniq) {
      const prev = kept[kept.length - 1];
      if (!prev) kept.push(f);
      else if (f.k > prev.k && Math.abs(cy(f.l) - (cy(prev.l) + (f.k - prev.k) * step)) <= step * 0.6 + 0.004) kept.push(f);
    }
    found.length = 0;
    found.push(...kept);
  }
  const choices: ChoiceRegion[] = [];
  if (found.length >= 2) {
    found.sort((a, b) => a.k - b.k);
    const first = found[0];
    const last = found[found.length - 1];
    const step = (cy(last.l) - cy(first.l)) / Math.max(1, last.k - first.k);
    const h = Math.min(step * 0.8, [...found].map((f) => f.l.h).sort((a, b) => a - b)[Math.floor(found.length / 2)]);
    const x = Math.max(0, Math.min(...found.map((f) => f.l.x)) - 0.07);
    const w = Math.min(1 - x, Math.max(...found.map((f) => f.l.x + f.l.w)) - x);
    // at least as many rows as the highest letter the question itself showed (a row read badly still counts)
    const maxBefore = Math.max(-1, ...lines.slice(0, at).map((x) => (matchChoiceLabel(x.l.text)?.letter ?? /^[|[\]\s]*\(?([A-J])\)?\s*[|\]]+\s/.exec(x.l.text)?.[1] ?? '@').charCodeAt(0) - 65).filter((v) => v < 26));
    const total = Math.min(26, Math.max(block.length, maxBefore + 1, byLabel ? last.k + 1 : 0));
    for (let k = 0; k < total; k++) {
      const f = found.find((g) => g.k === k);
      // a row text recognition missed (often the shaded one) sits where the even spacing puts it
      const c = f ? cy(f.l) : cy(first.l) + (k - first.k) * step;
      choices.push({ letter: String.fromCharCode(65 + k), page: start.s.page, x, y: c - h / 2, w, h });
    }
  }
  const keep: DetectedSegment[] = [];
  for (const s of q.segments) {
    if (s === start.s) {
      const base = s.rect ?? start.p.content ?? { x: 0, y: 0, w: 1, h: 1 };
      const cut = start.l.y - 0.006;
      // keep the part above the repeated list only if the question has something there
      const above = lines.some((x) => x.s === s && x.l.y + x.l.h <= cut);
      if (above && cut - base.y > 0.02) keep.push({ page: s.page, rect: { ...base, h: cut - base.y } });
      break;
    }
    keep.push(s);
  }
  const listed = new Set(found.map((f) => f.l));
  q.inlineExplanation = lines
    .slice(at)
    .filter((x) => !listed.has(x.l))
    .map((x) => x.l.text)
    .join('\n')
    .replace(/\n(?=[a-z])/g, ' ')
    .trim();
  q.segments = keep.length ? keep : q.segments.slice(0, 1);
  if (choices.length >= 2) q.answerList = { page: start.s.page, choices };
}

function linesIn(p: PageLines, r: Rect | undefined): Line[] {
  return p.lines.filter((l) => !r || inside(l, r, 0.02)).sort((a, b) => a.column - b.column || a.y - b.y);
}

/** Lines of a page that fall inside a question's visible area. */
export function linesForSegment(p: PageLines, r: Rect | undefined): Line[] {
  return linesIn(p, r);
}

/**
 * Safety net: nothing visible may be dropped. Any band of ink on a page that no question area covers is added
 * to the question just below it (or, at the bottom of the page, the one above it).
 */
export function coverInk(questions: { segments: { page: number; rect?: Rect }[]; areaManual?: boolean }[], pages: { page: number; ink?: number[][]; autoCrop: Rect | null }[]): void {
  for (const p of pages) {
    if (!p.ink?.length) continue;
    const all = questions.flatMap((q) => q.segments.filter((s) => s.page === p.page));
    // areas drawn by hand count as covered but are never changed
    const segs = questions.filter((q) => !q.areaManual).flatMap((q) => q.segments.filter((s) => s.page === p.page));
    if (all.some((s) => !s.rect) || questions.some((q) => q.areaManual && q.segments.some((s) => s.page === p.page))) continue;
    if (!segs.length) continue;
    for (const [a, b] of p.ink) {
      if (b - a < 0.004) continue;
      const covered = segs.some((s) => s.rect!.y <= a + 0.002 && s.rect!.y + s.rect!.h >= b - 0.002);
      if (covered) continue;
      const below = segs.filter((s) => s.rect!.y >= a - 0.002).sort((x, y) => x.rect!.y - y.rect!.y)[0];
      if (below) {
        const bottom = below.rect!.y + below.rect!.h;
        below.rect!.y = Math.max(0, a - 0.006);
        below.rect!.h = bottom - below.rect!.y;
        continue;
      }
      const above = segs.filter((s) => s.rect!.y < a).sort((x, y) => y.rect!.y + y.rect!.h - (x.rect!.y + x.rect!.h))[0];
      if (above) above.rect!.h = Math.min(1, b + 0.006) - above.rect!.y;
    }
    // sideways: a picture beside the text (left or right of it) belongs to the question next to it, unless
    // that would reach into another question's area (two questions side by side)
    for (const band of p.ink) {
      if (band.length < 4) continue;
      const [a, b, xa, xb] = band as [number, number, number, number];
      for (const s of segs) {
        const r = s.rect!;
        const overlap = Math.min(b, r.y + r.h) - Math.max(a, r.y);
        if (overlap < (b - a) * 0.5 || (xa >= r.x - 0.004 && xb <= r.x + r.w + 0.004)) continue;
        const x0 = Math.min(r.x, Math.max(0, xa - 0.006));
        const x1 = Math.max(r.x + r.w, Math.min(1, xb + 0.006));
        const grown = { x: x0, y: r.y, w: x1 - x0, h: r.h };
        const clash = all.some((o) => o !== s && o.rect && o.rect.x < grown.x + grown.w && o.rect.x + o.rect.w > grown.x && o.rect.y < grown.y + grown.h && o.rect.y + o.rect.h > grown.y && !(o.rect.x < r.x + r.w && o.rect.x + o.rect.w > r.x && o.rect.y < r.y + r.h && o.rect.y + o.rect.h > r.y));
        if (!clash) s.rect = grown;
      }
    }
  }
}
