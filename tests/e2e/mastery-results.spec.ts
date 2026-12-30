import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t33-mastery-v1';
const E2E_NAMESPACE = 'ns-e2e-t33-mastery-v1';

async function loadCorrectOptionByItemId(releaseId: string): Promise<Map<string, string>> {
  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    const res = await pool.query<{ item_id: string; correct_option_id: string }>(
      `SELECT item_id, correct_option_id FROM item_keys WHERE content_release_id = $1`,
      [releaseId]
    );
    return new Map(res.rows.map((r) => [r.item_id, r.correct_option_id]));
  } finally {
    await pool.end();
  }
}

async function assertCleanLayoutAndNoOverflow(page: Page): Promise<void> {
  const viewportWidth = page.viewportSize()?.width ?? 1280;
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(viewportWidth + 1);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('.btn-primary')).toHaveCount(1);
  await expect(
    page.locator('footer a[href="mailto:support@introclaude.online"]')
  ).toBeVisible();
}

test.describe('Ticket #33 — Deterministic $0 Topic Test Results, Live Mastery & Course Home Prioritization (Desktop & 390px Mobile)', () => {
  test.beforeAll(async () => {
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t33',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t33',
      databaseUrl: TEST_DB_URL,
    });
  });

  test('completes Topic Test (right, wrong, flagged & blank), inspects $0 Results (default Missed -> All -> Flagged, <80% highlights, Mastery delta, rationales & official links), and verifies live Mastery + Needs Review priority on Course Home & Topic Detail', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const learnerKey = `wos_e2e_t33_${testInfo.project.name}_${Date.now()}`;
    const correctOptionByItemId = await loadCorrectOptionByItemId(E2E_RELEASE_ID);

    // 1. Authenticate test learner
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

    // 2. Start Topic 1.3 Test from briefing
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/);
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Fetch attempt item ordering (public payload — zero keys) to deterministically pick:
    // Q1 & Q2: RIGHT, Q3 (flagged) & Q4: WRONG, Q5 & Q6: BLANK -> 2/6 = 33.3% (Needs Review!)
    const attemptPayload = await page.evaluate(async (id) => {
      const r = await fetch(`/api/attempts/${id}`, { cache: 'no-store' });
      return (await r.json()) as {
        items: Array<{
          itemPosition: number;
          itemId: string;
          options: Array<{ displayLetter: 'A' | 'B' | 'C' | 'D'; optionId: string }>;
        }>;
      };
    }, attemptId);
    expect(attemptPayload.items).toHaveLength(6);

    for (let pos = 0; pos < 4; pos += 1) {
      const item = attemptPayload.items[pos];
      const correctOptId = correctOptionByItemId.get(item.itemId)!;
      const targetOpt =
        pos < 2
          ? item.options.find((o) => o.optionId === correctOptId)!
          : item.options.find((o) => o.optionId !== correctOptId)!;

      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(`option-${targetOpt.displayLetter}`).click();
      if (pos === 2) {
        await page.getByTestId('flag-toggle-button').click();
        await expect(page.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');
      }
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
    }

    // 3. Submit via Review before submitting (2 unanswered!)
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('confirm-submit-button')).toHaveText('Submit with 2 unanswered');
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();

    // 4. Land directly on deterministic $0 Results
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 15_000,
    });
    await expect(page.getByTestId('attempt-results-view')).toBeVisible();
    await assertCleanLayoutAndNoOverflow(page);

    // Overall %, correct/total, answered/blank, elapsed time (no internal Instant score metadata badge)
    await expect(page.getByTestId('results-deterministic-badge')).toHaveCount(0);
    await expect(page.getByTestId('results-accuracy-pct')).toHaveText('33.3%');
    await expect(page.getByTestId('results-correct-summary')).toHaveText('2 / 6 correct');
    await expect(page.getByTestId('results-answered-summary')).toHaveText('4 / 6');
    await expect(page.getByTestId('results-unanswered-note')).toContainText('2 blank (incorrect)');
    await expect(page.getByTestId('results-elapsed-time')).toHaveText(/^\d{2}:\d{2}(:\d{2})?$/);

    // Mastery delta banner: Not started -> Needs review (33.3%)
    await expect(page.getByTestId('results-mastery-delta')).toBeVisible();
    await expect(page.getByTestId('mastery-delta-topic')).toContainText('Not started');
    await expect(page.getByTestId('mastery-delta-topic')).toContainText('Needs review (33.3%)');
    await expect(page.getByTestId('mastery-delta-domain')).toContainText('Not started');
    await expect(page.getByTestId('mastery-delta-domain')).toContainText('Needs review (33.3%)');

    // Topic & Task Statement breakdown highlighting < 80%
    await expect(page.getByTestId('topic-breakdown-topic-1-3')).toHaveAttribute(
      'data-below-threshold',
      'true'
    );
    await expect(page.getByTestId('topic-breakdown-topic-1-3')).toContainText('Below 80%');
    await expect(page.getByTestId('topic-breakdown-topic-1-3').getByRole('meter')).toHaveAttribute(
      'aria-valuetext', '33.3%'
    );
    const belowTsRows = page.locator('[data-testid^="ts-breakdown-"][data-below-threshold="true"]');
    expect(await belowTsRows.count()).toBeGreaterThanOrEqual(1);

    // Question inspection DEFAULTS to Missed (4 items: positions 2, 3, 4, 5)
    await expect(page.getByTestId('results-filter-missed')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('results-filter-missed')).toContainText('Missed (4)');
    await expect(page.locator('[data-testid^="results-item-"][data-result]')).toHaveCount(4);

    // Inspect missed wrong item (pos 2) and blank item (pos 4): pick vs correct, all 4 rationales & official links
    const item2 = page.getByTestId('results-item-2');
    await expect(item2).toHaveAttribute('data-result', 'incorrect');
    await expect(page.getByTestId('results-item-pick-summary-2')).toContainText('Correct answer:');
    for (const letter of ['A', 'B', 'C', 'D'] as const) {
      await expect(page.getByTestId(`option-rationale-2-${letter}`)).toBeVisible();
    }
    const sourceLinks2 = page.locator('[data-testid="results-source-link-2"]');
    expect(await sourceLinks2.count()).toBeGreaterThanOrEqual(1);
    const firstHref = await sourceLinks2.first().getAttribute('href');
    expect(firstHref).toMatch(
      /^https:\/\/(code\.claude\.com|platform\.claude\.com|modelcontextprotocol\.io|www\.anthropic\.com\/research|claude\.com\/resources\/articles|cc\.sj-cdn\.net\/)/
    );

    const item4 = page.getByTestId('results-item-4');
    await expect(item4).toHaveAttribute('data-result', 'unanswered');
    await expect(page.getByTestId('results-item-pick-summary-4')).toContainText(
      'Unanswered (graded incorrect)'
    );

    // Switch to Flagged (1) -> shows only flagged item (pos 2)
    await page.getByTestId('results-filter-flagged').click();
    await expect(page.getByTestId('results-filter-flagged')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-testid^="results-item-"][data-result]')).toHaveCount(1);
    await expect(page.getByTestId('results-item-2')).toBeVisible();

    // Switch to All (6) -> shows all 6 items including the 2 correct items
    await page.getByTestId('results-filter-all').click();
    await expect(page.getByTestId('results-filter-all')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-testid^="results-item-"][data-result]')).toHaveCount(6);
    await expect(page.getByTestId('results-item-0')).toHaveAttribute('data-result', 'correct');

    // 5. Navigate to Course (/course) -> verify live Mastery labels & Needs Review prioritization!
    await page.getByTestId('results-course-home-link').click();
    await expect(page).toHaveURL(/\/course$/);
    await assertCleanLayoutAndNoOverflow(page);

    await expect(page.getByTestId('exam-domain-status-d1')).toHaveAttribute(
      'data-mastery-band',
      'needs_review'
    );
    await expect(page.getByTestId('exam-domain-status-d1')).toHaveText('Needs review');
    await expect(page.getByTestId('topic-mastery-topic-1-3')).toHaveAttribute(
      'data-mastery-band',
      'needs_review'
    );
    await expect(page.getByTestId('topic-mastery-topic-1-3')).toHaveText('Needs review');

    // Course primary CTA prioritizes the Needs Review Topic!
    await expect(page.getByTestId('primary-action-cta')).toHaveAttribute('href', '/topics/topic-1-3');
    await expect(page.getByTestId('primary-action-cta')).toContainText('Review');

    // 6. Navigate to Topic Detail (/topics/topic-1-3) -> live Mastery + "Your results" -> link back to Results!
    await page.getByTestId('primary-action-cta').click();
    await expect(page).toHaveURL(/\/topics\/topic-1-3$/);
    await assertCleanLayoutAndNoOverflow(page);

    await expect(page.getByTestId('topic-detail-mastery')).toHaveAttribute(
      'data-mastery-band',
      'needs_review'
    );
    await expect(page.getByTestId('topic-detail-mastery')).toHaveText('Needs review');
    await expect(page.getByTestId('topic-detail-slot-coverage')).toContainText('6 of 6');

    await expect(page.getByTestId(`topic-past-attempt-${attemptId}`)).toBeVisible();
    await expect(page.getByTestId(`topic-past-attempt-score-${attemptId}`)).toContainText(
      '33.3% (2 / 6)'
    );
    await page.getByTestId(`topic-past-attempt-link-${attemptId}`).click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`));
    await expect(page.getByTestId('results-accuracy-pct')).toHaveText('33.3%');
  });

  test('goes from a failed Topic Test to the linked step, then back to retake it (#110)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const setLinkedStep = async (steps: unknown[]) => {
      const pool = new Pool({ connectionString: TEST_DB_URL });
      try {
        await pool.query(
          `UPDATE items SET teaching_steps_json = $2::jsonb
            WHERE content_release_id = $1 AND item_id LIKE 'item_tt_d1_t3_%'`,
          [E2E_RELEASE_ID, JSON.stringify(steps)]
        );
      } finally {
        await pool.end();
      }
    };
    const expectNoOverflow = async () => {
      const extra = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(extra).toBeLessThanOrEqual(1);
    };

    await setLinkedStep([{ lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_3_pre_tool_denial' }]);
    try {
      const learnerKey = `wos_e2e_t110_${testInfo.project.name}_${Date.now()}`;
      await page.goto('/');
      const status = await page.evaluate(async (workosUserId) => {
        const res = await fetch('/auth/test-session', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workosUserId, email: `${workosUserId}@example.com` }),
        });
        return res.status;
      }, learnerKey);
      expect(status).toBe(200);

      // Fail the test by leaving every question blank
      await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
      await page.getByTestId('start-assessment-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const firstAttemptUrl = page.url();
      await page.getByTestId('review-submit-button').click();
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(/\/results$/, { timeout: 20_000 });
      await expectNoOverflow();

      const review = page.getByTestId('results-review-first-step-cta');
      const retake = page.getByTestId('results-retake-link');
      const back = page.getByTestId('results-primary-cta');
      const course = page.getByTestId('results-course-home-link');
      await expect(review).toHaveText(/^Review this: /);
      await expect(page.locator('main .btn-primary')).toHaveCount(1);
      const viewports = testInfo.project.name === 'mobile-390'
        ? [{ width: 390, height: 844 }]
        : [{ width: 1512, height: 850 }, { width: 1728, height: 990 }];
      for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        await expectNoOverflow();
        const [reviewBox, retakeBox, backBox, courseBox] = await Promise.all(
          [review, retake, back, course].map((action) => action.boundingBox())
        );
        expect(courseBox!.y).toBe(backBox!.y);
        expect(courseBox!.y).toBeGreaterThan(retakeBox!.y);
        if (viewport.width > 390) {
          expect(reviewBox!.y + reviewBox!.height / 2).toBeCloseTo(
            retakeBox!.y + retakeBox!.height / 2
          );
        }
      }

      // The step opens on its own heading, and the address no longer names it
      await page.getByTestId('results-review-first-step-cta').click();
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4', {
        timeout: 20_000,
      });
      await expect(page.getByTestId('step-title')).toBeFocused();
      await expect(page).toHaveURL(/\/lessons\/topic-1-3-lesson-3$/);
      await expectNoOverflow();

      // A reload keeps the learner where they went next
      await page.getByTestId('step-back-button').click();
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
      await page.reload();
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');

      await page.goBack();
      await expect(page).toHaveURL(/\/results$/);
      await page.getByTestId('results-retake-link').click();
      await page.getByTestId('start-assessment-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_[^/]+$/, { timeout: 20_000 });
      expect(page.url()).not.toBe(firstAttemptUrl);
      await expectNoOverflow();
    } finally {
      await setLinkedStep([]);
    }
  });
});
