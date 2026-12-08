import { expect, test } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { freshStart } from './helpers';

// a made-up three-slide deck: one question per slide, as text boxes
function deck(): Buffer {
  const rel = (id: string, target: string) => `<Relationship Id="${id}" Type="x" Target="${target}"/>`;
  const slide = (lines: string[]) =>
    `<p:sld><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="8229600" cy="5943600"/></a:xfrm></p:spPr><p:txBody>${lines
      .map((t) => `<a:p><a:r><a:rPr sz="2000"/><a:t>${t}</a:t></a:r></a:p>`)
      .join('')}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const qs = [
    ['1. A hiker has a blister on the heel. Which is the best first step?', 'A) Drain it', 'B) Cover it', 'C) Ignore it'],
    ['2. A runner has a cramp in the calf. Which helps most?', 'A) Stretching', 'B) Ice', 'C) Heat'],
    ['3. A swimmer has water in the ear. Which is advised?', 'A) Cotton swab', 'B) Tilt the head', 'C) Hot air'],
  ];
  const files: Record<string, Uint8Array> = {
    'ppt/presentation.xml': strToU8(`<p:presentation><p:sldIdLst>${qs.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`),
    'ppt/_rels/presentation.xml.rels': strToU8(`<Relationships>${qs.map((_, i) => rel(`rId${i + 2}`, `slides/slide${i + 1}.xml`)).join('')}</Relationships>`),
  };
  qs.forEach((q, i) => (files[`ppt/slides/slide${i + 1}.xml`] = strToU8(slide(q))));
  return Buffer.from(zipSync(files));
}

test('a PowerPoint deck imports like a PDF, one slide per page', async ({ page }) => {
  await freshStart(page);
  await page.goto('./#/import');
  await page.getByTestId('question-file').setInputFiles({ name: 'deck.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: deck() });
  await expect(page.getByTestId('pdf-info')).toContainText('3 pages');
  await expect(page.getByTestId('pdf-info')).toContainText('PowerPoint');
  await page.getByTestId('exam-name').fill('Deck');
  await page.getByTestId('src-paste').check();
  await page.getByTestId('key-paste').fill('1. B\n2. A\n3. B');
  await page.getByTestId('import-go').click();
  await expect(page.getByTestId('key-check')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId('key-check')).toContainText('3 questions');
});
