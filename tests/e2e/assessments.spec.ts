import path from 'node:path';
import { expect, test } from '@playwright/test';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t32-m1-v1';
const E2E_NAMESPACE = 'ns-e2e-t32-m1-v1';

test.describe('Ticket #32 — Assessment Start Gate, Cross-Tab 403 Tutor Lock & Plain Topic Test Runner (Desktop & 390px Mobile)', () => {
  test.beforeAll(async () => {
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t32',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t32',
      databaseUrl: TEST_DB_URL,
    });
  });

  test('redirects signed-out visitors from Topic Test briefing and attempt runner to /sign-in with returnTo', async ({
    request,
  }) => {
    const briefingRes = await request.get('/topics/topic-1-3/tests/tt-1-3-end', {
      maxRedirects: 0,
    });
    expect([302, 303, 307]).toContain(briefingRes.status());
    expect(decodeURIComponent(briefingRes.headers()['location'] ?? '')).toContain(
      '/sign-in?returnTo=/topics/topic-1-3/tests/tt-1-3-end'
    );

    const runnerRes = await request.get('/attempts/att_unauth_probe', {
      maxRedirects: 0,
    });
    expect([302, 303, 307]).toContain(runnerRes.status());
    expect(decodeURIComponent(runnerRes.headers()['location'] ?? '')).toContain(
      '/sign-in?returnTo=/attempts/att_unauth_probe'
    );
  });

  test('runs Wait/Stop start gate, cross-tab 403 lock banner with draft preservation & focus auto-clear, plain Topic Test runner, offline buffer/flush guard, submit & confirmed abandonment', async ({
    context,
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const learnerKey = `wos_e2e_t32_${testInfo.project.name}_${Date.now()}`;

    await page.goto('/');

    // 1. Authenticate test learner via test-session endpoint
    const authRes = await page.evaluate(async (workosUserId) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workosUserId,
          email: `${workosUserId}@example.com`,
        }),
      });
      return { status: res.status, body: (await res.json()) as { ok: boolean; learnerId: string } };
    }, learnerKey);
    expect(authRes.status).toBe(200);
    const learnerId = authRes.body.learnerId;

    // 2. Configure deterministic Pinecone + LithosAI adapters with two slow Tutor replies
    const adapterRes = await page.evaluate(async (namespace) => {
      const res = await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          chunks: [
            {
              id: 'agent-sdk/hooks#outputs#000',
              chunkText:
                'PreToolUse hooks return hookSpecificOutput with permissionDecision "deny" to enforce deterministic policy gates.',
              headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
              sectionKey: 'agent-sdk/hooks#outputs',
              docSlug: 'agent-sdk/hooks',
              docTitle: 'Claude Agent SDK — Hooks',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              docVersion: '2026-12-23',
            },
          ],
          replies: [
            {
              matchUserText: 'WAIT_GATE_SLOW_TURN',
              content: 'Finished slow Tutor reply cleanly [1].',
              finishReason: 'stop',
              delayMs: 3_000,
            },
            {
              matchUserText: 'STOP_GATE_SLOW_TURN',
              content: 'MUST_BE_STOPPED_AND_FENCED_BY_ASSESSMENT',
              finishReason: 'stop',
              delayMs: 10_000,
            },
          ],
        }),
      });
      return { status: res.status };
    }, E2E_NAMESPACE);
    expect(adapterRes.status).toBe(200);

    // 3. Open Topic Test briefing in Tab 2 first (verifying briefing creates zero attempts & warms route)
    const testPage = await context.newPage();
    await testPage.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await expect(testPage.getByTestId('assessment-briefing-hero')).toContainText(
      '6 multiple-choice questions'
    );
    await expect(testPage.getByTestId('assessment-briefing-hero')).toContainText('no time limit');
    await expect(testPage.getByTestId('assessment-briefing-hero')).toContainText(
      'Tutor is off until you finish'
    );
    await expect(testPage.getByTestId('briefing-history-empty')).toBeVisible();
    await expect(testPage.getByTestId('start-assessment-button')).toBeVisible();

    // Open Lesson in Tab 1 and start a 3s Tutor turn to test live 409 -> "Wait for reply" -> manual "Start now"
    await page.goto('/lessons/topic-1-3-lesson-3');
    if (testInfo.project.name.includes('mobile')) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }
    await expect(page.locator('#lesson-tutor-composer')).toBeVisible();
    await page.locator('#lesson-tutor-composer').fill('WAIT_GATE_SLOW_TURN');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('tutor-reasoning-status')).toBeVisible();

    // Wait until server DB has admitted the running Tutor turn
    await expect
      .poll(async () => {
        return testPage.evaluate(async () => {
          const r = await fetch('/api/assessments/gate-status', { cache: 'no-store' });
          const j = (await r.json()) as { hasActiveTutorTurn?: boolean };
          return Boolean(j.hasActiveTutorTurn);
        });
      })
      .toBe(true);

    // Click Start Topic Test -> triggers live 409 tutor_turn_active gate!
    await testPage.getByTestId('start-assessment-button').click();
    await expect(testPage.getByTestId('tutor-active-gate')).toBeVisible();
    await testPage.getByTestId('gate-wait-for-reply').click();
    await expect(testPage.getByTestId('gate-waiting-panel')).toBeVisible();

    // Once Tutor finishes, manual "Start now" appears and NEVER auto-navigates!
    await expect(testPage.getByTestId('gate-ready-panel')).toBeVisible({ timeout: 10_000 });
    await expect(testPage.getByTestId('gate-start-now')).toBeVisible();
    expect(testPage.url()).toContain('/topics/topic-1-3/tests/tt-1-3-end');

    // Click manual "Start now" -> enters runner, then immediately abandon cleanly to test Stop gate next
    await testPage.getByTestId('gate-start-now').click();
    await expect(testPage).toHaveURL(/\/attempts\/att_/);
    const attemptOptions = testPage.getByTestId('runner-menu-trigger');
    await attemptOptions.click();
    const attemptMenu = testPage.getByRole('menu', { name: 'Attempt options' });
    await expect(attemptMenu).toHaveAttribute('popover', 'auto');
    await expect(attemptMenu.getByRole('menuitem', { name: 'Review before submitting' })).toBeFocused();
    await testPage.keyboard.press('End');
    await expect(attemptMenu.getByRole('menuitem', { name: 'Abandon attempt' })).toBeFocused();
    await testPage.keyboard.press('Tab');
    await expect(attemptMenu).toBeHidden();
    await attemptOptions.click();
    await testPage.getByTestId('runner-abandon-trigger').click();
    const abandonDialog = testPage.getByRole('dialog', { name: 'Abandon this topic test?' });
    await expect(abandonDialog).toBeVisible();
    await expect(testPage.locator('dialog:modal')).toHaveCount(1);
    await expect(abandonDialog.getByRole('button', { name: 'Keep working' })).toBeFocused();
    await testPage.keyboard.press('Escape');
    await expect(abandonDialog).toBeHidden();
    await expect(attemptOptions).toBeFocused();
    await attemptOptions.click();
    await testPage.getByTestId('runner-abandon-trigger').click();
    await testPage.getByTestId('abandon-confirm').click();
    await expect(testPage).toHaveURL(/\/topics\/topic-1-3\/tests\/tt-1-3-end/);
    // Abandoned attempt MUST NEVER appear in history!
    await expect(testPage.getByTestId('briefing-history-empty')).toBeVisible();

    // 4. Test "Stop reply & start": start slow 10s Tutor reply in Tab 1 -> Stop & start from Tab 2
    await expect(page.getByTestId('message-assistant').last()).toContainText('Finished slow Tutor reply cleanly');
    await page.locator('#lesson-tutor-composer').fill('STOP_GATE_SLOW_TURN');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('tutor-reasoning-status')).toBeVisible();

    // Wait until server DB has admitted the second running Tutor turn
    await expect
      .poll(async () => {
        return testPage.evaluate(async () => {
          const r = await fetch('/api/assessments/gate-status', { cache: 'no-store' });
          const j = (await r.json()) as { hasActiveTutorTurn?: boolean };
          return Boolean(j.hasActiveTutorTurn);
        });
      })
      .toBe(true);

    await testPage.reload();
    await expect(testPage.getByTestId('tutor-active-gate')).toBeVisible();
    await testPage.getByTestId('gate-stop-and-start').click();
    await expect(testPage).toHaveURL(/\/attempts\/att_/);
    const activeAttemptId = testPage.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Verify fenced Tutor turn stopped cleanly and never committed on Tab 1 or in Postgres
    await expect(page.getByTestId('tutor-reasoning-status')).toHaveCount(0, {
      timeout: 10_000,
    });
    await expect(page.getByText('MUST_BE_STOPPED_AND_FENCED_BY_ASSESSMENT')).toHaveCount(0);
    const sessionCheck = await page.evaluate(async () => {
      const r = await fetch('/api/lesson/session?lessonId=topic-1-3-lesson-3', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      return { status: r.status, text: await r.text() };
    });
    expect(sessionCheck.status).toBe(200);
    expect(sessionCheck.text).toContain('Finished slow Tutor reply cleanly');
    expect(sessionCheck.text).not.toContain('MUST_BE_STOPPED_AND_FENCED_BY_ASSESSMENT');

    // 5. Cross-tab lock verification on Tab 1: Lesson stays readable, local draft survives, banner appears!
    await page.locator('#lesson-tutor-composer').fill('Unsaved local draft during active exam');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));

    const lockBanner = page.getByTestId('assessment-lock-banner');
    await expect(lockBanner).toBeVisible({ timeout: 5_000 });
    await expect(lockBanner.getByTestId('lock-banner-resume')).toHaveAttribute(
      'href',
      `/attempts/${activeAttemptId}`
    );
    await expect(lockBanner.getByTestId('lock-banner-check-again')).toBeVisible();
    // Lesson remains readable AND unsaved local draft is preserved!
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      "Lab: stop a refund your agent shouldn't make"
    );
    await expect(page.locator('#lesson-tutor-composer')).toHaveValue(
      'Unsaved local draft during active exam'
    );
    await expect(page.getByTestId('tutor-send-button')).toBeDisabled();

    // 6. Course Home Priority 0 verification (open a third page or navigate check on /course)
    const homePage = await context.newPage();
    await homePage.goto('/course');
    await expect(homePage.getByTestId('primary-action-cta')).toHaveText('Resume topic test');
    await expect(homePage.getByTestId('primary-action-cta')).toHaveAttribute(
      'href',
      `/attempts/${activeAttemptId}`
    );
    await expect(homePage.getByTestId('course-home-abandon-trigger')).toBeVisible();
    await homePage.close();

    // 7. Plain Topic Test Runner checks: ZERO TopNav / Course nav, ZERO horizontal overflow, shuffle persistence!
    await expect(testPage.getByTestId('topic-test-runner')).toBeVisible();
    await expect(testPage.locator('a[href="/"]')).toHaveCount(0);
    await expect(testPage.locator('a[href="/course"]')).toHaveCount(0);
    await expect(testPage.locator('a[href="/mocks"]')).toHaveCount(0);

    const runnerOverflow = await testPage.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(runnerOverflow).toBeLessThanOrEqual(1);

    const q1StemBefore = (await testPage.getByTestId('question-stem').textContent()) ?? '';
    const q1OptionsBefore = await Promise.all(
      (['A', 'B', 'C', 'D'] as const).map((letter) =>
        testPage.getByTestId(`option-${letter}`).getAttribute('data-option-id')
      )
    );
    for (const optId of q1OptionsBefore) {
      expect(optId).toMatch(/^opt_/);
    }

    // Pick option B and flag Q1 -> wait for Saved -> reload -> verify exact shuffled order & state persisted!
    await testPage.getByTestId('option-B').click();
    await testPage.getByTestId('flag-toggle-button').click();
    await expect(testPage.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');
    await expect(testPage.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });

    await testPage.reload();
    await expect(testPage.getByTestId('question-stem')).toHaveText(q1StemBefore);
    const q1OptionsAfter = await Promise.all(
      (['A', 'B', 'C', 'D'] as const).map((letter) =>
        testPage.getByTestId(`option-${letter}`).getAttribute('data-option-id')
      )
    );
    expect(q1OptionsAfter).toEqual(q1OptionsBefore);
    await expect(testPage.getByTestId('option-B').locator('input[type="radio"]')).toBeChecked();
    await expect(testPage.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');

    // Question Navigator filters: Flagged -> Unanswered -> All
    await testPage.getByTestId('nav-filter-flagged').click();
    await expect(testPage.getByTestId('nav-item-0')).toBeVisible();
    await expect(testPage.getByTestId('nav-item-1')).toHaveCount(0);

    await testPage.getByTestId('nav-filter-unanswered').click();
    await expect(testPage.getByTestId('nav-item-0')).toHaveCount(0);
    await expect(testPage.getByTestId('nav-item-1')).toBeVisible();

    await testPage.getByTestId('nav-filter-all').click();
    await expect(testPage.getByTestId('nav-item-0')).toBeVisible();
    await expect(testPage.getByTestId('nav-item-1')).toBeVisible();

    // 8. Offline local buffering + pre-submit flush guard!
    await testPage.getByTestId('nav-item-1').click();
    await expect(testPage.getByTestId('question-counter')).toContainText('Question 2 of 6');

    // Simulate network failure on response PUT
    let blockSaves = true;
    await testPage.route('**/api/attempts/*/responses/*', async (route) => {
      if (blockSaves) {
        await route.abort('failed');
      } else {
        await route.continue();
      }
    });

    await testPage.getByTestId('option-C').click();
    await expect(testPage.getByTestId('save-status')).toHaveText('Not saved yet. Trying again.', {
      timeout: 5_000,
    });

    // Confirm localStorage buffer key is scoped under introspect:attempt:${learnerId}:${attemptId}
    const storedBufferRaw = await testPage.evaluate(
      ({ lid, aid }) => window.localStorage.getItem(`introspect:attempt:${lid}:${aid}`),
      { lid: learnerId, aid: activeAttemptId }
    );
    expect(storedBufferRaw).not.toBeNull();
    expect(storedBufferRaw).toContain('"confirmed":false');

    // Enter Review before submitting -> verify counts, Submit with 4 unanswered, and blocked Submit guard!
    await testPage.getByTestId('review-submit-button').click();
    await expect(testPage.getByTestId('review-before-submit')).toBeVisible();
    await expect(testPage.getByTestId('review-answered-count')).toHaveText('2');
    await expect(testPage.getByTestId('review-unanswered-count')).toHaveText('4');
    await expect(testPage.getByTestId('review-flagged-count')).toHaveText('1');
    await expect(testPage.getByTestId('confirm-submit-button')).toHaveText(
      'Submit with 4 unanswered'
    );

    // Clicking main Submit while saves are failing blocks and shows the yellow guard right above Submit
    await testPage.waitForTimeout(550);
    await testPage.getByTestId('confirm-submit-button').click();
    await expect(testPage.getByTestId('pre-submit-flush-guard')).toBeVisible();
    await expect(testPage.getByTestId('flush-retry-save')).toHaveText('Try again');
    await expect(testPage.getByTestId('flush-submit-server-saved')).toHaveText('Submit without them');
    expect(testPage.url()).toContain(`/attempts/${activeAttemptId}`);

    // Restore connectivity -> click "Try again" (same as Submit) -> flushes Q2 and lands on Results!
    blockSaves = false;
    await testPage.getByTestId('flush-retry-save').click();
    await expect(testPage).toHaveURL(new RegExp(`/attempts/${activeAttemptId}/results$`), {
      timeout: 15_000,
    });
    await expect(testPage.getByTestId('attempt-results-view')).toBeVisible();
    await expect(testPage.getByTestId('results-deterministic-badge')).toHaveCount(0);
    await expect(testPage.getByTestId('results-answered-summary')).toHaveText('2 / 6');
    const resultsText = (await testPage.locator('main').textContent()) ?? '';
    expect(resultsText).not.toContain('correct_option_id');

    // 9. Focus Tab 1 -> AssessmentLockBanner auto-clears & local composer draft is STILL intact!
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByTestId('assessment-lock-banner')).toHaveCount(0, { timeout: 5_000 });
    await expect(page.locator('#lesson-tutor-composer')).toHaveValue(
      'Unsaved local draft during active exam'
    );
    await expect(page.getByTestId('tutor-send-button')).toBeEnabled();

    // 10. Briefing history shows the 1 submitted attempt and zero abandoned attempts
    await testPage.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await expect(testPage.getByTestId(`history-attempt-${activeAttemptId}`)).toBeVisible();
    await expect(testPage.locator('[data-testid^="history-attempt-"]')).toHaveCount(1);

    await testPage.close();
  });

  test('handles attempt_active gate (Resume/Abandon), Course Home quiet Abandon, and Submit with server-saved answers flush fallback', async ({
    page,
  }, testInfo) => {
    const learnerKey = `wos_e2e_t32_gates_${testInfo.project.name}_${Date.now()}`;

    await page.goto('/');
    const authRes = await page.evaluate(async (workosUserId) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workosUserId,
          email: `${workosUserId}@example.com`,
        }),
      });
      return { status: res.status };
    }, learnerKey);
    expect(authRes.status).toBe(200);

    // 1. Start attempt #1 from briefing
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/);
    const attempt1Id = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // 2. Revisit briefing while attempt #1 is active -> attempt_active gate offers Resume & confirmed Abandon
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await expect(page.getByTestId('attempt-active-gate')).toBeVisible();
    await expect(page.getByTestId('gate-resume-attempt')).toHaveAttribute(
      'href',
      `/attempts/${attempt1Id}`
    );
    const abandonTrigger = page.getByTestId('gate-abandon-trigger');
    await abandonTrigger.press('Enter');
    await expect(page.getByTestId('gate-abandon-cancel')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('gate-abandon-confirm-panel')).toBeHidden();
    await expect(abandonTrigger).toBeFocused();
    await abandonTrigger.click();
    await expect(page.getByTestId('gate-abandon-confirm-panel')).toBeVisible();
    await page.getByTestId('gate-abandon-confirm').click();
    await expect(page.getByTestId('attempt-active-gate')).toHaveCount(0);
    await expect(page.getByTestId('start-assessment-button')).toBeVisible();
    await expect(page.getByTestId('briefing-history-empty')).toBeVisible();

    // 3. Start attempt #2 -> verify Course Home Priority 0 + quiet Abandon attempt control!
    await page.getByTestId('start-assessment-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/);
    await page.goto('/course');
    await expect(page.getByTestId('primary-action-cta')).toHaveText('Resume topic test');
    await page.getByTestId('course-home-abandon-trigger').click();
    await expect(page.getByTestId('course-home-abandon-confirm-panel')).toBeVisible();
    await page.getByTestId('course-home-abandon-confirm').click();
    await expect(page.getByTestId('primary-action-cta')).not.toHaveText('Resume topic test', {
      timeout: 5_000,
    });

    // 4. Start attempt #3 -> save Q1 online, pick Q2 offline -> choose "Submit with server-saved answers"
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/);
    const attempt3Id = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });

    await page.getByTestId('nav-item-1').click();
    await page.route('**/api/attempts/*/responses/*', async (route) => {
      await route.abort('failed');
    });
    await page.getByTestId('option-D').click();
    await expect(page.getByTestId('save-status')).toHaveText('Not saved yet. Trying again.', {
      timeout: 5_000,
    });

    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();
    const currentRow = page.getByTestId('review-jump-1');
    await expect(currentRow).toHaveAttribute('aria-current', 'step');
    const otherRowBorder = await page.getByTestId('review-jump-0')
      .evaluate((button) => getComputedStyle(button).borderInlineStartColor);
    await expect(currentRow).not.toHaveCSS('border-inline-start-color', otherRowBorder);
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page.getByTestId('pre-submit-flush-guard')).toBeVisible();
    await page.route('**/api/attempts/*/submit', (route) => route.fulfill({
      status: 503,
      json: { error: 'Storage temporarily unavailable.', saveConfirmed: false, retainLocalDraft: true },
    }));
    await page.getByTestId('flush-submit-server-saved').click();
    await expect(page.getByTestId('submit-error')).toContainText('Storage temporarily unavailable.');
    await expect(page.getByTestId('save-status')).toHaveText('Not saved yet. Trying again.');
    expect(await page.evaluate((attemptId) => {
      const key = Object.keys(localStorage).find(
        (entry) => entry.startsWith('introspect:attempt:') && entry.endsWith(':' + attemptId)
      );
      return key ? JSON.parse(localStorage.getItem(key) ?? '{}')['1']?.confirmed : null;
    }, attempt3Id)).toBe(false);

    await page.unroute('**/api/attempts/*/submit');
    await page.getByTestId('flush-submit-server-saved').click();

    await expect(page).toHaveURL(new RegExp(`/attempts/${attempt3Id}/results$`), {
      timeout: 15_000,
    });
    // Only the 1 server-saved answer (Q1) was submitted!
    await expect(page.getByTestId('results-answered-summary')).toHaveText('1 / 6');
  });
});
