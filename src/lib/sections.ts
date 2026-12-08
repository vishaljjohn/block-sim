/**
 * Files with several sections whose numbering starts again at 1 ("Section 2: Item 1 of 50"). The question numbers
 * and "Item N of M" headers of later sections are shifted so the whole file counts on (section 2's item 1 becomes 51),
 * before the layout and the answer key are read. Questions and key then match by number as usual. Pure.
 */
const SECTION_ITEM_RE = /\b(?:section|block|part)\s*(\d{1,2})\s*[:.;,]?\s*(?:[Il1|]?tem|question)\s*[:#]?\s*(\d{1,3})\s*(?:of|0f|ot)\s*(\d{1,3})\b/i;
const ITEM_RE = /(\b(?:[Il1|]?tem|question)\s*[:#]?\s*)(\d{1,3})(\s*(?:of|0f|ot)\s*)(\d{1,3})\b/i;
// a question number at the start of a line ("12. A man…", "x 12. …" with a stray mark in front)
const START_RE = /^(\s*(?:[^\w\s]{1,3}\s*|[1lI|vVxXyY*+]{1,2}\s+)?)(\d{1,3})(\s?[.),]\s)/;

export interface SectionPlan {
  /** number to add to item numbers on each page */
  offsets: Map<number, number>;
  /** items per section */
  per: number;
  total: number;
}

/** The sections of a file from its pages' text; null unless at least two sections are clearly there. */
export function sectionPlan(pages: { page: number; text: string }[]): SectionPlan | null {
  const hits: { page: number; s: number; m: number }[] = [];
  for (const p of pages) {
    const m = SECTION_ITEM_RE.exec(p.text);
    if (m) hits.push({ page: p.page, s: Number(m[1]), m: Number(m[3]) });
  }
  if (hits.length < 6) return itemRestartPlan(pages);
  const count = <T,>(xs: T[]) => xs.reduce((mp, x) => mp.set(x, (mp.get(x) ?? 0) + 1), new Map<T, number>());
  const per = [...count(hits.map((h) => h.m))].sort((a, b) => b[1] - a[1])[0][0];
  const ok = hits.filter((h) => h.m === per);
  // a section is real when several pages name it (a misread digit names one page only)
  const min = Math.max(3, ok.length * 0.05);
  const secs = [...count(ok.map((h) => h.s))].filter(([, c]) => c >= min).map(([s]) => s).sort((a, b) => a - b);
  if (secs.length < 2 || per < 10) return null;
  const rank = new Map(secs.map((s, i) => [s, i]));
  const byPage = new Map(ok.filter((h) => rank.has(h.s)).map((h) => [h.page, rank.get(h.s)!]));
  const offsets = new Map<number, number>();
  const sorted = [...pages].sort((a, b) => a.page - b.page);
  const hitPages = sorted.map((p) => p.page).filter((pg) => byPage.has(pg));
  let cur = 0;
  for (const p of sorted) {
    const r = byPage.get(p.page);
    // sections only move forward, and a move needs the next header to agree: a stray section number (a misread,
    // or a summary page out of order) changes nothing
    if (r != null && r > cur) {
      const next = hitPages[hitPages.indexOf(p.page) + 1];
      if (next == null || byPage.get(next) === r) cur = r;
    }
    offsets.set(p.page, cur * per);
  }
  return { offsets, per, total: secs.length * per };
}

/**
 * "Item 1 of 40" … "Item 40 of 40", then "Item 1 of 40" again with no section named: blocks one after another.
 * A restart needs the earlier block to have reached most of its count and the next header to count on from it.
 */
function itemRestartPlan(pages: { page: number; text: string }[]): SectionPlan | null {
  const hits: { page: number; k: number; m: number }[] = [];
  for (const p of [...pages].sort((a, b) => a.page - b.page)) {
    const m = ITEM_RE.exec(p.text);
    if (m) hits.push({ page: p.page, k: Number(m[2]), m: Number(m[4]) });
  }
  if (hits.length < 6) return null;
  const counts = new Map<number, number>();
  for (const h of hits) counts.set(h.m, (counts.get(h.m) ?? 0) + 1);
  const per = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const ok = hits.filter((h) => h.m === per && h.k >= 1 && h.k <= per);
  const blockOf = new Map<number, number>();
  let block = 0;
  let last = 0;
  ok.forEach((h, i) => {
    const next = ok[i + 1];
    if (h.k <= 3 && last >= per * 0.6 && (!next || (next.k >= h.k && next.k <= h.k + 5))) block++;
    if (h.k <= 3 && last >= per * 0.6 && !(next && next.k >= h.k && next.k <= h.k + 5)) return; // a stray "1"
    last = h.k;
    blockOf.set(h.page, block);
  });
  if (block < 1 || per < 10) return null;
  const offsets = new Map<number, number>();
  let cur = 0;
  for (const p of [...pages].sort((a, b) => a.page - b.page)) {
    const b = blockOf.get(p.page);
    if (b != null && b >= cur) cur = b;
    offsets.set(p.page, cur * per);
  }
  return { offsets, per, total: (block + 1) * per };
}

/** The item each page shows, from its "Item N of M" header (carried on to pages without one). */
function pageItems(pages: { page: number; text: string }[], per: number): Map<number, number> {
  const out = new Map<number, number>();
  let k = 0;
  for (const p of [...pages].sort((a, b) => a.page - b.page)) {
    const m = ITEM_RE.exec(p.text);
    if (m && Number(m[4]) === per) k = Number(m[2]);
    out.set(p.page, k);
  }
  return out;
}

/**
 * One line's numbers moved into the whole-file count. A number at the start of a line is shifted only when it is the
 * item the page's header names (or the next one, written "8." not "8)": OCR reads a choice "B)" as "8)"): a numbered
 * list inside an explanation keeps its numbers.
 */
export function shiftLine(text: string, off: number, plan: SectionPlan, item = 0): string {
  if (!off) {
    // first section: only the total changes ("Item 3 of 50" → "of 200"), so the count is not capped at 50
    return text.replace(ITEM_RE, (all, a, n, b, m) => (Number(m) === plan.per ? `${a}${n}${b}${plan.total}` : all));
  }
  let t = text.replace(ITEM_RE, (all, a, n, b, m) => (Number(m) === plan.per && Number(n) <= plan.per ? `${a}${Number(n) + off}${b}${plan.total}` : all));
  t = t.replace(START_RE, (all, a, n, b) => (Number(n) >= 1 && Number(n) <= plan.per && (!item || Number(n) === item || (Number(n) === item + 1 && !b.includes(')'))) ? `${a}${Number(n) + off}${b}` : all));
  return t;
}

/**
 * Files with no section headers whose question numbers simply start again at 1 (blocks scanned one after another).
 * A restart counts only when the earlier run reached 10 and the new one counts 1, 2, 3… up to 10 again, so a short
 * numbered list inside an explanation is not taken for a new block. Returns the number to add at each position.
 */
export function restartOffsets(nums: (number | null)[]): number[] | null {
  const at = nums.map((n, i) => [n, i] as const).filter((x): x is readonly [number, number] => x[0] != null);
  const starts: number[] = []; // positions (into at) where a new block begins
  let runMax = 0;
  for (let k = 0; k < at.length; k++) {
    const n = at[k][0];
    if (n <= 2 && runMax >= 10) {
      // the next numbers must count up from here to 10 before anything bigger turns up
      const seen = new Set<number>([n]);
      for (let j = k + 1; j < at.length && at[j][0] <= 15; j++) seen.add(at[j][0]);
      let got = 0;
      for (let v = 2; v <= 10; v++) if (seen.has(v)) got++;
      if (got >= 7) {
        starts.push(k);
        runMax = n;
        continue;
      }
    }
    if (n <= runMax + 6) runMax = Math.max(runMax, n);
  }
  if (!starts.length) return null;
  // each block adds the size of the blocks before it (its highest number that fits the count)
  const bounds = [0, ...starts, at.length];
  const offs = new Array<number>(nums.length).fill(0);
  let off = 0;
  for (let b = 0; b + 1 < bounds.length; b++) {
    const from = at[bounds[b]][1];
    const to = b + 2 < bounds.length ? at[bounds[b + 1]][1] : nums.length;
    for (let i = from; i < to; i++) offs[i] = off;
    let max = 0;
    for (let k = bounds[b]; k < bounds[b + 1]; k++) if (at[k][0] <= max + 6) max = Math.max(max, at[k][0]);
    off += max;
  }
  return offs;
}

// "Case 12:" / "Case 39 (Item 1 of 2):"
const CASE_RE = /^(\s*(?:Case|Problem)\s*#?\s*)(\d{1,3})(\s*(?:\([^)]{0,20}\))?\s*[:.)])/i;
// "12C": a key line with the number and its answer letter written together
const GLUED_RE = /^(\s*)(\d{1,3})([A-J]\s*[.)]?\s*)$/;
// "12 - C", "12-c", "12 C": a key line with the answer letter after a dash or a space
const DASH_RE = /^(\s*)(\d{1,3})(\s*(?:[-–—=]\s*|\s+(?=[A-J](?:\s|$)))\(?[A-Ja-j]\)?(?![a-z]).*)$/;
const startNum = (t: string) => {
  const c = CASE_RE.exec(t) ?? GLUED_RE.exec(t) ?? DASH_RE.exec(t);
  if (c) return Number(c[2]);
  const m = START_RE.exec(t);
  return m && /\s[A-Z]/.test(t.slice(m[0].length - 1, m[0].length + 1)) ? Number(m[2]) : null;
};
const shiftStart = (t: string, off: number) =>
  !off
    ? t
    : CASE_RE.test(t)
      ? t.replace(CASE_RE, (_all, a, n, b) => `${a}${Number(n) + off}${b}`)
      : GLUED_RE.test(t) || DASH_RE.test(t)
        ? t.replace(GLUED_RE.test(t) ? GLUED_RE : DASH_RE, (_all, a, n, b) => `${a}${Number(n) + off}${b}`)
        : t.replace(START_RE, (_all, a, n, b) => `${a}${Number(n) + off}${b}`);

/** Shift every line of a multi-section file; lines of a single-section file are returned as they are. */
export function applySections<T extends { text: string; page?: number }>(lines: T[]): T[] {
  const texts = new Map<number, string[]>();
  for (const l of lines) if (l.page != null) (texts.get(l.page) ?? texts.set(l.page, []).get(l.page)!).push(l.text);
  const plan = sectionPlan([...texts].map(([page, ts]) => ({ page, text: ts.slice(0, 12).join('\n') })));
  if (!plan) {
    const offs = restartOffsets(lines.map((l) => startNum(l.text)));
    return offs ? lines.map((l, i) => (startNum(l.text) != null ? { ...l, text: shiftStart(l.text, offs[i]) } : l)) : lines;
  }
  const items = pageItems([...texts].map(([page, ts]) => ({ page, text: ts.slice(0, 12).join('\n') })), plan.per);
  return lines.map((l) => (l.page == null ? l : { ...l, text: shiftLine(l.text, plan.offsets.get(l.page) ?? 0, plan, items.get(l.page)) }));
}

/** The same for the layout's page lines (the "Item N of M" toolbar may sit in the header above the content). */
export function applySectionsToPages<P extends { page: number; lines: { text: string }[]; header?: string }>(pls: P[]): P[] {
  const plan = sectionPlan(pls.map((p) => ({ page: p.page, text: [p.header ?? '', ...p.lines.slice(0, 12).map((l) => l.text)].join('\n') })));
  if (!plan) {
    const flat = pls.flatMap((p) => p.lines.map((l) => startNum(l.text)));
    const offs = restartOffsets(flat);
    if (!offs) return pls;
    let i = 0;
    return pls.map((p) => ({ ...p, lines: p.lines.map((l) => { const o = offs[i++]; return startNum(l.text) != null ? { ...l, text: shiftStart(l.text, o) } : l; }) }));
  }
  const items = pageItems(pls.map((p) => ({ page: p.page, text: [p.header ?? '', ...p.lines.slice(0, 12).map((l) => l.text)].join('\n') })), plan.per);
  return pls.map((p) => {
    const off = plan.offsets.get(p.page) ?? 0;
    const item = items.get(p.page);
    return { ...p, header: p.header == null ? p.header : shiftLine(p.header, off, plan, item), lines: p.lines.map((l) => ({ ...l, text: shiftLine(l.text, off, plan, item) })) };
  });
}
