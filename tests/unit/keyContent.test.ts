import { describe, expect, it } from 'vitest';
import { alignKeyByContent, placeKeyByStem } from '../../src/lib/keyContent';
import { parseKeyLines } from '../../src/lib/keyParser';
import { blankQuestion } from '../../src/lib/importer';

// made-up stems: each question has its own distinctive details
const STEMS = [
  'A 31-year-old gardener has itchy blisters on both forearms after clearing weeds near a creek.',
  'A 64-year-old pilot has sudden painless vision loss in the right eye while landing a glider.',
  'A 9-year-old swimmer has ear pain and drainage after a summer camp at the lake.',
  'A 45-year-old baker has burning heartburn worse at night after large dinners with coffee.',
  'A 72-year-old violinist has a resting tremor of the left hand and slowed shuffling steps.',
];
const EXPL = [
  'This 31-year-old gardener has contact dermatitis: itchy blisters on exposed forearms after weeds near the creek.',
  'This 64-year-old pilot with painless vision loss most likely has a retinal artery occlusion; the glider landing is incidental.',
  'This 9-year-old swimmer with ear pain and drainage after the lake camp has otitis externa.',
  'This 45-year-old baker has reflux: heartburn worse at night after large dinners and coffee.',
  'This 72-year-old violinist with a resting tremor and shuffling steps has parkinsonism.',
];

function exam(key: { answer: string; expl: number | null }[]) {
  return STEMS.map((_, i) => {
    const q = blankQuestion('e', i + 1, [i + 1]);
    const k = key[i];
    return { ...q, answer: k.answer, explanation: k.expl == null ? '' : EXPL[k.expl], keyConfidence: 1 };
  });
}
const textOf = (q: { number: number }) => STEMS[q.number - 1];

describe('key checked against question content', () => {
  it('leaves a key that matches alone', () => {
    const qs = exam([
      { answer: 'A', expl: 0 },
      { answer: 'B', expl: 1 },
      { answer: 'C', expl: 2 },
      { answer: 'D', expl: 3 },
      { answer: 'E', expl: 4 },
    ]);
    const r = alignKeyByContent(qs, textOf);
    expect(r.moved + r.cleared).toBe(0);
    expect(r.questions).toBe(qs);
  });

  it('moves answers that slid one step after a lost item number, and clears the one with no answer', () => {
    // item 2 was lost: its answer is missing and items 3 and 4 were filed one step early
    const qs = exam([
      { answer: 'A', expl: 0 },
      { answer: 'C', expl: 2 },
      { answer: 'D', expl: 3 },
      { answer: '', expl: null },
      { answer: 'E', expl: 4 },
    ]);
    const r = alignKeyByContent(qs, textOf).questions;
    expect(r.map((q) => q.answer)).toEqual(['A', '', 'C', 'D', 'E']);
    expect(r[2].explanation).toBe(EXPL[2]);
    expect(r[2].keyConfidence).toBeLessThan(1);
    expect(r[1].keyConfidence).toBe(0);
  });

  it('leaves a single answer that matches its neighbour alone (two questions sharing one case)', () => {
    const qs = exam([
      { answer: 'A', expl: 0 },
      { answer: 'B', expl: 2 },
      { answer: 'C', expl: 2 },
      { answer: 'D', expl: 3 },
      { answer: 'E', expl: 4 },
    ]);
    expect(alignKeyByContent(qs, textOf).moved).toBe(0);
    expect(alignKeyByContent(qs, textOf).cleared).toBe(0);
  });

  it('a complete key is never moved, even when two answers in a row describe their next question', () => {
    // a set sharing one case or one list of options: no gap in the key, so it is not a slip
    const qs = exam([
      { answer: 'A', expl: 0 },
      { answer: 'C', expl: 2 },
      { answer: 'D', expl: 3 },
      { answer: 'G', expl: 3 },
      { answer: 'E', expl: 4 },
    ]);
    const r = alignKeyByContent(qs, textOf);
    expect(r.moved + r.cleared).toBe(0);
  });

  it('places a key listed in another order by the opening words it repeats', () => {
    const qs = STEMS.map((_, i) => ({ ...blankQuestion('e', i + 1, [i + 1]), choiceTexts: [{ letter: 'A', text: 'Option one' }, { letter: 'B', text: `Answer ${i + 1}` }] }));
    // the key lists question 3 first, then 1, 5, 2, 4, each with the start of its stem and the answer as text
    const order = [3, 1, 5, 2, 4];
    const lines = order.flatMap((q, k) => [`${k + 1}. ${STEMS[q - 1].slice(0, 45)}…`, `Answer ${q}`, 'Why it is right.']).map((text) => ({ text }));
    const key = parseKeyLines(lines);
    expect(key.entries.every((e) => e.stem)).toBe(true);
    const r = placeKeyByStem(qs, key.entries, textOf)!;
    expect(r.map((q) => q.answer)).toEqual(['B', 'B', 'B', 'B', 'B']);
    expect(placeKeyByStem(qs, key.entries.map((e) => ({ ...e, stem: undefined })), textOf)).toBeNull();
  });
});
