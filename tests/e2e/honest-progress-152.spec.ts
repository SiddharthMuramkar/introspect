import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { seedFullMockExamCourseRelease } from '../mocks/mock-fixture';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const QUIZ_RELEASE_ID = `rel-e2e-t152-quiz-${Date.now()}`;
const QUIZ_NAMESPACE = 'ns-e2e-t152-quiz-v1';
const MOCK_RELEASE_ID = `rel-e2e-t152-mocks-${Date.now()}`;
const MOCK_NAMESPACE = 'ns-e2e-t152-mocks-v1';

// Real Lesson 1.1.1 quiz option keys from public content/assets/domain-1/asset_d1_t1_l1_quiz_*.yaml
const L1_Q1_CORRECT = 'opt_v3p9k6w4'; // covers beat_2 (Step 2)
const L1_Q1_WRONG = 'opt_q7m4n2x8';
const L1_Q2_CORRECT = 'opt_j4v7b6q3'; // covers beat_3 (Step 3)
const L1_Q2_WRONG = 'opt_m6x3p9r5';
const L1_Q3_CORRECT = 'opt_w9f3k7m2'; // covers beat_4 (Step 4)
const L1_Q3_WRONG = 'opt_r5t8b4n6';

async function authenticateLearner(page: Page, workosUserId: string): Promise<void> {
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

async function createQuizAndTopicTestFixture(): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-t152-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });

  const syllabusPath = path.join(dir, 'syllabus.yaml');
  const syllabus = parseYaml(await fs.readFile(syllabusPath, 'utf8')) as {
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
  };
  syllabus.task_statements.unshift({
    task_statement_id: '1.1',
    domain_id: 'd1',
    title: 'Design and implement agentic loops for autonomous task execution',
    description: 'Model-driven tool loops branching on stop_reason.',
    exam_guide_version: '1.2',
    is_v1_2_addition: false,
    display_order: 1,
  });
  syllabus.topics.unshift({
    topic_id: 'topic-1-1',
    domain_id: 'd1',
    title: 'Topic 1.1: Agentic Loop Architecture',
    learner_title: 'How agent loops work',
    summary: 'How Claude asks for tools and decides when to stop.',
    task_statement_ids: ['1.1'],
    display_order: 1,
  });
  await fs.writeFile(syllabusPath, stringifyYaml(syllabus), 'utf8');

  const lesson111Raw = parseYaml(
    await fs.readFile(
      path.join(PUBLIC_CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-1.yaml'),
      'utf8'
    )
  ) as Record<string, unknown>;
  if (Array.isArray(lesson111Raw.teaching_beats)) {
    for (const beat of lesson111Raw.teaching_beats as Array<Record<string, unknown>>) {
      delete beat.another_way_simulators;
    }
  }
  await fs.writeFile(
    path.join(dir, 'lessons/topic-1-1-lesson-1.yaml'),
    stringifyYaml(lesson111Raw),
    'utf8'
  );
  for (const file of [
    'asset_d1_t1_l1_loop_arch.yaml',
    'asset_d1_t1_l1_stop_reason_check.yaml',
    'asset_d1_t1_l1_limit_check.yaml',
    'asset_d1_t1_l1_quiz_1.yaml',
    'asset_d1_t1_l1_quiz_2.yaml',
    'asset_d1_t1_l1_quiz_3.yaml',
  ]) {
    await fs.copyFile(
      path.join(PUBLIC_CONTENT_DIR, 'assets/domain-1', file),
      path.join(dir, 'assets', file)
    );
  }

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    lessons: string[];
    widget_assets: string[];
    topic_tests: string[];
  };
  manifest.lessons.unshift('lessons/topic-1-1-lesson-1.yaml');
  manifest.widget_assets.unshift(
    'assets/asset_d1_t1_l1_loop_arch.yaml',
    'assets/asset_d1_t1_l1_stop_reason_check.yaml',
    'assets/asset_d1_t1_l1_limit_check.yaml',
    'assets/asset_d1_t1_l1_quiz_1.yaml',
    'assets/asset_d1_t1_l1_quiz_2.yaml',
    'assets/asset_d1_t1_l1_quiz_3.yaml'
  );
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const bundle = loaded.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1')!;
  const lessonHash = computeLessonBundleSha256(
    bundle.lesson as unknown as Record<string, unknown>,
    bundle.assets.map((a) => a.asset)
  );
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    approvals: Array<Record<string, unknown>>;
  };
  approvals.approvals.push({
    target_type: 'lesson',
    target_id: 'topic-1-1-lesson-1',
    content_sha256: lessonHash,
    approved_by: 'e2e-152@introspect.test',
    approved_at: '2026-12-27T00:00:00Z',
    adjudications: [],
  });
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

