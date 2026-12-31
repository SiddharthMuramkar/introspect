import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { seedFullMockExamCourseRelease } from '../mocks/mock-fixture';
import { seedLookLockDemoFCourse } from '../visual/helpers';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test_s2_225a';

const E2E_CCAR_RELEASE_ID = 'rel-e2e-225a-ccar-base-v1';
const E2E_CCAR_NAMESPACE = 'ns-e2e-225a-ccar-base-v1';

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

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const viewportWidth = page.viewportSize()?.width ?? 1280;
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(viewportWidth + 1);
}

test.describe('Issue #225 Part A — Flat Mock Exam Start, Runner, Review & Lifecycle (demo-f)', () => {
  test.beforeAll(async () => {
    // demo-f/shared-lessons.yaml shares topic-1-1-lesson-1 from ccar-f, so seed ccar-f first.
    await seedFullMockExamCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: E2E_CCAR_RELEASE_ID,
      namespace: E2E_CCAR_NAMESPACE,
      activate: true,
    });
    await seedLookLockDemoFCourse(TEST_DB_URL);
  });

  test.afterAll(async () => {
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(`DELETE FROM active_release WHERE singleton_id = 90`);
    } finally {
      await pool.end();
    }
  });

  test('exercises flat mock start, runner, review, offline save & reconnect, and abandon paths with zero Scenario chrome or General Items', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(90_000);
    const uid = `wos_e2e_225a_lifecycle_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);

    // 1. Open flat Mock Exam 1 start / briefing page (/mocks/demof-mock-1)
    await page.goto('/mocks/demof-mock-1');
    await expect(page.getByTestId('mock-briefing-view')).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await expect(page.locator('h1')).toHaveText('Mock exam 1');
    await expect(page.getByTestId('mock-briefing-format')).toHaveText('8 questions');

    const heroText = await page.getByTestId('mock-briefing-hero').innerText();
    expect(heroText).toContain('Timed mock exam');
    expect(heroText).toContain('120 min strict');
    expect(heroText.toLowerCase()).not.toContain('0 scenario');
    expect(heroText.toLowerCase()).not.toContain('scenario');
    expect(heroText).not.toContain('Cedarbrook Municipal Library');

    // Non-cold-baseline flat Mock Exam 1 preserves #224 readiness note (closed by default)
    const readiness = page.getByTestId('mock-readiness-warning');
    await expect(readiness).toBeVisible();
    await expect(readiness).not.toHaveAttribute('open', '');
    await page.getByTestId('mock-readiness-summary').click();
    await expect(page.getByTestId('mock-readiness-gaps-list')).toBeVisible();
    await expect(page.getByTestId('mock-briefing-history')).toHaveCount(0);

    // 2. Start flat Mock Exam -> verify distraction-free single-column runner with ZERO Scenario chrome
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    await expect(page.getByTestId('mock-exam-runner')).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await expect(page.locator('nav[aria-label="Primary"]')).toHaveCount(0);
    await expect(page.getByTestId('mock-scenario-pane')).toHaveCount(0);
    await expect(page.getByTestId('mock-mobile-tabs')).toHaveCount(0);
    await expect(page.getByTestId('mock-mobile-tab-scenario')).toHaveCount(0);
    await expect(page.locator('[data-testid^="nav-scenario-group-"]')).toHaveCount(0);
    await expect(page.getByTestId('nav-flat-grid')).toBeVisible();
    await expect(page.locator('[data-testid^="nav-item-"]')).toHaveCount(8);
    await expect(page.getByTestId('question-counter')).toHaveText('Question 1 of 8');

    const runnerText = await page.getByTestId('mock-exam-runner').innerText();
    expect(runnerText).toContain('Without the Tutor');
    expect(runnerText).not.toContain('General Items');
    expect(runnerText).not.toContain('Scenario');
    expect(runnerText).not.toMatch(/Item \d+ of \d+/);

    // 3. Save Q1 online -> confirm "Saved"
    const q1OptA = await page.getByTestId('option-A').getAttribute('data-option-id');
    expect(q1OptA).toBeTruthy();
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

    // 4. Offline save path: disconnect, answer & flag Q2 and Q3, verify offline bar + flat navigator filters
    await context.setOffline(true);

    await page.getByTestId('nav-item-1').click();
    await expect(page.getByTestId('question-counter')).toHaveText('Question 2 of 8');
    const q2OptB = await page.getByTestId('option-B').getAttribute('data-option-id');
    expect(q2OptB).toBeTruthy();
    await page.getByTestId('option-B').click();
    await page.getByTestId('flag-toggle-button').click();
    await expect(page.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('nav-item-2').click();
    await expect(page.getByTestId('question-counter')).toHaveText('Question 3 of 8');
    const q3OptC = await page.getByTestId('option-C').getAttribute('data-option-id');
    expect(q3OptC).toBeTruthy();
    await page.getByTestId('option-C').click();
    await page.getByTestId('flag-toggle-button').click();
    await expect(page.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');

    await expect(page.getByTestId('mock-offline-bar')).toBeVisible();
    await expect(page.getByTestId('save-status')).toHaveText(
      "You're offline. 2 answers are waiting on this device."
    );

    // Flat Navigator filter tabs work with zero Scenario groups
    await page.getByTestId('nav-filter-flagged').click();
    await expect(page.locator('[data-testid^="nav-item-"]')).toHaveCount(2);
    await expect(page.getByTestId('nav-item-1')).toBeVisible();
    await expect(page.getByTestId('nav-item-2')).toBeVisible();

    await page.getByTestId('nav-filter-unanswered').click();
    await expect(page.locator('[data-testid^="nav-item-"]')).toHaveCount(5);
    await page.getByTestId('nav-filter-all').click();
    await expect(page.locator('[data-testid^="nav-item-"]')).toHaveCount(8);

    // 5. Flat Review screen offline: exact intro, ONE flat jump grid, zero Scenario headings, blocked-submit guard
    await page.getByTestId('review-submit-button').click();
    const reviewSection = page.getByTestId('review-before-submit');
    await expect(reviewSection).toBeVisible();
    await assertNoHorizontalOverflow(page);

    const reviewText = await reviewSection.innerText();
    expect(reviewText).toContain(
      'Check your progress before submitting. Blank questions are graded incorrect.'
    );
    expect(reviewText).not.toContain('across all four Scenarios');
    expect(reviewText).not.toContain('General Items');
    expect(reviewText).not.toContain('Scenario');

    const reviewGrid = page.getByTestId('review-flat-grid');
    await expect(reviewGrid).toBeVisible();
    await expect(reviewGrid.locator('h2')).toHaveCount(0);
    await expect(reviewGrid.locator('[data-testid^="review-jump-"]')).toHaveCount(8);
    await expect(page.getByTestId('review-answered-count')).toHaveText('3');
    await expect(page.getByTestId('review-unanswered-count')).toHaveText('5');
    await expect(page.getByTestId('review-flagged-count')).toHaveText('2');

    // Submit while offline triggers blocked-submit guard naming unsaved Q2 & Q3
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    const guard = page.getByTestId('pre-submit-flush-guard');
    await expect(guard).toBeVisible();
    await expect(guard).toContainText('Questions 2 and 3');

    // 6. Reconnect path: offline answers & flags flush automatically, guard clears, reload preserves state
    await context.setOffline(false);
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 15_000 });
    await expect(guard).toHaveCount(0);

    await expect
      .poll(async () => {
        const payload = await page.evaluate(async (id) => {
          const r = await fetch(`/api/attempts/${id}`, { cache: 'no-store' });
          return (await r.json()) as {
            answeredCount: number;
            flaggedCount: number;
            items: Array<{
              itemPosition: number;
              response: { selectedOptionId: string | null; flagged: boolean };
            }>;
          };
        }, attemptId);
        return {
          answeredCount: payload.answeredCount,
          flaggedCount: payload.flaggedCount,
          q0: payload.items[0]?.response.selectedOptionId,
          q1: payload.items[1]?.response.selectedOptionId,
          q1Flag: payload.items[1]?.response.flagged,
          q2: payload.items[2]?.response.selectedOptionId,
          q2Flag: payload.items[2]?.response.flagged,
        };
      })
      .toEqual({
        answeredCount: 3,
        flaggedCount: 2,
        q0: q1OptA,
        q1: q2OptB,
        q1Flag: true,
        q2: q3OptC,
        q2Flag: true,
      });

    // Jump back to Q2, reload page, confirm persisted answer + flag survive reload
    await page.getByTestId('review-jump-1').click();
    await expect(page.getByTestId('question-counter')).toHaveText('Question 2 of 8');
    await page.reload();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible();
    await expect(page.getByTestId('option-B').locator('input')).toBeChecked();
    await expect(page.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');

    // 7. Abandon path: menu -> Abandon -> confirm -> returns to flat mock start page with empty history
    await page.getByTestId('runner-menu-trigger').click();
    await page.getByTestId('runner-abandon-trigger').click();
    const dialog = page.getByRole('dialog', { name: 'Abandon this mock exam?' });
    await expect(dialog).toBeVisible();
    await page.getByTestId('runner-abandon-confirm').click();

    await expect(page).toHaveURL(/\/mocks\/demof-mock-1(?:\?exam=demo-f)?$/, {
      timeout: 15_000,
    });
    await expect(page.getByTestId('mock-briefing-view')).toBeVisible();
    await expect(page.getByTestId('start-mock-button')).toBeEnabled();
    await expect(page.getByTestId('mock-briefing-history')).toHaveCount(0);
  });

  test('exercises flat mock timer hide/auto-expand and expiry auto-submission preserving saved answers and flags', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const uid = `wos_e2e_225a_expiry_${testInfo.project.name}_${Date.now()}`;
    await signInLearner(page, uid);

    await page.goto('/mocks/demof-mock-1');
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Save Q1 (Option A) and Q2 (Option B + Flagged)
    const q1OptA = await page.getByTestId('option-A').getAttribute('data-option-id');
    await page.getByTestId('option-A').click();
    await page.getByTestId('nav-item-1').click();
    const q2OptB = await page.getByTestId('option-B').getAttribute('data-option-id');
    await page.getByTestId('option-B').click();
    await page.getByTestId('flag-toggle-button').click();
    await expect(page.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

    await expect
      .poll(async () => {
        const cur = await page.evaluate(async (id) => {
          const r = await fetch(`/api/attempts/${id}`, { cache: 'no-store' });
          return (await r.json()) as { answeredCount: number; flaggedCount: number };
        }, attemptId);
        return `${cur.answeredCount}:${cur.flaggedCount}`;
      })
      .toBe('2:1');

    // Hide timer -> shorten server deadline to 4:45 -> focus sync -> timer auto-expands in urgent state
    await page.getByTestId('mock-timer-toggle').click();
    await expect(page.getByTestId('mock-timer-hidden-indicator')).toBeVisible();
    await setAttemptExpiresRelativeSeconds(attemptId, 285);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByTestId('mock-timer-display')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('mock-timer-display')).toHaveAttribute(
      'data-timer-state',
      'urgent'
    );
    await expect(page.getByTestId('mock-timer-toggle')).toBeDisabled();

    // Expire attempt on server -> focus sync -> auto-finalizes & redirects to Results preserving saved answers + flags
    await setAttemptExpiresRelativeSeconds(attemptId, -2);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));

    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 15_000,
    });

    const resultsPayload = await page.evaluate(async (id) => {
      const r = await fetch(`/api/attempts/${id}/results`, { cache: 'no-store' });
      return (await r.json()) as {
        status: string;
        totalItems: number;
        answeredCount: number;
        flaggedCount: number;
        items: Array<{
          itemPosition: number;
          selectedOptionId: string | null;
          flagged: boolean;
        }>;
      };
    }, attemptId);

    expect(resultsPayload.status).toBe('expired');
    expect(resultsPayload.totalItems).toBe(8);
    expect(resultsPayload.answeredCount).toBe(2);
    expect(resultsPayload.flaggedCount).toBe(1);
    expect(resultsPayload.items[0].selectedOptionId).toBe(q1OptA);
    expect(resultsPayload.items[0].flagged).toBe(false);
    expect(resultsPayload.items[1].selectedOptionId).toBe(q2OptB);
    expect(resultsPayload.items[1].flagged).toBe(true);
  });

  test('matches TopicTestRunner centered single-column width in header, question, and review views @desktop-only', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const uid = `wos_e2e_225a_geometry_${Date.now()}`;
    await signInLearner(page, uid);

    // 1. Measure TopicTestRunner centered single-column header + main bounds on desktop (1280x800)
    await page.goto('/topics/demof-topic-alpha/tests/demof-tt-1?exam=demo-f');
    await page.getByTestId('start-assessment-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    await expect(page.getByTestId('topic-test-runner')).toBeVisible();

    const topicHeaderBox = await page.locator('header > div').first().boundingBox();
    const topicMainBox = await page.locator('main#main-content').boundingBox();
    expect(topicHeaderBox).not.toBeNull();
    expect(topicMainBox).not.toBeNull();

    // Abandon Topic Test cleanly before starting flat Mock Exam
    await page.getByTestId('runner-menu-trigger').click();
    await page.getByTestId('runner-abandon-trigger').click();
    await page.getByTestId('abandon-confirm').click();
    await expect(page).toHaveURL(/\/topics\/demof-topic-alpha\/tests\/demof-tt-1/, {
      timeout: 15_000,
    });

    // 2. Measure flat MockExamRunner header + main bounds in Question mode and Review mode
    await page.goto('/mocks/demof-mock-1');
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible();
    await assertNoHorizontalOverflow(page);

    const flatHeaderBox = await page.locator('header > div').first().boundingBox();
    const flatQuestionMainBox = await page.locator('main#main-content').boundingBox();
    expect(flatHeaderBox).not.toBeNull();
    expect(flatQuestionMainBox).not.toBeNull();

    // Exact match to TopicTestRunner's centered max-w-3xl (768px) single-column container
    expect(Math.abs(flatHeaderBox!.width - topicHeaderBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(flatHeaderBox!.x - topicHeaderBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(flatQuestionMainBox!.width - topicMainBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(flatQuestionMainBox!.x - topicMainBox!.x)).toBeLessThanOrEqual(1);
    expect(flatQuestionMainBox!.width).toBeLessThanOrEqual(769);

    // Review screen preserves the exact same centered single-column width
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible();
    await assertNoHorizontalOverflow(page);

    const flatReviewMainBox = await page.locator('main#main-content').boundingBox();
    expect(flatReviewMainBox).not.toBeNull();
    expect(Math.abs(flatReviewMainBox!.width - topicMainBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(flatReviewMainBox!.x - topicMainBox!.x)).toBeLessThanOrEqual(1);
  });
});
