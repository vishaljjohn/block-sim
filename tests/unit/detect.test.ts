import { describe, expect, it } from 'vitest';
import { detectChoices, detectLayout, matchChoiceLabel, matchQuestionStart, pageLines, tidyOcrWords, dropTallJunk } from '../../src/lib/detect';
import { detectCrop } from '../../src/lib/crop';
import { buildLines, dropSideList } from '../../src/lib/textLines';
import type { Word } from '../../src/types';
import { pdfPages } from './fixtures.test';
import fs from 'node:fs';
import path from 'node:path';

const answers = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../fixtures/generated/answers.json'), 'utf8'));

/** Lay text out as words on a page: each entry is [x, y, text]. */
function words(lines: [number, number, string][]): Word[] {
  const out: Word[] = [];
  for (const [x0, y, text] of lines) {
    let x = x0;
    for (const t of text.split(' ')) {
      out.push({ t, x, y, w: t.length * 0.008, h: 0.02, c: 95 });
      x += t.length * 0.008 + 0.006;
    }
  }
  return out;
}

describe('labels', () => {
  it('choice labels in every style, with OCR radio glyphs', () => {
    expect(matchChoiceLabel('A) Chronic migraines')).toEqual({ letter: 'A', rest: 'Chronic migraines' });
    expect(matchChoiceLabel('B. Early cataracts')?.letter).toBe('B');
    expect(matchChoiceLabel('(C) Something')?.letter).toBe('C');
    expect(matchChoiceLabel('d. lower case')?.letter).toBe('D');
    expect(matchChoiceLabel('O E) Sexual activity')?.letter).toBe('E');
    expect(matchChoiceLabel('© F) Other')?.letter).toBe('F');
    expect(matchChoiceLabel('A 19-year-old woman')).toBeNull();
    expect(matchChoiceLabel('At the clinic')).toBeNull();
  });
  it('a radio glyph before a label with a space before the bracket ("0 A ) text")', () => {
    expect(matchChoiceLabel('0 A ) Atorvastatin')).toEqual({ letter: 'A', rest: 'Atorvastatin' });
  });
  it('question starts', () => {
    expect(matchQuestionStart('1. A 19-year-old')).toBe(1);
    expect(matchQuestionStart('12) Which of')).toBe(12);
    expect(matchQuestionStart('Q7 A man')).toBe(7);
    expect(matchQuestionStart('Question 3')).toBe(3);
    expect(matchQuestionStart('2.5 mg daily')).toBeNull();
  });
});

describe('shared vignettes', () => {
  it('moves "the following vignette applies to the next 2 items" to the next question', () => {
    const p1 = words([[0.05, 0.1, '1. A man has a cough. What is next?'], [0.06, 0.15, 'A) Rest'], [0.06, 0.18, 'B) X-ray'], [0.05, 0.4, 'The following vignette applies to the next 2 items.'], [0.05, 0.45, 'A 55-year-old woman has fatigue and pallor today.']]);
    const p2 = words([[0.05, 0.1, '2. Which test is most appropriate next?'], [0.06, 0.15, 'A) Ferritin'], [0.06, 0.18, 'B) Folate']]);
    const lay = detectLayout([pageLines(1, p1), pageLines(2, p2)]);
    expect(lay.questions.map((q) => q.number)).toEqual([1, 2]);
    const [q40, q41] = lay.questions;
    expect(q40.segments.length).toBe(1);
    expect(q40.segments[0].rect!.y + q40.segments[0].rect!.h).toBeLessThan(0.4);
    expect(q41.segments[0].page).toBe(1);
    expect(q41.segments[0].rect!.y).toBeLessThan(0.4);
    expect(q41.segments[1].page).toBe(2);
  });
});