test.describe('Ticket #152 — Tell the Learner honestly how far they are', () => {
  test.describe.configure({ mode: 'serial' });

  test('Parts 1, 2, 3 & 4: Lesson end uncovered Steps + links, Step 4 "See your quiz result" across reload, Lesson row "Review" + lowest missed Step + retake lifecycle, and failed Topic Test most-missed Step CTA across Results/Topic/Course/About + practice run isolation', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.setTimeout(120_000);
    if (!isMobile) {
      await page.setViewportSize({ width: 1512, height: 850 });
    }

    const fixture = await createQuizAndTopicTestFixture();
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await publishRelease({
        dir: fixture.dir,
        releaseId: QUIZ_RELEASE_ID,
        namespace: QUIZ_NAMESPACE,
        databaseUrl: TEST_DB_URL,
        releaseProfile: 'fixture_slice',
        requireApprovals: false,
        actor: 'e2e-152',
      });
      await activateRelease({
        releaseId: QUIZ_RELEASE_ID,
        namespace: QUIZ_NAMESPACE,
        databaseUrl: TEST_DB_URL,
        releaseProfile: 'fixture_slice',
        actor: 'e2e-152',
      });

      const learnerKey = `wos_e2e_t152_main_${testInfo.project.name}_${Date.now()}`;
      await authenticateLearner(page, learnerKey);

      // --- Part 1 & Part 2: Lesson 1.1.1 (4 steps; quiz covers Steps 2, 3, 4; Step 1 uncovered) ---
      await page.goto('/lessons/topic-1-1-lesson-1');
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4', {
        timeout: 20_000,
      });

      // Jump to Step 4 -> Take the quiz
      await page.getByTestId('step-indicator').click();
      await page.getByTestId('step-menu-item-3').click();
      await expect(page.getByTestId('take-quiz-button')).toHaveText('Take the quiz');
      await page.getByTestId('take-quiz-button').click();

      // Answer 3 of 3 right
      await page.getByTestId(`concept-check-option-${L1_Q1_CORRECT}`).click();
      await page.getByTestId('concept-check-submit').click();
      await page.waitForTimeout(550);
      await page.getByTestId('quiz-next-button').click();

      await page.getByTestId(`concept-check-option-${L1_Q2_CORRECT}`).click();
      await page.getByTestId('concept-check-submit').click();
      await page.waitForTimeout(550);
      await page.getByTestId('quiz-next-button').click();

      await page.getByTestId(`concept-check-option-${L1_Q3_CORRECT}`).click();
      await page.getByTestId('concept-check-submit').click();
      await page.waitForTimeout(550);
      await page.getByTestId('quiz-finish-button').click();

      const endScreen = page.getByTestId('lesson-end-screen');
      await expect(endScreen).toBeVisible({ timeout: 15_000 });
      await expect(endScreen).not.toContainText('Everything from this lesson stuck');
      await expect(endScreen).toContainText(
        "Nice work. The quiz covered Steps 1, 2 and 3. Step 4 wasn't in it."
      );

      // Clicking "Step 4" link opens Step 4
      await page.getByTestId('end-uncovered-step-link-4').click();
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');

      // On Step 4, RELOAD page -> button says "See your quiz result" and opens end screen with 3 out of 3!
      await expect(page.getByTestId('take-quiz-button')).toHaveText('See your quiz result');
      await page.reload();
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4', {
        timeout: 15_000,
      });
      await expect(page.getByTestId('take-quiz-button')).toHaveText('See your quiz result');
      await page.getByTestId('take-quiz-button').click();
      await expect(endScreen).toBeVisible();
      await expect(page.getByTestId('lesson-quiz-score')).toContainText('You got 3 out of 3');

      // --- Part 3: Retake and get 1 of 3 (miss Q1 [Step 2] & Q2 [Step 3], get Q3 [Step 1] right) -> "Review" + lowest missed Step (Step 2) ---
      await page.getByTestId('lesson-quiz-retake-button').click();
      await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible();

      // While unfinished retake is active, Step 4 button says "Take the quiz"
      await page.waitForTimeout(550);
      await page.getByTestId('quiz-back-to-step-button').click();
      await expect(page.getByTestId('take-quiz-button')).toHaveText('Take the quiz');
      await page.waitForTimeout(550);
      await page.getByTestId('take-quiz-button').click();

      // Answer Q1 WRONG (Step 2), Q2 WRONG (Step 3), Q3 RIGHT (Step 1) -> 1 of 3 right, lowest missed = Step 2!
      await page.getByTestId(`concept-check-option-${L1_Q1_WRONG}`).click();
      await page.getByTestId('concept-check-submit').click();
      await page.waitForTimeout(550);
      await page.getByTestId('quiz-next-button').click();

      await page.getByTestId(`concept-check-option-${L1_Q2_WRONG}`).click();
      await page.getByTestId('concept-check-submit').click();
      await page.waitForTimeout(550);
      await page.getByTestId('quiz-next-button').click();

      await page.getByTestId(`concept-check-option-${L1_Q3_CORRECT}`).click();
      await page.getByTestId('concept-check-submit').click();
      await page.waitForTimeout(550);
      await page.getByTestId('quiz-finish-button').click();

      await expect(page.getByTestId('lesson-quiz-score')).toContainText('You got 1 out of 3');
      await expect(page.getByTestId('lesson-end-uncovered-steps')).toContainText(
        "Step 4 wasn't in the quiz."
      );

      // Course page and Topic page show "Review" left of tick and clicking opens Step 2 (lowest missed!)
      await page.goto('/course');
      await expect(page.getByTestId('lesson-review-flag-topic-1-1-lesson-1')).toHaveText('Review');
      await expect(page.getByTestId('course-lesson-link-topic-1-1-lesson-1')).toHaveAttribute(
        'href',
        '/lessons/topic-1-1-lesson-1?step=2'
      );

      await page.goto('/topics/topic-1-1');
      await expect(page.getByTestId('lesson-review-flag-topic-1-1-lesson-1')).toHaveText('Review');
      await page.getByTestId('topic-lesson-link-topic-1-1-lesson-1').click();
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4', {
        timeout: 15_000,
      });

      // Start an unfinished retake (answer 1 right, don't finish) -> "Review" MUST stay!
      await page.getByTestId('step-indicator').click();
      await page.getByTestId('step-menu-item-3').click();
      await page.getByTestId('take-quiz-button').click(); // See your quiz result
      await page.getByTestId('lesson-quiz-retake-button').click();
      await page.getByTestId(`concept-check-option-${L1_Q1_CORRECT}`).click();
      await page.getByTestId('concept-check-submit').click();

      await page.goto('/topics/topic-1-1');
      await expect(page.getByTestId('lesson-review-flag-topic-1-1-lesson-1')).toHaveText('Review');

      // Finish the retake with 2 of 3 right -> "Review" disappears!
      await page.goto('/lessons/topic-1-1-lesson-1');
      await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('quiz-dot-1').click();
      await page.getByTestId(`concept-check-option-${L1_Q2_CORRECT}`).click();
      await page.getByTestId('concept-check-submit').click();
      await page.waitForTimeout(550);
      await page.getByTestId('quiz-next-button').click();
      await page.getByTestId(`concept-check-option-${L1_Q3_WRONG}`).click();
      await page.getByTestId('concept-check-submit').click();
      await page.waitForTimeout(550);
      await page.getByTestId('quiz-finish-button').click();
      await expect(page.getByTestId('lesson-quiz-score')).toContainText('You got 2 out of 3');

      await page.goto('/topics/topic-1-1');
      await expect(page.getByTestId('lesson-review-flag-topic-1-1-lesson-1')).toHaveCount(0);

      // --- Part 4: Failed Topic Test < 80% + practice run isolation + unfinished Lesson priority ---
      // Seed topic-1-3 lessons completed & map tt-1-3-end items to specific steps of topic-1-3-lesson-3
      const lrnRow = await pool.query<{ id: string }>(
        `SELECT id FROM learners WHERE workos_user_id = $1`,
        [learnerKey]
      );
      const learnerId = lrnRow.rows[0].id;
      const t13Lessons = await pool.query<{ lesson_id: string }>(
        `SELECT lesson_id FROM lessons WHERE content_release_id = $1 AND topic_id = 'topic-1-3'`,
        [QUIZ_RELEASE_ID]
      );
      for (const l of t13Lessons.rows) {
        await pool.query(
          `INSERT INTO lesson_progress (learner_id, lesson_id, status, current_beat_index, total_beats, completed_beats_json, completed_at)
           VALUES ($1, $2, 'completed', 3, 4, '[0,1,2,3]', now())
           ON CONFLICT (learner_id, lesson_id) DO UPDATE SET status = 'completed'`,
          [learnerId, l.lesson_id]
        );
      }

      const ttItems = await pool.query<{ item_id: string; correct_option_id: string }>(
        `SELECT fi.item_id, ik.correct_option_id
           FROM form_items fi
           JOIN item_keys ik ON ik.content_release_id = fi.content_release_id AND ik.item_id = fi.item_id
          WHERE fi.content_release_id = $1 AND fi.form_id = 'tt-1-3-end'
          ORDER BY fi.display_order ASC`,
        [QUIZ_RELEASE_ID]
      );
      const lesson133 = await pool.query<{
        blueprint_json: {
          teaching_beats: Array<{ beat_id: string; learner?: { title?: string }; title?: string }>;
        };
      }>(
        `SELECT blueprint_json FROM lessons WHERE content_release_id = $1 AND lesson_id = 'topic-1-3-lesson-3'`,
        [QUIZ_RELEASE_ID]
      );
      const beats133 = lesson133.rows[0].blueprint_json.teaching_beats;
      const step1Beat = beats133[0];
      const step3Beat = beats133[2];
      const step1Title = step1Beat.learner?.title || step1Beat.title || 'Step 1';
      const step3Title = step3Beat.learner?.title || step3Beat.title || 'Step 3';

      // Map items 0 & 1 -> step1Beat, items 2 & 3 -> step3Beat, rest -> []
      await pool.query(
        `UPDATE items SET teaching_steps_json = '[]'::jsonb WHERE content_release_id = $1 AND item_id = ANY($2::text[])`,
        [QUIZ_RELEASE_ID, ttItems.rows.map((r) => r.item_id)]
      );
      await pool.query(
        `UPDATE items SET teaching_steps_json = $2::jsonb WHERE content_release_id = $1 AND item_id = ANY($3::text[])`,
        [
          QUIZ_RELEASE_ID,
          JSON.stringify([{ lesson_id: 'topic-1-3-lesson-3', beat_id: step1Beat.beat_id }]),
          [ttItems.rows[0].item_id, ttItems.rows[1].item_id],
        ]
      );
      await pool.query(
        `UPDATE items SET teaching_steps_json = $2::jsonb WHERE content_release_id = $1 AND item_id = ANY($3::text[])`,
        [
          QUIZ_RELEASE_ID,
          JSON.stringify([{ lesson_id: 'topic-1-3-lesson-3', beat_id: step3Beat.beat_id }]),
          [ttItems.rows[2].item_id, ttItems.rows[3].item_id],
        ]
      );

      // Run 1 (counting): answer items 0, 1, 4 correctly (50%), leave 2 & 3 blank -> most-missed = step3Beat!
      await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
      await page.getByTestId('start-assessment-button').click();
      await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
      const att1Id = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

      const answerAttemptItems = async (attemptId: string, correctItemIds: string[]) => {
        const keyMap = new Map(ttItems.rows.map((r) => [r.item_id, r.correct_option_id]));
        const detail = await page.evaluate(async (id) => {
          const r = await fetch(`/api/attempts/${id}`, { cache: 'no-store' });
          return (await r.json()) as {
            items: Array<{
              itemPosition: number;
              itemId: string;
              options: Array<{ optionId: string; displayLetter: string }>;
            }>;
          };
        }, attemptId);
        for (const item of detail.items) {
          if (!correctItemIds.includes(item.itemId)) continue;
          const correctId = keyMap.get(item.itemId)!;
          const opt = item.options.find((o) => o.optionId === correctId);
          expect(opt).toBeDefined();
          await page.getByTestId(`nav-item-${item.itemPosition}`).click();
          await page.getByTestId(`option-${opt!.displayLetter}`).click();
          await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
        }
      };

      await answerAttemptItems(att1Id, [
        ttItems.rows[0].item_id,
        ttItems.rows[1].item_id,
        ttItems.rows[4].item_id,
      ]);
      await page.getByTestId('review-submit-button').click();
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${att1Id}/results$`), { timeout: 15_000 });

      // Results large button: "Review this: <step3Title>"
      await expect(page.getByTestId('results-review-first-step-cta')).toHaveText(
        `Review this: ${step3Title}`
      );

      // Topic page: "Review Step: <step3Title>" + quiet "Retake topic test" + "Next" tag on test row
      await page.goto('/topics/topic-1-3');
      await expect(page.getByTestId('topic-primary-cta')).toHaveText(`Review Step: ${step3Title}`);
      await expect(page.getByTestId('topic-secondary-retake-cta')).toHaveText('Retake topic test');
      await expect(page.getByTestId('topic-test-status-tt-1-3-end')).toContainText('Next');

      // Course page: "Review Step: <step3Title>", 1 button, "You got 50% on the topic test"
      await page.goto('/course');
      await expect(page.getByTestId('primary-action-cta')).toHaveText(`Review Step: ${step3Title}`);
      await expect(page.getByTestId('course-home-primary-description')).toHaveText(
        'You got 50% on the topic test'
      );

      // About the exam mirrors Course page button
      await page.goto('/course/overview');
      await expect(page.getByTestId('overview-primary-cta')).toHaveText(
        `Review Step: ${step3Title}`
      );

      // Same-day practice run with DIFFERENT mistakes (miss items 0 & 1 -> step1Beat):
      // Practice run Results shows step1Title, BUT Topic & Course still show step3Title!
      await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
      await expect(page.getByTestId('topic-test-practice-notice')).toBeVisible();
      await page.getByTestId('start-assessment-button').click();
      await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
      const att2Id = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

      await answerAttemptItems(att2Id, [
        ttItems.rows[2].item_id,
        ttItems.rows[3].item_id,
        ttItems.rows[4].item_id,
      ]);
      await page.getByTestId('review-submit-button').click();
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${att2Id}/results$`), { timeout: 15_000 });
      await expect(page.getByTestId('results-review-first-step-cta')).toHaveText(
        `Review this: ${step1Title}`
      );

      await page.goto('/topics/topic-1-3');
      await expect(page.getByTestId('topic-primary-cta')).toHaveText(`Review Step: ${step3Title}`);

      await page.goto('/course');
      await expect(page.getByTestId('primary-action-cta')).toHaveText(`Review Step: ${step3Title}`);
    } finally {
      await pool.end();
      await fixture.cleanup();
    }
  });

  test('Parts 5, 6, 7 & 8 at both 1512x850 and 1728x990: Mock 2/3/4 Start button visible without scrolling, Mock results pass-mark note <= 2 lines, pagination scroll on Next/Previous, and About the exam facts', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.setTimeout(120_000);

    await seedFullMockExamCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: MOCK_RELEASE_ID,
      namespace: MOCK_NAMESPACE,
      activate: true,
    });

    const learnerKey = `wos_e2e_t152_mocks_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerKey);

    const viewports = isMobile
      ? [{ width: 390, height: 844 }]
      : [
          { width: 1512, height: 850 },
          { width: 1728, height: 990 },
        ];

    // Check Mock Exams 2, 3, and 4 start buttons & readiness note across project viewports
    for (const vp of viewports) {
      await page.setViewportSize(vp);
      for (const mockNum of [2, 3, 4]) {
        await page.goto(`/mocks/mock-exam-${mockNum}`);
        const startBtn = page.getByTestId('start-mock-button');
        await expect(startBtn).toHaveText(`Start Mock exam ${mockNum}`, { timeout: 15_000 });
        await expect(page.getByTestId('mock-start-anyway-button')).toHaveCount(0);

        const box = await startBtn.boundingBox();
        expect(box, `Mock ${mockNum} at ${vp.width}x${vp.height}`).not.toBeNull();
        if (!isMobile) {
          expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height);
        }

        // Readiness note starts closed and opens to paragraph + list
        const details = page.getByTestId('mock-readiness-warning');
        await expect(details).toBeVisible();
        expect(await details.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
        await expect(page.getByTestId('mock-readiness-summary')).toContainText(
          /^Readiness note: \d+ things? to review first$/
        );
        if (mockNum === 2 && (vp.width === 1512 || isMobile)) {
          await page.getByTestId('mock-readiness-summary').click();
          expect(await details.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);
          await expect(page.getByTestId('mock-readiness-gaps-list')).toBeVisible();
        }
      }
    }

    // Take Mock Exam 1 (60 questions -> paginated 15 per page) and submit quickly (0/60 -> 60 missed -> 4 pages!)
    await page.setViewportSize(viewports[0]);
    await page.goto('/mocks/mock-exam-1');
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(/\/attempts\/.+\/results$/, { timeout: 15_000 });

    // Part 5: Check pass-mark disclaimer <= 2 lines on laptop & 12px below score box
    const exactDisclaimer =
      "This is practice, not a prediction. The real exam needs 720 on a scale of 100 to 1,000. Anthropic doesn't say how many right answers that is. Aim for 80% here.";
    for (const vp of viewports) {
      await page.setViewportSize(vp);
      const note = page.getByTestId('mock-results-pass-mark-note');
      await expect(note).toHaveText(exactDisclaimer);
      const metrics = await page.evaluate(() => {
        const box = document.querySelector('[data-testid="results-score-summary"]');
        const noteEl = document.querySelector('[data-testid="mock-results-pass-mark-note"]');
        if (!box || !noteEl) return null;
        const boxRect = box.getBoundingClientRect();
        const noteRect = noteEl.getBoundingClientRect();
        const lineHeight = Number.parseFloat(getComputedStyle(noteEl).lineHeight) || 20;
        return {
          gapPx: Math.round(noteRect.top - boxRect.bottom),
          lines: Math.round(noteRect.height / lineHeight),
        };
      });
      expect(metrics).not.toBeNull();
      expect(metrics!.gapPx).toBeGreaterThanOrEqual(11);
      expect(metrics!.gapPx).toBeLessThanOrEqual(13);
      if (!isMobile) {
        expect(metrics!.lines).toBeLessThanOrEqual(2);
      }
    }

    // Part 6: Pagination scroll on Next and Previous (60 missed / 15 per page = 4 pages)
    await page.setViewportSize(viewports[0]);
    const nextBtn = page.getByTestId('results-page-next');
    await nextBtn.scrollIntoViewIfNeeded();
    await nextBtn.click();
    await expect(page.getByTestId('results-page-indicator')).toHaveText('Page 2 of 4');

    const page2FirstRect = await page.evaluate(() => {
      const header = document.querySelector('header');
      const firstCard = document.querySelector('[data-testid="results-item-15"]');
      if (!header || !firstCard) return null;
      return {
        headerBottom: header.getBoundingClientRect().bottom,
        cardTop: firstCard.getBoundingClientRect().top,
        viewportHeight: window.innerHeight,
      };
    });
    expect(page2FirstRect).not.toBeNull();
    expect(page2FirstRect!.cardTop).toBeGreaterThanOrEqual(page2FirstRect!.headerBottom - 1);
    expect(page2FirstRect!.cardTop).toBeLessThan(page2FirstRect!.headerBottom + 40);

    const prevBtn = page.getByTestId('results-page-prev');
    await prevBtn.scrollIntoViewIfNeeded();
    await prevBtn.click();
    await expect(page.getByTestId('results-page-indicator')).toHaveText('Page 1 of 4');

    const page1FirstRect = await page.evaluate(() => {
      const header = document.querySelector('header');
      const firstCard = document.querySelector('[data-testid="results-item-0"]');
      if (!header || !firstCard) return null;
      return {
        headerBottom: header.getBoundingClientRect().bottom,
        cardTop: firstCard.getBoundingClientRect().top,
      };
    });
    expect(page1FirstRect).not.toBeNull();
    expect(page1FirstRect!.cardTop).toBeGreaterThanOrEqual(page1FirstRect!.headerBottom - 1);
    expect(page1FirstRect!.cardTop).toBeLessThan(page1FirstRect!.headerBottom + 40);

    // Part 8: About the exam official facts & Checked on date
    await page.goto('/course/overview');
    const logistics = page.getByTestId('overview-section-logistics');
    await logistics.locator('summary').click();
    await expect(logistics).toContainText('English and Japanese only');
    await expect(logistics).toContainText('closed book');
    await expect(logistics).toContainText('English is your second language');
    await expect(logistics).toContainText('3 to 5 business days');
    await expect(page.getByTestId('overview-logistics-checked-on')).toHaveText(
      'Checked on December 27, 2026'
    );
  });
});
