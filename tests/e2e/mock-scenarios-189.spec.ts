import { expect, test, type Locator, type Page } from '@playwright/test';
import { Pool } from 'pg';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
  type ItemKeyMeta,
} from '../mocks/mock-fixture';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-scenarios-189-v1';
const E2E_NAMESPACE = 'ns-e2e-scenarios-189-v1';

const LESSON_TOPICS = [
  { lessonId: 'topic-1-1-lesson-1', testFormId: 'tt-1-1-end' },
  { lessonId: 'topic-2-1-lesson-1', testFormId: 'tt-2-1-end' },
  { lessonId: 'topic-3-1-lesson-1', testFormId: 'tt-3-1-end' },
  { lessonId: 'topic-4-1-lesson-1', testFormId: 'tt-4-1-end' },
  { lessonId: 'topic-5-1-lesson-1', testFormId: 'tt-5-1-end' },
] as const;

async function signInLearner(page: Page, workosUserId: string): Promise<{ learnerId: string }> {
  await page.goto('/');
  const payload = await page.evaluate(async (uid) => {
    const res = await fetch('/auth/test-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workosUserId: uid,
        email: `${uid}@example.com`,
      }),
    });
    if (!res.ok) {
      throw new Error(`test-session failed: ${res.status}`);
    }
    return (await res.json()) as { learnerId: string };
  }, workosUserId);
  return payload;
}

async function submitAssessmentAllCorrectViaApi(
  page: Page,
  formId: string,
  answerKeys: Map<string, ItemKeyMeta>
): Promise<string> {
  const keyRecord: Record<string, string> = {};
  for (const [itemId, meta] of answerKeys.entries()) {
    keyRecord[itemId] = meta.correctOptionId;
  }

  return page.evaluate(
    async ({ targetFormId, keys }) => {
      const startRes = await fetch(`/api/assessments/${encodeURIComponent(targetFormId)}/start`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' }),
      });
      if (!startRes.ok) {
        throw new Error(`start ${targetFormId} failed: ${startRes.status}`);
      }
      const { attemptId } = (await startRes.json()) as { attemptId: string };

      const getRes = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}`, {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!getRes.ok) {
        throw new Error(`get attempt ${attemptId} failed: ${getRes.status}`);
      }
      const detail = (await getRes.json()) as {
        items: Array<{ itemPosition: number; itemId: string }>;
      };

      for (const item of detail.items) {
        const correctOptionId = keys[item.itemId];
        if (!correctOptionId) {
          throw new Error(`missing answer key for ${item.itemId}`);
        }
        const putRes = await fetch(
          `/api/attempts/${encodeURIComponent(attemptId)}/responses/${item.itemPosition}`,
          {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              selectedOptionId: correctOptionId,
              flagged: false,
              sequenceRev: 1,
            }),
          }
        );
        if (!putRes.ok) {
          throw new Error(
            `save ${attemptId} pos ${item.itemPosition} failed: ${putRes.status}`
          );
        }
      }

      const submitRes = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}/submit`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (!submitRes.ok) {
        throw new Error(`submit ${attemptId} failed: ${submitRes.status}`);
      }

      return attemptId;
    },
    { targetFormId: formId, keys: keyRecord }
  );
}

