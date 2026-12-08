import { expect, test, type Page } from '@playwright/test';
import { answers, confirmKey, freshStart, importExam, startBlock } from './helpers';

async function textViewOn(page: Page) {
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('qview-text').click();
  await page.keyboard.press('Escape');
}

test('text view on the demo exam: real text, radio buttons, strike-out, highlights shared with the page view', async ({ page }, info) => {
  test.skip(info.project.name === 'ipad', 'mouse');
  await freshStart(page);
  await page.goto('./#/exam/demo-exam');
  await startBlock(page, { mode: 'untimed' });
  await expect(page.getByTestId('question-view')).toBeVisible(); // default: the original page
  await expect(page.getByTestId('text-view')).toHaveCount(0);
  await textViewOn(page);

  const tv = page.getByTestId('text-view');
  await expect(tv).toBeVisible();
  await expect(page.getByTestId('question-view')).toHaveCount(0);
  await expect(page.getByTestId('text-stem')).toContainText('marathon runner');
  await expect(page.getByTestId('choice-B')).toContainText('B. Dilution from large-volume hypotonic fluid intake');

  await page.getByTestId('choice-B').click();
  await expect(page.getByTestId('choice-B')).toHaveAttribute('data-selected', '1');
  await expect(page.getByRole('radio', { name: 'Choice B' })).toBeChecked();
  await page.getByTestId('choice-C').click({ button: 'right' });
  await expect(page.getByTestId('choice-C')).toHaveAttribute('data-struck', '1');
  await expect(page.getByTestId('choice-B')).toHaveAttribute('data-selected', '1');
  await page.getByTestId('strike-C').click();
  await expect(page.getByTestId('choice-C')).toHaveAttribute('data-struck', '0');

  // double-click a word, then drag across a few words
  await page.locator('[data-w]', { hasText: /^marathon$/ }).dblclick();
  await expect(page.getByTestId('highlight')).toHaveCount(1);
  const from = (await page.locator('[data-w]', { hasText: /^plain$/ }).boundingBox())!;
  const to = (await page.locator('[data-w]', { hasText: /^water,$/ }).boundingBox())!;
  await page.mouse.move(from.x + 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 2, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId('highlight')).toHaveCount(2);
  // a click on a highlight removes it
  await page.locator('[data-w]', { hasText: /^marathon$/ }).click();
  await expect(page.getByTestId('highlight')).toHaveCount(1);

  // the original page shows the same answer and highlight
  await page.getByTestId('toggle-text-view').click();
  await expect(page.getByTestId('question-view')).toBeVisible();
  await expect(page.getByTestId('choice-B')).toHaveAttribute('data-selected', '1');
  await expect(page.getByTestId('highlight')).toHaveCount(1);
  await page.getByTestId('toggle-text-view').click();
  await expect(tv).toBeVisible();

  await page.getByTestId('next').click();
  await expect(page.getByTestId('text-stem')).toContainText('dry cough');
});

test('text view falls back to the page for a table, and places a picture inline', async ({ page }) => {
  await freshStart(page);
  await importExam(page, { file: 'h-text-view.pdf', name: 'TV', key: { paste: answers.h.map((a, i) => `${i + 1}. ${a}`).join('\n') }, layout: 'auto' });
  await confirmKey(page);
  await startBlock(page, { mode: 'untimed' });
  await textViewOn(page);
  await expect(page.getByTestId('text-view')).toBeVisible();
  await expect(page.getByTestId('text-figure')).toHaveCount(0);

  await page.getByTestId('next').click();
  await expect(page.getByTestId('text-view-fallback')).toContainText('table');
  await expect(page.getByTestId('question-view')).toBeVisible();
  await expect(page.getByTestId('text-view')).toHaveCount(0);

  await page.getByTestId('next').click();
  await expect(page.getByTestId('text-view')).toBeVisible();
  await expect(page.getByTestId('text-figure')).toHaveCount(1);
  await expect(page.locator('[data-testid="text-figure"] [data-drawn="1"]')).toBeVisible();
});
