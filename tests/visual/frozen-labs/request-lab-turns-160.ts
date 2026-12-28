import { expect } from '@playwright/test';
import { pressAct, type LabCaptureContext } from './context';

/** `request-lab`, `request-lab-reply`, `request-lab-done` (#160). */
export async function captureTurns({ openStep, capture }: LabCaptureContext): Promise<void> {
  const widget = await openStep(1);
  await capture('request-lab');

  await pressAct(widget);
  await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();
  await capture('request-lab-reply');

  for (const card of ['two_left', 'signed_up', 'none_left']) {
    await widget.getByTestId(`lab-option-${card}`).click();
    await pressAct(widget);
  }
  await expect(widget).toContainText('Same program, same tools.');
  await capture('request-lab-done');
}
