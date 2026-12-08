import { useEffect, useState } from 'react';
import type { PageText, Rect } from '../types';
import { pageHasHiddenText, renderToCanvas, type PdfDoc } from '../lib/pdf';
import { detectFigures, leftoverInk } from '../lib/figures';

/** Pictures on a page, found once per page and kept in memory. */
const figureCache = new Map<string, Promise<{ figs: Rect[]; leftover: Rect[] }>>();
function pageFigures(examId: string, doc: PdfDoc, page: number, pt: PageText): Promise<{ figs: Rect[]; leftover: Rect[] }> {
  const key = `${examId}:${page}:${pt.words.length}`;
  let p = figureCache.get(key);
  if (!p) {
    p = (async () => {
      const c = await renderToCanvas(await doc.getPage(page), 600);
      const img = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
      c.width = c.height = 1;
      const px = { data: img.data, width: img.width, height: img.height };
      const figs = detectFigures(px, pt.words);
      return { figs, leftover: leftoverInk(px, pt.words, figs) };
      // a page that cannot be drawn: no pictures known, and everything counts as unexplained ink
    })().catch(() => ({ figs: [], leftover: [{ x: 0, y: 0, w: 1, h: 1 }] }));
    figureCache.set(key, p);
  }
  return p;
}

export function useFigures(examId: string, doc: PdfDoc, page: number, pt: PageText | undefined): Rect[] {
  const [figs, setFigs] = useState<Rect[]>([]);
  useEffect(() => {
    // without the page's words, text would look like pictures: wait until the page has been read
    if (!pt) return setFigs([]);
    let live = true;
    void pageFigures(examId, doc, page, pt).then((f) => live && setFigs(f.figs));
    return () => {
      live = false;
    };
  }, [examId, doc, page, pt?.words.length]);
  return figs;
}

const hiddenCache = new Map<string, Promise<boolean>>();
function hiddenText(examId: string, doc: PdfDoc, page: number): Promise<boolean> {
  const key = `${examId}:${page}`;
  let p = hiddenCache.get(key);
  if (!p) hiddenCache.set(key, (p = doc.getPage(page).then(pageHasHiddenText, () => false)));
  return p;
}

export interface PagesInfo {
  figures: Map<number, Rect[]>;
  /** ink that is neither text nor a found picture */
  leftover: Map<number, Rect[]>;
  /** pages whose PDF text is a hidden OCR layer over a scan */
  hiddenText: Set<number>;
}

/** Pictures and hidden-text check for several pages; null until every page has been read and checked. */
export function usePagesInfo(examId: string, doc: PdfDoc, pages: number[], texts: Map<number, PageText>): PagesInfo | null {
  const [out, setOut] = useState<{ key: string; info: PagesInfo } | null>(null);
  const key = `${examId}:${pages.map((p) => `${p}/${texts.get(p)?.words.length ?? '-'}`).join(',')}`;
  useEffect(() => {
    if (pages.some((p) => !texts.get(p))) return;
    let live = true;
    void Promise.all([Promise.all(pages.map((p) => pageFigures(examId, doc, p, texts.get(p)!))), Promise.all(pages.map((p) => hiddenText(examId, doc, p)))]).then(
      ([fs, hs]) => live && setOut({ key, info: { figures: new Map(pages.map((p, i) => [p, fs[i].figs])), leftover: new Map(pages.map((p, i) => [p, fs[i].leftover])), hiddenText: new Set(pages.filter((_, i) => hs[i])) } }),
    );
    return () => {
      live = false;
    };
  }, [key, doc]);
  return out && out.key === key ? out.info : null;
}
