import { expect } from '@playwright/test';
import { pressAct, type LabCaptureContext } from './context';

/** `request-lab-build`, `request-lab-error`, `request-lab-two-results` (#161). */
export async function captureBuild({ openStep, capture }: LabCaptureContext): Promise<void> {
  const widget = await openStep(2);
  await widget.getByTestId('lab-option-new_text').click();
  await widget.getByTestId('lab-option-result_301').click();
  await capture('request-lab-build');

  await pressAct(widget);
  await expect(widget).toContainText('The API refuses');
  await capture('request-lab-error');

  // Taken out and added again, the text comes after the result.
  await widget.getByTestId('lab-option-new_text').click();
  await widget.getByTestId('lab-option-new_text').click();
  await pressAct(widget);
  await widget.getByTestId('lab-option-result_302').click();
  await widget.getByTestId('lab-option-result_303').click();
  await pressAct(widget);
  await expect(widget).toContainText('Every tool request gets a result');
  await capture('request-lab-two-results');
}
