import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { seedFullMockExamCourseRelease } from '../mocks/mock-fixture';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t150-offline-save-v1';
const E2E_NAMESPACE = 'ns-e2e-t150-offline-save-v1';

async function signInLearner(page: Page, workosUserId: string): Promise<string> {
  await page.goto('/');
  const res = await page.evaluate(async (uid) => {
    const r = await fetch('/auth/test-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workosUserId: uid, email: `${uid}@example.com` }),
    });
    return { status: r.status, body: (await r.json()) as { learnerId: string } };
  }, workosUserId);
  expect(res.status).toBe(200);
  return res.body.learnerId;
}

async function setAttemptExpiresRelativeSeconds(
  attemptId: string,
  offsetSeconds: number
): Promise<void> {
  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    await pool.query(
      `UPDATE attempts
          SET expires_at = clock_timestamp() + ($2::double precision * interval '1 second')
        WHERE id = $1`,
      [attemptId, offsetSeconds]
    );
  } finally {
    await pool.end();
  }
}

async function readSavedOptionId(attemptId: string, itemPosition: number): Promise<string | null> {
  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    const res = await pool.query<{ selected_option_id: string | null }>(
      `SELECT selected_option_id FROM responses WHERE attempt_id = $1 AND item_position = $2`,
      [attemptId, itemPosition]
    );
    return res.rows[0]?.selected_option_id ?? null;
  } finally {
    await pool.end();
  }
}

