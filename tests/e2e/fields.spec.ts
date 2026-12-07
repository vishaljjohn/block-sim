import { expect, test } from '@playwright/test';
import { freshStart } from './helpers';

test('number fields can be cleared and retyped (deleting "90" and typing "60" gives 60, not 9060)', async ({ page }) => {
  await freshStart(page);
  await page.goto('./#/setup?exam=demo-exam');
  const sec = page.getByTestId('sec-per-q');
  await sec.click();
  await sec.press('End');
  await sec.press('Backspace');
  await sec.press('Backspace');
  await sec.pressSequentially('60');
  await expect(sec).toHaveValue('60');
  const to = page.getByTestId('range-to');
  await to.click();
  await to.press('End');
  await to.press('Backspace');
  await to.pressSequentially('3');
  await expect(to).toHaveValue('3');
  await expect(page.getByTestId('setup-summary')).toContainText('3 questions');
  await expect(page.getByTestId('setup-summary')).toContainText('3m 00s');
  // an empty field goes back to the value in use when you leave it
  await sec.fill('');
  await to.click();
  await expect(sec).toHaveValue('60');
});
