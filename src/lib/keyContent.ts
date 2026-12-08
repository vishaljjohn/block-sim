/**
 * Content check of a parsed answer key against the questions. A key's explanation repeats details of its own
 * question (the age, the symptoms, the findings), so when the explanation filed under question n clearly describes
 * question n+1 (or n-1) instead, the key was read one step off: bad OCR lost an item number and the answers that
 * follow slid by one. Those answers move to the question they describe; a question left without one is cleared
 * (a blank answer is flagged for review, a wrong one is not). Pure: the caller supplies each question's text.
 */
import type { Question } from '../types';

const STOP = new Set(
  'which following patient patients presents history most likely years examination normal shows blood therapy treatment diagnosis appropriate because without within after before other there their about these those would should could being three hours weeks months daily since where while'.split(
    ' ',
  ),
);

export function contentTokens(text: string): Set<string> {
  const t = text.toLowerCase();
  const out = new Set<string>(t.match(/\b\d{1,3}-(?:year|month|week|day)/g) ?? []);
  for (const w of t.match(/[a-z]{5,}/g) ?? []) if (!STOP.has(w)) out.add(w);
  return out;
}

/** a neighbour must match at least this well, and this many times better than the question the key named */
const MIN_SCORE = 2;
const RATIO = 3;

export function alignKeyByContent(questions: Question[], textOf: (q: Question) => string): { questions: Question[]; moved: number; cleared: number } {
  const toks = questions.map((q) => contentTokens(textOf(q)));
  // rare words weigh more: a word on every page says nothing about which question it is
  const df = new Map<string, number>();
  for (const s of toks) for (const w of s) df.set(w, (df.get(w) ?? 0) + 1);
  const score = (e: Set<string>, i: number) => {
    if (i < 0 || i >= toks.length) return 0;
    let s = 0;
    for (const w of e) if (toks[i].has(w)) s += 1 / df.get(w)!;
    return s;
  };
  // where each question's key answer belongs (index into questions)
  const home = questions.map((q, i) => {
    if (!q.answer || !q.explanation) return i;
    const e = contentTokens(q.explanation.slice(0, 600));
    if (e.size < 5) return i;
    const own = score(e, i);
    let best = i;
    let bestScore = own;
    for (const j of [i - 1, i + 1]) {
      const s = score(e, j);
      if (s > bestScore) [best, bestScore] = [j, s];
    }
    return best !== i && bestScore >= MIN_SCORE && bestScore >= RATIO * own ? best : i;
  });
  // a lost item number shifts every answer after it, so real slips come in runs: two or more answers in a row that
  // each describe their next (or previous) question. A single one is usually a two-question set whose shared case
  // is printed with one of them only, and is left alone.
  const raw = [...home];
  raw.forEach((h, i) => {
    if (h === i) return;
    const d = h - i;
    if (raw[i + d] !== i + 2 * d && raw[i - d] !== i) home[i] = i;
  });
  const touched = new Set<number>();
  home.forEach((h, i) => {
    if (h !== i) touched.add(h).add(i);
  });
  if (!touched.size) return { questions, moved: 0, cleared: 0 };
  let moved = 0;
  let cleared = 0;
  const out = questions.map((q, k) => {
    if (!touched.has(k)) return q;
    // an answer that moved here clearly describes this question; it wins over the one the key filed here
    const from = home.map((h, i) => (h === k && (i !== k || questions[k].answer) ? i : -1)).filter((i) => i >= 0);
    const letters = new Set(from.map((i) => questions[i].answer));
    if (letters.size === 1 && from.length) {
      // the answer that moved here, or this question's own when both agree
      const src = questions[from.find((i) => i !== k) ?? k];
      if (src === q) return q;
      moved++;
      // below 0.6: the answer key check lists it for review
      return { ...q, answer: src.answer, explanation: src.explanation, keyConfidence: Math.min(src.keyConfidence ?? 1, 0.5), choiceCount: Math.max(q.choiceCount, src.answer.charCodeAt(0) - 64) };
    }
    cleared++;
    return { ...q, answer: '', explanation: '', keyConfidence: 0 };
  });
  return { questions: out, moved, cleared };
}
