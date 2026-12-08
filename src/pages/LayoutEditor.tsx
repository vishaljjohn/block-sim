import { useEffect, useMemo, useRef, useState } from 'react';
import { db } from '../db';
import type { ChoiceRegion, Exam, PageText, Question, Rect } from '../types';
import { examPdf, type PdfDoc } from '../lib/pdf';
import { FULL, segmentRect } from '../lib/layout';
import { blankQuestion } from '../lib/importer';
import { applyChoices, redetectLayout, resumeBackgroundText } from '../lib/analyze';
import { saveExam } from '../lib/store';
import { go, useElementWidth, useLive } from '../ui/hooks';
import { PageView, type PageApi } from '../ui/PageView';
import { QuestionView } from '../ui/QuestionView';

/** Draw a rectangle on a full page (page fractions). */
function DrawPage({ examId, doc, page, width, enabled, onRect, children }: { examId: string; doc: PdfDoc; page: number; width: number; enabled: boolean; onRect: (r: Rect) => void; children?: (api: PageApi) => React.ReactNode }) {
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const api = useRef<PageApi | null>(null);
  return (
    <PageView
      examId={examId}
      doc={doc}
      page={page}
      crop={FULL}
      width={width}
      className="border border-gray-400"
      style={{ cursor: enabled ? 'crosshair' : 'default', touchAction: enabled ? 'none' : 'auto' }}
      handlers={{
        onPointerDown: (e) => {
          if (!enabled || !api.current) return;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          const p = api.current.toPage(e.clientX, e.clientY);
          setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
        },
        onPointerMove: (e) => {
          if (!drag || !api.current) return;
          const p = api.current.toPage(e.clientX, e.clientY);
          setDrag({ ...drag, x1: p.x, y1: p.y });
        },
        onPointerUp: () => {
          if (!drag) return;
          const r = norm(drag);
          setDrag(null);
          if (r.w > 0.01 && r.h > 0.008) onRect(r);
        },
      }}
    >
      {(a) => {
        api.current = a;
        return (
          <>
            {children?.(a)}
            {drag && <div style={{ ...a.pos(norm(drag)), border: '2px dashed #1c4973', background: 'rgba(28,73,115,0.08)', pointerEvents: 'none' }} />}
          </>
        );
      }}
    </PageView>
  );
}

function norm(d: { x0: number; y0: number; x1: number; y1: number }): Rect {
  const c = (v: number) => Math.min(1, Math.max(0, v));
  const x = c(Math.min(d.x0, d.x1));
  const y = c(Math.min(d.y0, d.y1));
  return { x, y, w: c(Math.max(d.x0, d.x1)) - x, h: c(Math.max(d.y0, d.y1)) - y };
}

const renumber = (qs: Question[]) => qs.map((q, i) => ({ ...q, number: i + 1 }));

type Grip = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const GRIPS: { g: Grip; left: string; top: string; cursor: string }[] = [
  { g: 'nw', left: '0%', top: '0%', cursor: 'nwse-resize' },
  { g: 'n', left: '50%', top: '0%', cursor: 'ns-resize' },
  { g: 'ne', left: '100%', top: '0%', cursor: 'nesw-resize' },
  { g: 'e', left: '100%', top: '50%', cursor: 'ew-resize' },
  { g: 'se', left: '100%', top: '100%', cursor: 'nwse-resize' },
  { g: 's', left: '50%', top: '100%', cursor: 'ns-resize' },
  { g: 'sw', left: '0%', top: '100%', cursor: 'nesw-resize' },
  { g: 'w', left: '0%', top: '50%', cursor: 'ew-resize' },
];

