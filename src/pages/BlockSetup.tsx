import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_SEC_PER_Q, STORAGE_PREFIX } from '../config';
import { db } from '../db';
import type { Exam, Mode } from '../types';
import { createAttempt, planBlocks, shuffle, type Pick } from '../lib/attempt';
import { buildMissedBank } from '../lib/missed';
import { saveAttempt } from '../lib/store';
import { fmtDuration } from '../lib/timer';
import { go, useLive } from '../ui/hooks';
import { H1, H2 } from '../ui/Shell';
import { NumberInput } from '../ui/NumberInput';

type Sel = 'all' | 'range' | 'random' | 'missed' | 'marked';
type Preset = 'standard' | 'shelf' | 'custom';
export const BANK_KEY = STORAGE_PREFIX + 'bank-qids';

export function BlockSetup({ examId, preset: pick, bank }: { examId: string | null; preset: string | null; bank: boolean }) {
  const exams = useLive(() => db.exams.toArray(), []);
  const attempts = useLive(() => db.attempts.toArray(), []);
  const reviews = useLive(() => db.reviews.toArray(), []);
  const [sel, setSel] = useState<Sel>(pick === 'missed' ? 'missed' : 'all');
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(0);
  const [randomN, setRandomN] = useState(40);
  const [order, setOrder] = useState<'sequential' | 'random'>('sequential');
  const [numbering, setNumbering] = useState<'block' | 'original'>('block');
  const [tutor, setTutor] = useState(bank);
  const [timed, setTimed] = useState(!bank);
  const mode: Mode = tutor ? 'tutor' : timed ? 'exam' : 'untimed';
  const [preset, setPreset] = useState<Preset>('custom');
  const [secPerQ, setSecPerQ] = useState(DEFAULT_SEC_PER_Q);
  const [blocks, setBlocks] = useState(1);
  const [breakMin, setBreakMin] = useState('');
  const [busy, setBusy] = useState(false);

  const exam: Exam | undefined = exams?.find((e) => e.id === examId);
  const bankIds: string[] = useMemo(() => {
    if (!bank) return [];
    try {
      return JSON.parse(sessionStorage.getItem(BANK_KEY) ?? '[]') as string[];
    } catch {
      return [];
    }
  }, [bank]);
  useEffect(() => {
    if (exam && to === 0) setTo(exam.questions.length);
  }, [exam?.id]);

  const rows = useMemo(() => (attempts && reviews ? buildMissedBank(attempts, reviews) : []), [attempts, reviews]);
  if (!exams || !attempts || !reviews) return <div className="text-sm">Loading…</div>;
  if (!bank && !exam) return <div>This exam was not found. <a className="link" href="#/">Back to the library</a></div>;

  const missedIds = new Set(rows.filter((r) => r.why.includes('wrong') && r.schedule.status !== 'Mastered').map((r) => r.qid));
  const markedIds = new Set(rows.filter((r) => r.why.includes('marked')).map((r) => r.qid));

  // ---- build the pool ----
  let pool: Pick[] = [];
  if (bank) {
    const byId = new Map<string, Pick>();
    for (const e of exams) for (const q of e.questions) byId.set(q.id, { exam: e, q });
    pool = bankIds.map((id) => byId.get(id)).filter((p): p is Pick => !!p);
  } else if (exam) {
    const all = exam.questions.map((q) => ({ exam, q }));
    if (sel === 'all' || sel === 'random') pool = all;
    else if (sel === 'range') pool = all.filter((p) => p.q.number >= from && p.q.number <= to);
    else if (sel === 'missed') pool = all.filter((p) => missedIds.has(p.q.id));
    else if (sel === 'marked') pool = all.filter((p) => markedIds.has(p.q.id));
  }
  const presetCount = preset === 'standard' ? 40 : preset === 'shelf' ? 110 : null;
  const wanted = sel === 'random' && !bank ? randomN : presetCount;
  const count = Math.min(pool.length, wanted ?? pool.length);
  const nBlocks = preset === 'shelf' ? 4 : preset === 'standard' ? 1 : blocks;
  const sec = preset === 'custom' ? secPerQ : 90;
  const plan = planBlocks(count, mode, sec, nBlocks, null, timed);
  const totalMs = plan.reduce((s, b) => s + (b.limitMs ?? 0), 0);
  const unkeyed = pool.filter((p) => !p.q.answer).length;

  const start = async () => {
    if (!count) return;
    setBusy(true);
    // must be requested synchronously inside the click; never awaited (it can hang or be refused on iPad)
    if (timed && !tutor && !document.fullscreenElement) {
      try {
        void document.documentElement.requestFullscreen?.()?.catch?.(() => {});
      } catch {}
    }
    let picks = pool;
    const takeRandom = (sel === 'random' && !bank) || (presetCount != null && pool.length > presetCount);
    if (takeRandom) {
      picks = shuffle(pool).slice(0, count);
      if (order === 'sequential') picks.sort((a, b) => a.q.number - b.q.number);
    }
    if (order === 'random') picks = shuffle(picks);
    picks = picks.slice(0, count);
    const name = bank ? `Missed questions quiz (${count})` : exam!.name;
    const a = createAttempt(
      name,
      picks,
      mode,
      { secPerQ: timed ? sec : null, confidence: false, preset, order, selection: bank ? 'bank' : sel, breakMinutes: breakMin.trim() ? Math.max(0, parseFloat(breakMin)) : null, numbering },
      plan,
    );
    await saveAttempt(a);
    go(`/test/${a.id}`);
  };

  const R = (v: Sel, testId: string, children: React.ReactNode) => (
    <label className="choice items-center" key={v}>
      <input type="radio" name="sel" checked={sel === v} onChange={() => setSel(v)} data-testid={testId} /> {children}
    </label>
  );

  return (
    <div data-testid="block-setup">
      <a className="link text-sm" href={bank ? '#/missed' : `#/exam/${examId}`}>← Back</a>
      <div className="eyebrow mb-1 mt-3">New block</div>
      <H1>{bank ? 'Quiz me on missed questions' : exam!.name}</H1>
      <div className="grid items-start gap-6 lg:grid-cols-[1fr_320px]">
      <div className="min-w-0">

      {!bank && (
        <>
          <H2>Questions</H2>
          <div className="grid gap-2 text-sm sm:grid-cols-2">
            {R('all', 'sel-all', <>All {exam!.questions.length} questions</>)}
            {R('range', 'sel-range', <>
              Range: from
              <NumberInput className="field mx-1 w-16" min={1} max={exam!.questions.length} value={from} onValue={(n) => { setFrom(n); setSel('range'); }} data-testid="range-from" />
              to
              <NumberInput className="field mx-1 w-16" min={1} max={exam!.questions.length} value={to} onValue={(n) => { setTo(n); setSel('range'); }} data-testid="range-to" />
            </>)}
            {R('random', 'sel-random', <>
              Random
              <NumberInput className="field mx-1 w-16" min={1} max={exam!.questions.length} value={randomN} onValue={(n) => { setRandomN(Math.max(1, n)); setSel('random'); }} data-testid="random-n" />
              questions
            </>)}
            {R('missed', 'sel-missed', <>Missed only ({exam!.questions.filter((q) => missedIds.has(q.id)).length})</>)}
            {R('marked', 'sel-marked', <>Marked only ({exam!.questions.filter((q) => markedIds.has(q.id)).length})</>)}
          </div>
        </>
      )}

      <H2>Order</H2>
      <div className="grid grid-cols-2 gap-2 text-sm sm:max-w-md">
        <label className="choice items-center"><input type="radio" name="order" checked={order === 'sequential'} onChange={() => setOrder('sequential')} /> In order</label>
        <label className="choice items-center"><input type="radio" name="order" checked={order === 'random'} onChange={() => setOrder('random')} data-testid="order-random" /> Shuffled</label>
      </div>

      <H2>Question numbers</H2>
      <div className="grid gap-2 text-sm md:grid-cols-2">
        <label className="choice"><input type="radio" name="numbering" checked={numbering === 'block'} onChange={() => setNumbering('block')} data-testid="numbering-block" /> <span><b className="block">1, 2, 3… in the order shown</b><span className="muted">Like a real block: the list counts from 1.</span></span></label>
        <label className="choice"><input type="radio" name="numbering" checked={numbering === 'original'} onChange={() => setNumbering('original')} data-testid="numbering-original" /> <span><b className="block">Keep the exam&apos;s numbers</b><span className="muted">Question 17 stays 17 in the list, even when shuffled. Handy for matching an answer sheet.</span></span></label>
      </div>
      <p className="muted mt-1 text-xs">The number printed on the question page itself always stays as in your file.</p>

      <H2>Mode</H2>
      <div className="grid gap-2 text-sm md:grid-cols-2">
        <label className="choice"><input type="radio" name="mode" checked={!tutor} onChange={() => { setTutor(false); setTimed(true); }} data-testid="mode-exam" /> <span><b className="block">Test mode</b><span className="muted">Answers and explanations stay locked until the block ends, like the real exam.</span></span></label>
        <label className="choice"><input type="radio" name="mode" checked={tutor} onChange={() => setTutor(true)} data-testid="mode-tutor" /> <span><b className="block">Tutor mode</b><span className="muted">See the correct answer and explanation after each question.</span></span></label>
      </div>
      <div className="mt-2 grid gap-2 text-sm md:grid-cols-2">
        <label className="choice"><input type="radio" name="timed" checked={timed} onChange={() => setTimed(true)} data-testid="timed-on" /> <span><b className="block">Timed</b><span className="muted">A countdown for each block{!tutor ? '; opens full screen' : ''}.</span></span></label>
        <label className="choice"><input type="radio" name="timed" checked={!timed} onChange={() => { setTimed(false); }} data-testid="mode-untimed" /> <span><b className="block">Untimed</b><span className="muted">No countdown; your time is still recorded.</span></span></label>
      </div>
      <p className="muted mt-2 text-xs">You can switch either one in the middle of a block: click the clock at the bottom of the test screen.</p>

      <H2>Length and timing</H2>
      <div className="space-y-2 text-sm">
        <label className="choice flex-wrap items-center"><input type="radio" name="preset" checked={preset === 'custom'} onChange={() => setPreset('custom')} data-testid="preset-custom" /> <span><b>Custom</b>:</span>
          <NumberInput className="field mx-1 w-16" min={10} max={3600} value={secPerQ} disabled={!timed} onValue={(n) => { setSecPerQ(Math.max(5, n)); setPreset('custom'); }} data-testid="sec-per-q" aria-label="Seconds per question" />
          seconds per question, in
          <NumberInput className="field mx-1 w-14" min={1} max={20} value={blocks} onValue={(n) => { setBlocks(Math.max(1, n)); setPreset('custom'); }} data-testid="block-count" aria-label="Number of blocks" />
          block(s)
        </label>
        <label className="choice items-center"><input type="radio" name="preset" checked={preset === 'standard'} onChange={() => setPreset('standard')} data-testid="preset-standard" /> <span><b>40 questions / 60 minutes</b> (one block)</span></label>
        <label className="choice items-center"><input type="radio" name="preset" checked={preset === 'shelf'} onChange={() => setPreset('shelf')} data-testid="preset-shelf" /> <span><b>Shelf-style</b>: 110 questions in 4 blocks, 2 h 45 min total, with a break screen between blocks</span></label>
        {nBlocks > 1 && (
          <label className="block pl-5">
            Break timer (optional):
            <input className="field mx-1 w-16" type="number" min={0} value={breakMin} onChange={(e) => setBreakMin(e.target.value)} placeholder="none" data-testid="break-min" /> minutes per break
          </label>
        )}
      </div>

      </div>
      <aside className="card sticky top-20 mt-2 p-5 lg:mt-8">
      <div className="eyebrow mb-2">Summary</div>
      <div className="text-sm" data-testid="setup-summary">
        <b>{count}</b> question{count === 1 ? '' : 's'}
        {plan.length > 1 && <> in <b>{plan.length}</b> blocks ({plan.map((b) => b.count).join(' + ')})</>}
        {timed && totalMs > 0 && <> · <b>{fmtDuration(totalMs)}</b> total</>}
        {presetCount != null && pool.length < presetCount && <span className="ml-2 text-gray-700">(only {pool.length} available, so the time is scaled to match)</span>}
        {presetCount != null && pool.length > presetCount && <span className="ml-2 text-gray-700">({presetCount} picked at random from {pool.length})</span>}
        {unkeyed > 0 && <div className="mt-1 text-red-700">{unkeyed} of these questions have no answer in the key and cannot be graded.</div>}
      </div>
      <div className="mt-4">
        <button className="btn-primary w-full px-6 py-2.5 text-base" disabled={!count || busy} onClick={start} data-testid="start-block">
          Start block
        </button>
        {!count && (
          <span className="mt-2 block text-sm text-red-700">
            {bank ? (
              <>
                No questions chosen. Open <a className="link" href="#/missed">Missed Questions</a>, filter the list, and click “Quiz me on these”.
              </>
            ) : (
              'No questions match this selection.'
            )}
          </span>
        )}
      </div>
      </aside>
      </div>
    </div>
  );
}
