import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { activateRelease, publishRelease } from '../../../src/lib/content/release-cli';
import {
  LOOK_LOCK_FROZEN_SAMPLES_REL_DIR,
  type LookLockViewportId,
} from '../../../src/lib/look-lock/manifest';
import {
  captureUnclippedWidget,
  LOOK_LOCK_NAMESPACE,
  resolveLookLockReleaseId,
  signInVisualLearner,
} from '../helpers';
import type { LabCaptureContext } from './context';
import { captureBuild } from './request-lab-build-161';
import { captureOrder } from './request-lab-order-170';
import { captureSize } from './request-lab-size-169';
import { captureTurns } from './request-lab-turns-160';
import { captureChangeAFact } from './what-if-lab-fact-164';
import { captureGuessAndRun } from './what-if-lab-guess-162';

const RELEASE_ID = 'rel-look-lock-frozen-labs-v1';
const LESSON_ID = 'topic-1-1-lesson-1';
const WIDGET_SELECTOR =
  '[data-testid="request-lab-widget"], [data-testid="what-if-lab-widget"]';

/**
 * Takes all pictures of the two lab kinds from one frozen sample Lesson, then puts the main sample
 * Course back. Every form has its own file with its own pictures.
 */
export async function captureFrozenLabs(params: {
  page: Page;
  dbUrl: string;
  captureDir: string;
  viewportId: LookLockViewportId;
}): Promise<void> {
  const { page, dbUrl, captureDir, viewportId } = params;
  await signInVisualLearner(page, {
    workosUserId: `visual_frozen_labs_${viewportId}`,
    email: 'visual-frozen-labs@example.com',
  });
  const activate = (releaseId: string) =>
    activateRelease({
      releaseId,
      namespace: LOOK_LOCK_NAMESPACE,
      databaseUrl: dbUrl,
      releaseProfile: 'fixture_slice',
      actor: 'look-lock-frozen-sample',
    });

  await publishRelease({
    dir: path.resolve(process.cwd(), LOOK_LOCK_FROZEN_SAMPLES_REL_DIR, 'labs'),
    releaseId: RELEASE_ID,
    namespace: LOOK_LOCK_NAMESPACE,
    databaseUrl: dbUrl,
    releaseProfile: 'fixture_slice',
    requireApprovals: false,
    actor: 'look-lock-frozen-sample',
  });
  await activate(RELEASE_ID);

  const context: LabCaptureContext = {
    page,
    async openStep(stepNumber) {
      await page.goto(`/lessons/${LESSON_ID}?step=${stepNumber}`);
      await expect(page.getByTestId('step-indicator')).toContainText(`Step ${stepNumber} of`, {
        timeout: 20_000,
      });
      const widget = page.locator(WIDGET_SELECTOR).first();
      await expect(widget).toBeVisible({ timeout: 20_000 });
      return widget;
    },
    capture: (name) =>
      captureUnclippedWidget(page, WIDGET_SELECTOR, captureDir, viewportId, name, {
        includeBottomEdge: true,
      }),
  };
  try {
    await captureTurns(context);
    await captureBuild(context);
    await captureSize(context);
    await captureOrder(context);
    await captureGuessAndRun(context);
    await captureChangeAFact(context);
  } finally {
    await activate(await resolveLookLockReleaseId());
  }
}
