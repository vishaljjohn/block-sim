/**
 * Find pictures (photos, ECGs, x-rays, diagrams) on a page so they can be zoomed. Pure function on RGBA pixels
 * plus the page's word boxes: dense, non-white areas that are not text.
 */
import type { Rect, Word } from '../types';
import type { Pixels } from './crop';

interface Grid {
  CELL: number;
  gw: number;
  gh: number;
  W: number;
  H: number;
  /** cell covered by a word box (a little padding) */
  text: Uint8Array;
  /** cell with ink that is not text */
  pic: Uint8Array;
}

/** lines: also count cells crossed by a thin dark line (drawings, graphs), not only solidly inked ones */
function inkGrid(px: Pixels, words: Word[], within: Rect, lines = false): Grid {
  const { data, width: W, height: H } = px;
  const CELL = Math.max(4, Math.round(W / 120));
  const gw = Math.ceil(W / CELL);
  const gh = Math.ceil(H / CELL);
  // text cells: covered by a word box (a little padding)
  const text = new Uint8Array(gw * gh);
  for (const w of words) {
    const x0 = Math.max(0, Math.floor(((w.x - 0.004) * W) / CELL));
    const x1 = Math.min(gw - 1, Math.floor(((w.x + w.w + 0.004) * W) / CELL));
    const y0 = Math.max(0, Math.floor(((w.y - 0.003) * H) / CELL));
    const y1 = Math.min(gh - 1, Math.floor(((w.y + w.h + 0.003) * H) / CELL));
    for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) text[gy * gw + gx] = 1;
  }
  const pic = new Uint8Array(gw * gh);
  const wx0 = within.x * W;
  const wx1 = (within.x + within.w) * W;
  const wy0 = within.y * H;
  const wy1 = (within.y + within.h) * H;
  for (let gy = 0; gy < gh; gy++)
    for (let gx = 0; gx < gw; gx++) {
      if (text[gy * gw + gx]) continue;
      const cx = gx * CELL + CELL / 2;
      const cy = gy * CELL + CELL / 2;
      if (cx < wx0 || cx > wx1 || cy < wy0 || cy > wy1) continue;
      let ink = 0;
      let dark = 0;
      let n = 0;
      for (let y = gy * CELL; y < Math.min(H, gy * CELL + CELL); y++)
        for (let x = gx * CELL; x < Math.min(W, gx * CELL + CELL); x++) {
          const i = (y * W + x) * 4;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const lum = (r * 299 + g * 587 + b * 114) / 1000;
          if (lum < 238 || Math.max(r, g, b) - Math.min(r, g, b) > 25) ink++;
          if (lum < 140) dark++;
          n++;
        }
      if (n && (ink / n > 0.3 || (lines && dark / n > 0.06))) pic[gy * gw + gx] = 1;
    }
  // thin rules (a line under a header, a box border) would join a picture to the text around it: drop them
  const thin = new Uint8Array(gw * gh);
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < gw && y < gh ? pic[y * gw + x] : 0);
  for (let gy = 0; gy < gh; gy++) {
    let run = 0;
    for (let gx = 0; gx <= gw; gx++) {
      const flat = gx < gw && at(gx, gy) && !(at(gx, gy - 1) && at(gx, gy - 2)) && !(at(gx, gy + 1) && at(gx, gy + 2)) && !(at(gx, gy - 1) && at(gx, gy + 1));
      if (flat) run++;
      else {
        if (run >= 15) for (let k = gx - run; k < gx; k++) thin[gy * gw + k] = 1;
        run = 0;
      }
    }
  }
  for (let gx = 0; gx < gw; gx++) {
    let run = 0;
    for (let gy = 0; gy <= gh; gy++) {
      const flat = gy < gh && at(gx, gy) && !(at(gx - 1, gy) && at(gx - 2, gy)) && !(at(gx + 1, gy) && at(gx + 2, gy)) && !(at(gx - 1, gy) && at(gx + 1, gy));
      if (flat) run++;
      else {
        if (run >= 15) for (let k = gy - run; k < gy; k++) thin[k * gw + gx] = 1;
        run = 0;
      }
    }
  }
  for (let i = 0; i < pic.length; i++) if (thin[i]) pic[i] = 0;
  return { CELL, gw, gh, W, H, text, pic };
}

