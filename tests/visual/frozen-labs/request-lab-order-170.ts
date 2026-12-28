import { expect } from '@playwright/test';
import { pressAct, type LabCaptureContext } from './context';

/** `request-lab-cache`, `request-lab-cache-read` (#170). */
export async function captureOrder({ openStep, capture }: LabCaptureContext): Promise<void> {
  const widget = await openStep(4);
  await capture('request-lab-cache');

  // Rules, stock, care guide: both tags are then on screen, on both sides of the change.
  await widget.getByTestId('lab-part-rules').getByTestId('lab-move-up').click();
  await pressAct(widget);
  await pressAct(widget);
  await expect(widget).toContainText('Read from cache');
  await expect(widget).toContainText('Read again');
  await capture('request-lab-cache-read');
}