describe('OCR clean-up of radio circles', () => {
  const w = (t: string, x: number, y: number, c = 95): Word => ({ t, x, y, w: 0.01 * t.length, h: 0.02, c });
  it('keeps low-confidence labels, cuts glued junk and drops the circle token', () => {
    const ws = [w('~', 0.03, 0.3, 12), w('B)', 0.045, 0.3, 30), w('Folic', 0.07, 0.3), w("~'D)", 0.03, 0.4, 2), w('Manganese', 0.07, 0.4), w('A', 0.03, 0.5), w('E)', 0.045, 0.5, 48), w('Vitamin', 0.07, 0.5), w('JF)', 0.03, 0.6, 32), w('Yes', 0.07, 0.6), w('noise', 0.5, 0.7, 10)];
    const out = tidyOcrWords(ws).map((x) => x.t);
    expect(out).toEqual(['B)', 'Folic', 'D)', 'Manganese', 'E)', 'Vitamin', 'F)', 'Yes']);
  });
  it('keeps a real one-letter word inside a sentence', () => {
    const ws = [w('take', 0.03, 0.3), w('a', 0.08, 0.3), w('B)', 0.1, 0.3)];
    expect(tidyOcrWords(ws).map((x) => x.t)).toEqual(['take', 'a', 'B)']);
  });
});

