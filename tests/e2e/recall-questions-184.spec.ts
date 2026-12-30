import path from 'node:path';
import { Pool } from 'pg';
import { expect, test, type Page } from '@playwright/test';
import { activateRelease, publishRelease } from '../../src/lib/content/release-cli';
import { assertCompactLessonNavigation } from '../helpers/lesson-navigation';

const LOOK_LOCK_FIXTURE_DIR = path.resolve(process.cwd(), 'content/fixtures/look-lock');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const RELEASE_ID = `rel-e2e-recall-184-${Date.now()}`;
const NAMESPACE = 'ns-e2e-recall-184-v1';
const DAY_1_ISO = '2026-06-15T14:00:00.000Z';
const DAY_2_ISO = '2026-06-16T14:00:00.000Z';
const DAY_3_ISO = '2026-06-17T14:00:00.000Z';

const SAMPLE_CHUNKS = [
  {
    id: 'chunk-r184-1',
    chunkText:
      'Drive the agent loop from response.stop_reason: run tools only when stop_reason is "tool_use" and stop cleanly on "end_turn".',
    headingPath: 'Agent Loop > Stop Reasons',
    sectionKey: 'agent-sdk/agent-loop#stop-reasons',
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
    docVersion: '2026-06-15',
  },
];

async function configureAdapter(page: Page, fixedNowIso: string): Promise<void> {
  const origin = page.url().startsWith('http')
    ? new URL(page.url()).origin
    : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`;
  const res = await page.request.post('/api/tutor/test-adapter', {
    headers: { 'content-type': 'application/json', origin },
    data: {
      reset: true,
      namespace: NAMESPACE,
      chunks: SAMPLE_CHUNKS,
      fixedNowIso,
      deterministicShuffle: true,
      replies: [
        {
          matchUserText: 'hint',
          steps: [
            {
              toolCalls: [
                {
                  id: 'call_r184_search',
                  name: 'search_docs',
                  args: { query: 'agent loop stop_reason tool_use' },
                },
              ],
              finishReason: 'tool_calls',
            },
            {
              content:
                'Look closely at which structured API field tells the runner whether a tool call was requested instead of relying on prose [1].',
              finishReason: 'stop',
            },
          ],
        },
      ],
    },
  });
  expect(res.ok(), `adapter config failed: ${res.status()}`).toBe(true);
}

async function setUtcTimezoneCookie(page: Page): Promise<void> {
  const origin = page.url().startsWith('http')
    ? new URL(page.url()).origin
    : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`;
  await page.context().addCookies([
    {
      name: 'introspect_tz',
      value: 'UTC',
      url: origin,
    },
  ]);
}

async function signInLearner(page: Page, workosUserId: string): Promise<{ learnerId: string }> {
  await page.goto('/');
  const payload = await page.evaluate(async (uid) => {
    const res = await fetch('/auth/test-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workosUserId: uid, email: `${uid}@example.com` }),
    });
    if (!res.ok) throw new Error(`test-session failed: ${res.status}`);
    return (await res.json()) as { learnerId: string };
  }, workosUserId);
  await setUtcTimezoneCookie(page);
  return payload;
}

