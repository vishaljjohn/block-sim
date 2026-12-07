import { expect, test, type Page } from '@playwright/test';
import { fixture, freshStart, pick, startBlock } from './helpers';

async function noSideScroll(page: Page) {
  const r = await page.evaluate(() => {
    const W = document.documentElement.clientWidth;
    const off = [...document.querySelectorAll('button, a, input, select')]
      .filter((e) => {
        const b = e.getBoundingClientRect();
        return b.width > 0 && (b.right > W + 1 || b.left < -1);
      })
      .map((e) => e.getAttribute('data-testid') ?? e.textContent?.trim());
    return { scroll: document.documentElement.scrollWidth - W, off };
  });
  expect(r.scroll).toBeLessThanOrEqual(0);
  expect(r.off).toEqual([]);
}

for (const width of [320, 375]) {
  test(`phone ${width}px: the test screen fits, every button can be tapped, and the question list pops over`, async ({ page }) => {
    await page.setViewportSize({ width, height: 680 });
    await freshStart(page);
    await page.goto('./#/exam/demo-exam');
    await startBlock(page, { mode: 'exam' });
    // the question list starts hidden on a phone so the question gets the width
    await expect(page.getByTestId('sidebar')).toHaveCount(0);
    await noSideScroll(page);

    await pick(page, 'A');
    await page.getByTestId('next').click();
    await expect(page.getByTestId('item-n')).toHaveText('2');
    for (const [btn, panel] of [['btn-labs', 'lab-panel'], ['btn-calc', 'calc-panel'], ['btn-notes', 'notes-panel']] as const) {
      await page.getByTestId(btn).click();
      await expect(page.getByTestId(panel)).toBeVisible();
      await page.keyboard.press('Escape');
    }

    // the item box shows the list over the question; picking a question closes it
    await page.getByTestId('item-box').click();
    await expect(page.getByTestId('sidebar')).toBeVisible();
    await noSideScroll(page);
    await page.getByTestId('nav-1').click();
    await expect(page.getByTestId('item-n')).toHaveText('1');
    await expect(page.getByTestId('sidebar')).toHaveCount(0);

    await page.getByTestId('pause').click();
    await expect(page.getByTestId('paused-screen')).toBeVisible();
    await noSideScroll(page);
    await page.getByTestId('resume').click();

    await page.getByTestId('end-block').click();
    await page.getByTestId('grid-end').click();
    await page.getByTestId('confirm-end').click();
    await expect(page.getByTestId('report')).toBeVisible();
    await page.getByTestId('review-all').click();
    await expect(page.getByTestId('explanation-panel')).toBeVisible();
    await noSideScroll(page);
  });
}

test('phone 320px: import page and the questions-and-choices editor fit the screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await freshStart(page);
  await page.goto('./#/import');
  await page.getByTestId('question-file').setInputFiles(fixture('c-multi-per-page.pdf'));
  await expect(page.getByTestId('pdf-info')).toBeVisible();
  await noSideScroll(page);
  await page.getByTestId('exam-name').fill('Phone layout');
  await page.getByTestId('src-none').check();
  await page.getByTestId('import-go').click();
  await expect(page.getByTestId('key-check')).toBeVisible({ timeout: 120_000 });
  await page.getByTestId('key-confirm').click();
  await expect(page.getByTestId('exam-detail')).toBeVisible();
  await page.goto(page.url().replace(/#\/exam\/([^/?]+).*/, '#/exam/$1/layout'));
  await expect(page.getByTestId('layout-current')).toBeVisible();
  await noSideScroll(page);
  await page.getByTestId('layout-next').click();
  await expect(page.getByTestId('layout-current')).toContainText('Question 2');
});