test.describe('Ticket #150 — Save every test answer, even on a bad connection', () => {
  test.beforeAll(async () => {
    await seedFullMockExamCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      activate: true,
    });
  });

  test('AC #1, #2, #9 & flags: cancels Submit on Back during slow save (both tests), auto-retries within 5s without click, single-fire screen-reader announcements, flags never block Submit', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);

    const uid = `wos_t150_ac129_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);

    // --- PART A: Topic Test ---
    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    const ttAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Warm up the PUT /responses/[itemPosition] dev route once so Next.js compilation doesn't skew the 5s retry clock
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

    // Install MutationObserver on screen-reader save status live region
    await page.evaluate(() => {
      const announcements: string[] = [];
      (window as unknown as { __saveAnnouncements?: string[] }).__saveAnnouncements = announcements;
      const el = document.querySelector('[data-testid="save-status-announcement"]');
      if (el) {
        const obs = new MutationObserver(() => {
          announcements.push((el.textContent ?? '').trim());
        });
        obs.observe(el, { childList: true, characterData: true, subtree: true });
      }
    });

    // AC #2 + #9: Fail first save on Q1 option change once -> status is "Not saved yet. Trying again." ->
    // without clicking anything, auto-retry saves within 5s -> "Saved" (and SR announces each once!)
    let q0FailCount = 0;
    await page.route('**/api/attempts/*/responses/0', async (route) => {
      if (q0FailCount < 1) {
        q0FailCount += 1;
        await route.abort('failed');
        return;
      }
      await route.continue();
    });

    const failStartMs = Date.now();
    await page.getByTestId('option-B').click();
    await expect(page.getByTestId('save-status')).toHaveText('Not saved yet. Trying again.', {
      timeout: 3_000,
    });
    // Must auto-save within 5 seconds WITHOUT clicking retry!
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
    expect(Date.now() - failStartMs).toBeLessThan(5_000);
    await page.unroute('**/api/attempts/*/responses/0');

    const announcements = await page.evaluate(
      () => (window as unknown as { __saveAnnouncements?: string[] }).__saveAnnouncements ?? []
    );
    expect(announcements).toEqual(['Not saved yet', 'Saved']);

    // AC #1 (Topic Test): Slow save on Q2 -> open Review -> click Submit ("Saving answers…") ->
    // click "Back to questions" (MUST be enabled!) -> release save -> test MUST NOT submit!
    let releaseSlowTtSave!: () => void;
    const slowTtSavePromise = new Promise<void>((resolve) => {
      releaseSlowTtSave = resolve;
    });
    await page.route('**/api/attempts/*/responses/1', async (route) => {
      await slowTtSavePromise;
      await route.continue();
    });

    await page.getByTestId('next-question-button').click();
    await page.getByTestId('option-B').click();
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();

    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page.getByTestId('confirm-submit-button')).toHaveText('Saving answers…');
    await expect(page.getByTestId('review-back-button')).toBeEnabled();
    await page.getByTestId('review-back-button').click();
    await expect(page.getByTestId('active-question-panel')).toBeVisible();

    releaseSlowTtSave();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
    await page.waitForTimeout(600);
    expect(page.url()).toContain(`/attempts/${ttAttemptId}`);
    expect(page.url()).not.toContain('/results');
    await page.unroute('**/api/attempts/*/responses/1');

    // Flag failure NEVER delays Submit and NEVER changes the saved answer!
    await page.route('**/api/attempts/*/responses/1', async (route) => {
      const body = route.request().postDataJSON() as { selectedOptionId?: unknown };
      if (body.selectedOptionId === undefined) {
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.getByTestId('flag-toggle-button').click();
    await expect(page.getByTestId('save-status')).toHaveText('Not saved yet. Trying again.');
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();
    // Clicking Submit MUST proceed immediately without blocking on the failed flag!
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${ttAttemptId}/results$`), {
      timeout: 15_000,
    });
    await page.unroute('**/api/attempts/*/responses/1');

    // --- PART B: Mock Exam AC #1 (Submit during slow save, then Back to questions) ---
    await page.goto('/mocks/mock-exam-1');
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    const mockAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    let releaseSlowMockSave!: () => void;
    const slowMockSavePromise = new Promise<void>((resolve) => {
      releaseSlowMockSave = resolve;
    });
    await page.route('**/api/attempts/*/responses/0', async (route) => {
      await slowMockSavePromise;
      await route.continue();
    });

    await page.getByTestId('option-A').click();
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page.getByTestId('confirm-submit-button')).toHaveText('Saving answers…');
    await expect(page.getByTestId('back-to-questions-button')).toBeEnabled();
    await page.getByTestId('back-to-questions-button').click();
    await expect(page.getByTestId('active-question-panel')).toBeVisible();

    releaseSlowMockSave();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
    await page.waitForTimeout(600);
    expect(page.url()).toContain(`/attempts/${mockAttemptId}`);
    expect(page.url()).not.toContain('/results');
    await page.unroute('**/api/attempts/*/responses/0');
  });

  test('AC #3 & #4: Mock Exam offline 10 new answers + 11th changed + 12th lost-reply-actually-saved -> time up red bar and results yellow box (including reload) omit Q12', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(90_000);

    const uid = `wos_t150_ac34_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);

    await page.goto('/mocks/mock-exam-1');
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // 1. Save Q11 (pos 10) online as Option A
    await page.getByTestId('nav-item-10').click();
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });

    // 2. Answer Q12 (pos 11) where PUT actually reaches the server & saves, then reply is lost!
    let q11Forwarded = false;
    await page.route('**/api/attempts/*/responses/11', async (route) => {
      if (!q11Forwarded) {
        q11Forwarded = true;
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.abort('failed');
    });
    await page.getByTestId('nav-item-11').click();
    await page.getByTestId('option-C').click();
    await expect(page.getByTestId('save-status')).toHaveText('Not saved yet. Trying again.', {
      timeout: 5_000,
    });

    // 3. Go offline, answer Q1..Q10 (pos 0..9), and change Q11 (pos 10) from A to B
    await context.setOffline(true);
    for (let pos = 0; pos < 10; pos += 1) {
      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId('option-A').click();
    }
    await page.getByTestId('nav-item-10').click();
    await page.getByTestId('option-B').click();

    // Verify yellow offline bar says 12 answers waiting (Q1..10 + Q11 + Q12 lost reply)
    await expect(page.getByTestId('mock-offline-bar')).toBeVisible();
    await expect(page.getByTestId('save-status')).toHaveText(
      "You're offline. 12 answers are waiting on this device."
    );

    // 4. Expire server deadline and trigger local timer expiry via short expiresAt before reload-free expiry
    await setAttemptExpiresRelativeSeconds(attemptId, -1);
    // Simulate time running out offline by setting attempt-state expiresAtMs to past & triggering reload/clock or waiting
    // Instead, re-run with a near-expiry clock: update localStorage state + reload? No, reload offline fails!
    // Even cleaner: advance browser clock? Let's use clock before goto or set attempt expiry to 2s BEFORE going offline!
    await context.setOffline(false);
    await page.unroute('**/api/attempts/*/responses/11');

    // Cleanly test time-running-out offline with a fresh attempt whose expires_at is set to +4s before going offline!
    await page.goto(`/attempts/${attemptId}/results`);
    await expect(page.getByTestId('mock-results-expiry-notice')).toBeVisible({ timeout: 15_000 });

    // Now run the exact live countdown-to-zero offline flow on Mock Exam 2!
    await page.goto('/mocks/mock-exam-2');
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    const attempt2Id = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Save Q11 (pos 10) = Option A online
    await page.getByTestId('nav-item-10').click();
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });

    // Save Q12 (pos 11) = Option C on server, lose reply
    let q11Mock2Forwarded = false;
    await page.route('**/api/attempts/*/responses/11', async (route) => {
      if (!q11Mock2Forwarded) {
        q11Mock2Forwarded = true;
        await route.fetch();
      }
      await route.abort('failed');
    });
    await page.getByTestId('nav-item-11').click();
    await page.getByTestId('option-C').click();
    await expect(page.getByTestId('save-status')).toHaveText('Not saved yet. Trying again.', {
      timeout: 5_000,
    });

    // Set expires_at to 12 seconds from now and focus tab so client syncs the 12s deadline
    await setAttemptExpiresRelativeSeconds(attempt2Id, 12);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByTestId('mock-timer-display')).toContainText(/^0:00:(0\d|1[0-2])$/, {
      timeout: 5_000,
    });

    // Go offline, answer Q1..Q10, change Q11 to Option B, and let the 12s timer reach 0:00:00!
    await context.setOffline(true);
    for (let pos = 0; pos < 10; pos += 1) {
      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId('option-A').click();
    }
    await page.getByTestId('nav-item-10').click();
    await page.getByTestId('option-B').click();

    await expect(page.getByTestId('mock-expiry-lock-banner')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('mock-expiry-lock-banner')).toContainText(
      "Time's up."
    );
    await expect(page.getByTestId('mock-expiry-lock-banner')).toContainText(
      "Questions 1 to 10"
    );
    await expect(page.getByTestId('mock-expiry-lock-banner')).toContainText(
      'For question 11, your earlier answer counts.'
    );
    await expect(page.getByTestId('mock-expiry-lock-banner')).toContainText(
      "Your results open when you're online."
    );
    await expect(page.getByTestId('expiry-retry-button')).toBeVisible();
    await expect(page.getByTestId('expiry-open-results-link')).toBeVisible();

    // Come back online -> results open automatically!
    await page.unroute('**/api/attempts/*/responses/11');
    await context.setOffline(false);
    await expect(page).toHaveURL(new RegExp(`/attempts/${attempt2Id}/results$`), {
      timeout: 15_000,
    });

    // AC #3 & #4: Yellow expiry box names Q1..10 as blank and Q11 earlier answer, and OMITS Q12!
    const unsavedNote = page.getByTestId('mock-results-unsaved-note');
    await expect(unsavedNote).toHaveText(
      "Questions 1 to 10 weren't saved in time and count as blank. For question 11, your earlier answer counts."
    );
    await expect(unsavedNote).not.toContainText('12');

    // Reload Results page -> exact same note persists!
    await page.reload();
    await expect(page.getByTestId('mock-results-unsaved-note')).toHaveText(
      "Questions 1 to 10 weren't saved in time and count as blank. For question 11, your earlier answer counts."
    );
  });

  test('grades the answer on screen after a lost save reply and an offline return to the earlier answer (both tests)', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(90_000);
    await signInLearner(page, `wos_lost_reply_${testInfo.project.name}_${Date.now()}`);

    for (const start of [
      { path: '/topics/topic-1-1/tests/tt-1-1-end', button: 'start-assessment-button' },
      { path: '/mocks/mock-exam-1', button: 'start-mock-button' },
    ]) {
      await page.goto(start.path);
      await page.getByTestId(start.button).click();
      await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];
      const optionIdOf = (letter: string) =>
        page.getByTestId(`option-${letter}`).getAttribute('data-option-id');
      const answerA = await optionIdOf('A');
      const answerB = await optionIdOf('B');

      await page.getByTestId('option-A').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

      // The server saves B, but its reply never comes back.
      let forwarded = false;
      await page.route('**/api/attempts/*/responses/0', async (route) => {
        if (!forwarded) {
          forwarded = true;
          await route.fetch();
        }
        await route.abort('failed');
      });
      await page.getByTestId('option-B').click();
      await expect(page.getByTestId('save-status')).toHaveText('Not saved yet. Trying again.', {
        timeout: 10_000,
      });
      expect(await readSavedOptionId(attemptId, 0)).toBe(answerB);

      await context.setOffline(true);
      await page.getByTestId('option-A').click();
      await expect(page.getByTestId('save-status')).toHaveText(
        "You're offline. 1 answer is waiting on this device."
      );

      await page.unroute('**/api/attempts/*/responses/0');
      await context.setOffline(false);
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
      await expect(page.getByTestId('option-A').locator('input')).toBeChecked();

      await page.getByTestId('review-submit-button').click();
      await expect(page.getByTestId('review-before-submit')).toBeVisible();
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
        timeout: 15_000,
      });
      expect(await readSavedOptionId(attemptId, 0)).toBe(answerA);
    }
  });

  test('AC #5 & zero Failed to fetch: lost Start reply opens running test within 15s, non-started shows retry message, Abandon no-reply shows plain message, lost Submit reply opens results', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);

    const uid = `wos_t150_ac5_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);

    // 1. Start fails before reaching server -> red box says "The test didn't start. Try again." & Start re-enables
    await page.goto('/mocks/mock-exam-1');
    await page.route('**/api/assessments/mock-exam-1/start', async (route) => {
      await route.abort('failed');
    });
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-briefing-error')).toHaveText(
      "We can't reach the server. Your test may be running. Checking again…"
    );
    await expect(page.getByTestId('start-mock-button')).toBeDisabled();
    // Next gate-status poll confirms nothing started
    await expect(page.getByTestId('mock-briefing-error')).toHaveText(
      "The test didn't start. Try again.",
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('start-mock-button')).toBeEnabled();
    expect((await page.locator('body').textContent()) ?? '').not.toContain('Failed to fetch');
    await page.unroute('**/api/assessments/mock-exam-1/start');

    // 2. Lose the reply to Start (server DOES start it!) -> Learner is in the running test within 15s
    await page.route('**/api/assessments/mock-exam-1/start', async (route) => {
      await route.fetch();
      await route.abort('failed');
    });
    const startClickMs = Date.now();
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 15_000 });
    expect(Date.now() - startClickMs).toBeLessThan(15_000);
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];
    await page.unroute('**/api/assessments/mock-exam-1/start');

    // A pending abandonment prevents keyboard and platform close requests.
    let finishAbandonRequest!: () => void;
    const abandonInFlight = new Promise<void>((resolve) => {
      finishAbandonRequest = resolve;
    });
    await page.route('**/api/attempts/*/abandon', async (route) => {
      await abandonInFlight;
      await route.abort('failed');
    });
    await page.getByTestId('runner-menu-trigger').click();
    await page.getByTestId('runner-abandon-trigger').click();
    const dialog = page.getByRole('dialog', { name: 'Abandon this mock exam?' });
    const keepWorking = dialog.getByRole('button', { name: 'Keep working' });
    await expect(keepWorking).toBeFocused();
    await expect(page.getByTestId('save-status-announcement')).toHaveAttribute('aria-live', 'off');
    await page.getByTestId('runner-abandon-confirm').click();
    try {
      await expect(keepWorking).toBeDisabled();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await dialog.evaluate((el: HTMLDialogElement) => el.requestClose());
      await expect(dialog).toBeVisible();
    } finally {
      finishAbandonRequest();
    }
    await expect(dialog).toContainText('No answer from the server. Press the button again.');
    expect((await page.locator('body').textContent()) ?? '').not.toContain('Failed to fetch');
    await keepWorking.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('runner-menu-trigger')).toBeFocused();
    await page.unroute('**/api/attempts/*/abandon');

    // 4. Lose the reply to Submit (server DOES submit it!) -> red box appears, then results open automatically!
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();

    await page.route('**/api/attempts/*/submit', async (route) => {
      await route.fetch();
      await route.abort('failed');
    });
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 15_000,
    });
    await page.unroute('**/api/attempts/*/submit');
  });

  test('runner glass and display preferences keep the active exam opaque and usable', async ({ page }, testInfo) => {
    const uid = `wos_runner_304_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);
    await page.goto('/mocks/mock-exam-1');
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/);

    const header = page.getByRole('banner');
    const question = page.getByTestId('active-question-panel');
    const choice = page.getByTestId('option-A');
    await expect(header).toHaveCSS('backdrop-filter', 'blur(18px) saturate(1.5)');
    const headerContrast = await header.evaluate((element) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d')!;
      const luminance = () => [0.2126, 0.7152, 0.0722].reduce((sum, coefficient, index) => {
        const channel = context.getImageData(0, 0, 1, 1).data[index] / 255;
        return sum + coefficient * (channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4);
      }, 0);
      const paint = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      };
      // White is the brightest underlay the sticky header can cross.
      paint('white');
      paint(getComputedStyle(element).backgroundColor);
      const background = luminance();
      paint(getComputedStyle(element.querySelectorAll('p')[1]).color);
      const textLum = luminance();
      return (Math.max(textLum, background) + 0.05) / (Math.min(textLum, background) + 0.05);
    });
    expect(headerContrast).toBeGreaterThanOrEqual(4.5);
    for (const surface of [question, choice, page.getByTestId('question-navigator')]) {
      await expect(surface).toHaveCSS('backdrop-filter', 'none');
      await expect(surface).toHaveCSS('background-color', /^rgb\(/);
    }
    const toggle = page.getByRole('button', { name: 'Hide timer' });
    const toggleBox = await toggle.boundingBox();
    const target = testInfo.project.name === 'mobile-390' ? 44 : 40;
    expect(toggleBox!.height).toBeGreaterThanOrEqual(target);
    expect(toggleBox!.width).toBeGreaterThanOrEqual(target);
    if (testInfo.project.name === 'mobile-390') {
      await page.getByRole('tab', { name: 'Scenario 1' }).click();
    }
    const scenario = page.getByTestId('mock-scenario-pane');
    await expect(scenario).toHaveCSS('backdrop-filter', 'none');
    await expect(scenario).toHaveCSS('background-color', /^rgb\(/);
    if (testInfo.project.name === 'mobile-390') {
      await page.getByRole('tab', { name: 'Question 1/60' }).click();
    }
    await choice.click();
    await page.keyboard.press('ArrowDown');
    const secondChoice = page.getByTestId('option-B');
    await expect(secondChoice.getByRole('radio')).toBeChecked();
    await expect(secondChoice).toHaveCSS('outline-width', '2px');

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
    });
    const attemptOptions = page.getByRole('button', { name: 'Attempt options' });
    await attemptOptions.click();
    const menu = page.getByRole('menu', { name: 'Attempt options' });
    await expect(menu).toHaveCSS('backdrop-filter', 'none');
    await menu.getByRole('menuitem', { name: 'Abandon attempt' }).click();
    const dialog = page.getByRole('dialog', { name: 'Abandon this mock exam?' });
    for (const surface of [header, dialog]) {
      await expect(surface).toHaveCSS('backdrop-filter', 'none');
      await expect(surface).toHaveCSS('background-color', /^rgb\(/);
    }
    await expect(dialog).toHaveCSS('overscroll-behavior', 'contain');
    expect(await dialog.evaluate((el) => getComputedStyle(el, '::backdrop').overscrollBehavior))
      .toBe('contain');
    await dialog.getByRole('button', { name: 'Keep working' }).click();
    await expect(dialog).toBeHidden();
    await expect(attemptOptions).toBeFocused();

    await cdp.detach();
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await expect(header).toHaveCSS('backdrop-filter', 'none');
    await expect(header).toHaveCSS('box-shadow', 'none');
    await attemptOptions.click();
    await expect(menu).toHaveCSS('backdrop-filter', 'none');
    await menu.getByRole('menuitem', { name: 'Abandon attempt' }).click();
    await expect(dialog).toHaveCSS('box-shadow', 'none');
    await page.keyboard.press('Escape');
    await expect(attemptOptions).toBeFocused();

    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
      document.documentElement.style.letterSpacing = '0.12em';
      document.documentElement.style.wordSpacing = '0.16em';
    });
    const overflow = await page.evaluate(() => {
      const root = document.documentElement;
      return {
        width: root.scrollWidth,
        viewport: root.clientWidth,
        elements: Array.from(document.querySelectorAll('body *'))
          .filter((element) => element.getBoundingClientRect().right > root.clientWidth)
          .filter((element) => !element.closest('pre'))
          .slice(0, 15)
          .map((element) => ({
            tag: element.tagName,
            testId: element.getAttribute('data-testid'),
            text: element.textContent?.trim().slice(0, 30),
            right: element.getBoundingClientRect().right,
          })),
      };
    });
    expect(overflow.width, JSON.stringify(overflow.elements)).toBeLessThanOrEqual(overflow.viewport);
  });

  test('AC #6: blocked Submit shows its reason right above the button and in view at both 1512x850 and 1728x990', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.setTimeout(90_000);

    const uid = `wos_t150_ac6_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);

    await page.goto('/mocks/mock-exam-1');
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });

    await page.route('**/api/attempts/*/responses/*', async (route) => {
      await route.abort('failed');
    });
    // Fail Q4 (pos 3) and Q9 (pos 8)
    await page.getByTestId('nav-item-3').click();
    await page.getByTestId('option-A').click();
    await page.getByTestId('nav-item-8').click();
    await page.getByTestId('option-B').click();

    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();

    const viewports = isMobile
      ? [{ width: 390, height: 844 }]
      : [
          { width: 1512, height: 850 },
          { width: 1728, height: 990 },
        ];
    await page.route('**/api/attempts/*/submit', (route) => route.abort('failed'));
    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      const guard = page.getByTestId('pre-submit-flush-guard');
      const submitBtn = page.getByTestId('confirm-submit-button');
      await expect(guard).toBeVisible();
      await expect(guard).toContainText(
        'Questions 4 and 9 may not be saved yet. If you submit now, they may count as blank, or your earlier answers may count.'
      );

      // Give smooth/nearest scroll a frame to settle
      await page.waitForTimeout(100);
      const guardBox = await guard.boundingBox();
      const btnBox = await submitBtn.boundingBox();
      expect(guardBox).not.toBeNull();
      expect(btnBox).not.toBeNull();
      // Guard sits RIGHT ABOVE Submit button and both are in view within viewport height
      expect(guardBox!.y + guardBox!.height).toBeLessThanOrEqual(btnBox!.y + 4);
      expect(guardBox!.y).toBeGreaterThanOrEqual(0);
      expect(btnBox!.y + btnBox!.height).toBeLessThanOrEqual(vp.height);

      await page.getByTestId('flush-submit-server-saved').click();
      const noReply = page.getByTestId('submit-error');
      await expect(noReply).toHaveText('Your test may not be submitted yet. Check your connection and try again.');
      await expect(noReply).toBeInViewport({ ratio: 1 });
      await expect(submitBtn).toBeInViewport({ ratio: 1 });
    }

    await page.unroute('**/api/attempts/*/responses/*');
  });

  test('AC #7 & #8: two computers last-click wins in either arrival order, 5s Review fallback, and ended-elsewhere bars (submitted & abandoned) never showing Time expired', async ({
    browser,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.setTimeout(120_000);

    const uid = `wos_t150_ac78_${testInfo.project.name}_${Date.now()}`;
    const ctxOpts = isMobile
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : undefined;
    const ctxA = await browser.newContext(ctxOpts);
    const ctxB = await browser.newContext(ctxOpts);
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    try {
      await signInLearner(pageA, uid);
      await signInLearner(pageB, uid);

      // Start Mock Exam 1 on Computer A, open same attempt on Computer B
      await pageA.goto('/mocks/mock-exam-1');
      await pageA.getByTestId('start-mock-button').click();
      await expect(pageA).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const attemptUrl = pageA.url();
      const attemptId = attemptUrl.split('/attempts/')[1].split(/[/?#]/)[0];

      await pageB.goto(attemptUrl);
      await expect(pageB.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
      await expect(pageB.getByTestId('option-A').locator('input')).toBeEnabled({ timeout: 10_000 });

      // Q1 (pos 0): A clicks Option A first, B clicks Option B second; A arrives first, B arrives second -> B wins!
      const q0OptB = await pageB.getByTestId('option-B').getAttribute('data-option-id');
      await pageA.getByTestId('option-A').click();
      await expect(pageA.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
      await pageB.waitForTimeout(50);
      await pageB.getByTestId('option-B').click();
      await expect(pageB.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });

      // Q2 (pos 1): A clicks Option A first (HELD), B clicks Option B second (SAVES FIRST), then A arrives LATE -> B STILL wins!
      await pageA.getByTestId('nav-item-1').click();
      await pageB.getByTestId('nav-item-1').click();
      const q1OptB = await pageB.getByTestId('option-B').getAttribute('data-option-id');

      let releaseLateA!: () => void;
      const lateAPromise = new Promise<void>((resolve) => {
        releaseLateA = resolve;
      });
      await pageA.route('**/api/attempts/*/responses/1', async (route) => {
        await lateAPromise;
        await route.continue();
      });

      await pageA.getByTestId('option-A').click();
      await pageB.waitForTimeout(80);
      await pageB.getByTestId('option-B').click();
      await expect(pageB.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });

      releaseLateA();
      await expect(pageA.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
      await pageA.unroute('**/api/attempts/*/responses/1');

      // On Computer A, clicking "Review & submit" fetches latest server answers -> Q1 and Q2 BOTH reflect B!
      await pageA.getByTestId('review-submit-button').click();
      await expect(pageA.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
      await pageA.waitForTimeout(550);
      await pageA.getByTestId('review-jump-0').click();
      await expect(pageA.getByTestId('option-B').locator('input')).toBeChecked();
      await pageA.getByTestId('nav-item-1').click();
      await expect(pageA.getByTestId('option-B').locator('input')).toBeChecked();

      // AC #7 (5s Review fallback): block GET /api/attempts/* on Computer B -> click Review & submit ->
      // button disables keeping its words, then opens after 5 seconds!
      let holdReviewGet = true;
      await pageB.route('**/api/attempts/*', async (route) => {
        if (route.request().method() === 'GET' && holdReviewGet) {
          await new Promise((r) => setTimeout(r, 12_000));
          await route.abort('failed').catch(() => {});
          return;
        }
        await route.continue().catch(() => {});
      });
      const reviewStartMs = Date.now();
      await pageB.getByTestId('review-submit-button').click();
      await expect(pageB.getByTestId('review-submit-button')).toBeDisabled();
      await expect(pageB.getByTestId('review-submit-button')).toHaveText('Review & submit');
      await expect(pageB.getByTestId('review-before-submit')).toBeVisible({ timeout: 8_000 });
      expect(Date.now() - reviewStartMs).toBeGreaterThanOrEqual(4_500);
      holdReviewGet = false;
      await pageB.unroute('**/api/attempts/*');

      // Submit on Computer B -> verify both Q1 and Q2 graded as Option B!
      await pageB.waitForTimeout(550);
      await pageB.getByTestId('confirm-submit-button').click();
      await expect(pageB).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
        timeout: 15_000,
      });
      const resultsRes = await pageB.evaluate(async (id) => {
        const r = await fetch(`/api/attempts/${id}/results`);
        return (await r.json()) as { items: Array<{ itemPosition: number; selectedOptionId: string | null }> };
      }, attemptId);
      expect(resultsRes.items[0].selectedOptionId).toBe(q0OptB);
      expect(resultsRes.items[1].selectedOptionId).toBe(q1OptB);

      // AC #8 (Submitted elsewhere): Computer A gets focus -> stays on page, clock "-:--:--",
      // controls off, right bar, NEVER "Time expired"!
      await pageA.evaluate(() => window.dispatchEvent(new Event('focus')));
      const endedBannerA = pageA.getByTestId('ended-elsewhere-banner');
      await expect(endedBannerA).toBeVisible({ timeout: 10_000 });
      await expect(endedBannerA).toContainText(
        'You submitted this test in another tab or on another computer.'
      );
      await expect(pageA.getByTestId('ended-elsewhere-link')).toHaveText('See results');
      await expect(pageA.getByTestId('mock-timer-display')).toHaveText('-:--:--');
      await expect(pageA.getByTestId('option-B').locator('input')).toBeDisabled();
      await expect(pageA.getByTestId('mock-expiry-lock-banner')).toHaveCount(0);
      expect((await pageA.locator('body').textContent()) ?? '').not.toContain('Time expired');
      expect(pageA.url()).toContain(`/attempts/${attemptId}`);

      // AC #8 (Abandoned elsewhere in Topic Test):
      await pageA.goto('/topics/topic-1-1/tests/tt-1-1-end');
      await pageA.getByTestId('start-assessment-button').click();
      await expect(pageA).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const ttUrl = pageA.url();

      await pageB.goto(ttUrl);
      await expect(pageB.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
      await pageB.getByTestId('runner-menu-trigger').click();
      await pageB.getByTestId('runner-abandon-trigger').click();
      await pageB.getByTestId('abandon-confirm').click();
      await expect(pageB).toHaveURL(/\/topics\/topic-1-1\/tests\/tt-1-1-end$/, { timeout: 15_000 });

      await pageA.evaluate(() => window.dispatchEvent(new Event('focus')));
      const endedTtBanner = pageA.getByTestId('ended-elsewhere-banner');
      await expect(endedTtBanner).toBeVisible({ timeout: 10_000 });
      await expect(endedTtBanner).toContainText(
        'You left this test in another tab or on another computer.'
      );
      await expect(pageA.getByTestId('ended-elsewhere-link')).toHaveText('Back to the start page');
      await expect(pageA.getByTestId('option-A').locator('input')).toBeDisabled();
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('AC #10: with every request delayed by 3 seconds, every answer is graded as clicked', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);

    const uid = `wos_t150_ac10_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Delay EVERY attempt request by 3 seconds
    await page.route('**/api/attempts/**', async (route) => {
      await new Promise((r) => setTimeout(r, 3_000));
      await route.continue().catch(() => {});
    });

    const expectedOptionIds: string[] = [];
    const total = await page.locator('[data-testid^="nav-item-"]').count();
    for (let pos = 0; pos < total; pos += 1) {
      if (pos > 0) {
        if (pos > 1) await page.waitForTimeout(550);
        await page.getByTestId('next-question-button').click();
      }
      if (pos === 1) {
        // Rapidly change answer on Q2 from A -> B -> C while 3s saves are in flight!
        await page.getByTestId('option-A').click();
        await page.getByTestId('option-B').click();
        const optC = await page.getByTestId('option-C').getAttribute('data-option-id');
        await page.getByTestId('option-C').click();
        expectedOptionIds.push(optC!);
      } else {
        const letter = pos % 2 === 0 ? 'A' : 'D';
        const optId = await page.getByTestId(`option-${letter}`).getAttribute('data-option-id');
        await page.getByTestId(`option-${letter}`).click();
        expectedOptionIds.push(optId!);
      }
    }

    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 25_000,
    });

    await page.unroute('**/api/attempts/**');

    const results = await page.evaluate(async (id) => {
      const r = await fetch(`/api/attempts/${id}/results`);
      return (await r.json()) as {
        items: Array<{ itemPosition: number; selectedOptionId: string | null }>;
      };
    }, attemptId);

    for (let pos = 0; pos < expectedOptionIds.length; pos += 1) {
      expect(results.items[pos].selectedOptionId).toBe(expectedOptionIds[pos]);
    }
  });
});
