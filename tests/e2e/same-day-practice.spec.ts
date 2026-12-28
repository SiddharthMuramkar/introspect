import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-148-same-day-practice-v1';
const E2E_NAMESPACE = 'ns-e2e-148-same-day-practice-v1';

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

async function setClock(page: Page, iso: string): Promise<void> {
  const origin = page.url().startsWith('http')
    ? new URL(page.url()).origin
    : new URL(
        process.env.PLAYWRIGHT_BASE_URL ||
          `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`
      ).origin;
  const res = await page.request.post('/api/tutor/test-adapter', {
    headers: { 'content-type': 'application/json', origin },
    data: {
      fixedNowIso: iso,
      namespace: E2E_NAMESPACE,
    },
  });
  expect(res.ok()).toBe(true);
  await page.clock.setFixedTime(new Date(iso));
}

async function signIn(page: Page, workosUserId: string): Promise<void> {
  await page.goto('/');
  const status = await page.evaluate(async (uid) => {
    const res = await fetch('/auth/test-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workosUserId: uid, email: `${uid}@example.com` }),
    });
    return res.status;
  }, workosUserId);
  expect(status).toBe(200);
}

async function completeTopicTest(
  page: Page,
  correctOptionByItemId: Map<string, string>,
  correctCount: number
): Promise<string> {
  await page.getByTestId('start-assessment-button').click();
  await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 15_000 });
  const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

  const payload = await page.evaluate(async (id) => {
    const r = await fetch(`/api/attempts/${id}`, { cache: 'no-store' });
    return (await r.json()) as {
      items: Array<{
        itemPosition: number;
        itemId: string;
        options: Array<{ displayLetter: 'A' | 'B' | 'C' | 'D'; optionId: string }>;
      }>;
    };
  }, attemptId);

  for (let pos = 0; pos < payload.items.length; pos += 1) {
    const item = payload.items[pos];
    const correctOptId = correctOptionByItemId.get(item.itemId)!;
    const targetOpt =
      pos < correctCount
        ? item.options.find((o) => o.optionId === correctOptId)!
        : item.options.find((o) => o.optionId !== correctOptId)!;

    await page.getByTestId(`nav-item-${pos}`).click();
    await page.getByTestId(`option-${targetOpt.displayLetter}`).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
  }

  await page.getByTestId('review-submit-button').click();
  await page.waitForTimeout(550);
  await page.getByTestId('confirm-submit-button').click();
  await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), { timeout: 15_000 });
  return attemptId;
}

