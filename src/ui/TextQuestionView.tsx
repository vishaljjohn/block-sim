import { useMemo, useRef, useState } from 'react';
import type { HighlightColor, Rect } from '../types';
import { addWordRange, removeHighlight, wordsBetween } from '../lib/highlights';
import { buildTextView, type TextViewModel, type TextWord } from '../lib/textView';
import { HIGHLIGHT_COLORS, HIGHLIGHT_RGBA, HIGHLIGHT_SWATCH, useDisplay } from '../lib/display';
import { uid } from '../db';
import { PageView } from './PageView';
import { ImageZoom } from './ImageZoom';
import { QuestionView, type QuestionViewProps } from './QuestionView';
import { usePagesInfo } from './figures';

/** a token that belongs to the word before it: punctuation on its own, or a superscript character */
const GLUE = /^([.,;:!?)\]]+|[²³¹⁰⁴-⁹⁺⁻]+[.,;:)]?)$/;

/** Per-question choice made with "Show original page" / "Show as text"; kept for this visit only. */
const override = new Map<string, 'image' | 'text'>();

/**
 * The question as the user asked to see it: real text when text view is on and the app is sure of the text,
 * otherwise the page image (always the fallback). Offers a per-question switch back to the original page.
 */
export function QuestionDisplay(p: QuestionViewProps) {
  const display = useDisplay();
  const { exam, question, texts, doc } = p;
  const [, bump] = useState(0);
  const pages = useMemo(() => [...new Set(question.segments.map((s) => s.page))], [question.segments]);
  const info = usePagesInfo(exam.id, doc, pages, texts);
  const res = useMemo(() => (display.questionView === 'text' && info ? buildTextView(exam, question, texts, info.figures, info) : null), [display.questionView, info, exam, question, texts]);
  if (display.questionView !== 'text') return <QuestionView {...p} />;
  const want = override.get(question.id) ?? 'text';
  const set = (v: 'image' | 'text') => {
    override.set(question.id, v);
    bump((n) => n + 1);
  };
  const ok = res?.ok ? res.model : null;
  return (
    <div>
      <div className="mb-1 flex items-center gap-3 text-[12px] text-gray-600" style={{ width: p.width }}>
        {ok ? (
          <button type="button" className="underline" data-testid="toggle-text-view" onClick={() => set(want === 'text' ? 'image' : 'text')}>
            {want === 'text' ? 'Show original page' : 'Show as text'}
          </button>
        ) : res && !res.ok ? (
          <span data-testid="text-view-fallback" title="Text view is used only when the text is sure to match the page">
            Original page shown ({res.reason})
          </span>
        ) : null}
      </div>
      {ok && want === 'text' ? <TextQuestionView {...p} model={ok} /> : <QuestionView {...p} />}
    </div>
  );
}

type Mark = { id: string; color: HighlightColor; sc?: number; ec?: number; first: boolean; last: boolean };
type Sel = { page: number; w0: number; w1: number };

