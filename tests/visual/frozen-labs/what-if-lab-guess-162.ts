import { expect } from '@playwright/test';
import { pressAct, type LabCaptureContext } from './context';

/** `what-if`, `what-if-result`, `what-if-goal`, `what-if-run-again` (#162). */
export async function captureGuessAndRun({ openStep, capture }: LabCaptureContext): Promise<void> {
  const widget = await openStep(5);
  await capture('what-if');

  const limit = widget.getByRole('textbox', { name: 'Limit on rounds' });
  await widget.getByTestId('lab-option-both').click();
  await pressAct(widget);
  await limit.fill('8');
  await widget.getByTestId('lab-option-both').click();
  await pressAct(widget);
  await expect(widget.getByTestId('lab-rows')).toContainText('Changed');
  await capture('what-if-result');

  await widget.getByTestId('lab-option-report').click();
  await pressAct(widget);
  await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
  await capture('what-if-goal');

  await limit.fill('31');
  await expect(widget).toContainText('Enter a whole number from 1 to 30.');
  await expect(widget.getByTestId('lab-result')).toContainText('Run again');
  await capture('what-if-run-again');
}