describe('choice detection', () => {
  it('reads an OCR "1)" as choice I only where I is expected (two columns A–L)', () => {
    const left = 'ABCDEF'.split('').map((L, k) => [0.05, 0.3 + k * 0.03, `${L}) left ${L}`] as [number, number, string]);
    const right = ['G', 'H', '1', 'J', 'K', 'L'].map((L, k) => [0.4, 0.3 + k * 0.03, `${L}) right ${L}`] as [number, number, string]);
    const ws = words([[0.05, 0.2, '7. Which is the cause?'], ...left, ...right]);
    const d = detectChoices(pageLines(1, ws).lines, 1, null, ws);
    expect(d.choices.map((c) => c.letter).join('')).toBe('ABCDEFGHIJKL');
  });

  it('finds A–E below the stem with multi-line choices and gives each a region', () => {
    const w = words([
      [0.05, 0.1, '1. A 40-year-old man has a cough. Which is'],
      [0.05, 0.13, 'the best next step? A. B. C. are mentioned here'],
      [0.07, 0.2, 'A) Alpha choice'],
      [0.07, 0.23, 'B) Bravo choice that is long and'],
      [0.1, 0.26, 'wraps to a second line'],
      [0.07, 0.29, 'C) Charlie'],
      [0.07, 0.32, 'D) Delta'],
      [0.07, 0.35, 'E) Echo'],
    ]);
    const d = detectChoices(buildLines(w), 1);
    expect(d.choices.map((c) => c.letter)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(d.confidence).toBeGreaterThan(0.8);
    const b = d.choices[1];
    expect(b.y + b.h).toBeGreaterThan(0.27); // includes the wrapped line
    expect(b.y + b.h).toBeLessThanOrEqual(d.choices[2].y + 1e-9); // no overlap
    expect(d.texts[1].text).toBe('Bravo choice that is long and wraps to a second line');
  });
  it('rejects runs that do not start at A or are out of order', () => {
    const w = words([
      [0.07, 0.2, 'B) one'],
      [0.07, 0.23, 'C) two'],
    ]);
    expect(detectChoices(buildLines(w), 1).choices).toEqual([]);
  });
});

describe('layout on the generated text PDFs', () => {
  it('c) several questions per page are split into one region each', async () => {
    const pages = (await pdfPages('c-multi-per-page.pdf')).slice(0, -1);
    const lay = detectLayout(pages.map((p) => pageLines(p.page, p.words)));
    expect(lay.questions.map((q) => q.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(lay.multiPerPage).toBe(true);
    for (const q of lay.questions) {
      expect(q.segments.length).toBe(1);
      expect(q.segments[0].rect).toBeDefined();
    }
    // regions on one page are stacked and do not overlap
    const p1 = lay.questions.slice(0, 3).map((q) => q.segments[0].rect!);
    expect(p1[0].y + p1[0].h).toBeLessThanOrEqual(p1[1].y + 1e-6);
    // each region has its own lowercase choices a–d
    const pl = pageLines(1, pages[0].words);
    for (const q of lay.questions.slice(0, 3)) {
      const r = q.segments[0].rect!;
      const d = detectChoices(pl.lines.filter((l) => l.y >= r.y && l.y <= r.y + r.h), 1, r);
      expect(d.choices.map((c) => c.letter)).toEqual(['A', 'B', 'C', 'D']);
    }
  });
  it('d) two columns with choices up to H', async () => {
    const pages = await pdfPages('d-two-column.pdf');
    const lay = detectLayout(pages.map((p) => pageLines(p.page, p.words)));
    expect(lay.questions.map((q) => q.number)).toEqual([1, 2, 3, 4]);
    const pl = pageLines(1, pages[0].words);
    expect(pl.colLeft.length).toBe(2);
    const r = lay.questions[1].segments[0].rect!;
    expect(r.x).toBeGreaterThan(0.45);
    const d = detectChoices(pl.lines, 1, r);
    expect(d.choices.map((c) => c.letter).join('')).toBe('ABCDEFGH');
  });
  it('b) inline "Answer: C" is read as the key and cut out of the visible question', async () => {
    const pages = await pdfPages('b-answer-after.pdf');
    const pls = pages.map((p) => pageLines(p.page, p.words));
    const lay = detectLayout(pls, { inlineAnswers: true });
    expect(lay.questions.map((q) => q.inlineAnswer)).toEqual(answers.b);
    for (const q of lay.questions) {
      const r = q.segments[0].rect!;
      const pl = pls.find((p) => p.page === q.segments[0].page)!;
      const ans = pl.lines.find((l) => /^Answer:/.test(l.text))!;
      expect(r.y + r.h).toBeLessThan(ans.y);
      expect(q.inlineExplanation).toMatch(/preferred in this made-up scenario/);
    }
  });
  it('a page with no new number continues the previous question (2 pages per question)', () => {
    const p = (n: number, lines: [number, number, string][]) => pageLines(n, words(lines));
    const lay = detectLayout([
      p(1, [[0.05, 0.1, '1. A long stem that'], [0.05, 0.13, 'continues on the next page and more text']]),
      p(2, [[0.05, 0.1, 'still the first question'], [0.07, 0.2, 'A) one'], [0.07, 0.23, 'B) two'], [0.07, 0.26, 'C) three']]),
      p(3, [[0.05, 0.1, '2. Second question here'], [0.07, 0.2, 'A) one'], [0.07, 0.23, 'B) two'], [0.07, 0.26, 'C) three']]),
      p(4, [[0.05, 0.1, 'Item 3 of 3 header'], [0.05, 0.15, 'Third stem without a number'], [0.07, 0.2, 'A) one'], [0.07, 0.23, 'B) two']]),
    ]);
    expect(lay.questions.map((q) => q.segments.map((s) => s.page))).toEqual([[1, 2], [3], [4]]);
  });
});

describe('auto-crop', () => {
  /** A fake screenshot: browser bar, navy app header, white content with text, dark dock. */
  function screenshot() {
    const W = 200;
    const H = 150;
    const data = new Uint8ClampedArray(W * H * 4);
    const fill = (x0: number, y0: number, x1: number, y1: number, rgb: [number, number, number]) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([...rgb, 255], (y * W + x) * 4);
    };
    fill(0, 0, W, H, [255, 255, 255]);
    fill(0, 0, W, 12, [200, 200, 200]); // browser chrome (light gray but…)
    fill(10, 3, 150, 9, [90, 90, 90]); // …with an address bar
    fill(0, 12, W, 24, [28, 73, 115]); // navy header
    // text lines: dense but mixed ink, like real glyphs
    const text = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if ((x + y) % 3 === 0) data.set([0, 0, 0, 255], (y * W + x) * 4);
    };
    text(20, 40, 170, 44);
    text(20, 50, 160, 54);
    text(25, 70, 90, 73); // choices
    text(25, 80, 80, 83);
    fill(120, 60, 170, 95, [140, 70, 60]); // a photo exhibit (dense color) must stay inside the crop
    fill(0, 130, W, H, [30, 30, 30]); // dock
    return { data, width: W, height: H };
  }
  it('drops toolbars, headers and docks and trims to the question', () => {
    const r = detectCrop(screenshot());
    expect(r.y).toBeGreaterThan(24 / 150 - 0.001);
    expect(r.y + r.h).toBeLessThan(130 / 150);
    expect(r.y).toBeLessThan(40 / 150);
    expect(r.y + r.h).toBeGreaterThan(83 / 150);
    expect(r.x).toBeLessThan(20 / 200);
    expect(r.x + r.w).toBeGreaterThan(170 / 200);
    expect(r.y + r.h).toBeGreaterThan(95 / 150);
  });
  it('a pale picture (no dark pixels) beside and below the text stays in the area', () => {
    const W = 200;
    const H = 200;
    const data = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 30; y < 90; y += 6) for (let x = 20; x < 110; x++) data.set([20, 20, 20, 255], ((y + (x % 3 === 0 ? 1 : 0)) * W + x) * 4);
    // pale pink spots from y 30 to 150, x 120 to 180
    for (let y = 30; y < 150; y++) for (let x = 120; x < 180; x++) if ((x >> 2) % 2 === (y >> 2) % 2) data.set([235, 200, 205, 255], (y * W + x) * 4);
    const r = detectCrop({ data, width: W, height: H });
    expect(r.y + r.h).toBeGreaterThan(148 / H);
    expect(r.x + r.w).toBeGreaterThan(178 / W);
  });
  it('a plain page with text everywhere keeps the full page', () => {
    const W = 50;
    const H = 50;
    const data = new Uint8ClampedArray(W * H * 4).fill(255);
    for (const [x, y] of [[0, 0], [49, 49]]) data.set([0, 0, 0, 255], (y * W + x) * 4);
    expect(detectCrop({ data, width: W, height: H })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });
});

describe('answer marked by a highlight', () => {
  it('picks the choice with yellow behind it', async () => {
    const { highlightedChoice } = await import('../../src/lib/crop');
    const W = 100;
    const H = 100;
    const data = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 40; y < 48; y++) for (let x = 10; x < 60; x++) data.set([255, 240, 40, 255], (y * W + x) * 4);
    const ch = ['A', 'B', 'C'].map((letter, i) => ({ letter, x: 0.1, y: 0.3 + i * 0.1, w: 0.5, h: 0.08 }));
    expect(highlightedChoice({ data, width: W, height: H }, ch)).toBe('B');
    expect(highlightedChoice({ data: new Uint8ClampedArray(W * H * 4).fill(255), width: W, height: H }, ch)).toBeNull();
  });
  it('keeps only the explanation after the repeated stem and choices', async () => {
    const { explanationAfterChoices } = await import('../../src/lib/keyParser');
    expect(explanationAfterChoices(['1. A man has a cough.', 'A) One', 'B) Two', 'This is why.', '', 'More.'])).toBe('This is why.\n\nMore.');
  });
});

