import { expect, test, type Page } from '@playwright/test';
import { answers, freshStart, importExam } from './helpers';

async function drag(page: Page, x0: number, y0: number, x1: number, y1: number) {
  const pg = page.getByTestId('layout-editor').locator('[data-page="1"]').first();
  await expect(pg).toHaveAttribute('data-drawn', '1');
  const b = (await pg.boundingBox())!;
  await page.mouse.move(b.x + b.width * x0, b.y + b.height * y0);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * x1, b.y + b.height * y1, { steps: 6 });
  await page.mouse.up();
  return b;
}

test('layout editor: redraw the question area, draw choices, undo and redo', async ({ page }, info) => {
  test.skip(info.project.name === 'ipad', 'drawing boxes is a mouse task');
  await freshStart(page);
  await importExam(page, { file: 'd-two-column.pdf', name: 'Layout', key: { paste: answers.d.join(' ') }, layout: 'fixed', perQuestion: 1 });
  await page.getByText('Questions, pictures and choices…').click();
  await expect(page.getByTestId('layout-editor')).toBeVisible();
  await expect(page.getByTestId('undo')).toBeDisabled();

  // previous / next question, with buttons and arrow keys
  await expect(page.getByTestId('layout-prev')).toBeDisabled();
  await page.getByTestId('layout-next').click();
  await expect(page.getByTestId('layout-current')).toContainText('Question 2');
  await expect(page.getByTestId('layout-next')).toBeDisabled();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('layout-current')).toContainText('Question 1');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('layout-current')).toContainText('Question 2');
  await page.getByTestId('layout-prev').click();
  await expect(page.getByTestId('layout-current')).toContainText('Question 1');

  // question area: locked until unticked, then a drag redraws it for this page only
  const before = (await page.getByTestId('area-box').boundingBox())!;
  await page.getByTestId('lock-area').uncheck();
  const b = await drag(page, 0.02, 0.03, 0.5, 0.6);
  await expect(page.getByTestId('layout-msg')).toHaveText('Question area changed.');
  const after = (await page.getByTestId('area-box').boundingBox())!;
  expect(after.width).toBeLessThan(b.width * 0.6);

  // undo puts it back, redo applies it again
  await page.getByTestId('undo').click();
  await expect.poll(async () => Math.round((await page.getByTestId('area-box').boundingBox())!.width)).toBe(Math.round(before.width));
  await page.getByTestId('redo').click();
  await expect.poll(async () => (await page.getByTestId('area-box').boundingBox())!.width).toBeLessThan(b.width * 0.6);
  await page.getByTestId('undo').click();

  // choices: untick the lock and draw two boxes → A and B
  await page.getByTestId('lock-choices').uncheck();
  await expect(page.getByTestId('lock-area')).toBeChecked();
  for (const y of [0.4, 0.45]) await drag(page, 0.08, y, 0.4, y + 0.03);
  await expect(page.getByTestId('layout-q-1')).toContainText('2 choices');
  await page.getByTestId('lock-choices').check();

  // kept after leaving and coming back
  await page.getByTestId('layout-done').click();
  await expect(page.getByTestId('exam-detail')).toBeVisible();
  await page.getByText('Questions, pictures and choices…').click();
  await expect(page.getByTestId('layout-q-1')).toContainText('2 choices');
});

test('layout editor: move and resize boxes with handles, delete a choice', async ({ page }, info) => {
  test.skip(info.project.name === 'ipad', 'dragging handles is a mouse task');
  await freshStart(page);
  await importExam(page, { file: 'd-two-column.pdf', name: 'Handles', key: { paste: answers.d.join(' ') }, layout: 'fixed', perQuestion: 1 });
  await page.getByText('Questions, pictures and choices…').click();
  await expect(page.getByTestId('layout-editor')).toBeVisible();
  // draw two choices first
  await page.getByTestId('lock-choices').uncheck();
  for (const y of [0.4, 0.45]) await drag(page, 0.08, y, 0.4, y + 0.03);
  await page.getByTestId('lock-choices').check();
  // drag the bottom-right handle of the question area inwards: it shrinks without redrawing
  const area = page.getByTestId('area-box');
  const a0 = (await area.boundingBox())!;
  await page.mouse.move(a0.x + a0.width, a0.y + a0.height);
  await page.mouse.down();
  await page.mouse.move(a0.x + a0.width * 0.6, a0.y + a0.height * 0.7, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId('layout-msg')).toHaveText('Question area changed.');
  const a1 = (await area.boundingBox())!;
  expect(a1.width).toBeLessThan(a0.width * 0.75);
  expect(Math.abs(a1.x - a0.x)).toBeLessThan(3);
  // move choice B down by dragging inside it
  const cb = page.getByTestId('edit-choice-B');
  const b0 = (await cb.boundingBox())!;
  await page.mouse.move(b0.x + b0.width / 2, b0.y + b0.height / 2);
  await page.mouse.down();
  await page.mouse.move(b0.x + b0.width / 2, b0.y + b0.height / 2 + 30, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('layout-msg')).toHaveText('Choice B moved.');
  expect((await cb.boundingBox())!.y).toBeGreaterThan(b0.y + 20);
  // delete A: B becomes A
  await page.getByRole('button', { name: 'Delete choice A' }).click();
  await expect(page.getByTestId('layout-msg')).toHaveText('Choice A deleted.');
  await expect(page.getByTestId('edit-choice-B')).toHaveCount(0);
  await expect(page.getByTestId('edit-choice-A')).toHaveCount(1);
  await page.getByTestId('undo').click();
  await expect(page.getByTestId('edit-choice-B')).toHaveCount(1);
});