/** Connected regions of picture cells (8-neighbour, bridging 1-cell gaps), with their fill and text share. */
function regions(g: Grid, skip?: Uint8Array) {
  const { CELL, gw, gh, W, H, text, pic } = g;
  const seen = new Uint8Array(gw * gh);
  const out: { r: Rect; fill: number; textShare: number }[] = [];
  for (let s = 0; s < gw * gh; s++) {
    if (!pic[s] || seen[s] || skip?.[s]) continue;
    let minx = gw;
    let maxx = 0;
    let miny = gh;
    let maxy = 0;
    let count = 0;
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      const cx = c % gw;
      const cy = (c - cx) / gw;
      count++;
      minx = Math.min(minx, cx);
      maxx = Math.max(maxx, cx);
      miny = Math.min(miny, cy);
      maxy = Math.max(maxy, cy);
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const k = ny * gw + nx;
          if (pic[k] && !seen[k] && !skip?.[k]) {
            seen[k] = 1;
            stack.push(k);
          }
        }
    }
    const r: Rect = { x: (minx * CELL) / W, y: (miny * CELL) / H, w: ((maxx - minx + 1) * CELL) / W, h: ((maxy - miny + 1) * CELL) / H };
    let textCells = 0;
    for (let gy = miny; gy <= maxy; gy++) for (let gx = minx; gx <= maxx; gx++) textCells += text[gy * gw + gx];
    const box = (maxx - minx + 1) * (maxy - miny + 1);
    out.push({ r, fill: count / box, textShare: textCells / box });
  }
  return out;
}

export function detectFigures(px: Pixels, words: Word[], within: Rect = { x: 0, y: 0, w: 1, h: 1 }): Rect[] {
  const g = inkGrid(px, words, within);
  const out: Rect[] = [];
  const within0 = within.w * within.h;
  for (const { r, fill, textShare } of regions(g)) {
    // text inside the box: a picture has at most a few labels; a box full of words is text (a screenshot's frame or a
    // shaded panel joined it into one region), and must never cover the question with a zoom area
    // big enough to be a picture, and solid enough not to be scattered marks
    if (r.w >= 0.08 && r.h >= 0.06 && fill >= 0.25 && textShare < 0.12 && r.w * r.h < within0 * 0.85) out.push(r);
  }
  return out.sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 6);
}

/**
 * Ink that is neither text nor one of the given pictures (page fractions): something the text view could not show
 * (a picture that was not found, a drawing, a table's ruled cells). Small marks (radio buttons, icons) are left out.
 */
export function leftoverInk(px: Pixels, words: Word[], figures: Rect[]): Rect[] {
  const g = inkGrid(px, words, { x: 0, y: 0, w: 1, h: 1 }, true);
  const skip = new Uint8Array(g.gw * g.gh);
  for (const f of figures)
    for (let gy = Math.floor((f.y * g.H) / g.CELL) - 1; gy <= Math.ceil(((f.y + f.h) * g.H) / g.CELL) + 1; gy++)
      for (let gx = Math.floor((f.x * g.W) / g.CELL) - 1; gx <= Math.ceil(((f.x + f.w) * g.W) / g.CELL) + 1; gx++) if (gx >= 0 && gy >= 0 && gx < g.gw && gy < g.gh) skip[gy * g.gw + gx] = 1;
  return regions(g, skip)
    // a region full of words is a shaded panel or background behind text, not a picture
    .filter(({ r, textShare }) => r.w >= 0.04 && r.h >= 0.03 && textShare < 0.12)
    .map(({ r }) => r);
}
