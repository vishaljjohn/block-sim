import { describe, expect, it } from 'vitest';
import { normalizeQuestionText } from '../../src/lib/textExam';

describe('chatbot / Markdown question text', () => {
  it('Markdown bold numbers, dash choices, bold answer and explanation', () => {
    const src = `Here are your questions:\n\n**1. A made-up patient has a cough. What is next?**\n\n- A) Rest\n- B) X-ray\n- C) Antibiotics\n\n**Answer:** B\n**Explanation:** Because it is invented.\n\n---\n\n**2.** Which color is the sky in this example?\nA. Green\nB. Blue\n\n✅ Correct answer: B) Blue — it is blue.`;
    expect(normalizeQuestionText(src)).toBe(`Here are your questions:\n\n1. A made-up patient has a cough. What is next?\n\nA) Rest\nB) X-ray\nC) Antibiotics\n\nAnswer: B\nBecause it is invented.\n\n\n\n2. Which color is the sky in this example?\nA) Green\nB) Blue\n\nAnswer: B\nBlue — it is blue.`);
  });
  it('"### Question 1" headers, (a) choices and an answer key at the end', () => {
    const src = `### Question 1\nWhich invented drug is first line?\n(a) Alpha\n(b) Beta\n\n### Question 2\nWhich invented test is best?\n(a) One\n(b) Two\n(c) Three\n\n## Answer Key\n1. B\n2. C`;
    expect(normalizeQuestionText(src)).toBe(`1.\nWhich invented drug is first line?\nA) Alpha\nB) Beta\n\n2.\nWhich invented test is best?\nA) One\nB) Two\nC) Three\n\nAnswer: C`.replace('B) Beta\n\n2.', 'B) Beta\n\nAnswer: B\n2.'));
  });
  it('unnumbered "Question:" blocks are numbered in order', () => {
    const src = `Question: First invented question?\nA) Yes\nB) No\nAnswer: A\n\nQuestion: Second invented question?\nA) Up\nB) Down\nAnswer: B`;
    expect(normalizeQuestionText(src)).toBe(`1. First invented question?\nA) Yes\nB) No\nAnswer: A\n\n2. Second invented question?\nA) Up\nB) Down\nAnswer: B`);
  });
  it('plain text that already looks right is unchanged', () => {
    const src = '1. An invented question?\nA) One\nB) Two\nAnswer: B\n\n2. Another made-up question?\nA) Yes\nB) No\nC) Maybe\nAnswer: C';
    expect(normalizeQuestionText(src)).toBe(src);
  });
  it('a sentence starting with a letter inside the stem is not a choice', () => {
    const src = '1. A 45-year-old invented man.\nI. think this is a stem line\nA) One\nB) Two';
    expect(normalizeQuestionText(src)).toBe(src);
  });
});
