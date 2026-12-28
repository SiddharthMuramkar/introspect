import { expect } from '@playwright/test';
import { waitForLabAction, type LabCaptureContext } from './context';

/**
 * `change-a-fact`, `change-a-fact-wrong`, `change-a-fact-switched`, `change-a-fact-trick`,
 * `change-a-fact-done` (#164).
 */
export async function captureChangeAFact({ openStep, capture }: LabCaptureContext): Promise<void> {
  const widget = await openStep(6);
  const click = (text: string) =>
    waitForLabAction(widget, () =>
      widget.locator('[data-testid^="lab-card-"]').filter({ hasText: text }).click()
    );
  const next = async () => {
    await widget.page().waitForTimeout(550);
    await waitForLabAction(widget, () => widget.getByTestId('lab-next-button').click());
  };
  await capture('change-a-fact');

  await click('The stock list could not be opened.');
  await next();
  await click('90 tulips were found.');
  await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');
  await capture('change-a-fact-wrong');

  await click('The stock list opened.');
  await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
  await capture('change-a-fact-switched');

  await next();
  await capture('change-a-fact-trick');

  await click('Tell Tess there are none');
  await next();
  await click('90 tulips were found.');
  await next();
  await click('One reply holds 20 plants.');
  await expect(widget).toContainText('Now switch any fact you like.');
  await capture('change-a-fact-done');
}