async function masterAllDomainsAndLessons(
  page: Page,
  learnerId: string,
  answerKeys: Map<string, ItemKeyMeta>
): Promise<void> {
  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    for (const topic of LESSON_TOPICS) {
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, completed_at, updated_at, last_worked_at
         ) VALUES ($1, $2, 'completed', 0, 1, '[0]', now(), now(), now())
         ON CONFLICT (learner_id, lesson_id) DO UPDATE
            SET status = 'completed',
                completed_at = COALESCE(lesson_progress.completed_at, now()),
                updated_at = now()`,
        [learnerId, topic.lessonId]
      );
    }
  } finally {
    await pool.end();
  }

  for (const topic of LESSON_TOPICS) {
    await submitAssessmentAllCorrectViaApi(page, topic.testFormId, answerKeys);
  }
}

async function assertPlainGreyScenarioLine(locator: Locator, expectedText: string): Promise<void> {
  await expect(locator).toBeVisible();
  await expect(locator).toHaveText(expectedText);

  const inspection = await locator.evaluate((el) => {
    const className = el.className;
    const childElements = el.querySelectorAll('*').length;
    const style = window.getComputedStyle(el);
    return {
      className,
      childElements,
      backgroundColor: style.backgroundColor,
      borderTopWidth: style.borderTopWidth,
    };
  });

  expect(inspection.className).toContain('text-note');
  expect(inspection.className).toContain('text-ink-faint');
  expect(inspection.childElements).toBe(0);
  expect(inspection.backgroundColor).toBe('rgba(0, 0, 0, 0)');
  expect(inspection.borderTopWidth).toBe('0px');
}

async function assertSingleLineText(locator: Locator, label: string): Promise<void> {
  const metrics = await locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5;
    const range = document.createRange();
    range.selectNodeContents(el);
    const lineTops = new Set(
      Array.from(range.getClientRects())
        .filter((r) => r.width > 0.5 && r.height > 0.5)
        .map((r) => Math.round(r.top))
    );
    return {
      height: rect.height,
      lineHeight,
      lineCount: lineTops.size,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      text: el.textContent?.trim() ?? '',
    };
  });

  expect(
    metrics.lineCount,
    `${label} wrapped onto ${metrics.lineCount} lines: "${metrics.text}"`
  ).toBe(1);
  expect(
    metrics.height,
    `${label} height (${metrics.height}px) exceeds one line (${metrics.lineHeight}px): "${metrics.text}"`
  ).toBeLessThanOrEqual(metrics.lineHeight + 3);
  expect(
    metrics.scrollWidth,
    `${label} overflows horizontally (${metrics.scrollWidth}px > ${metrics.clientWidth}px)`
  ).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

test.describe('Issue #189 — Named Mock Exam Scenarios, New-for-You Markers & Suggestion Agreement', () => {
  let answerKeys: Map<string, ItemKeyMeta>;

  test.beforeAll(async () => {
    await seedFullMockExamCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      activate: true,
    });
    answerKeys = await loadReleaseAnswerKeys(TEST_DB_URL, E2E_RELEASE_ID);
  });

  test.afterAll(async () => {
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(`DELETE FROM learners WHERE workos_user_id LIKE 'wos_e2e_189_%'`);
    } finally {
      await pool.end();
    }
  });

  test('verifies plain-text scenario names, abandon invariance, runner/results labels, Mock 1 -> Mock 2 suggestion agreement, and all-6 practiced reset', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobile = testInfo.project.name === 'mobile-390';
    const uid = `wos_e2e_189_lifecycle_${testInfo.project.name}_${Date.now()}`;
    const { learnerId } = await signInLearner(page, uid);
    await masterAllDomainsAndLessons(page, learnerId, answerKeys);

    // 1. Before any mock is submitted: 4 plain-text named scenarios per card, NO "(new for you)"
    await page.goto('/mocks');
    await expect(page.getByTestId('mock-exams-index-view')).toBeVisible();
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Open mock exam 1');
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-1'
    );
    await expect(page.getByTestId('mocks-index-nothing-starts-note')).toHaveText(
      'Nothing starts until you press Start.'
    );
    await expect(page.getByTestId('mock-exams-index-view')).not.toContainText(/new for you/i);

    await assertPlainGreyScenarioLine(
      page.getByTestId('mock-index-scenarios-mock-exam-1'),
      'Customer support · Multi-agent research · Claude Code in CI · Data extraction'
    );
    await assertPlainGreyScenarioLine(
      page.getByTestId('mock-index-scenarios-mock-exam-2'),
      'Customer support · Code generation · Developer productivity · Data extraction'
    );
    await assertPlainGreyScenarioLine(
      page.getByTestId('mock-index-scenarios-mock-exam-3'),
      'Multi-agent research · Developer productivity · Code generation · Claude Code in CI'
    );
    await assertPlainGreyScenarioLine(
      page.getByTestId('mock-index-scenarios-mock-exam-4'),
      'Customer support · Developer productivity · Claude Code in CI · Data extraction'
    );

    // Course home & About the exam agree on Mock exam 1 before any submission
    await page.goto('/course');
    await expect(page.getByTestId('primary-action-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-1'
    );
    await page.goto('/course/overview');
    await expect(page.getByTestId('overview-primary-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-1'
    );
    await expect(page.getByTestId('overview-primary-headline')).toHaveText('Next: Mock exam 1');

    // 2. Mock Exam start page stays unchanged (no scenario list or "new for you")
    await page.goto('/mocks/mock-exam-1');
    await expect(page.getByTestId('mock-briefing-view')).toBeVisible();
    await expect(page.getByTestId('mock-briefing-view')).not.toContainText(/new for you/i);
    await expect(page.getByTestId('mock-briefing-view')).not.toContainText('Customer support');

    // 3. Start Mock Exam 1 -> active runner shows short scenario name ONLY in the small line above scenario title
    await page.getByTestId('start-mock-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 15_000 });
    const firstRunAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible();
    await expect(page.getByTestId('mock-timer-display')).toBeVisible();

    if (isMobile) {
      await page.getByTestId('mock-mobile-tab-scenario').click();
    }
    await expect(page.getByTestId('mock-scenario-header-label')).toHaveText(
      'Scenario 1 of 4 · Customer support'
    );
    await expect(page.locator('#scenario-brief-heading')).not.toContainText('Customer support');
    await expect(page.locator('header')).toContainText('Scenario 1 of 4 · Without the Tutor');
    await expect(page.locator('header')).not.toContainText('Customer support');
    if (isMobile) {
      await page.getByTestId('mock-mobile-tab-question').click();
    }
    await expect(page.getByTestId('active-question-panel')).toContainText(
      'Scenario 1 · Item 1 of 15'
    );
    await expect(page.getByTestId('active-question-panel')).not.toContainText('Customer support');
    await expect(page.getByTestId('question-navigator')).not.toContainText('Customer support');

    // Jumping to Scenario 2 (item 16, index 15) updates the scenario header short name
    await page.getByTestId('nav-item-15').click();
    if (isMobile) {
      await page.getByTestId('mock-mobile-tab-scenario').click();
    }
    await expect(page.getByTestId('mock-scenario-header-label')).toHaveText(
      'Scenario 2 of 4 · Multi-agent research'
    );

    // 4. While a Mock Exam is running: reassurance line is hidden and no scenarios are marked practiced
    await page.goto('/mocks');
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Resume mock exam');
    await expect(page.getByTestId('mocks-index-nothing-starts-note')).toHaveCount(0);
    await expect(page.getByTestId('mock-exams-index-view')).not.toContainText(/new for you/i);

    // 5. Abandon Mock Exam 1 -> changes NEITHER "new for you" NOR the suggestion across all 3 pages
    const abandonStatus = await page.evaluate(async (id) => {
      const res = await fetch(`/api/attempts/${encodeURIComponent(id)}/abandon`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      });
      return res.status;
    }, firstRunAttemptId);
    expect(abandonStatus).toBe(200);

    await page.goto('/mocks');
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Open mock exam 1');
    await expect(page.getByTestId('mocks-index-nothing-starts-note')).toHaveText(
      'Nothing starts until you press Start.'
    );
    await expect(page.getByTestId('mock-exams-index-view')).not.toContainText(/new for you/i);

    // 6. Submit Mock Exam 1 (all 60 items correct so no review flags preempt Course Home)
    const mock1AttemptId = await submitAssessmentAllCorrectViaApi(page, 'mock-exam-1', answerKeys);

    // 7. Mock Exam results page: short names on filter buttons & question items, All Scenarios (60) unchanged
    await page.goto(`/attempts/${encodeURIComponent(mock1AttemptId)}/results`);
    await expect(page.getByTestId('mock-exam-results-view')).toBeVisible();
    await expect(page.getByTestId('results-scenario-all')).toHaveText('All Scenarios (60)');
    await expect(page.getByTestId('results-scenario-mock1_s1')).toHaveText(
      'Customer support (15/15)'
    );
    await expect(page.getByTestId('results-scenario-mock1_s2')).toHaveText(
      'Multi-agent research (15/15)'
    );
    await expect(page.getByTestId('results-scenario-mock1_s3')).toHaveText(
      'Claude Code in CI (15/15)'
    );
    await expect(page.getByTestId('results-scenario-mock1_s4')).toHaveText(
      'Data extraction (15/15)'
    );

    await page.getByTestId('results-filter-all').click();
    await expect(page.getByTestId('results-item-toggle-0')).toContainText(
      /Question 1\s*·\s*Customer support/
    );
    await expect(page.getByTestId('results-item-toggle-0')).not.toContainText('Scenario 1');

    await page.getByTestId('results-scenario-mock1_s2').click();
    await expect(page.getByTestId('results-item-toggle-15')).toContainText(
      /Question 16\s*·\s*Multi-agent research/
    );

    // 8. /mocks after Mock Exam 1 submitted:
    //    - Mock 1 scenario line sits ABOVE "Scores by exam area"
    //    - Unpracticed scenarios (Code generation, Developer productivity) marked "(new for you)" in plain grey text
    //    - Main button, highlighted card, and reassurance line point to Mock exam 2 (2 new scenarios)
    await page.goto('/mocks');
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Open mock exam 2');
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-2'
    );
    await expect(page.getByTestId('mocks-index-nothing-starts-note')).toHaveText(
      "Nothing starts until you press Start. Mock exam 2 has 2 scenarios you haven't practiced yet."
    );
    await expect(page.getByTestId('mock-index-card-mock-exam-2')).toHaveAttribute(
      'data-suggested',
      'true'
    );
    await expect(page.getByTestId('mock-index-card-mock-exam-3')).not.toHaveAttribute(
      'data-suggested',
      'true'
    );

    await assertPlainGreyScenarioLine(
      page.getByTestId('mock-index-scenarios-mock-exam-1'),
      'Customer support · Multi-agent research · Claude Code in CI · Data extraction'
    );
    await assertPlainGreyScenarioLine(
      page.getByTestId('mock-index-scenarios-mock-exam-2'),
      'Customer support · Code generation (new for you) · Developer productivity (new for you) · Data extraction'
    );
    await assertPlainGreyScenarioLine(
      page.getByTestId('mock-index-scenarios-mock-exam-3'),
      'Multi-agent research · Developer productivity (new for you) · Code generation (new for you) · Claude Code in CI'
    );
    await assertPlainGreyScenarioLine(
      page.getByTestId('mock-index-scenarios-mock-exam-4'),
      'Customer support · Developer productivity (new for you) · Claude Code in CI · Data extraction'
    );

    const mock1ScenarioBox = await page
      .getByTestId('mock-index-scenarios-mock-exam-1')
      .boundingBox();
    const mock1AreaScoresBox = await page
      .getByTestId('mock-index-area-scores-mock-exam-1')
      .boundingBox();
    expect(mock1ScenarioBox).not.toBeNull();
    expect(mock1AreaScoresBox).not.toBeNull();
    expect(mock1ScenarioBox!.y + mock1ScenarioBox!.height).toBeLessThanOrEqual(
      mock1AreaScoresBox!.y + 1
    );

    // Course home & About the exam agree on Mock exam 2
    await page.goto('/course');
    await expect(page.getByTestId('primary-action-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-2'
    );
    await expect(page.getByTestId('course-home-primary-action')).toContainText('Mock exam 2');

    await page.goto('/course/overview');
    await expect(page.getByTestId('overview-primary-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-2'
    );
    await expect(page.getByTestId('overview-primary-headline')).toHaveText('Next: Mock exam 2');

    // 9. Submit Mock Exam 2 -> all 6 scenarios practiced: no "(new for you)", base reassurance line returns
    await submitAssessmentAllCorrectViaApi(page, 'mock-exam-2', answerKeys);

    await page.goto('/mocks');
    await expect(page.getByTestId('mock-exams-index-view')).not.toContainText(/new for you/i);
    await expect(page.getByTestId('mocks-index-nothing-starts-note')).toHaveText(
      'Nothing starts until you press Start.'
    );
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Open mock exam 3');

    await page.goto('/course');
    await expect(page.getByTestId('primary-action-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-3'
    );
    await page.goto('/course/overview');
    await expect(page.getByTestId('overview-primary-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-3'
    );
  });

  test('after only Mock Exam 4, Mock Exams, Course home, and About the exam all suggest Mock Exam 3, and singular "1 scenario" copy appears when one remains', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const uid = `wos_e2e_189_mock4_${testInfo.project.name}_${Date.now()}`;
    const { learnerId } = await signInLearner(page, uid);
    await masterAllDomainsAndLessons(page, learnerId, answerKeys);

    // Submit only Mock Exam 4 (A1, A4, A5, A6) -> A2 and A3 unpracticed -> Mock Exam 3 has BOTH (2 new)
    await submitAssessmentAllCorrectViaApi(page, 'mock-exam-4', answerKeys);

    await page.goto('/mocks');
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Open mock exam 3');
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-3'
    );
    await expect(page.getByTestId('mock-index-card-mock-exam-3')).toHaveAttribute(
      'data-suggested',
      'true'
    );
    await expect(page.getByTestId('mock-index-card-mock-exam-1')).not.toHaveAttribute(
      'data-suggested',
      'true'
    );
    await expect(page.getByTestId('mock-index-card-mock-exam-2')).not.toHaveAttribute(
      'data-suggested',
      'true'
    );
    await expect(page.getByTestId('mocks-index-nothing-starts-note')).toHaveText(
      "Nothing starts until you press Start. Mock exam 3 has 2 scenarios you haven't practiced yet."
    );
    await assertPlainGreyScenarioLine(
      page.getByTestId('mock-index-scenarios-mock-exam-3'),
      'Multi-agent research (new for you) · Developer productivity · Code generation (new for you) · Claude Code in CI'
    );

    await page.goto('/course');
    await expect(page.getByTestId('primary-action-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-3'
    );
    await expect(page.getByTestId('course-home-primary-action')).toContainText('Mock exam 3');

    await page.goto('/course/overview');
    await expect(page.getByTestId('overview-primary-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-3'
    );
    await expect(page.getByTestId('overview-primary-headline')).toHaveText('Next: Mock exam 3');

    // Submit Mock Exam 1 (A1, A3, A5, A6) -> only A2 (Code generation) left -> singular "1 scenario" on Mock Exam 2
    await submitAssessmentAllCorrectViaApi(page, 'mock-exam-1', answerKeys);

    await page.goto('/mocks');
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Open mock exam 2');
    await expect(page.getByTestId('mocks-index-nothing-starts-note')).toHaveText(
      "Nothing starts until you press Start. Mock exam 2 has 1 scenario you haven't practiced yet."
    );
  });

  test('@desktop-only keeps every card scenario line on one line and all results filter buttons on one row at 1512x850 and 1728x990', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const uid = `wos_e2e_189_geometry_${Date.now()}`;
    await signInLearner(page, uid);

    const viewports = [
      { id: '1512x850', width: 1512, height: 850 },
      { id: '1728x990', width: 1728, height: 990 },
    ] as const;

    // 1. Before submission: all 4 cards fit on one line at both viewports
    await page.goto('/mocks');
    await expect(page.getByTestId('mock-exams-index-view')).toBeVisible();
    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => document.fonts.ready);
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth, `Horizontal overflow on /mocks at ${vp.id}`).toBeLessThanOrEqual(
        vp.width + 1
      );
      for (const id of ['mock-exam-1', 'mock-exam-2', 'mock-exam-3', 'mock-exam-4']) {
        await assertSingleLineText(
          page.getByTestId(`mock-index-scenarios-${id}`),
          `unsubmitted ${id} scenario line at ${vp.id}`
        );
      }
    }

    // 2. After Mock Exam 1 submitted (2 "(new for you)" markers on Mock 2 & Mock 3):
    //    every card scenario line STILL fits on one line at both 1512x850 and 1728x990
    const mock1AttemptId = await submitAssessmentAllCorrectViaApi(page, 'mock-exam-1', answerKeys);

    await page.goto('/mocks');
    await expect(page.getByTestId('mock-index-scenarios-mock-exam-2')).toContainText(
      '(new for you)'
    );
    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => document.fonts.ready);
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(
        scrollWidth,
        `Horizontal overflow on /mocks (post-Mock-1) at ${vp.id}`
      ).toBeLessThanOrEqual(vp.width + 1);
      for (const id of ['mock-exam-1', 'mock-exam-2', 'mock-exam-3', 'mock-exam-4']) {
        await assertSingleLineText(
          page.getByTestId(`mock-index-scenarios-${id}`),
          `post-Mock-1 ${id} scenario line at ${vp.id}`
        );
      }
    }

    // 3. On Mock Exam results (including Mock 3 which has the longest 4 scenario names):
    //    all 5 scenario filter buttons stay on ONE single horizontal row at both 1512x850 and 1728x990
    const mock3AttemptId = await submitAssessmentAllCorrectViaApi(page, 'mock-exam-3', answerKeys);

    for (const [label, attemptId] of [
      ['mock-exam-1', mock1AttemptId],
      ['mock-exam-3', mock3AttemptId],
    ] as const) {
      await page.goto(`/attempts/${encodeURIComponent(attemptId)}/results`);
      await expect(page.getByTestId('results-scenario-filter')).toBeVisible();
      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.evaluate(() => document.fonts.ready);
        const buttonTops = await page
          .getByTestId('results-scenario-filter')
          .locator('button')
          .evaluateAll((buttons) =>
            buttons.map((b) => ({
              text: b.textContent?.trim() ?? '',
              top: Math.round(b.getBoundingClientRect().top),
              bottom: Math.round(b.getBoundingClientRect().bottom),
            }))
          );
        expect(buttonTops).toHaveLength(5);
        const firstTop = buttonTops[0].top;
        for (const btn of buttonTops) {
          expect(
            Math.abs(btn.top - firstTop),
            `${label} results filter button "${btn.text}" wrapped onto a second row at ${vp.id} (tops: ${JSON.stringify(buttonTops)})`
          ).toBeLessThanOrEqual(2);
        }
      }
    }
  });
});