/** New rect after dragging one grip (or the whole box) by (dx, dy), kept on the page and never smaller than a sliver. */
export function dragRect(r: Rect, g: Grip, dx: number, dy: number): Rect {
  let { x, y, w, h } = r;
  if (g === 'move') {
    x = Math.min(1 - w, Math.max(0, x + dx));
    y = Math.min(1 - h, Math.max(0, y + dy));
    return { x, y, w, h };
  }
  const MIN = 0.01;
  if (g.includes('w')) {
    const nx = Math.min(x + w - MIN, Math.max(0, x + dx));
    w += x - nx;
    x = nx;
  }
  if (g.includes('e')) w = Math.min(1 - x, Math.max(MIN, w + dx));
  if (g.includes('n')) {
    const ny = Math.min(y + h - MIN, Math.max(0, y + dy));
    h += y - ny;
    y = ny;
  }
  if (g.includes('s')) h = Math.min(1 - y, Math.max(MIN, h + dy));
  return { x, y, w, h };
}

/**
 * A box on the page that can be moved (drag inside) and resized (drag a handle) — no need to redraw it. Arrow keys
 * nudge the focused box (Shift: bigger steps). The change is saved when the drag ends.
 */
function EditBox({ api, rect, color, label, testId, onChange, onDelete, fill }: { api: PageApi; rect: Rect; color: string; label?: string; testId?: string; onChange: (r: Rect) => void; onDelete?: () => void; fill?: string }) {
  const [live, setLive] = useState<Rect | null>(null);
  const start = useRef<{ g: Grip; p: { x: number; y: number }; r: Rect } | null>(null);
  const r = live ?? rect;
  // handles and × show on the box under the pointer, focused or being dragged, so the page text stays readable
  const hide = live ? '' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100';
  const down = (g: Grip) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    start.current = { g, p: api.toPage(e.clientX, e.clientY), r: rect };
    setLive(rect);
  };
  const move = (e: React.PointerEvent) => {
    const st = start.current;
    if (!st) return;
    const p = api.toPage(e.clientX, e.clientY);
    setLive(dragRect(st.r, st.g, p.x - st.p.x, p.y - st.p.y));
  };
  const up = (e: React.PointerEvent) => {
    e.stopPropagation();
    const st = start.current;
    start.current = null;
    if (st && live && JSON.stringify(live) !== JSON.stringify(st.r)) onChange(live);
    setLive(null);
  };
  const key = (e: React.KeyboardEvent) => {
    const d = e.shiftKey ? 0.01 : 0.002;
    const m: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] };
    const v = m[e.key];
    if (!v) return;
    e.preventDefault();
    e.stopPropagation();
    // Alt + arrows resize from the bottom-right corner, plain arrows move
    onChange(dragRect(rect, e.altKey ? 'se' : 'move', v[0], v[1]));
  };
  return (
    <div
      data-testid={testId}
      tabIndex={0}
      onKeyDown={key}
      onPointerDown={down('move')}
      onPointerMove={move}
      onPointerUp={up}
      title="Drag to move, drag a corner or edge to resize. Arrow keys nudge (Shift: more, Alt: resize)."
      className="group"
      style={{ ...api.pos(r), outline: `${live ? 3 : 2}px solid ${color}`, background: fill ?? 'transparent', cursor: 'move', touchAction: 'none', zIndex: 2 }}
    >
      {label && <span className="pointer-events-none absolute -left-5 top-0 px-1 text-xs font-bold text-white" style={{ background: color }}>{label}</span>}
      {onDelete && (
        <button
          type="button"
          className={`absolute -right-2.5 -top-2.5 flex h-5 w-5 items-center justify-center rounded-full border border-white text-xs font-bold leading-none text-white ${hide}`}
          style={{ background: color, zIndex: 3 }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          aria-label={`Delete ${label ? 'choice ' + label : 'box'}`}
          title="Delete this box"
        >
          ×
        </button>
      )}
      {GRIPS.map((x) => (
        <span
          key={x.g}
          onPointerDown={down(x.g)}
          onPointerMove={move}
          onPointerUp={up}
          className={`absolute rounded-sm border border-white ${hide}`}
          style={{ left: x.left, top: x.top, width: 11, height: 11, marginLeft: -5.5, marginTop: -5.5, background: color, cursor: x.cursor, touchAction: 'none' }}
        />
      ))}
    </div>
  );
}

