import { describe, expect, it } from 'vitest';
import { applySections, applySectionsToPages, sectionPlan, shiftLine } from '../../src/lib/sections';
import { parseKeyLines } from '../../src/lib/keyParser';

// a made-up 3-section file, 10 items per section, one page per item
function pages(start = 1) {
  const out: { page: number; text: string }[] = [];
  let page = start;
  for (let s = 1; s <= 3; s++) for (let i = 1; i <= 10; i++) out.push({ page: page++, text: `Exam Section ${s}: Item ${i} of 10\n${i}. A patient has symptom ${s}-${i}.` });
  return out;
}

describe('files whose numbering restarts in each section', () => {
  it('counts on through the sections', () => {
    const plan = sectionPlan(pages())!;
    expect(plan.total).toBe(30);
    expect([1, 10, 11, 21, 30].map((p) => plan.offsets.get(p))).toEqual([0, 0, 10, 20, 20]);
  });

  it('is not used for a single-section file', () => {
    expect(sectionPlan(pages().filter((p) => p.text.includes('Section 1')))).toBeNull();
  });

  it('a stray header out of order does not move the count', () => {
    const ps = [{ page: 1, text: 'Exam Section 3: Item 2 of 10' }, ...pages(2)];
    const plan = sectionPlan(ps)!;
    expect(plan.offsets.get(2)).toBe(0);
    expect(plan.offsets.get(12)).toBe(10);
  });

  it('key and layout numbers both shift', () => {
    const lines = pages().flatMap((p) => [
      ...p.text.split('\n').map((text) => ({ text, page: p.page })),
      { text: `Correct Answer: ${'ABCD'[p.page % 4]}.`, page: p.page },
      { text: '1. A numbered list line inside the explanation.', page: p.page },
    ]);
    const k = parseKeyLines(applySections(lines));
    expect(k.entries.map((e) => e.n)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    const pls = applySectionsToPages(pages().map((p) => ({ page: p.page, header: p.text.split('\n')[0], lines: [{ text: p.text.split('\n')[1] }] })));
    expect(pls[12].header).toBe('Exam Section 2: Item 13 of 30');
    expect(pls[12].lines[0].text).toBe('13. A patient has symptom 2-3.');
    // a choice "B)" read as "8)" on item 7's page is not taken for question 8
    const plan = sectionPlan(pages())!;
    expect(shiftLine('8) A choice misread', 10, plan, 7)).toBe('8) A choice misread');
    expect(shiftLine('8. The next question', 10, plan, 7)).toBe('18. The next question');
  });

  it('blocks with no section named: "Item N of M" starts again, or the question numbers do', () => {
    const items: { text: string; page: number }[] = [];
    for (let b = 0; b < 2; b++) for (let i = 1; i <= 12; i++) items.push({ text: `Item ${i} of 12`, page: b * 12 + i }, { text: `Correct Answer: B.`, page: b * 12 + i });
    expect(parseKeyLines(applySections(items)).entries.map((e) => e.n)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    const cases = [1, 2].flatMap((b) => Array.from({ length: 12 }, (_, i) => ({ text: `Case ${i + 1}: A child has sign ${b}-${i + 1}.`, page: b * 12 + i })));
    expect(applySections(cases).map((l) => l.text.match(/\d+/)![0]).slice(10, 14)).toEqual(['11', '12', '13', '14']);
  });
});
