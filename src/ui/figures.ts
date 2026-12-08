import { useEffect, useState } from 'react';
import type { PageText, Rect } from '../types';
import { renderToCanvas, type PdfDoc } from '../lib/pdf';
import { detectFigures } from '../lib/figures';

/** Pictures on a page, found once per page and kept in memory. */
const figureCache = new Map<string, Promise<Rect[]>>();
function pageFigures(examId: string, doc: PdfDoc, page: number, pt: PageText): Promise<Rect[]> {
  const key = `${examId}:${page}:${pt.words.length}`;
  let p = figureCache.get(key);
  if (!p) {
    p = (async () => {
      const c = await renderToCanvas(await doc.getPage(page), 600);
      const img = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
      c.width = c.height = 1;
      return detectFigures({ data: img.data, width: img.width, height: img.height }, pt.words);
    })().catch(() => []);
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
    void pageFigures(examId, doc, page, pt).then((f) => live && setFigs(f));
    return () => {
      live = false;
    };
  }, [examId, doc, page, pt?.words.length]);
  return figs;
}

/** Pictures on several pages; null until every page has been read and searched. */
export function usePagesFigures(examId: string, doc: PdfDoc, pages: number[], texts: Map<number, PageText>): Map<number, Rect[]> | null {
  const [out, setOut] = useState<{ key: string; map: Map<number, Rect[]> } | null>(null);
  const key = `${examId}:${pages.map((p) => `${p}/${texts.get(p)?.words.length ?? '-'}`).join(',')}`;
  useEffect(() => {
    if (pages.some((p) => !texts.get(p))) return;
    let live = true;
    void Promise.all(pages.map((p) => pageFigures(examId, doc, p, texts.get(p)!))).then((fs) => live && setOut({ key, map: new Map(pages.map((p, i) => [p, fs[i]])) }));
    return () => {
      live = false;
    };
  }, [key, doc]);
  return out && out.key === key ? out.map : null;
}