describe('numbering search', () => {
  const p = (n: number, lines: [number, number, string][]) => pageLines(n, words(lines));
  const ch = (y: number): [number, number, string][] => [[0.07, y, 'A) one'], [0.07, y + 0.03, 'B) two'], [0.07, y + 0.06, 'C) three']];
  it('unnumbered one-question-per-page screenshots: each new set of choices is a new question, and a stray "1." later does not restart the count', () => {
    const pages = [1, 2, 3, 4].map((n) => p(n, [[0.05, 0.1, 'A woman has a problem and more words here'], ...ch(0.2)]));
    pages.push(p(5, [[0.05, 0.1, '1. Lab list item that is not a question'], ...ch(0.2)]));
    const lay = detectLayout(pages);
    expect(lay.questions.map((q) => q.segments.map((s) => s.page).join('+'))).toEqual(['1', '2', '3', '4', '5']);
  });
  it('numbered questions with choices on the second page stay two-page questions', () => {
    const pages = [p(1, [[0.05, 0.1, '1. Stem text continues on and on']]), p(2, ch(0.1)), p(3, [[0.05, 0.1, '2. Second stem text goes here']]), p(4, ch(0.1))];
    const lay = detectLayout(pages);
    expect(lay.questions.map((q) => q.segments.map((s) => s.page).join('+'))).toEqual(['1+2', '3+4']);
  });
});