/** Fix what each question shows and where its answer choices are. Every change saves at once and can be undone. */
export function LayoutEditor({ examId }: { examId: string }) {
  const [exam, setExam] = useState<Exam | null>(null);
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [sel, setSel] = useState(0);
  const [seg, setSeg] = useState(0);
  const [areaLocked, setAreaLocked] = useState(true);
  const [choicesLocked, setChoicesLocked] = useState(true);
  const [redrawStarted, setRedrawStarted] = useState(false);
  const [msg, setMsg] = useState('');
  const undo = useRef<Exam[]>([]);
  const redo = useRef<Exam[]>([]);
  const [, force] = useState(0);
  const [colRef, colW] = useElementWidth<HTMLDivElement>();
  const texts = useLive<PageText[]>(() => db.pages.where('examId').equals(examId).toArray(), [examId]);
  const textMap = useMemo(() => new Map((texts ?? []).map((t) => [t.page, t])), [texts]);

  useEffect(() => {
    db.exams.get(examId).then((e) => e && setExam(e));
    examPdf(examId).then(setDoc, () => {});
  }, [examId]);

  /** apply + save + remember for undo */
  const update = (e: Exam, note = '') => {
    if (exam) undo.current.push(exam);
    if (undo.current.length > 100) undo.current.shift();
    redo.current = [];
    setExam(e);
    void saveExam(e);
    setMsg(note || 'Saved.');
    force((n) => n + 1);
  };
  const doUndo = () => {
    const prev = undo.current.pop();
    if (!prev || !exam) return;
    redo.current.push(exam);
    setExam(prev);
    void saveExam(prev);
    setMsg('Undone.');
    force((n) => n + 1);
  };
  const doRedo = () => {
    const next = redo.current.pop();
    if (!next || !exam) return;
    undo.current.push(exam);
    setExam(next);
    void saveExam(next);
    setMsg('Redone.');
    force((n) => n + 1);
  };
  /** previous / next question (buttons and the ← → keys) */
  const stepQ = (d: number) => {
    const n = exam?.questions.length ?? 1;
    setSel((i) => Math.min(n - 1, Math.max(0, Math.min(i, n - 1) + d)));
    setSeg(0);
    setAreaLocked(true);
    setChoicesLocked(true);
    setRedrawStarted(false);
  };
  // keep the selected question visible in the list
  useEffect(() => {
    document.querySelector(`[data-testid="layout-q-${(exam?.questions[sel]?.number ?? sel + 1)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel, exam?.questions.length]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT') return;
      if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        stepQ(e.key === 'ArrowRight' ? 1 : -1);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  if (!exam || !doc) return <div className="text-sm">Loading…</div>;
  const q = exam.questions[Math.min(sel, exam.questions.length - 1)];
  const s = q.segments[Math.min(seg, q.segments.length - 1)];
  const patchQ = (p: Partial<Question>, note?: string) => update({ ...exam, questions: exam.questions.map((x) => (x.id === q.id ? { ...x, ...p } : x)) }, note);
  const choose = (i: number) => {
    setSel(i);
    setSeg(0);
    setAreaLocked(true);
    setChoicesLocked(true);
    setRedrawStarted(false);
  };
  const pageChoices = (q.choices ?? []).filter((c) => c.page === s.page);
  const nextLetter = String.fromCharCode(65 + (redrawStarted ? (q.choices?.length ?? 0) : 0));
  const status = (x: Question) => (x.forceBubbles || !x.choices?.length ? 'bubbles' : `${x.choices.length} choices`);
  // on a phone the panels stack, so the page uses the whole column width
  const phone = !!window.matchMedia?.('(max-width: 639.98px)').matches;
  const width = Math.min(900, Math.max(phone ? 200 : 320, colW || 600));

  return (
    <div data-testid="layout-editor">
      <a className="link text-sm" href={`#/exam/${exam.id}/key`}>← Answer key</a>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Questions and choices: {exam.name}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-gray-600" data-testid="layout-msg">{msg}</span>
          <button className="btn" onClick={doUndo} disabled={!undo.current.length} data-testid="undo" title="Undo (⌘Z / Ctrl+Z)">↶ Undo</button>
          <button className="btn" onClick={doRedo} disabled={!redo.current.length} data-testid="redo" title="Redo (⇧⌘Z / Ctrl+Shift+Z)">↷ Redo</button>
          <button className="btn-primary" onClick={() => go(`/exam/${exam.id}`)} data-testid="layout-done">Done</button>
        </div>
      </div>
      <div className="mb-3 rounded border border-gray-300 bg-blue-50 p-2 text-sm">
        <b>Green</b> = what the question shows in the test. <b>Blue</b> = the answer choices you can click. <b>Drag a box to move it</b>, or drag its corners and edges to resize it; × deletes a choice. To start over, untick a lock and draw a new box. Changes save at once; use Undo if you change your mind.
      </div>
      {exam.textStatus !== 'done' && (
        <div className="mb-2 rounded border border-yellow-600 bg-yellow-50 p-2 text-sm">
          Some pages are still being read ({texts?.length ?? 0} of {exam.pageCount}). Choices appear as they finish.
          <button className="btn ml-2 py-0" onClick={() => resumeBackgroundText(exam.id)}>Continue reading</button>
        </div>
      )}

      <div className="flex items-start gap-4 max-sm:flex-col max-sm:items-stretch">
        {/* question list */}
        <div className="w-44 shrink-0 max-sm:w-full">
          <div className="mb-1 text-xs font-bold">Questions ({exam.questions.length})</div>
          <div className="max-h-[75vh] overflow-y-auto rounded border border-gray-300 max-sm:max-h-40">
            {exam.questions.map((x, i) => (
              <button key={x.id} className="flex w-full justify-between px-2 py-1 text-left text-sm" style={{ background: i === sel ? 'var(--brand)' : i % 2 ? 'var(--surface-2)' : 'var(--surface)', color: i === sel ? '#fff' : 'var(--ink)' }} onClick={() => choose(i)} data-testid={`layout-q-${x.number}`}>
                <span>Q{x.number}</span>
                <span className="text-[11px] opacity-80">{status(x)}</span>
              </button>
            ))}
          </div>
        </div>

        {/* page with boxes */}
        <div className="min-w-0 flex-1" ref={colRef}>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="flex items-center gap-1">
              <button className="btn py-0" onClick={() => stepQ(-1)} disabled={sel <= 0} title="Previous question (←)" data-testid="layout-prev">
                ‹ Previous
              </button>
              <b className="px-1" data-testid="layout-current">
                Question {q.number} <span className="font-normal text-gray-600">of {exam.questions.length}</span>
              </b>
              <button className="btn py-0" onClick={() => stepQ(1)} disabled={sel >= exam.questions.length - 1} title="Next question (→)" data-testid="layout-next">
                Next ›
              </button>
            </span>
            <span className="mx-1 h-5 w-px bg-gray-300" aria-hidden="true" />
            {q.segments.map((g, i) => (
              <button key={i} className={i === seg ? 'btn-primary py-0' : 'btn py-0'} onClick={() => setSeg(i)}>Page {g.page}</button>
            ))}
            <button className="btn py-0" onClick={() => { const pg = Math.min(exam.pageCount, Math.max(...q.segments.map((g) => g.page)) + 1); patchQ({ segments: [...q.segments, { page: pg }], areaManual: true }, `Page ${pg} added.`); setSeg(q.segments.length); }} data-testid="add-page">+ Add next page</button>
            {q.segments.length > 1 && <button className="btn py-0" onClick={() => { patchQ({ segments: q.segments.filter((_, i) => i !== seg), areaManual: true }, 'Page removed.'); setSeg(0); }}>Remove this page</button>}
          </div>
          <DrawPage
            examId={exam.id}
            doc={doc}
            page={s.page}
            width={width}
            enabled={!areaLocked || !choicesLocked}
            onRect={(r) => {
              if (!areaLocked) {
                patchQ({ segments: q.segments.map((g, i) => (i === seg ? { page: g.page, rect: r } : g)), areaManual: true }, 'Question area changed.');
                return;
              }
              if (!choicesLocked) {
                const first = !redrawStarted;
                const base = first ? [] : (q.choices ?? []);
                const c: ChoiceRegion = { ...r, page: s.page, letter: String.fromCharCode(65 + base.length) };
                const list = [...base, c];
                setRedrawStarted(true);
                patchQ({ choices: list, choiceSource: 'manual', forceBubbles: false, choiceCount: list.length, choiceCountSet: false }, `Choice ${c.letter} drawn.`);
              }
            }}
          >
            {(api) => (
              <>
                {areaLocked && choicesLocked ? (
                  <EditBox
                    api={api}
                    rect={segmentRect(exam, s, textMap.get(s.page))}
                    color="#16a34a"
                    testId="area-box"
                    onChange={(r) => patchQ({ segments: q.segments.map((g, i) => (i === seg ? { page: g.page, rect: r } : g)), areaManual: true }, 'Question area changed.')}
                  />
                ) : (
                  <div style={{ ...api.pos(segmentRect(exam, s, textMap.get(s.page))), outline: '3px solid #16a34a', pointerEvents: 'none' }} data-testid="area-box" />
                )}
                {pageChoices.map((c) =>
                  areaLocked && choicesLocked ? (
                    <EditBox
                      key={c.letter}
                      api={api}
                      rect={c}
                      color="#2563eb"
                      fill="rgba(37,99,235,0.06)"
                      label={c.letter}
                      testId={`edit-choice-${c.letter}`}
                      onChange={(r) => patchQ({ choices: (q.choices ?? []).map((x) => (x.letter === c.letter && x.page === c.page ? { ...x, ...r, radio: undefined } : x)), choiceSource: 'manual' }, `Choice ${c.letter} moved.`)}
                      onDelete={() => {
                        // the choices after it move up a letter (A, B, D → A, B, C)
                        const rest = (q.choices ?? []).filter((x) => x !== c).map((x, k) => ({ ...x, letter: String.fromCharCode(65 + k) }));
                        patchQ({ choices: rest.length ? rest : undefined, choiceSource: rest.length ? 'manual' : undefined, choiceCount: Math.max(2, rest.length || q.choiceCount), choiceCountSet: false }, `Choice ${c.letter} deleted.`);
                      }}
                    />
                  ) : (
                    <div key={c.letter} style={{ ...api.pos(c), outline: '2px solid #2563eb', background: 'rgba(37,99,235,0.06)', pointerEvents: 'none' }}>
                      <span className="absolute -left-5 top-0 bg-blue-600 px-1 text-xs font-bold text-white">{c.letter}</span>
                    </div>
                  ),
                )}
              </>
            )}
          </DrawPage>
        </div>

        {/* controls */}
        <div className="w-72 shrink-0 space-y-3 text-sm max-sm:w-full">
          <div className="rounded border border-gray-300 bg-white p-3">
            <label className="flex items-center gap-2 font-bold">
              <input type="checkbox" checked={areaLocked} onChange={(e) => { setAreaLocked(e.target.checked); if (!e.target.checked) setChoicesLocked(true); }} data-testid="lock-area" />
              Question area locked
            </label>
            <p className="mt-1 text-xs text-gray-600">{areaLocked ? 'Untick to redraw what this page shows for the question (for example to include its pictures).' : 'Drag a box on the page around everything the question should show.'}</p>
            <div className="mt-2 flex flex-wrap gap-1">
              <button className="btn py-0.5 text-xs" onClick={() => patchQ({ segments: q.segments.map((g, i) => (i === seg ? { page: g.page } : g)), areaManual: true }, 'Using the whole page.')}>Use whole page</button>
              {s.rect && (
                <button className="btn py-0.5 text-xs" onClick={() => update({ ...exam, crop: s.rect!, autoCrop: false }, 'This area is now used on every page.')} data-testid="area-all-pages">
                  Use this area on every page
                </button>
              )}
              {(exam.crop || !exam.autoCrop) && (
                <button className="btn py-0.5 text-xs" onClick={() => update({ ...exam, crop: null, autoCrop: true }, 'Automatic trimming is back on.')}>Back to automatic trimming</button>
              )}
            </div>
          </div>

          <div className="rounded border border-gray-300 bg-white p-3">
            <label className="flex items-center gap-2 font-bold">
              <input type="checkbox" checked={choicesLocked} onChange={(e) => { setChoicesLocked(e.target.checked); setRedrawStarted(false); if (!e.target.checked) setAreaLocked(true); }} data-testid="lock-choices" />
              Answer choices locked
            </label>
            <p className="mt-1 text-xs text-gray-600">
              {choicesLocked ? `${q.choices?.length ? `${q.choices.length} choices found.` : 'No choices found: bubbles are used.'} Untick to draw them yourself.` : `Drag a box around each choice in order. The next box is ${nextLetter}.`}
            </p>
            <div className="mt-2 flex flex-wrap gap-1">
              <button
                className="btn py-0.5 text-xs"
                onClick={() => {
                  const out = applyChoices({ ...exam, questions: [{ ...q, choiceSource: undefined }] }, textMap)[0];
                  patchQ({ choices: out.choices, choiceSource: out.choiceSource, choiceTexts: out.choiceTexts, choiceCountSet: false }, out.choices?.length ? `Found ${out.choices.length} choices.` : 'No choices found: bubbles will be used.');
                }}
              >
                Find choices automatically
              </button>
              <label className="flex items-center gap-1 text-xs">
                <input type="checkbox" checked={!!q.forceBubbles} onChange={(e) => patchQ({ forceBubbles: e.target.checked }, e.target.checked ? 'This question uses bubbles.' : 'This question uses clickable choices.')} data-testid="force-bubbles" /> Use bubbles for this question
              </label>
            </div>
          </div>

          <div className="rounded border border-gray-300 bg-white p-3">
            <div className="mb-1 font-bold">Question</div>
            <div className="flex flex-wrap gap-1">
              <button className="btn py-0.5 text-xs" onClick={() => { const qs = [...exam.questions]; qs.splice(sel + 1, 0, { ...blankQuestion(exam.id, 0, [s.page]), areaManual: true }); update({ ...exam, questions: renumber(qs) }, 'Question inserted.'); choose(sel + 1); }}>Insert one after</button>
              {sel < exam.questions.length - 1 && (
                <button className="btn py-0.5 text-xs" onClick={() => { const nx = exam.questions[sel + 1]; const merged = { ...q, segments: [...q.segments, ...nx.segments], choices: undefined, choiceSource: undefined, areaManual: true }; update({ ...exam, questions: renumber(exam.questions.filter((_, i) => i !== sel + 1).map((x, i) => (i === sel ? merged : x))) }, 'Merged with the next question.'); }}>
                  Merge with next
                </button>
              )}
              {exam.questions.length > 1 && <button className="btn py-0.5 text-xs" onClick={() => { update({ ...exam, questions: renumber(exam.questions.filter((_, i) => i !== sel)) }, `Question ${q.number} deleted.`); choose(Math.max(0, sel - 1)); }}>Delete question</button>}
            </div>
            <button
              className="btn mt-2 w-full py-0.5 text-xs"
              onClick={async () => {
                const qs = await redetectLayout(exam);
                if (!qs) return setMsg('Could not find question numbers on the pages; nothing changed.');
                update({ ...exam, questions: qs.map((x, i) => ({ ...x, answer: exam.questions[i]?.answer ?? x.answer, explanation: exam.questions[i]?.explanation ?? x.explanation })) }, `Found ${qs.length} questions.`);
              }}
            >
              Find all questions again (automatic)
            </button>
          </div>

          <div className="rounded border border-gray-300 bg-white p-2">
            <div className="mb-1 text-xs font-bold">How it looks in the test</div>
            <div className="max-h-80 overflow-auto">
              <QuestionView exam={exam} question={q} doc={doc} texts={textMap} width={262} readOnly item={{ answer: null, highlights: [], strikes: [] }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
