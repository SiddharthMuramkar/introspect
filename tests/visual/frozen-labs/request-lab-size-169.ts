import { expect } from '@playwright/test';
import { pressAct, type LabCaptureContext } from './context';

/** `request-lab-size`, `request-lab-size-reply` (#169). */
export async function captureSize({ openStep, capture }: LabCaptureContext): Promise<void> {
  const widget = await openStep(3);
  await expect(widget.getByTestId('lab-size-line')).toBeVisible();
  await capture('request-lab-size');

  await pressAct(widget);
  await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();
  await capture('request-lab-size-reply');
}
