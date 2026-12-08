/**
 * Auto-crop: trim a page to the question content, dropping browser toolbars, app headers, footers and docks
 * that appear in screenshots. Pure function on RGBA pixels (plus optional word boxes) so it can be unit-tested.
 */
import type { Rect, Word } from '../types';

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

const lum = (d: Uint8ClampedArray, i: number) => (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;

/**
 * 1. Classify each pixel row as "background" (light, nearly empty), "content" (light background with ink) or
 *    "bar" (mostly dark or colored: toolbars, headers, docks, black screen borders).
 * 2. The question lives in the tallest stretch without bars.
 * 3. Within it, trim to the ink (text and images), padded a little; word boxes widen it if OCR found text the
 *    pixel pass missed.
 */
export function detectCrop(px: Pixels, words: Word[] = []): Rect {
  const { data, width: W, height: H } = px;
  if (W < 8 || H < 8) return { x: 0, y: 0, w: 1, h: 1 };
  const light = (i: number) => {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    // white or very light gray, and not strongly colored
    return lum(data, i) > 205 && Math.max(r, g, b) - Math.min(r, g, b) < 40;
  };
  // a "bar" row is mostly ONE non-light color (toolbars, headers, docks); rows of text or photos are mixed
  const rowBar = new Uint8Array(H);
  const hist = new Uint32Array(4096);
  for (let y = 0; y < H; y++) {
    let n = 0;
    hist.fill(0);
    let top = 0;
    let topBin = 0;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (light(i)) n++;
      const bin = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
      if (++hist[bin] > top) {
        top = hist[bin];
        topBin = bin;
      }
    }
    const domLight = ((topBin >> 8) << 4) * 0.299 + (((topBin >> 4) & 15) << 4) * 0.587 + ((topBin & 15) << 4) * 0.114 > 200;
    // toolbars are nearly all one color with little white; a dark picture (x-ray, CT, photo) sits on a white page,
    // so its rows still have plenty of white and must never be treated as a bar
    rowBar[y] = n / W < 0.22 && top / W > 0.45 && !domLight ? 1 : 0;
  }
  // toolbars are short: a tall block of "bar" rows is a wide dark picture (an x-ray across the page), keep it
  for (let y = 0; y < H; ) {
    if (!rowBar[y]) {
      y++;
      continue;
    }
    let e = y;
    while (e + 1 < H && rowBar[e + 1]) e++;
    const atEdge = y < H * 0.04 || e > H * 0.96;
    if (e - y + 1 > H * (atEdge ? 0.16 : 0.1)) rowBar.fill(0, y, e + 1);
    y = e + 1;
  }
  const isBar = (y: number) => rowBar[y] === 1;

  // tallest run of non-bar rows (bars of 1-2 px, like divider lines, do not split a run)
  let bestA = 0;
  let bestB = H - 1;
  let bestLen = -1;
  let a = -1;
  let barRun = 0;
  for (let y = 0; y <= H; y++) {
    const bar = y === H || isBar(y);
    if (!bar) {
      if (a < 0) a = y;
      barRun = 0;
    } else {
      barRun++;
      if (a >= 0 && (barRun > 2 || y === H)) {
        const b = y - barRun;
        if (b - a > bestLen) {
          bestLen = b - a;
          bestA = a;
          bestB = b;
        }
        a = -1;
      }
    }
  }
  if (bestLen < H * 0.15) return { x: 0, y: 0, w: 1, h: 1 };

  // columns inside the band: drop dark side bars (scrollbars, dark sidebars)
  const colBar = new Uint8Array(W);
  const bandH = bestB - bestA + 1;
  for (let x = 0; x < W; x++) {
    let n = 0;
    hist.fill(0);
    let top = 0;
    let topBin = 0;
    for (let y = bestA; y <= bestB; y++) {
      const i = (y * W + x) * 4;
      if (light(i)) n++;
      const bin = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
      if (++hist[bin] > top) {
        top = hist[bin];
        topBin = bin;
      }
    }
    const domLight = ((topBin >> 8) << 4) * 0.299 + (((topBin >> 4) & 15) << 4) * 0.587 + ((topBin & 15) << 4) * 0.114 > 200;
    colBar[x] = n / bandH < 0.22 && top / bandH > 0.45 && !domLight ? 1 : 0;
  }
  // side bars (scrollbars, dark sidebars, a dark desktop around a window) only ever sit at the left and right edges:
  // trim bar columns that connect to an edge (small gaps allowed); anything between them, such as an x-ray beside or
  // between the text, stays
  const gapMax = Math.max(2, Math.round(W * 0.01));
  const edgeRun = (from: number, dir: 1 | -1) => {
    let x = from;
    let last = from - dir;
    let gap = 0;
    while (x >= 0 && x < W) {
      if (colBar[x]) {
        last = x;
        gap = 0;
      } else if (++gap > gapMax) break;
      x += dir;
    }
    return last;
  };
  let cA = edgeRun(0, 1) + 1;
  let cB = edgeRun(W - 1, -1) - 1;
  // a wide "bar" at an edge is a picture filling that side, not a sidebar
  if (cA > W * 0.25) cA = 0;
  if (cB < W * 0.75) cB = W - 1;
  if (cB - cA < W * 0.2) {
    cA = 0;
    cB = W - 1;
  }

  // ink extents within the band
  let x0 = W;
  let x1 = -1;
  let y0 = H;
  let y1 = -1;
  for (let y = bestA; y <= bestB; y++) {
    for (let x = cA; x <= cB; x++) {
      const i = (y * W + x) * 4;
      if (lum(data, i) < 170) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  const band: Rect = { x: cA / W, y: bestA / H, w: (cB - cA + 1) / W, h: (bestB - bestA + 1) / H };
  if (x1 < 0) return band;

  // light-colored toolbars: a thin strip of ink at the very top or bottom, cut off from the question by a wide
  // blank gap, is page furniture (icons, "Question 3 of 50", a toolbar), not part of the question
  {
    const rowInk = new Uint8Array(H);
    for (let y = y0; y <= y1; y++) {
      for (let x = cA; x <= cB; x++) {
        if (lum(data, (y * W + x) * 4) < 170) {
          rowInk[y] = 1;
          break;
        }
      }
    }
    const runs: [number, number][] = [];
    for (let y = y0; y <= y1; y++) {
      if (!rowInk[y]) continue;
      let e = y;
      while (e + 1 <= y1 && (rowInk[e + 1] || (e + 2 <= y1 && rowInk[e + 2]))) e++;
      runs.push([y, e]);
      y = e;
    }
    if (runs.length >= 3) {
      const first = runs[0];
      const gapTop = runs[1][0] - first[1];
      if (first[1] - first[0] < H * 0.04 && first[0] < bestA + H * 0.04 && gapTop > H * 0.012 && y1 - runs[1][0] > H * 0.2) y0 = runs[1][0];
      const last = runs[runs.length - 1];
      const prev = runs[runs.length - 2];
      // (only a thin strip: a short picture far below the choices is still part of the question)
      if (last[1] - last[0] < H * 0.05 && last[1] > bestB - H * 0.08 && last[0] - prev[1] > H * 0.15) y1 = prev[1];
      // recompute the horizontal extent for the rows kept
      if (y0 !== first[0] || y1 !== last[1]) {
        x0 = W;
        x1 = -1;
        for (let y = y0; y <= y1; y++)
          for (let x = cA; x <= cB; x++)
            if (lum(data, (y * W + x) * 4) < 170) {
              if (x < x0) x0 = x;
              if (x > x1) x1 = x;
            }
      }
    }
  }
  // safety net for any PDF: a picture (gray or dark, picture-sized) left outside the area is pulled back in, so an
  // x-ray, CT or photo is never trimmed away; thin strips and colored toolbars stay out
  {
    const content = new Uint8Array(H);
    const paleRow = new Uint8Array(H);
    for (let y = 0; y < H; y++) {
      let n = 0;
      // pale pictures (a blood smear, a rash, skin) have no dark pixels: count tinted pixels and how often the row
      // switches between tint and white; a textured row is a picture, a flat gray panel or light toolbar is not
      let tint = 0;
      let flips = 0;
      let prev = false;
      for (let x = cA; x <= cB; x++) {
        const i = (y * W + x) * 4;
        const r0 = data[i];
        const g0 = data[i + 1];
        const b0 = data[i + 2];
        const l = lum(data, i);
        if (l < 150 && Math.max(r0, g0, b0) - Math.min(r0, g0, b0) < 45) n++;
        const t = l < 235;
        if (t) tint++;
        if (t !== prev) flips++;
        prev = t;
      }
      const cw = cB - cA + 1;
      const pale = tint > cw * 0.04 && tint < cw * 0.85 && flips >= 12;
      paleRow[y] = !isBar(y) && pale ? 1 : 0;
      if (y >= y0 && y <= y1) continue;
      content[y] = !isBar(y) && (n > cw * 0.02 || pale) ? 1 : 0;
    }
    const grow = (from: number, dir: 1 | -1) => {
      // walk away from the area across small blank gaps; keep a run only if it is picture-sized
      let y = from;
      let edge = from;
      let gap = 0;
      let run = 0;
      while (y >= 0 && y < H) {
        if (content[y]) {
          run++;
          gap = 0;
          if (run > H * 0.04) edge = y;
        } else if (++gap > H * 0.03) break;
        y += dir;
      }
      return edge;
    };
    const up = grow(y0 - 1, -1);
    const down = grow(y1 + 1, 1);
    if (up < y0 - 1 || down > y1 + 1) {
      for (let y = Math.min(up, y0); y <= Math.max(down, y1); y++)
        for (let x = cA; x <= cB; x++)
          if (lum(data, (y * W + x) * 4) < 170) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
          }
      y0 = Math.min(y0, up);
      y1 = Math.max(y1, down);
    }
    // a pale picture running past the side of the text: widen to its tinted runs (4px or more, so a thin border line
    // does not count), when enough rows (picture-sized) reach out
    const run = (y: number, from: number, to: number, dir: 1 | -1) => {
      let far = -1;
      let len = 0;
      let gap = 0;
      for (let x = from; dir > 0 ? x <= to : x >= to; x += dir) {
        if (lum(data, (y * W + x) * 4) < 235) {
          len++;
          gap = 0;
          if (len >= 4) far = x;
        } else {
          len = 0;
          if (++gap > W * 0.08) break;
        }
      }
      return far;
    };
    const rights: number[] = [];
    const lefts: number[] = [];
    for (let y = y0; y <= y1; y++) {
      if (!paleRow[y]) continue;
      const r0 = run(y, x1 + 1, cB, 1);
      if (r0 > x1) rights.push(r0);
      const l0 = run(y, x0 - 1, cA, -1);
      if (l0 >= 0 && l0 < x0) lefts.push(l0);
    }
    const picRows = H * 0.04;
    if (rights.length > picRows) x1 = Math.max(x1, rights.sort((a, b) => a - b)[Math.floor(rights.length * 0.9)]);
    if (lefts.length > picRows) x0 = Math.min(x0, lefts.sort((a, b) => a - b)[Math.floor(lefts.length * 0.1)]);
  }
  let r: Rect = { x: x0 / W, y: y0 / H, w: (x1 - x0 + 1) / W, h: (y1 - y0 + 1) / H };
  // include words found by OCR / the PDF that sit inside the band
  for (const w of words) {
    const cx = w.x + w.w / 2;
    const cy = w.y + w.h / 2;
    if (cx < band.x || cx > band.x + band.w || cy < y0 / H || cy > (y1 + 1) / H) continue;
    r = union(r, w);
  }
  const padX = 0.02;
  const padY = 0.02;
  r = { x: r.x - padX, y: r.y - padY, w: r.w + 2 * padX, h: r.h + 2 * padY };
  r = intersect(r, band);
  // paragraphs of text left outside (a dark picture or table split the page into two bands): toolbars hold a few
  // words, so many words outside means the band is wrong; take them back in
  const outside = words.filter((w) => {
    const cy = w.y + w.h / 2;
    return cy < r.y || cy > r.y + r.h;
  });
  if (outside.length >= 40 && outside.length >= words.length * 0.25) {
    for (const w of outside) r = union(r, w);
    r = intersect({ x: r.x - padX, y: r.y - padY, w: r.w + 2 * padX, h: r.h + 2 * padY }, { x: 0, y: 0, w: 1, h: 1 });
  }
  // nothing worth cropping: keep the full page
  if (r.w > 0.96 && r.h > 0.96) return { x: 0, y: 0, w: 1, h: 1 };
  return r;
}

export function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}
export function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, w: Math.max(0.01, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0.01, Math.min(a.y + a.h, b.y + b.h) - y) };
}

