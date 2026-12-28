import { expect, type Locator, type Page } from '@playwright/test';

/** What a capture file gets. Each file takes the pictures of one ticket (#138). */
export interface LabCaptureContext {
  page: Page;
  /** Opens a Step of the sample Lesson as a new Learner sees it. Returns its widget. */
  openStep: (stepNumber: number) => Promise<Locator>;
  /** Takes a picture of the whole widget in the state it is in now. */
  capture: (screenshotName: string) => Promise<void>;
}

/** Presses "Send to Claude" or "Run", and waits until the result is on screen. */
export async function pressAct(widget: Locator): Promise<void> {
  const button = widget.getByTestId('lab-act-button');
  await expect(button).toBeEnabled();
  // The same button does nothing within 500 ms (#145).
  await widget.page().waitForTimeout(550);
  await waitForLabAction(widget, () => button.click());
}

/** Clicks something that acts at once, such as a card of the "change a fact" form. */
export async function waitForLabAction(
  widget: Locator,
  action: () => Promise<void>
): Promise<void> {
  const reply = widget
    .page()
    .waitForResponse((res) => new URL(res.url()).pathname === '/api/a2ui/rpc' && res.ok());
  await action();
  await reply;
  await expect(widget).not.toHaveAttribute('data-lab-busy', 'true');
}