describe('choices in two side-by-side columns', () => {
  it('splits "O A) … O G) …" lines into two columns, A–F then G–L', () => {
    const rows: [number, number, string][] = [];
    'ABCDEF'.split('').forEach((l, i) => rows.push([0.04, 0.2 + i * 0.03, `O ${l}) Left choice ${l}          O ${String.fromCharCode(l.charCodeAt(0) + 6)}) Right choice`]));
    const w = words(rows).map((x) => x);
    // put the right half far to the right
    for (const x of w) if (x.x > 0.2) x.x += 0.3;
    const d = detectChoices(buildLines(w), 1, null, w);
    expect(d.choices.map((c) => c.letter).join('')).toBe('ABCDEFGHIJKL');
    expect(d.choices[6].x).toBeGreaterThan(d.choices[0].x + 0.2);
    expect(d.choices[0].x + d.choices[0].w).toBeLessThan(d.choices[6].x);
  });
});

describe('pictures in a question', () => {
  it('finds a photo next to text and ignores the text itself', async () => {
    const { detectFigures } = await import('../../src/lib/figures');
    const W = 240;
    const H = 180;
    const data = new Uint8ClampedArray(W * H * 4).fill(255);
    // text-like ink on the left, covered by word boxes
    for (let y = 20; y < 26; y++) for (let x = 10; x < 110; x++) if (x % 2) data.set([0, 0, 0, 255], (y * W + x) * 4);
    const ws: Word[] = [{ t: 'text', x: 10 / W, y: 20 / H, w: 100 / W, h: 6 / H, c: 99 }];
    // a photo on the right
    for (let y = 30; y < 110; y++) for (let x = 140; x < 220; x++) data.set([200 - (x % 40), 150, 120 + (y % 30), 255], (y * W + x) * 4);
    const f = detectFigures({ data, width: W, height: H }, ws);
    expect(f.length).toBe(1);
    expect(f[0].x).toBeGreaterThan(130 / W);
    expect(f[0].x + f[0].w).toBeLessThan(230 / W);
    expect(f[0].h).toBeGreaterThan(70 / H);
    expect(detectFigures({ data: new Uint8ClampedArray(W * H * 4).fill(255), width: W, height: H }, [])).toEqual([]);
  });
});

describe('numbering re-sync', () => {
  it('recovers after a few unreadable numbers instead of losing every later question', () => {
    const p = (n: number, lines: [number, number, string][]) => pageLines(n, words(lines));
    const pages = [p(1, [[0.05, 0.1, '1. Stem one here']]), p(2, [[0.05, 0.1, '2. Stem two here']]), p(3, [[0.05, 0.1, 'I6. misread number']])];
    for (let k = 4; k <= 8; k++) pages.push(p(k, [[0.05, 0.1, `${k + 3}. Stem ${k + 3} here`]]));
    const lay = detectLayout(pages);
    expect(lay.questions.map((q) => q.segments.map((s) => s.page).join('+'))).toEqual(['1', '2+3', '4', '5', '6', '7', '8']);
  });
});

describe('auto-crop with light toolbars', () => {
  it('drops a thin light header and a toolbar far below the question', async () => {
    const W = 200;
    const H = 150;
    const data = new Uint8ClampedArray(W * H * 4).fill(255);
    const ink = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if ((x + y) % 3 === 0) data.set([0, 0, 0, 255], (y * W + x) * 4);
    };
    ink(80, 2, 120, 5); // "Question 3 of 50" header
    ink(5, 10, 190, 14); // stem
    ink(5, 16, 180, 20);
    ink(10, 24, 60, 27); // choices
    ink(10, 30, 60, 33);
    ink(20, 143, 180, 147); // toolbar icons at the bottom
    const r = detectCrop({ data, width: W, height: H });
    expect(r.y).toBeGreaterThan(5 / H);
    expect(r.y).toBeLessThan(10 / H);
    expect(r.y + r.h).toBeLessThan(60 / H);
  });
});