/**
 * Which choice is highlighted (yellow or green marker behind the text)? Keys that mark the answer only by
 * highlighting it. Returns the letter when one choice clearly stands out.
 */
export function highlightedChoice(px: Pixels, choices: { letter: string; x: number; y: number; w: number; h: number }[]): string | null {
  const { data, width: W, height: H } = px;
  // look at each choice's first line only: the last choice's region can run into the explanation below it
  const hs = choices.map((c) => c.h).sort((a, b) => a - b);
  const lineH = hs[Math.floor(hs.length / 2)] ?? 0.02;
  const score = choices.map((c) => {
    const x0 = Math.max(0, Math.floor(c.x * W));
    const x1 = Math.min(W - 1, Math.ceil((c.x + c.w) * W));
    const y0 = Math.max(0, Math.floor(c.y * H));
    const y1 = Math.min(H - 1, Math.ceil((c.y + Math.min(c.h, lineH * 1.1)) * H));
    let n = 0;
    let hit = 0;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const i = (y * W + x) * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        n++;
        const yellow = r > 190 && g > 180 && b < 140 && Math.abs(r - g) < 70;
        const green = g > 150 && r < 170 && b < 170 && g - Math.max(r, b) > 40;
        // a gray shaded row (tables that mark the answer by shading its cell)
        const lumi = r * 0.299 + g * 0.587 + b * 0.114;
        const gray = Math.max(r, g, b) - Math.min(r, g, b) < 24 && lumi >= 105 && lumi <= 222;
        if (yellow || green || gray) hit++;
      }
    return n ? hit / n : 0;
  });
  let best = -1;
  for (let i = 0; i < score.length; i++) if (best < 0 || score[i] > score[best]) best = i;
  if (best < 0) return null;
  const second = Math.max(0, ...score.filter((_, i) => i !== best));
  return score[best] > 0.12 && score[best] > second * 3 ? choices[best].letter : null;
}