export function TextQuestionView(p: QuestionViewProps & { model: TextViewModel }) {
  const { exam, question, texts, doc, width, model } = p;
  const display = useDisplay();
  const highlights = p.item?.highlights ?? [];
  const strikes = p.hideStrikes ? [] : (p.item?.strikes ?? []);
  const canMark = !p.readOnly && !!p.onHighlights;
  const [sel, setSel] = useState<(Sel & { moved: boolean }) | null>(null);
  const selRef = useRef<(Sel & { moved: boolean }) | null>(null);
  const [pending, setPending] = useState<(Sel & { px: number; py: number }) | null>(null);
  const [zoomed, setZoomed] = useState<{ page: number; rect: Rect } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** when the last press on a choice was not a plain left click (WebKit checks the radio on a right-click) */
  const otherPress = useRef(0);
  const setS = (s: (Sel & { moved: boolean }) | null) => {
    selRef.current = s;
    setSel(s);
  };

  // word index → highlight on it, per page
  const marks = useMemo(() => {
    const m = new Map<number, Map<number, Mark>>();
    for (const h of highlights) {
      if (h.kind !== 'words') continue;
      const words = texts.get(h.page)?.words;
      if (!words) continue;
      let pm = m.get(h.page);
      if (!pm) m.set(h.page, (pm = new Map()));
      const run = wordsBetween(words, h.start, h.end);
      run.forEach((i, k) => pm.set(i, { id: h.id, color: h.color ?? 'yellow', sc: i === h.start ? h.sc : undefined, ec: i === h.end ? h.ec : undefined, first: k === 0, last: i === h.end }));
    }
    return m;
  }, [highlights, texts]);
  const live = useMemo(() => {
    const s = sel?.moved ? sel : pending;
    const words = s ? texts.get(s.page)?.words : undefined;
    return s && words ? { page: s.page, set: new Set(wordsBetween(words, s.w0, s.w1)) } : null;
  }, [sel, pending, texts]);

  const wordFrom = (el: Element | null): { page: number; w: number } | null => {
    const s = el?.closest('[data-w]');
    if (!s || !rootRef.current?.contains(s)) return null;
    return { page: Number(s.getAttribute('data-p')), w: Number(s.getAttribute('data-w')) };
  };
  const apply = (s: Sel, color: HighlightColor) => {
    const words = texts.get(s.page)?.words;
    if (!words || !p.onHighlights) return;
    p.onHighlights(addWordRange(highlights, s.page, s.w0, s.w1, uid('h'), color, words));
  };
  const finish = (s: Sel, x: number, y: number) => {
    if (display.highlightMode === 'manual') {
      const box = rootRef.current?.getBoundingClientRect();
      setPending({ ...s, px: x - (box?.left ?? 0), py: y - (box?.top ?? 0) });
    } else apply(s, display.highlightColor);
  };

  const stemHandlers: React.HTMLAttributes<HTMLDivElement> = canMark
    ? {
        onPointerDown: (e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          setPending(null);
          const w = wordFrom(e.target as Element);
          setS(w ? { page: w.page, w0: w.w, w1: w.w, moved: false } : null);
        },
        onPointerMove: (e) => {
          const s = selRef.current;
          if (!s) return;
          const w = wordFrom(document.elementFromPoint(e.clientX, e.clientY));
          if (w && w.page === s.page && (w.w !== s.w1 || !s.moved)) setS({ ...s, w1: w.w, moved: s.moved || w.w !== s.w0 });
        },
        onPointerUp: (e) => {
          const s = selRef.current;
          setS(null);
          if (!s) return;
          if (s.moved) return finish(s, e.clientX, e.clientY);
          // a plain click on a highlight removes it
          const hit = marks.get(s.page)?.get(s.w0);
          if (hit) p.onHighlights!(removeHighlight(highlights, hit.id));
        },
        onPointerCancel: () => setS(null),
        onDoubleClick: (e) => {
          const w = wordFrom(e.target as Element);
          if (w && !marks.get(w.page)?.get(w.w)) finish({ page: w.page, w0: w.w, w1: w.w }, e.clientX, e.clientY);
        },
      }
    : {};

  const renderWord = (page: number, w: TextWord, nw: TextWord | null) => {
    const { i, t } = w;
    const next = nw ? nw.i : null;
    const mk = marks.get(page)?.get(i);
    const nk = next != null ? marks.get(page)?.get(next) : undefined;
    const inLive = live?.page === page && live.set.has(i);
    const nextLive = inLive && next != null && live!.set.has(next);
    const liveBg = display.highlightMode === 'manual' ? 'rgba(80, 140, 255, 0.28)' : HIGHLIGHT_RGBA[display.highlightColor];
    const bg = inLive ? liveBg : mk ? HIGHLIGHT_RGBA[mk.color] : undefined;
    const hl = (s: string) => (
      <mark data-testid={mk?.first ? 'highlight' : 'highlight-part'} data-color={mk?.color} style={{ background: bg, color: 'inherit', padding: 0 }}>
        {s}
      </mark>
    );
    let inner: React.ReactNode = t;
    if (inLive) inner = <mark style={{ background: liveBg, color: 'inherit', padding: 0 }}>{t}</mark>;
    else if (mk) {
      const a = mk.sc ?? 0;
      const b = mk.ec ?? t.length;
      inner = (
        <>
          {t.slice(0, a)}
          {hl(t.slice(a, b))}
          {t.slice(b)}
        </>
      );
    }
    // the space after a word is highlighted when the highlight runs on to the next word
    const joined = (mk && nk && mk.id === nk.id && !mk.last) || nextLive;
    return (
      <span key={i}>
        <span data-w={i} data-p={page}>
          {w.sup ? <sup>{inner}</sup> : inner}
        </span>
        {/* no space before a superscript or a lone punctuation mark the text layer split off ("cm ² .") */}
        {next != null && !nw!.sup && !GLUE.test(nw!.t) && (joined ? <span style={{ background: inLive ? liveBg : HIGHLIGHT_RGBA[mk!.color] }}> </span> : ' ')}
      </span>
    );
  };

  return (
    <div ref={rootRef} className="relative" style={{ width }} data-testid="text-view">
      <div className={canMark ? 'no-select' : undefined} style={{ fontSize: '1rem', lineHeight: 1.6, cursor: canMark ? 'text' : 'default', touchAction: canMark ? 'pan-y pinch-zoom' : 'auto', userSelect: canMark ? 'none' : 'text' }} data-testid="text-stem" {...stemHandlers}>
        {model.blocks.map((b, k) =>
          b.kind === 'para' ? (
            <p key={k} className="mb-3">
              {b.words.map((w, j) => renderWord(b.page, w, j < b.words.length - 1 ? b.words[j + 1] : null))}
            </p>
          ) : (
            <figure key={k} className="relative mb-3" data-testid="text-figure" onPointerDown={(e) => e.stopPropagation()}>
              <PageView examId={exam.id} doc={doc} page={b.page} crop={b.rect} width={Math.min(width, (b.rect.w / b.areaW) * width)} />
              <button
                type="button"
                data-testid="zoom-image"
                className="absolute right-1 top-1 border border-gray-600 bg-white/95 px-1.5 py-0.5 text-[11px] text-black"
                onClick={() => setZoomed({ page: b.page, rect: b.rect })}
              >
                Zoom
              </button>
            </figure>
          ),
        )}
      </div>
      <div role="radiogroup" aria-label={`Answer choices for question ${question.number}`} className="mt-1" style={{ fontSize: '1rem', lineHeight: 1.5 }}>
        {model.choices.map((c) => {
          const selected = p.item?.answer === c.letter;
          const struck = strikes.includes(c.letter);
          const isKey = !!p.revealKey && p.revealKey === c.letter;
          const wrong = !!p.revealKey && selected && !isKey;
          return (
            <div key={c.letter} className="flex items-start gap-2 py-1">
              <span className="w-4 shrink-0 text-center font-bold" style={{ color: isKey ? '#2e7d1e' : '#dc2626' }} aria-hidden="true">
                {isKey ? '✓' : wrong ? '✗' : ''}
              </span>
              <label
                data-testid={`choice-${c.letter}`}
                data-selected={selected ? '1' : '0'}
                data-struck={struck ? '1' : '0'}
                className="flex flex-1 items-start gap-2 px-1"
                title={p.readOnly ? undefined : `Choice ${c.letter}: click to select, right-click to strike out`}
                style={{ cursor: p.readOnly ? 'default' : 'pointer', background: isKey ? 'rgba(46,125,30,0.14)' : wrong ? 'rgba(220,38,38,0.12)' : undefined, outline: isKey ? '2px solid #2e7d1e' : wrong ? '2px solid #dc2626' : undefined }}
                onClick={(e) => {
                  e.preventDefault();
                  // a right-click (or ctrl-click on a Mac) strikes out; it must never also select
                  if (e.button !== 0 || e.ctrlKey || Date.now() - otherPress.current < 800) return;
                  if (!p.readOnly) p.onSelect?.(c.letter);
                }}
                onPointerDown={(e) => {
                  otherPress.current = e.button !== 0 || e.ctrlKey ? Date.now() : 0;
                }}
                onContextMenu={(e) => {
                  if (!p.onStrike || p.readOnly) return;
                  e.preventDefault();
                  p.onStrike(c.letter);
                }}
              >
                <input type="radio" className="mt-1 h-4 w-4 shrink-0" name={`q-${question.id}`} value={c.letter} checked={selected} disabled={p.readOnly} onChange={() => Date.now() - otherPress.current > 800 && p.onSelect?.(c.letter)} aria-label={`Choice ${c.letter}`} />
                <span style={{ textDecoration: struck ? 'line-through' : undefined, color: struck ? '#888' : undefined }}>
                  {c.letter}. {c.text}
                </span>
              </label>
              {p.onStrike && !p.readOnly && (
                <button
                  type="button"
                  data-testid={`strike-${c.letter}`}
                  aria-label={`${struck ? 'Undo strike-out of' : 'Strike out'} choice ${c.letter}`}
                  title={struck ? 'Undo strike-out' : 'Strike out this choice'}
                  aria-pressed={struck}
                  className="shrink-0 px-1"
                  style={{ textDecoration: 'line-through', color: struck ? '#1c4973' : '#777', fontWeight: struck ? 700 : 400 }}
                  onClick={() => p.onStrike!(c.letter)}
                >
                  ab
                </button>
              )}
            </div>
          );
        })}
      </div>
      {pending && p.onHighlights && (
        <div className="absolute z-30 flex items-center gap-1 border border-gray-500 bg-white p-1 shadow-md" style={{ left: Math.max(0, pending.px - 70), top: pending.py + 14 }} data-testid="highlight-picker" onPointerDown={(e) => e.stopPropagation()}>
          {HIGHLIGHT_COLORS.map((c) => (
            <button key={c} type="button" aria-label={`Highlight ${c}`} data-testid={`pick-${c}`} className="h-6 w-6" style={{ background: HIGHLIGHT_SWATCH[c], outline: c === display.highlightColor ? '2px solid #1f2d3d' : 'none' }} onClick={() => { apply(pending, c); setPending(null); }} />
          ))}
          <button type="button" aria-label="Cancel" className="px-1 text-sm text-gray-600" onClick={() => setPending(null)}>
            ✕
          </button>
        </div>
      )}
      {zoomed && <ImageZoom doc={doc} page={zoomed.page} rect={zoomed.rect} onClose={() => setZoomed(null)} />}
    </div>
  );
}

