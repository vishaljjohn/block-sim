/**
 * LOCAL ONLY (skipped unless AUDIT=1). Full audit of every Q/A pair in /private-test: imports it through the real
 * UI, saves the parsed exam (structure, answers, choice boxes) to /private-results/audit/<id>/exam.json, then takes
 * a block (answering every question with its key letter) and reviews it, saving one screenshot per question in the
 * test screen and one in review. Everything stays in the git-ignored /private-results folder.
 */
import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('private-test');
const OUT = path.resolve('private-results/audit');

interface Pair { id: string; q: string; a: string | null }
function pairs(): Pair[] {
  if (!fs.existsSync(ROOT)) return [];
  const out: Pair[] = [];
  for (const d of fs.readdirSync(ROOT).filter((x) => !x.startsWith('.')).sort()) {
    const files = fs.readdirSync(path.join(ROOT, d));
    for (const f of files) {
      const m = /^(\d+)\s*Q\.(?:pdf|pptx)$/i.exec(f);
      if (!m) continue;
      const a = files.find((x) => new RegExp(`^${m[1]}\\s*A\\.pdf$`, 'i').test(x));
      out.push({ id: `${d.split(' ')[0]}-${m[1]}`, q: path.join(ROOT, d, f), a: a ? path.join(ROOT, d, a) : null });
    }
  }
  const only = process.env.ONLY?.split(',');
  return only ? out.filter((p) => only.includes(p.id)) : out;
}

const shot = (page: Page, file: string) => page.screenshot({ path: file, type: 'jpeg', quality: 70 });