/** Rows with ink (dark pixels) inside a rectangle, merged into bands (page fractions). */
/** Rows of the page with ink, as [top, bottom, left, right] page fractions. */
export function inkBands(px: Pixels, within: Rect): [number, number, number, number][] {
  const { data, width: W, height: H } = px;
  const x0 = Math.max(0, Math.floor(within.x * W));
  const x1 = Math.min(W - 1, Math.ceil((within.x + within.w) * W));
  const y0 = Math.max(0, Math.floor(within.y * H));
  const y1 = Math.min(H - 1, Math.ceil((within.y + within.h) * H));
  const bands: [number, number, number, number][] = [];
  let start = -1;
  let gap = 0;
  let left = W;
  let right = -1;
  for (let y = y0; y <= y1 + 1; y++) {
    let ink = false;
    if (y <= y1) {
      let n = 0;
      let l = -1;
      let r = -1;
      for (let x = x0; x <= x1; x++) {
        if (lum(data, (y * W + x) * 4) < 200) {
          n++;
          if (l < 0) l = x;
          r = x;
        }
      }
      if (n >= 2) {
        ink = true;
        left = Math.min(left, l);
        right = Math.max(right, r);
      }
    }
    if (ink) {
      if (start < 0) start = y;
      gap = 0;
    } else if (start >= 0) {
      gap++;
      if (gap > H * 0.006 || y > y1) {
        bands.push([start / H, (y - gap + 1) / H, left / W, (right + 1) / W]);
        start = -1;
        gap = 0;
        left = W;
        right = -1;
      }
    }
  }
  return bands;
}