describe('never drop a picture', () => {
  it('a picture above the question number stays with the question', () => {
    const lay = detectLayout([pageLines(1, words([[0.05, 0.5, '16. A man fell off his bicycle and more'], [0.07, 0.6, 'A) one'], [0.07, 0.63, 'B) two'], [0.07, 0.66, 'C) three']]))]);
    expect(lay.questions[0].segments[0].rect).toBeUndefined(); // whole (cropped) page, pictures included
  });
  it('ink outside every question area is added to the nearest question', async () => {
    const { coverInk } = await import('../../src/lib/detect');
    const qs = [{ segments: [{ page: 1, rect: { x: 0, y: 0.5, w: 1, h: 0.2 } }] }, { segments: [{ page: 1, rect: { x: 0, y: 0.72, w: 1, h: 0.2 } }] }];
    coverInk(qs, [{ page: 1, autoCrop: null, ink: [[0.1, 0.45], [0.5, 0.7], [0.72, 0.9], [0.93, 0.97]] }]);
    expect(qs[0].segments[0].rect.y).toBeLessThanOrEqual(0.1);
    expect(qs[1].segments[0].rect.y + qs[1].segments[0].rect.h).toBeGreaterThanOrEqual(0.97);
  });
});

describe('radio circles from pixels', () => {
  it('finds a ring left of each label and ignores solid blobs', async () => {
    const { findRadios } = await import('../../src/lib/crop');
    const W = 400;
    const H = 200;
    const data = new Uint8ClampedArray(W * H * 4).fill(255);
    const ring = (cx: number, cy: number, r: number) => {
      for (let y = cy - r - 1; y <= cy + r + 1; y++)
        for (let x = cx - r - 1; x <= cx + r + 1; x++) {
          const d = Math.hypot(x - cx, y - cy);
          if (d <= r + 0.7 && d >= r - 1.3) data.set([40, 40, 40, 255], (y * W + x) * 4);
        }
    };
    ring(50, 50, 7);
    for (let y = 100; y < 112; y++) for (let x = 44; x < 56; x++) data.set([0, 0, 0, 255], (y * W + x) * 4); // solid square: not a radio
    const res = findRadios({ data, width: W, height: H }, [
      { x: 70 / W, y: 43 / H, h: 14 / H },
      { x: 70 / W, y: 99 / H, h: 14 / H },
    ]);
    expect(res[0]).not.toBeNull();
    expect(Math.abs((res[0]!.x + res[0]!.w / 2) * W - 50)).toBeLessThan(1.5);
    expect(Math.abs((res[0]!.y + res[0]!.h / 2) * H - 50)).toBeLessThan(1.5);
    expect(res[1]).toBeNull();
  });
});