test.describe('Ticket #148 — Same-day Topic Test practice E2E (browser, timezone midnight, UI)', () => {
  test.beforeAll(async () => {
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-148',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-148',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async ({ request, baseURL }) => {
    const origin = new URL(
      baseURL ||
        process.env.PLAYWRIGHT_BASE_URL ||
        `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`
    ).origin;
    const res = await request.post('/api/tutor/test-adapter', {
      headers: {
        'content-type': 'application/json',
        origin,
      },
      data: { reset: true },
    });
    expect(res.ok()).toBe(true);
  });

  test('fail at 50% -> same-day 100% retake is practice (notice, tags, no Progress update, 50% row, Needs review); next-day 100% grants Mastered', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const correctMap = await loadCorrectOptionByItemId(E2E_RELEASE_ID);
    const uid = `wos_e2e_148_flow_${testInfo.project.name}_${Date.now()}`;

    await page.goto('/');
    await setClock(page, '2026-06-15T10:00:00.000Z');
    await signIn(page, uid);

    // 1. Start page before first attempt: NO practice notice
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await expect(page.getByTestId('start-assessment-button')).toBeVisible();
    await expect(page.getByTestId('topic-test-practice-notice')).toHaveCount(0);

    // 2. Score 3/6 = 50% (Needs review)
    const firstId = await completeTopicTest(page, correctMap, 3);
    await expect(page.getByTestId('results-accuracy-pct')).toHaveText('50%');
    await expect(page.getByTestId('results-practice-badge')).toHaveCount(0);
    await expect(page.getByTestId('results-mastery-delta')).toBeVisible();

    // 3. Revisit Start page on the SAME day -> exact practice notice visible, no box!
    await setClock(page, '2026-06-15T10:15:00.000Z');
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    const notice = page.getByTestId('topic-test-practice-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText(
      "You've seen these questions today. This run is practice. From tomorrow it counts again."
    );
    await expect(page.getByTestId(`briefing-practice-tag-${firstId}`)).toHaveCount(0);

    // 4. Retake immediately with 6/6 = 100% -> practice results!
    const practiceId = await completeTopicTest(page, correctMap, 6);
    await expect(page.getByTestId('results-accuracy-pct')).toHaveText('100%');
    await expect(page.getByTestId('results-practice-badge')).toHaveText('Practice');
    await expect(page.getByTestId('results-mastery-delta')).toHaveCount(0);
    await expect(page.locator('main')).toContainText(
      'Your score, and why each option is right or wrong. Lessons and the Tutor are available again.'
    );
    await expect(page.locator('main')).not.toContainText('how your progress changed');

    // 5. Debrief summary for practice run also has NO Progress update box!
    await page.goto(`/attempts/${practiceId}/debrief`);
    await expect(page.getByTestId('debrief-workspace')).toHaveAttribute('data-session-id', /^dsess_/, {
      timeout: 20_000,
    });
    const mobileStageTab = page.getByTestId('mobile-tab-stage');
    if (await mobileStageTab.isVisible()) {
      await mobileStageTab.click();
    }
    await expect(page.getByTestId('debrief-summary-widget')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('debrief-summary-mastery-delta')).toHaveCount(0);

    // 6. Start page Past attempts tags ONLY the practice run (height delta <= 6px!)
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await expect(page.getByTestId(`briefing-practice-tag-${practiceId}`)).toHaveText('Practice');
    await expect(page.getByTestId(`briefing-practice-tag-${firstId}`)).toHaveCount(0);

    const practiceDateHeight = await page
      .getByTestId(`history-attempt-${practiceId}`)
      .locator('p')
      .first()
      .evaluate((el) => el.getBoundingClientRect().height);
    const countingDateHeight = await page
      .getByTestId(`history-attempt-${firstId}`)
      .locator('p')
      .first()
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(practiceDateHeight - countingDateHeight).toBeLessThanOrEqual(6);

    // 7. Topic page: stays Needs review, test row still shows 50%, Your results tags ONLY practice run
    await page.goto('/topics/topic-1-3');
    await expect(page.getByTestId('topic-detail-mastery')).toHaveText('Needs review');
    await expect(page.getByTestId('topic-test-status-tt-1-3-end')).toContainText('50%');
    await expect(page.getByTestId(`topic-practice-tag-${practiceId}`)).toHaveText('Practice');
    await expect(page.getByTestId(`topic-practice-tag-${firstId}`)).toHaveCount(0);

    // 8. Course page: stays Needs review and test row keeps 50%
    await page.goto('/course');
    await expect(page.getByTestId('topic-mastery-topic-1-3')).toHaveText('Needs review');
    await expect(page.getByTestId('topic-test-status-tt-1-3-end')).toContainText('50%');

    // 9. Advance clock to the NEXT day -> Start page notice gone, 100% retake grants Mastered!
    await setClock(page, '2026-06-16T09:00:00.000Z');
    await signIn(page, uid);
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await expect(page.getByTestId('start-assessment-button')).toBeVisible();
    await expect(page.getByTestId('topic-test-practice-notice')).toHaveCount(0);

    const nextDayId = await completeTopicTest(page, correctMap, 6);
    await expect(page.getByTestId('results-practice-badge')).toHaveCount(0);
    await expect(page.getByTestId('results-mastery-delta')).toBeVisible();
    await expect(page.getByTestId('mastery-delta-topic')).toContainText('Mastered');
    expect(nextDayId).not.toBe(practiceId);
  });

  test('midnight rollover on a device in Asia/Tokyo (UTC+9) whose calendar date differs from server UTC', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(120_000);
    const correctMap = await loadCorrectOptionByItemId(E2E_RELEASE_ID);
    const uid = `wos_e2e_148_tokyo_${testInfo.project.name}_${Date.now()}`;

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'en-US',
      timezoneId: 'Asia/Tokyo',
    });
    const page = await context.newPage();

    try {
      // 23:50 Tokyo on June 15 = 14:50 UTC on June 15
      await page.goto('/');
      await setClock(page, '2026-06-15T14:50:00.000Z');
      await signIn(page, uid);

      await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
      await completeTopicTest(page, correctMap, 3); // 50%

      // 00:10 Tokyo on June 16 = 15:10 UTC on June 15 (server UTC is STILL June 15!)
      // Start page MUST NOT show practice notice, and 100% run MUST count and grant Mastered!
      await setClock(page, '2026-06-15T15:10:00.000Z');
      await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
      await expect(page.getByTestId('start-assessment-button')).toBeVisible();
      await expect(page.getByTestId('topic-test-practice-notice')).toHaveCount(0);

      await completeTopicTest(page, correctMap, 6);
      await expect(page.getByTestId('results-practice-badge')).toHaveCount(0);
      await expect(page.getByTestId('mastery-delta-topic')).toContainText('Mastered');

      // 00:20 Tokyo on June 16 = 15:20 UTC on June 15 (SAME Tokyo day as 00:10!)
      // Start page MUST show practice notice, and starting marks it practice!
      await setClock(page, '2026-06-15T15:20:00.000Z');
      await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
      await expect(page.getByTestId('topic-test-practice-notice')).toBeVisible();

      // Start at 23:50 Tokyo June 16 (14:50Z) -> practice; submit at 00:10 Tokyo June 17 (15:10Z) -> STAYS practice!
      await setClock(page, '2026-06-16T14:50:00.000Z'); // 23:50 Tokyo June 16 (Wait: previous run ended at 00:10 June 16!)
      await signIn(page, uid);
      await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
      await expect(page.getByTestId('topic-test-practice-notice')).toBeVisible();
      await page.getByTestId('start-assessment-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 15_000 });
      const crossMidnightId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

      // Move clock past Tokyo midnight (00:10 June 17 = 15:10Z) BEFORE submitting -> MUST STAY practice!
      await setClock(page, '2026-06-16T15:10:00.000Z');
      await page.getByTestId('review-submit-button').click();
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${crossMidnightId}/results$`), {
        timeout: 15_000,
      });
      await expect(page.getByTestId('results-practice-badge')).toHaveText('Practice');
      await expect(page.getByTestId('results-mastery-delta')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