/**
 * Find the page's own radio-button circles: for each choice line (label position, page fractions), look just left
 * of the label for a small, roughly round, dark ring. Returns one rect per line (or null).
 */
export function findRadios(px: Pixels, labels: { x: number; y: number; h: number }[]): (Rect | null)[] {
  const { data, width: W, height: H } = px;
  const dark = (x: number, y: number) => lum(data, (y * W + x) * 4) < 175;
  return labels.map((l) => {
    const hPx = l.h * H;
    const x1 = Math.floor(l.x * W) - 1;
    const x0 = Math.max(0, Math.floor(x1 - hPx * 3.2));
    const y0 = Math.max(0, Math.floor(l.y * H - hPx * 0.35));
    const y1 = Math.min(H - 1, Math.ceil(l.y * H + hPx * 1.35));
    if (x1 <= x0 + 2) return null;
    // the right-most blob of dark pixels before the label: walk left past the gap, then collect the blob
    const colDark = (x: number) => {
      for (let y = y0; y <= y1; y++) if (dark(x, y)) return true;
      return false;
    };
    let x = x1;
    let gapRun = 0;
    // skip the label's own left edge if we started inside it
    while (x > x0 && colDark(x)) x--;
    while (x > x0 && !colDark(x)) {
      x--;
      gapRun++;
    }
    if (x <= x0 || gapRun > hPx * 2.5) return null;
    const bx1 = x;
    while (x > x0 && colDark(x)) x--;
    const bx0 = x + 1;
    let by0 = y1;
    let by1 = y0;
    let n = 0;
    for (let yy = y0; yy <= y1; yy++)
      for (let xx = bx0; xx <= bx1; xx++)
        if (dark(xx, yy)) {
          n++;
          if (yy < by0) by0 = yy;
          if (yy > by1) by1 = yy;
        }
    const w = bx1 - bx0 + 1;
    const h = by1 - by0 + 1;
    if (w < hPx * 0.45 || w > hPx * 1.9 || h < hPx * 0.45 || h > hPx * 1.9) return null;
    if (w / h < 0.7 || w / h > 1.4) return null;
    // a ring is hollow: the centre is light
    const cx = Math.round((bx0 + bx1) / 2);
    const cy = Math.round((by0 + by1) / 2);
    if (dark(cx, cy) && n > w * h * 0.6) return null;
    return { x: bx0 / W, y: by0 / H, w: w / W, h: h / H };
  });
}