test.describe('Recall questions (#184)', () => {
  test.beforeAll(async () => {
    await publishRelease({
      dir: LOOK_LOCK_FIXTURE_DIR,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      requireApprovals: true,
      actor: 'e2e-recall-184',
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-recall-184',
    });
  });

  test.afterAll(async () => {
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(`DELETE FROM learners WHERE workos_user_id LIKE 'wos_e2e_r184_%'`);
    } finally {
      await pool.end();
    }
  });

  test.afterEach(async ({ page }) => {
    const origin = page.url().startsWith('http')
      ? new URL(page.url()).origin
      : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`;
    await page.request.post('/api/tutor/test-adapter', {
      headers: { 'content-type': 'application/json', origin },
      data: { reset: true, fixedNowIso: null, deterministicShuffle: false },
    });
  });

  test('Day 1 miss appears on Day 2, Skip today hides until Day 3, and /questions handles leaks, Tutor, refresher, end screen, and reload', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const uid = `wos_e2e_r184_main_${Date.now()}`;
    const isMobile = (page.viewportSize()?.width ?? 1280) < 1024;

    await configureAdapter(page, DAY_1_ISO);
    await page.clock.setFixedTime(new Date(DAY_1_ISO));
    const { learnerId } = await signInLearner(page, uid);

    // Seed Day 1 progress & 1 due recall item first to test singular copy + Skip today -> Day 3
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, completed_at, updated_at, last_worked_at,
           last_quiz_correct_count, last_quiz_total_count, last_quiz_missed_beats_json
         )
         VALUES
           ($1, 'topic-1-1-lesson-1', 'completed', 1, 2, '[0,1]', $2, $2, $2, 2, 3, '[0]'),
           ($1, 'topic-2-1-lesson-1', 'in_progress', 0, 2, '[]', NULL, $2, $2, NULL, NULL, '[]')`,
        [learnerId, DAY_1_ISO]
      );
      await pool.query(
        `INSERT INTO recall_items (
           id, learner_id, target_key, lesson_id, beat_id, preferred_quiz_asset_id,
           source_kind, stage, due_local_date, queued_at, created_at, updated_at
         )
         VALUES
           ($1, $2, 'topic-1-1-lesson-1::beat_1_route_flow::asset_ll_d1_quiz_1', 'topic-1-1-lesson-1', 'beat_1_route_flow', 'asset_ll_d1_quiz_1', 'missed', 'pending_first', '2026-06-16', '2026-06-15T14:00:00.000Z', $3, $3)`,
        [`ri_e2e_1_${Date.now()}`, learnerId, DAY_1_ISO]
      );
    } finally {
      await pool.end();
    }

    // Day 2: singular recall card beats Day-1 unfinished Lesson 2.1.1
    await configureAdapter(page, DAY_2_ISO);
    await page.clock.setFixedTime(new Date(DAY_2_ISO));
    await signInLearner(page, uid);
    await page.goto('/course');

    const primaryBlock = page.getByTestId('course-home-primary-action');
    await expect(primaryBlock).toHaveAttribute('data-priority-kind', 'recall_questions');
    await expect(primaryBlock).toContainText('Worth another look');
    await expect(primaryBlock).toContainText('1 question from an earlier lesson');
    await expect(primaryBlock).toContainText('The same ideas in new cases');
    await expect(page.getByTestId('primary-action-cta')).toHaveText('Answer 1 question');
    await expect(page.getByTestId('course-skip-recall-today')).toHaveText('Skip today');

    // Skip today hides immediately and stays hidden on reload during Day 2
    await page.getByTestId('course-skip-recall-today').click();
    await expect(primaryBlock).not.toHaveAttribute('data-priority-kind', 'recall_questions', {
      timeout: 10_000,
    });
    await page.reload();
    await expect(page.getByTestId('course-home-primary-action')).not.toHaveAttribute(
      'data-priority-kind',
      'recall_questions'
    );

    // Day 3: skipped question returns; add a second miss so plural + end screen 1/2 are verified
    const pool2 = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool2.query(
        `INSERT INTO recall_items (
           id, learner_id, target_key, lesson_id, beat_id, preferred_quiz_asset_id,
           source_kind, stage, due_local_date, queued_at, created_at, updated_at
         )
         VALUES
           ($1, $2, 'topic-2-1-lesson-1::beat_1_tool_boundary::asset_ll_d2_quiz_1', 'topic-2-1-lesson-1', 'beat_1_tool_boundary', 'asset_ll_d2_quiz_1', 'missed', 'pending_first', '2026-06-16', '2026-06-15T14:02:00.000Z', $3, $3)`,
        [`ri_e2e_2_${Date.now()}`, learnerId, DAY_1_ISO]
      );
    } finally {
      await pool2.end();
    }

    await configureAdapter(page, DAY_3_ISO);
    await page.clock.setFixedTime(new Date(DAY_3_ISO));
    await signInLearner(page, uid);
    await page.goto('/course');

    await expect(page.getByTestId('course-home-primary-action')).toHaveAttribute(
      'data-priority-kind',
      'recall_questions'
    );
    await expect(page.getByTestId('course-home-primary-action')).toContainText(
      '2 questions from earlier lessons'
    );
    await expect(page.getByTestId('primary-action-cta')).toHaveText('Answer 2 questions');

    await page.getByTestId('primary-action-cta').click();
    await page.waitForURL('**/questions', { timeout: 15_000 });

    await expect(page.getByTestId('questions-header-title')).toHaveText(
      'Questions from earlier lessons'
    );
    await expect(page.locator('[data-testid^="step-menu"]')).toHaveCount(0);
    await expect(page.getByTestId('quiz-back-to-course-link')).toHaveText('Back to course');
    await expect(page.getByTestId('quiz-back-to-course-link')).toHaveAttribute('href', '/course');
    await assertCompactLessonNavigation(page, 'quiz-navigation', isMobile);

    // Verify ZERO pre-answer Topic/Lesson/Step origin leaks in visible text or HTML
    const forbiddenOrigins = [
      'topic-1-1-lesson-1',
      'topic-2-1-lesson-1',
      'Map a parcel-routing loop',
      'Write clear tool instructions',
      'beat_1_route_flow',
      'beat_1_tool_boundary',
      'Harbor Dispatch',
      'Birchwood Bakery',
      'Follow a parcel',
      'Give each tool a clear boundary',
      'Trace the dispatch loop',
    ];
    const q1Card = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
    await expect(q1Card).toBeVisible({ timeout: 20_000 });
    const progressButtons = page.getByRole('group', { name: 'Quiz questions' }).getByRole('button');
    await expect(progressButtons).toHaveCount(2);
    const minimumTarget = isMobile ? 44 : 40;
    for (const button of await progressButtons.all()) {
      const target = (await button.boundingBox())!;
      expect(target.width).toBeGreaterThanOrEqual(minimumTarget);
      expect(target.height).toBeGreaterThanOrEqual(minimumTarget);
    }

    const preAnswerMainText = await page.locator('main').innerText();
    const ssrRes = await page.request.get('/questions');
    expect(ssrRes.ok(), `fresh SSR /questions failed: ${ssrRes.status()}`).toBe(true);
    const preAnswerHtml = await ssrRes.text();
    const apiRes = await page.request.get('/api/recall/session');
    expect(apiRes.ok(), `GET /api/recall/session failed: ${apiRes.status()}`).toBe(true);
    const preAnswerApiJson = await apiRes.text();
    for (const leaked of forbiddenOrigins) {
      expect(preAnswerMainText, `visible leak: ${leaked}`).not.toContain(leaked);
      expect(preAnswerHtml, `SSR HTML leak: ${leaked}`).not.toContain(leaked);
      expect(preAnswerApiJson, `API JSON leak: ${leaked}`).not.toContain(leaked);
    }

    // Tutor starts empty and replies without solving or leaking origin
    if (isMobile) {
      const readingPane = page.getByTestId('lesson-teaching-pane');
      const scrollTop = await readingPane.evaluate((pane) => {
        pane.scrollTop = 120;
        return pane.scrollTop;
      });
      const openTutor = page.getByTestId('open-tutor-sheet-button');
      await openTutor.click();
      const sheet = page.locator('dialog:modal[data-testid="tutor-sheet"]');
      await expect(sheet).toBeVisible({ timeout: 10_000 });
      const closeTarget = (await sheet.getByTestId('tutor-sheet-close').boundingBox())!;
      expect(closeTarget.width).toBeGreaterThanOrEqual(44);
      expect(closeTarget.height).toBeGreaterThanOrEqual(44);
      await expect(sheet.locator('[data-testid^="message-"]')).toHaveCount(0);
      await sheet.locator('#recall-tutor-composer').fill('Can you give me a hint?');
      await sheet.getByTestId('tutor-send-button').click();
      await expect(sheet.getByTestId('message-assistant').first()).toContainText(
        'structured API field',
        { timeout: 15_000 }
      );
      const replyText = await sheet.getByTestId('message-assistant').first().innerText();
      for (const leaked of forbiddenOrigins) {
        expect(replyText, `Tutor leak: ${leaked}`).not.toContain(leaked);
      }
      const citation = sheet.locator('button[data-citation-index="1"]').first();
      await citation.click();
      const source = sheet.locator('#source-card:popover-open');
      await expect(source.getByRole('link')).toHaveAttribute(
        'href',
        'https://code.claude.com/docs/en/agent-sdk/agent-loop'
      );
      await page.keyboard.press('Escape');
      await expect(source).toHaveCount(0);
      await expect(sheet).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      await expect(openTutor).toBeFocused();
      await expect.poll(() => readingPane.evaluate((pane) => pane.scrollTop)).toBe(scrollTop);

      // An assessment that starts in another tab can refuse a Tutor send.
      await page.route('**/api/tutor', (route) => route.fulfill({
        status: 403,
        json: {
          error: 'assessment_lock_active',
          attemptId: 'att_e2e_paused',
          title: 'Topic test: Build an agent loop',
          resumeUrl: '/attempts/att_e2e_paused',
        },
      }), { times: 1 });
      await openTutor.click();
      const draft = 'Can you explain this without giving the answer?';
      const composer = sheet.locator('#recall-tutor-composer');
      await composer.fill(draft);
      const send = sheet.getByTestId('tutor-send-button');
      await send.click();
      await expect(send).toBeDisabled();
      await expect(composer).toHaveValue(draft);
      await sheet.getByTestId('tutor-sheet-close').click();
      await expect(openTutor).toHaveAccessibleName('Ask the Tutor (paused)');
      await openTutor.click();
      await sheet.getByRole('button', { name: 'Check again' }).click();
      await expect(send).toBeEnabled();
      await expect(composer).toHaveValue(draft);
      await sheet.getByTestId('tutor-sheet-close').click();
      await expect(openTutor).toHaveAccessibleName('Ask the Tutor');
    } else {
      const tutorPane = page.getByTestId('workspace-tutor-pane');
      await expect(tutorPane.locator('[data-testid^="message-"]')).toHaveCount(0);
      await tutorPane.locator('#recall-tutor-composer').fill('Can you give me a hint?');
      await tutorPane.getByTestId('tutor-send-button').click();
      await expect(tutorPane.getByTestId('message-assistant').first()).toContainText(
        'structured API field',
        { timeout: 15_000 }
      );
      const replyText = await tutorPane.getByTestId('message-assistant').first().innerText();
      for (const leaked of forbiddenOrigins) {
        expect(replyText, `Tutor leak: ${leaked}`).not.toContain(leaked);
      }
    }

    // Answer Q1 wrongly -> yellow refresher box + "Open the step" link with from=questions
    await q1Card
      .locator('[data-testid^="concept-check-option-"]')
      .filter({ hasText: 'looking up route now' })
      .click();
    await q1Card.getByTestId('concept-check-submit').click();

    const callout = page.getByTestId('quiz-missed-step-callout');
    await expect(callout).toContainText(
      'Need a quick refresher? This question is from Map a parcel-routing loop.',
      { timeout: 10_000 }
    );
    const openStepLink = page.getByTestId('quiz-missed-step-link');
    await expect(openStepLink).toHaveText('Open the step');
    const stepHref = await openStepLink.getAttribute('href');
    expect(stepHref).toContain('from=questions');

    // Opening the step from /questions must NOT bump last_worked_at
    await openStepLink.click();
    await page.waitForURL('**/lessons/topic-1-1-lesson-1**', { timeout: 15_000 });
    await expect(page.getByTestId('architecture-diagram-widget')).toBeVisible({
      timeout: 20_000,
    });

    const pool3 = new Pool({ connectionString: TEST_DB_URL });
    try {
      const lpRes = await pool3.query<{ last_worked_at: Date | string }>(
        `SELECT last_worked_at FROM lesson_progress WHERE learner_id = $1 AND lesson_id = 'topic-1-1-lesson-1'`,
        [learnerId]
      );
      expect(new Date(lpRes.rows[0].last_worked_at).toISOString()).toBe(DAY_1_ISO);
    } finally {
      await pool3.end();
    }

    // Mid-session return to /course offers only the remaining question
    await page.goto('/course');
    const midPrimary = page.getByTestId('course-home-primary-action');
    await expect(midPrimary).toHaveAttribute('data-priority-kind', 'recall_questions');
    await expect(midPrimary).toContainText('Worth another look');
    await expect(midPrimary).toContainText('1 question from an earlier lesson');
    await expect(page.getByTestId('primary-action-cta')).toHaveText('Answer 1 question');

    // Return to /questions, answer Q2 right, finish -> exact End screen copy
    await page.goto('/questions');
    await expect(page.getByTestId('questions-header-title')).toHaveText(
      'Questions from earlier lessons'
    );
    const qProgress = await page.getByTestId('quiz-progress-indicator').innerText();
    if (qProgress.includes('Question 1 of 2')) {
      await page.getByTestId('quiz-next-button').click();
    }
    const q2Card = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
    await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 2 of 2');
    await q2Card
      .locator('[data-testid^="concept-check-option-"]')
      .filter({ hasText: /clear boundary/i })
      .click();
    await q2Card.getByTestId('concept-check-submit').click();
    await expect(q2Card.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('quiz-missed-step-callout')).toHaveCount(0);

    await assertCompactLessonNavigation(page, 'quiz-navigation', isMobile);
    await page.getByTestId('quiz-finish-button').click();
    const endScreen = page.getByTestId('lesson-end-screen');
    await expect(endScreen).toBeVisible({ timeout: 15_000 });
    await expect(endScreen).toContainText('Done for today');
    await expect(page.getByTestId('lesson-quiz-score')).toHaveText('You got 1 out of 2');
    await expect(endScreen).toContainText('The one you missed comes back tomorrow.');
    await expect(page.getByTestId('lesson-end-next-cta')).toHaveText('Back to course');
    if (isMobile) {
      await expect(page.getByTestId('open-tutor-sheet-button')).toBeVisible();
    } else {
      await expect(page.getByTestId('lesson-bottom-bar')).toBeHidden();
    }
    await expect(page.getByTestId('lesson-quiz-retake-button')).toHaveCount(0);
    await expect(page.getByTestId('lesson-end-uncovered-steps')).toHaveCount(0);
    await expect(page.getByTestId('end-missed-step-link-0')).toHaveText('Open the step');

    // Reloading /questions on the same day keeps showing the End screen
    await page.reload();
    await expect(page.getByTestId('lesson-end-screen')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('lesson-quiz-score')).toHaveText('You got 1 out of 2');
  });

  test('/questions redirects to /course when nothing is due or while a test is running', async ({
    page,
  }) => {
    const uid = `wos_e2e_r184_redir_${Date.now()}`;
    await configureAdapter(page, DAY_2_ISO);
    await page.clock.setFixedTime(new Date(DAY_2_ISO));
    const { learnerId } = await signInLearner(page, uid);

    // 1. Nothing due -> /course
    await page.goto('/questions');
    await page.waitForURL('**/course', { timeout: 15_000 });

    // 2. Active Topic Test running -> /course even with due recall items
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(
        `INSERT INTO recall_items (
           id, learner_id, target_key, lesson_id, beat_id, preferred_quiz_asset_id,
           source_kind, stage, due_local_date, queued_at, created_at, updated_at
         )
         VALUES
           ($1, $2, 'topic-1-1-lesson-1::beat_1_route_flow::asset_ll_d1_quiz_1', 'topic-1-1-lesson-1', 'beat_1_route_flow', 'asset_ll_d1_quiz_1', 'missed', 'pending_first', '2026-06-16', '2026-06-15T14:00:00.000Z', $3, $3)`,
        [`ri_e2e_lock_${Date.now()}`, learnerId, DAY_1_ISO]
      );
    } finally {
      await pool.end();
    }

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });

    await page.goto('/questions');
    await page.waitForURL('**/course', { timeout: 15_000 });
  });
});
