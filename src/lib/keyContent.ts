/**
 * Content check of a parsed answer key against the questions. A key's explanation repeats details of its own
 * question (the age, the symptoms, the findings), so when the explanation filed under question n clearly describes
 * question n+1 (or n-1) instead, the key was read one step off: bad OCR lost an item number and the answers that
 * follow slid by one. Those answers move to the question they describe; a question left without one is cleared
 * (a blank answer is flagged for review, a wrong one is not). Pure: the caller supplies each question's text.
 */
import type { Question } from '../types';
import { resolveAnswerText, type KeyEntry } from './keyParser';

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
  // a lost item number leaves a gap in the key (a question with no answer, or one filled in by guesswork): a run of
  // moves with no gap in or right next to it is a set of questions sharing one case or one list of options, not a slip
  const gap = (j: number) => j >= 0 && j < questions.length && (!questions[j].answer || (questions[j].keyConfidence ?? 1) < 0.95);
  for (let s = 0; s < home.length; ) {
    if (home[s] === s) {
      s++;
      continue;
    }
    const d = home[s] - s;
    let e = s;
    while (e + 1 < home.length && home[e + 1] - (e + 1) === d) e++;
    let ok = false;
    for (let j = s - 1; j <= e + 1 && !ok; j++) ok = gap(j);
    if (!ok) for (let j = s; j <= e; j++) home[j] = j;
    s = e + 1;
  }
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

const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Keys that list the questions in another order but repeat each one's opening words ("12. A 52-year-old woman
 * comes to the physician because…"): each key entry goes to the one question whose text starts the same way.
 * Used only when most entries carry their opening words and most of those find exactly one question; then the key's
 * own numbers are not trusted, and questions no entry was matched to are left without an answer.
 */
export function placeKeyByStem(questions: Question[], entries: KeyEntry[], textOf: (q: Question) => string): Question[] | null {
  const withStem = entries.filter((e) => e.stem && squash(e.stem).length >= 20 && (e.answer || e.answerText));
  if (withStem.length < Math.max(5, entries.length * 0.5)) return null;
  const texts = questions.map((q) => squash(textOf(q)));
  const pick = new Map<number, KeyEntry>();
  const taken = new Set<number>();
  let matched = 0;
  for (const e of withStem) {
    const s = squash(e.stem!);
    // the first words are enough and survive OCR slips further on; fall back to fewer when nothing matches
    let hits: number[] = [];
    for (const len of [40, 28, 20]) {
      const key = s.slice(0, len);
      hits = texts.map((t, i) => (t.includes(key) ? i : -1)).filter((i) => i >= 0);
      if (hits.length) break;
    }
    if (hits.length !== 1 || taken.has(hits[0])) continue;
    taken.add(hits[0]);
    pick.set(hits[0], e);
    matched++;
  }
  if (matched < withStem.length * 0.6) return null;
  return questions.map((q, i) => {
    const e = pick.get(i);
    const base: Question = { ...q, answer: '', explanation: '', answerText: undefined, keyConfidence: undefined };
    if (!e) return base;
    let answer = e.answer;
    if (!answer && e.answerText) answer = q.choiceTexts?.length ? resolveAnswerText(e.answerText, q.choiceTexts) : '';
    const out: Question = { ...base, answer, explanation: e.explanation, keyConfidence: Math.min(e.conf, 0.9) };
    if (!answer && e.answerText) out.answerText = e.answerText;
    if (answer && answer.charCodeAt(0) - 64 > out.choiceCount) out.choiceCount = answer.charCodeAt(0) - 64;
    return out;
  });
}