describe('two-part items', () => {
  it('a number printed again on the next page does not move the start of that question', () => {
    const p1 = words([[0.05, 0.1, '1. A made-up stem for question one?'], [0.06, 0.15, 'A) Yes'], [0.06, 0.18, 'B) No']]);
    const p2 = words([[0.05, 0.1, '2. Item 1 of 2 which invented test is next?'], [0.06, 0.15, 'A) One'], [0.06, 0.18, 'B) Two']]);
    const p3 = words([[0.05, 0.1, '2. Item 1 of 2 which invented test is next?'], [0.06, 0.15, 'A) One'], [0.06, 0.18, 'B) Two'], [0.05, 0.4, '3. Item 2 of 2 which invented drug is next?'], [0.06, 0.45, 'A) Alpha'], [0.06, 0.48, 'B) Beta']]);
    const lay = detectLayout([pageLines(1, p1), pageLines(2, p2), pageLines(3, p3)]);
    expect(lay.questions.map((q) => `${q.number}:${q.segments.map((s) => s.page).join('+')}`)).toEqual(['1:1', '2:2+3', '3:3']);
  });
  it('a mark read in front of the number ("1 2. Item 1 of 2") still starts the question', () => {
    const p1 = words([[0.05, 0.1, '1. A made-up stem for question one?'], [0.06, 0.15, 'A) Yes'], [0.06, 0.18, 'B) No']]);
    const p2 = words([[0.05, 0.1, '1 2. Item 1 of 2'], [0.05, 0.13, 'Which invented test is next?'], [0.06, 0.18, 'A) One'], [0.06, 0.21, 'B) Two']]);
    const lay = detectLayout([pageLines(1, p1), pageLines(2, p2)]);
    expect(lay.questions.map((q) => `${q.number}:${q.segments.map((s) => s.page).join('+')}`)).toEqual(['1:1', '2:2']);
  });
  it('a first part whose number was lost starts at its choices when the last page of the set shows both numbers', () => {
    const p1 = words([[0.05, 0.1, '1. A made-up stem for question one?'], [0.06, 0.15, 'A) Yes'], [0.06, 0.18, 'B) No'], [0.06, 0.21, 'C) Maybe']]);
    const p2 = words([[0.05, 0.1, 'An invented shared case about a made-up person.'], [0.06, 0.15, 'A) One'], [0.06, 0.18, 'B) Two'], [0.06, 0.21, 'C) Three']]);
    const p3 = words([[0.05, 0.1, '2. Item 1 of 2 which invented test is next?'], [0.06, 0.15, 'A) One'], [0.06, 0.18, 'B) Two'], [0.06, 0.21, 'C) Three'], [0.05, 0.4, '3. Item 2 of 2 which invented drug is next?'], [0.06, 0.45, 'A) Alpha'], [0.06, 0.48, 'B) Beta'], [0.06, 0.51, 'C) Gamma']]);
    const lay = detectLayout([pageLines(1, p1), pageLines(2, p2), pageLines(3, p3)]);
    expect(lay.questions.map((q) => `${q.number}:${q.segments.map((s) => s.page).join('+')}`)).toEqual(['1:1', '2:2+3', '3:3']);
  });
});

describe('radio circles', () => {
  it('a circle unlike the rest gets the usual size, in the same column', () => {
    const ws = words([[0.05, 0.1, '1. A made-up stem for this question?'], [0.06, 0.2, 'A) One'], [0.06, 0.24, 'B) Two'], [0.06, 0.28, 'C) Three']]);
    const radios = [0.2, 0.24, 0.28].map((y, k) => ({ x: k === 1 ? 0.03 : 0.04, y: y + 0.002, w: k === 1 ? 0.03 : 0.012, h: k === 1 ? 0.03 : 0.016 }));
    const d = detectChoices(pageLines(1, ws).lines, 1, null, ws, radios);
    const b = d.choices[1].radio!;
    expect(b.w).toBeCloseTo(0.012);
    expect(b.h).toBeCloseTo(0.016);
    expect(b.x + b.w / 2).toBeCloseTo(0.046);
  });
});

describe('last choice label lost to OCR', () => {
  const stem: [number, number, string][] = [[0.05, 0.1, '1. A made-up stem for this question?']];
  it('a line one step below the last choice, under the choice text, is the next choice', () => {
    const ws = words([...stem, [0.06, 0.2, 'A) One'], [0.06, 0.24, 'B) Two'], [0.06, 0.28, 'C) Three'], [0.06, 0.32, 'D) Four'], [0.075, 0.36, 'Five made up']]);
    const d = detectChoices(pageLines(1, ws).lines, 1, null, ws);
    expect(d.choices.map((c) => c.letter).join('')).toBe('ABCDE');
    expect(d.texts[4].text).toBe('Five made up');
  });
  it('a radio read as a label in front of the real one', () => {
    const ws = words([...stem, [0.06, 0.2, 'A) One'], [0.06, 0.24, 'B) Two'], [0.06, 0.28, 'C) Three'], [0.05, 0.32, 'J) D) Four']]);
    const d = detectChoices(pageLines(1, ws).lines, 1, null, ws);
    expect(d.texts.map((t) => t.text)).toEqual(['One', 'Two', 'Three', 'Four']);
  });
  it('the first label lost and the last read with its radio ("(OE)")', () => {
    const ws = words([...stem, [0.075, 0.2, 'One made up'], [0.06, 0.24, 'B) Two'], [0.06, 0.28, 'C) Three'], [0.06, 0.32, 'D) Four'], [0.045, 0.36, '(OE) Five']]);
    const d = detectChoices(pageLines(1, ws).lines, 1, null, ws);
    expect(d.texts.map((t) => `${t.letter}:${t.text}`)).toEqual(['A:One made up', 'B:Two', 'C:Three', 'D:Four', 'E:Five']);
  });
  it('text further down the page is not a choice', () => {
    const ws = words([...stem, [0.06, 0.2, 'A) One'], [0.06, 0.24, 'B) Two'], [0.06, 0.28, 'C) Three'], [0.05, 0.45, 'An invented note far below']]);
    expect(detectChoices(pageLines(1, ws).lines, 1, null, ws).choices.length).toBe(3);
  });
});