async function dumpExam(page: Page) {
  return page.evaluate(async (withWords) => {
    const db: IDBDatabase = await new Promise((res, rej) => { const r = indexedDB.open('blocksim'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const all = <T,>(s: string): Promise<T[]> => new Promise((res) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => res(r.result as T[]); });
    const e = (await all<any>('exams')).find((x) => !x.isDemo);
    const pages = (await all<any>('pages')).filter((x) => x.examId === e.id).sort((a, b) => a.page - b.page);
    db.close();
    return { exam: e, pages: pages.map((p) => ({ page: p.page, source: p.source, conf: p.conf, autoCrop: p.autoCrop, ink: p.ink, radios: p.radios, nWords: p.words.length, words: withWords ? p.words : undefined })) };
  }, !!process.env.WORDS);
}

test.skip(!process.env.AUDIT, 'local only');

for (const p of pairs()) {
  test(`audit ${p.id}`, async ({ page }) => {
    test.setTimeout((Number(process.env.IMPORT_MIN ?? 40) + 20) * 60_000);
    const dir = path.join(OUT, p.id);
    if (fs.existsSync(path.join(dir, 'done.json')) && !process.env.REDO) test.skip();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 300)); });
    const t0 = Date.now();
    await page.goto('./vendor/pdfjs/iccs/LICENSE');
    await page.evaluate(async () => {
      localStorage.clear();
      for (const n of ['blocksim', 'blocksim-beta']) await new Promise((r) => { const q = indexedDB.deleteDatabase(n); q.onsuccess = q.onerror = () => r(null); });
    });
    if (process.env.KEYDUMP) await page.evaluate(() => localStorage.setItem('blocksim:debug', '1'));
    await page.goto('./#/import');
    await page.getByTestId('question-file').setInputFiles(p.q);
    await expect(page.getByTestId('pdf-info')).toBeVisible({ timeout: 120_000 });
    await page.getByTestId('layout-auto').check();
    if (p.a) {
      await page.getByTestId('src-pdf').check();
      await page.getByTestId('key-file').setInputFiles(p.a);
    } else await page.getByTestId('src-none').check();
    await page.getByTestId('import-go').click();
    await expect(page.getByTestId('key-check')).toBeVisible({ timeout: Number(process.env.IMPORT_MIN ?? 40) * 60_000 });
    const importSec = Math.round((Date.now() - t0) / 1000);
    await shot(page, path.join(dir, 'keycheck.jpg'));
    // let the background reading (pictures, radios) finish before taking the dump
    await page.waitForTimeout(3000);
    const dump = await dumpExam(page);
    if (process.env.KEYDUMP) fs.writeFileSync(path.join(dir, 'keypages.json'), JSON.stringify(await page.evaluate(() => (globalThis as any).__keyPages ?? null)));
    if (process.env.KEYDUMP === 'only') { fs.writeFileSync(path.join(dir, 'exam.json'), JSON.stringify(dump)); return; }
    fs.writeFileSync(path.join(dir, 'exam.json'), JSON.stringify(dump));
    const qs: any[] = dump.exam.questions;

    await page.getByTestId('key-confirm').click();
    await expect(page.getByTestId('exam-detail')).toBeVisible();
    await page.getByTestId('detail-new-attempt').click();
    await page.getByTestId('mode-exam').check();
    await page.getByTestId('mode-untimed').check();
    await page.getByTestId('start-block').click();
    await expect(page.getByTestId('test-screen')).toBeVisible();

    const picks: Record<number, { want: string; how: string; got: string | null; overlays: number }> = {};
    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      await expect(page.getByTestId('item-n')).toHaveText(String(i + 1));
      await expect(page.locator('[data-drawn="1"]').first()).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(250);
      await shot(page, path.join(dir, `t${String(i + 1).padStart(3, '0')}.jpg`));
      const want = q.answer || 'A';
      const overlays = await page.locator('[data-testid^="choice-"]').count();
      const choice = page.getByTestId(`choice-${want}`);
      const bubble = page.getByTestId(`bubble-${want}`);
      let how = 'none';
      try {
        if (await choice.count()) { await choice.click({ timeout: 8000 }); how = 'choice'; }
        else if (await bubble.count()) { await bubble.click({ timeout: 8000 }); how = 'bubble'; }
      } catch (e) {
        how = 'click-failed: ' + String(e).split('\n').slice(0, 6).join(' | ').slice(0, 400);
        await shot(page, path.join(dir, `fail${String(i + 1).padStart(3, '0')}.jpg`));
        how += ' || on top: ' + (await page.evaluate((l) => {
          const el = document.querySelector(`[data-testid="choice-${l}"]`) as HTMLElement | null;
          if (!el) return 'none';
          const r = el.getBoundingClientRect();
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) as HTMLElement | null;
          return `rect=${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}x${Math.round(r.height)} vh=${innerHeight} top=${top?.outerHTML.slice(0, 200)}`;
        }, want));
      }
      const got = await page.evaluate(() => {
        const s = document.querySelector('[data-selected="1"]');
        return s ? s.getAttribute('data-testid') : null;
      });
      picks[q.number] = { want, how, got, overlays };
      if (i < qs.length - 1) {
        await page.keyboard.press('Alt+N');
      }
    }
    await page.getByTestId('end-block').click();
    await page.getByTestId('grid-end').click();
    await page.getByTestId('confirm-end').click();
    await expect(page.getByTestId('report')).toBeVisible();
    await shot(page, path.join(dir, 'report.jpg'));
    const score = await page.getByTestId('score-pct').textContent().catch(() => null);
    await page.getByTestId('review-all').click();
    await expect(page.getByTestId('review-screen')).toBeVisible();
    for (let i = 0; i < qs.length; i++) {
      await expect(page.getByTestId('item-n')).toHaveText(String(i + 1));
      await expect(page.locator('[data-drawn="1"]').first()).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(250);
      await shot(page, path.join(dir, `r${String(i + 1).padStart(3, '0')}.jpg`));
      if (i < qs.length - 1) await page.keyboard.press('ArrowRight');
    }
    fs.writeFileSync(path.join(dir, 'done.json'), JSON.stringify({ id: p.id, importSec, totalSec: Math.round((Date.now() - t0) / 1000), score, picks, errors }, null, 1));
  });
}
