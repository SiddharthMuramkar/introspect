import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { seedFullMockExamCourseRelease } from '../mocks/mock-fixture';

const LOOK_LOCK_DIR = path.resolve(process.cwd(), 'content/fixtures/look-lock');

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t149-nav-clock-v1';
const E2E_NAMESPACE = 'ns-e2e-t149-nav-clock-v1';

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

function parseHmsSeconds(text: string): number {
  const match = /(\d+):(\d{2}):(\d{2})/.exec(text.trim());
  if (!match) throw new Error(`Expected H:MM:SS timer text, got "${text}"`);
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

test.describe('Ticket #149 — Test clock, device answers, Back/Forward, bfcache, review history & scenario scroll', () => {
  test.beforeAll(async () => {
    await seedFullMockExamCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      activate: true,
    });
  });

  test('Mock Exam: Back/Forward preserves 5 answers, flag, position, server clock (never flashing 0/60), waiting lock, 5s blocked-server fallback, non-blocking tab switch, review history, and 1-Back from results', async ({
    page,
    browser,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.setTimeout(120_000);

    const uid = `wos_t149_mock_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);

    // 1. Navigate /mocks -> /mocks/mock-exam-1 -> Start Mock exam 1
    await page.goto('/mocks');
    await page.getByTestId('mock-index-open-mock-exam-1').click();
    await expect(page).toHaveURL(/\/mocks\/mock-exam-1$/);
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });

    // Answer 5 questions (Q1..Q5), flag Q3, stay on Q5 (index 4)
    for (let pos = 0; pos < 5; pos += 1) {
      if (pos > 0) {
        if (pos > 1) await page.waitForTimeout(550);
        await page.getByTestId('next-question-button').click();
      }
      await expect(page.getByTestId('question-counter')).toContainText(`Question ${pos + 1} of 60`);
      await page.getByTestId('option-A').click();
      if (pos === 2) {
        await page.getByTestId('flag-toggle-button').click();
        await expect(page.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');
      }
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
    }
    await expect(page.getByTestId('question-navigator')).toContainText('5/60 answered');

    // Measure live clock box size before Back+Forward so we can verify size stays identical during "-:--:--"
    const liveClockBox = await page.getByTestId('mock-timer-display').boundingBox();
    expect(liveClockBox).not.toBeNull();

    // Advance server clock by 1 minute (7140s remaining = 1h 59m 00s)
    await setAttemptExpiresRelativeSeconds(attemptId, 7140);

    // 2. Press Back out of running Mock Exam -> start page shows running yellow box WITHOUT a click!
    await page.goBack();
    await expect(page).toHaveURL(/\/mocks\/mock-exam-1$/);
    const runningBox = page.getByTestId('attempt-active-gate');
    await expect(runningBox).toBeVisible({ timeout: 10_000 });
    await expect(runningBox).toContainText(/Mock exam 1 is running\. 1h 5[89]m left\./);
    await expect(runningBox).not.toContainText('Only one active assessment');
    await expect(runningBox.getByTestId('gate-resume-attempt')).toHaveText('Resume');
    await expect(runningBox.getByTestId('gate-abandon-trigger')).toHaveText('Abandon active attempt');

    // 3. Delay GET /api/attempts/[id] while going Forward to observe waiting state AND ensure "0/60 answered" NEVER appears
    const attemptFetchWaiters: Array<() => void> = [];
    let holdAttemptFetch = true;
    await page.route(`**/api/attempts/${attemptId}`, async (route) => {
      if (route.request().method() === 'GET' && holdAttemptFetch) {
        await new Promise<void>((resolve) => {
          attemptFetchWaiters.push(resolve);
        });
      }
      await route.continue().catch(() => {});
    });

    // Watch DOM mutations so even a single-frame flash of "0/60 answered" fails the test!
    await page.evaluate(() => {
      (window as unknown as { __sawZeroOfSixty?: boolean }).__sawZeroOfSixty = false;
      const obs = new MutationObserver(() => {
        if (document.body.innerText.includes('0/60 answered')) {
          (window as unknown as { __sawZeroOfSixty?: boolean }).__sawZeroOfSixty = true;
        }
      });
      obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    });

    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}$`));
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible();

    // Waiting state: device answers shown at once, options & flag disabled, clock "-:--:--" keeping exact box size!
    await expect(page.getByTestId('question-counter')).toContainText('Question 5 of 60');
    await expect(page.getByTestId('question-navigator')).toContainText('5/60 answered');
    await expect(page.getByTestId('option-A').locator('input[type="radio"]')).toBeDisabled();
    await expect(page.getByTestId('flag-toggle-button')).toBeDisabled();
    await expect(page.getByTestId('mock-timer-display')).toHaveText('-:--:--');

    const waitingClockBox = await page.getByTestId('mock-timer-display').boundingBox();
    expect(waitingClockBox).not.toBeNull();
    expect(Math.abs(waitingClockBox!.width - liveClockBox!.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(waitingClockBox!.height - liveClockBox!.height)).toBeLessThanOrEqual(1);

    // Release server response -> unlocks with authoritative server clock (within 2s of 7140s)
    holdAttemptFetch = false;
    while (attemptFetchWaiters.length > 0) {
      attemptFetchWaiters.shift()?.();
    }
    await expect(page.getByTestId('option-A').locator('input[type="radio"]')).toBeEnabled({
      timeout: 5_000,
    });
    await expect(page.getByTestId('flag-toggle-button')).toBeEnabled();
    await expect(page.getByTestId('mock-timer-display')).not.toHaveText('-:--:--');

    const timerText = (await page.getByTestId('mock-timer-display').textContent()) ?? '';
    const displayedSeconds = parseHmsSeconds(timerText);
    // Server had 7140s; allow small elapsed time since DB update (within 2-5s)
    expect(displayedSeconds).toBeLessThanOrEqual(7142);
    expect(displayedSeconds).toBeGreaterThanOrEqual(7130);

    const sawZeroFlash = await page.evaluate(
      () => (window as unknown as { __sawZeroOfSixty?: boolean }).__sawZeroOfSixty
    );
    expect(sawZeroFlash).toBe(false);

    // Q3 flag is intact
    await page.getByTestId('nav-item-2').click();
    await expect(page.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('nav-item-4').click();

    // 4. Tab switch (visibilitychange) NEVER disables options or blanks clock even when server reply is slow
    await page.unroute(`**/api/attempts/${attemptId}`);
    const tabFetchWaiters: Array<() => void> = [];
    let holdTabFetch = true;
    await page.route(`**/api/attempts/${attemptId}`, async (route) => {
      if (route.request().method() === 'GET' && holdTabFetch) {
        await new Promise<void>((resolve) => {
          tabFetchWaiters.push(resolve);
        });
      }
      await route.continue().catch(() => {});
    });
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForTimeout(250);
    await expect(page.getByTestId('option-A').locator('input[type="radio"]')).toBeEnabled();
    await expect(page.getByTestId('flag-toggle-button')).toBeEnabled();
    await expect(page.getByTestId('mock-timer-display')).not.toHaveText('-:--:--');
    holdTabFetch = false;
    while (tabFetchWaiters.length > 0) {
      tabFetchWaiters.shift()?.();
    }

    // 5. Blocked server replies -> 5 seconds after Back+Forward, options work again!
    await page.unroute(`**/api/attempts/${attemptId}`);
    let blockForever = true;
    const blockedWaiters: Array<() => void> = [];
    await page.route(`**/api/attempts/${attemptId}`, async (route) => {
      if (route.request().method() === 'GET' && blockForever) {
        await new Promise<void>((resolve) => {
          blockedWaiters.push(resolve);
        });
        await route.abort('timedout').catch(() => {});
        return;
      }
      await route.continue().catch(() => {});
    });

    await page.goBack();
    await expect(page).toHaveURL(/\/mocks\/mock-exam-1$/);
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}$`));
    await expect(page.getByTestId('option-A').locator('input[type="radio"]')).toBeDisabled();
    await expect(page.getByTestId('mock-timer-display')).toHaveText('-:--:--');

    // Automatically unlocks after 5 seconds using device answers + last known end time!
    await expect(page.getByTestId('option-A').locator('input[type="radio"]')).toBeEnabled({
      timeout: 7_500,
    });
    await expect(page.getByTestId('flag-toggle-button')).toBeEnabled();
    await expect(page.getByTestId('mock-timer-display')).not.toHaveText('-:--:--');
    await expect(page.getByTestId('question-navigator')).toContainText('5/60 answered');

    blockForever = false;
    while (blockedWaiters.length > 0) {
      blockedWaiters.shift()?.();
    }
    await page.unroute(`**/api/attempts/${attemptId}`);

    // 6. Simulated bfcache restore (`pageshow` with persisted: true) + wrong device clock (+20 min skew) still matches server clock!
    await page.evaluate(() => {
      const origNow = Date.now.bind(Date);
      const skewMs = 20 * 60 * 1000;
      (window as unknown as { __origDateNow?: () => number }).__origDateNow = origNow;
      Date.now = () => origNow() + skewMs;
    });
    const bfcacheWaiters: Array<() => void> = [];
    let holdBfcache = true;
    await page.route(`**/api/attempts/${attemptId}`, async (route) => {
      if (route.request().method() === 'GET' && holdBfcache) {
        await new Promise<void>((resolve) => {
          bfcacheWaiters.push(resolve);
        });
      }
      await route.continue().catch(() => {});
    });
    await setAttemptExpiresRelativeSeconds(attemptId, 5400); // 1:30:00 remaining
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await expect(page.getByTestId('mock-timer-display')).toHaveText('-:--:--');
    await expect(page.getByTestId('option-A').locator('input[type="radio"]')).toBeDisabled();
    holdBfcache = false;
    while (bfcacheWaiters.length > 0) {
      bfcacheWaiters.shift()?.();
    }
    await expect(page.getByTestId('option-A').locator('input[type="radio"]')).toBeEnabled({
      timeout: 5_000,
    });
    // The answer controls unlock before the timer effect refreshes its display.
    const timer = page.getByTestId('mock-timer-display');
    await expect.poll(async () => {
      const timerText = (await timer.textContent())?.trim();
      if (!timerText || timerText === '-:--:--') return false;
      const seconds = parseHmsSeconds(timerText);
      return seconds >= 5392 && seconds <= 5402;
    }, {
      message: 'The restored server clock shows 5392 to 5402 seconds remaining',
      timeout: 1_000,
    }).toBe(true);
    await page.evaluate(() => {
      const orig = (window as unknown as { __origDateNow?: () => number }).__origDateNow;
      if (orig) Date.now = orig;
    });
    await page.unroute(`**/api/attempts/${attemptId}`);

    // 7. Scenario pane scroll: Q15 -> Q16 (mouse) opens at top (0); Q30 -> Q31 (keyboard) opens at top (0); Back at Q15 restores scroll!
    const openScenarioPaneIfMobile = async () => {
      if (isMobile) {
        await page.getByTestId('mock-mobile-tab-scenario').click();
        await expect(page.getByTestId('mock-scenario-pane')).toBeVisible();
      }
    };
    const openQuestionPaneIfMobile = async () => {
      if (isMobile) {
        await page.getByTestId('mock-mobile-tab-question').click();
        await expect(page.getByTestId('active-question-panel')).toBeVisible();
      }
    };

    await page.getByTestId('nav-item-14').click(); // Q15 (end of Scenario 1)
    await expect(page.getByTestId('question-counter')).toContainText('Question 15 of 60');
    await openScenarioPaneIfMobile();
    const s1Scrolled = await page.getByTestId('mock-scenario-pane').evaluate((el) => {
      el.scrollTop = 260;
      el.dispatchEvent(new Event('scroll'));
      return el.scrollTop;
    });
    expect(s1Scrolled).toBeGreaterThanOrEqual(120);
    await openQuestionPaneIfMobile();

    // Mouse click Next -> Q16 (Scenario 2) opens at top (scrollTop === 0)
    await page.getByTestId('next-question-button').click();
    await expect(page.getByTestId('question-counter')).toContainText('Question 16 of 60');
    await openScenarioPaneIfMobile();
    const s2ScrollTop = await page.getByTestId('mock-scenario-pane').evaluate((el) => el.scrollTop);
    expect(s2ScrollTop).toBe(0);

    // Scroll Scenario 2 down, go to Q30 (index 29), advance with KEYBOARD Enter -> Q31 (Scenario 3) opens at top!
    const s2Scrolled = await page.getByTestId('mock-scenario-pane').evaluate((el) => {
      el.scrollTop = 200;
      el.dispatchEvent(new Event('scroll'));
      return el.scrollTop;
    });
    expect(s2Scrolled).toBeGreaterThanOrEqual(100);
    await openQuestionPaneIfMobile();
    await page.getByTestId('nav-item-29').click(); // Q30 (end of Scenario 2)
    await expect(page.getByTestId('question-counter')).toContainText('Question 30 of 60');
    await page.waitForTimeout(550);
    await page.getByTestId('next-question-button').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('question-counter')).toContainText('Question 31 of 60');
    await openScenarioPaneIfMobile();
    const s3ScrollTop = await page.getByTestId('mock-scenario-pane').evaluate((el) => el.scrollTop);
    expect(s3ScrollTop).toBe(0);
    await openQuestionPaneIfMobile();

    // Back at Q15 -> Scenario 1 is right where we left it!
    await page.getByTestId('nav-item-14').click();
    await expect(page.getByTestId('question-counter')).toContainText('Question 15 of 60');
    await openScenarioPaneIfMobile();
    const s1Restored = await page.getByTestId('mock-scenario-pane').evaluate((el) => el.scrollTop);
    expect(Math.abs(s1Restored - s1Scrolled)).toBeLessThanOrEqual(5);
    await openQuestionPaneIfMobile();

    // 8. Reload on Q17 returns to Q17; second computer (no localStorage) opens question answered/flagged last!
    await page.getByTestId('nav-item-23').click(); // Q24
    await page.getByTestId('flag-toggle-button').click(); // Flag Q24 last!
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });

    await page.getByTestId('nav-item-16').click(); // Move to Q17 without answering it
    await expect(page.getByTestId('question-counter')).toContainText('Question 17 of 60');
    await page.reload();
    await expect(page.getByTestId('question-counter')).toContainText('Question 17 of 60', {
      timeout: 10_000,
    });

    // Second computer (fresh browser context with empty localStorage) -> Resume opens Q24 (flagged last)!
    const secondContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const secondPage = await secondContext.newPage();
      await signInLearner(secondPage, uid);
      await secondPage.goto(`/attempts/${attemptId}`);
      await expect(secondPage.getByTestId('question-counter')).toContainText('Question 24 of 60', {
        timeout: 10_000,
      });
    } finally {
      await secondContext.close();
    }

    // 9. Review screen history: 1 Back -> Q17; Forward -> Review; 2 Backs -> leaves test (/mocks/mock-exam-1); reload stays on Review
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();
    await expect(page.getByTestId('review-answered-count')).toHaveText('5');
    await expect(page.getByTestId('review-flagged-count')).toHaveText('2');

    // Reload on review screen stays on review screen!
    await page.reload();
    await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('review-answered-count')).toHaveText('5');

    // 1 Back opens Q17; Forward re-opens Review!
    await page.goBack();
    await expect(page.getByTestId('question-counter')).toContainText('Question 17 of 60');
    await page.goForward();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();

    // 1 Back -> Q17; 2nd Back -> leaves test to /mocks/mock-exam-1!
    await page.goBack();
    await expect(page.getByTestId('question-counter')).toContainText('Question 17 of 60');
    await page.goBack();
    await expect(page).toHaveURL(/\/mocks\/mock-exam-1$/);

    // Go forward twice back to Review screen and Submit!
    await page.goForward();
    await expect(page.getByTestId('question-counter')).toContainText('Question 17 of 60');
    await page.goForward();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();

    // Wait for verification unlock before submitting
    await expect(page.getByTestId('confirm-submit-button')).toBeEnabled({ timeout: 5_000 });
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 15_000,
    });
    await expect(page.getByTestId('mock-exam-results-view')).toBeVisible();

    // 10. One Back from results opens the page before the test (/mocks/mock-exam-1) — NEVER an answerable question or running clock!
    await page.goBack();
    await expect(page).toHaveURL(/\/mocks\/mock-exam-1$/, { timeout: 10_000 });
    await expect(page.getByTestId('mock-briefing-view')).toBeVisible();
    await expect(page.getByTestId('mock-exam-runner')).toHaveCount(0);
    await expect(page.getByTestId('mock-briefing-history')).toBeVisible();

    // Visiting finished attempt URL directly always redirects to results!
    await page.goto(`/attempts/${attemptId}`);
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`));
  });

  test('Topic Test: Back/Forward/Review/Abandon redirects, running start box, and Mock Exam start page auto-expiry into Attempt history', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);

    const uid = `wos_t149_tt_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);

    // 1. Start Topic Test -> answer 2, flag 1 -> Back -> running box without click!
    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/);
    const ttAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    await page.getByTestId('option-A').click();
    await page.getByTestId('flag-toggle-button').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
    await page.getByTestId('next-question-button').click();
    await page.getByTestId('option-B').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });

    await page.goBack();
    await expect(page).toHaveURL(/\/topics\/topic-1-1\/tests\/tt-1-1-end$/);
    const ttRunningBox = page.getByTestId('attempt-active-gate');
    await expect(ttRunningBox).toBeVisible({ timeout: 10_000 });
    await expect(ttRunningBox).toContainText('This topic test is running.');
    await expect(ttRunningBox).not.toContainText('Only one test can run at a time');
    await expect(ttRunningBox.getByTestId('gate-resume-attempt')).toHaveText('Resume');
    await expect(ttRunningBox.getByTestId('gate-abandon-trigger')).toHaveText(
      'Abandon active attempt'
    );

    // Forward back to Topic Test -> preserves Q2, 2 answered, 1 flagged
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`/attempts/${ttAttemptId}$`));
    await expect(page.getByTestId('question-counter')).toContainText('Question 2 of');
    await expect(page.getByTestId('option-B').locator('input[type="radio"]')).toBeChecked();

    // Review screen Back/Forward -> then Abandon -> redirects to start page & replaces test in history!
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('question-counter')).toContainText('Question 2 of');
    await page.goForward();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();

    await page.getByTestId('runner-menu-trigger').click();
    await page.getByTestId('runner-abandon-trigger').click();
    await page.getByTestId('abandon-confirm').click();
    await expect(page).toHaveURL(/\/topics\/topic-1-1\/tests\/tt-1-1-end$/, { timeout: 10_000 });
    await expect(page.getByTestId('start-assessment-button')).toBeVisible();

    // Abandoned attempt URL and /results URL both redirect straight to start page (NO "Attempt abandoned" page!)
    await page.goto(`/attempts/${ttAttemptId}`);
    await expect(page).toHaveURL(/\/topics\/topic-1-1\/tests\/tt-1-1-end$/);
    await expect(page.getByText('Attempt abandoned')).toHaveCount(0);

    await page.goto(`/attempts/${ttAttemptId}/results`);
    await expect(page).toHaveURL(/\/topics\/topic-1-1\/tests\/tt-1-1-end$/);
    await expect(page.getByText('No results recorded')).toHaveCount(0);

    // 2. Mock Exam start page auto-updates when countdown reaches 0 and lists the expired test in Attempt history!
    await page.goto('/mocks/mock-exam-1');
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/);
    const mockAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Set Mock Exam to expire in 3 seconds, then go Back to start page
    await setAttemptExpiresRelativeSeconds(mockAttemptId, 3);
    await page.goBack();
    await expect(page).toHaveURL(/\/mocks\/mock-exam-1$/);
    await expect(page.getByTestId('attempt-active-gate')).toContainText(
      /Mock exam 1 is running\. (< 1m left|Time up)\./,
      { timeout: 10_000 }
    );

    // Without clicking anything, once time runs out, start page updates by itself & lists the attempt in history!
    await expect(page.getByTestId('attempt-active-gate')).toHaveCount(0, { timeout: 12_000 });
    await expect(page.getByTestId('mock-briefing-history')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId(`mock-history-attempt-${mockAttemptId}`)).toBeVisible();
  });

  test('Lesson completion + Back updates Topic and Course pages without a reload (both Router Cache and bfcache pageshow)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);

    // Activate sample course release with full Lesson + 3-question Quiz
    await publishRelease({
      dir: LOOK_LOCK_DIR,
      releaseId: 'rel-e2e-t149-lesson-v1',
      namespace: 'ns-e2e-t149-lesson-v1',
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      requireApprovals: true,
      actor: 'e2e-t149',
    });
    await activateRelease({
      releaseId: 'rel-e2e-t149-lesson-v1',
      namespace: 'ns-e2e-t149-lesson-v1',
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-t149',
    });

    const uid = `wos_t149_lesson_back_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);

    // 1. Open Course -> navigate via Link to Topic 1.1 -> navigate via Link to Lesson 1.1.1
    await page.goto('/course');
    await expect(page.getByTestId('course-lesson-totals')).not.toContainText('1 of');

    await page.getByTestId('topic-link-topic-1-1').click();
    await expect(page).toHaveURL(/\/topics\/topic-1-1$/);
    await expect(page.getByTestId('lesson-status-topic-1-1-lesson-1')).not.toContainText('Completed');

    await page.getByTestId('topic-lesson-link-topic-1-1-lesson-1').click();
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-1$/, { timeout: 25_000 });
    await expect(page.getByTestId('step-title')).toBeVisible({ timeout: 20_000 });

    // Advance to Lesson Quiz and complete all 3 quiz items
    const takeQuiz = page.getByTestId('take-quiz-button');
    const nextStep = page.getByTestId('step-next-button');
    for (let i = 0; i < 6; i += 1) {
      if (i > 0) await page.waitForTimeout(550);
      if (await takeQuiz.isVisible()) {
        await takeQuiz.click();
        break;
      }
      const prevTitle = (await page.getByTestId('step-title').textContent()) ?? '';
      await nextStep.click();
      await expect
        .poll(async () => {
          if (await takeQuiz.isVisible()) return 'ready';
          const cur = (await page.getByTestId('step-title').textContent()) ?? '';
          return cur !== prevTitle ? 'advanced' : 'waiting';
        })
        .not.toBe('waiting');
    }
    await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible({ timeout: 15_000 });

    for (let q = 0; q < 3; q += 1) {
      const card = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
      await expect(card).toBeVisible({ timeout: 15_000 });
      await card.locator('[data-testid^="concept-check-option-"]').first().click();
      await card.getByTestId('concept-check-submit').click();
      await expect(card.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(550);
      if (q < 2) {
        await page.getByTestId('quiz-next-button').click();
      } else {
        await page.getByTestId('quiz-finish-button').click();
      }
    }
    await expect(page.getByTestId('lesson-end-screen')).toBeVisible({ timeout: 15_000 });

    // 2. Press Back -> Topic page shows Lesson 1.1.1 as Completed WITHOUT a reload!
    await page.goBack();
    await expect(page).toHaveURL(/\/topics\/topic-1-1$/);
    await expect(page.getByTestId('lesson-status-topic-1-1-lesson-1')).toContainText('Completed', {
      timeout: 10_000,
    });
    await expect(page.getByTestId('topic-detail-summary')).toContainText('1 of');

    // 3. Press Back again -> Course page shows Lesson 1.1.1 as Completed WITHOUT a reload!
    await page.goBack();
    await expect(page).toHaveURL(/\/course$/);
    await expect(page.getByTestId('course-lesson-totals')).toContainText('1 of', {
      timeout: 10_000,
    });
    await expect(page.getByTestId('lesson-status-topic-1-1-lesson-1')).toContainText('Completed', {
      timeout: 10_000,
    });
  });
});