describe('scanned screenshots', () => {
  const q = (n: number, y = 0.1): [number, number, string][] => [[0.05, y, `${n}. A made-up stem for question ${n} goes here?`], [0.06, y + 0.05, 'A) Yes'], [0.06, y + 0.08, 'B) No'], [0.06, y + 0.11, 'C) Maybe']];
  it('a box many lines tall (a side strip read as one word) is dropped', () => {
    const ws = words(q(1));
    const junk = { t: '+', x: 0.3, y: 0.05, w: 0.01, h: 0.3, c: 40 };
    expect(dropTallJunk([...ws, ...ws, junk])).not.toContainEqual(junk);
  });
  it('a numbered question list down the left edge is dropped', () => {
    const side = Array.from({ length: 8 }, (_, i) => ({ t: String(i + 1), x: 0.01, y: 0.1 + i * 0.03, w: 0.015, h: 0.015, c: 90 }));
    const kept = dropSideList([...side, ...words([[0.1, 0.1, 'Correct Answer: B.']])]);
    expect(kept.map((w) => w.t).join(' ')).toBe('Correct Answer: B.');
  });
  it('"4," and a number alone above the stem start questions', () => {
    expect(matchQuestionStart('4, A previously healthy made-up man')).toBe(4);
    expect(matchQuestionStart('4, 5 and 6 are invented')).toBeNull();
    const p1 = words([...q(1), ...q(2, 0.4)]);
    const p2 = words([[0.05, 0.1, '3'], [0.05, 0.13, 'A made-up stem for question three goes on here?'], [0.06, 0.18, 'A) Yes'], [0.06, 0.21, 'B) No'], [0.06, 0.24, 'C) Maybe']]);
    const lay = detectLayout([pageLines(1, p1), pageLines(2, p2)]);
    expect(lay.questions.map((x) => `${x.number}:${x.segments.map((s) => s.page).join('+')}`)).toEqual(['1:1', '2:1', '3:2']);
  });
  it('question 1 whose number cannot be read is still question 1', () => {
    const p1 = words([[0.05, 0.05, 'An invented first question set as a small picture'], [0.05, 0.08, 'with its made-up choices too small to read well'], ...q(2, 0.3)]);
    const lay = detectLayout([pageLines(1, p1), pageLines(2, words(q(3)))]);
    expect(lay.questions.map((x) => x.number)).toEqual([1, 2, 3]);
  });
  it('"Item N of M" read from the toolbar above the cropped content', () => {
    const page = (n: number) => pageLines(n, [...words([[0.05, 0.02, `item${n}0f50 Mark`]]), ...words([[0.05, 0.2, 'An invented stem with no printed number at all?'], [0.06, 0.25, 'A) Yes'], [0.06, 0.28, 'B) No'], [0.06, 0.31, 'C) Maybe']])], { x: 0, y: 0.1, w: 1, h: 0.9 });
    const lay = detectLayout([1, 2, 3].map(page));
    expect(lay.questions.length).toBe(3);
  });
});
