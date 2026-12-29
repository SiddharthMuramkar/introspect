import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '../../src/lib/content/hash';
import { loadContentRelease } from '../../src/lib/content/loader';
import { activateRelease, publishRelease } from '../../src/lib/content/release-cli';
import type { ConceptCheckAssetDocument } from '../../src/lib/content/schemas';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const RUN_TAG = Date.now();
const RELEASE_PRE_ID = `rel-e2e-twins-pre185186-${RUN_TAG}`;
const RELEASE_FULL_ID = `rel-e2e-twins-full114-${RUN_TAG}`;
const NAMESPACE = 'ns-e2e-recall-twins-185-186-v1';

const DAY_1_ISO = '2026-07-10T14:00:00.000Z';
const DAY_2_ISO = '2026-07-11T14:00:00.000Z';

const ISSUE_184_TWINS = new Set([
  'asset_d1_t1_l1_quiz_1_twin',
  'asset_d1_t1_l1_quiz_2_twin',
  'asset_d1_t1_l1_quiz_3_twin',
]);

// All 5 Exam Domains represented: #185 (1.2.1, 3.2.1) and #186 (2.3.1, 4.2.1, 5.2.1)
const FIVE_DOMAIN_LESSONS = [
  'topic-1-2-lesson-1',
  'topic-3-2-lesson-1',
  'topic-2-3-lesson-1',
  'topic-4-2-lesson-1',
  'topic-5-2-lesson-1',
] as const;

const PRE_EXISTING_LESSONS = [
  'topic-2-3-lesson-1',
  'topic-4-2-lesson-1',
  'topic-5-2-lesson-1',
] as const;

interface LessonQuizAndTwinInfo {
  lessonId: string;
  lessonTitle: string;
  totalBeats: number;
  quizzes: Array<{
    assetId: string;
    coversBeatId: string;
    correctOptionId: string;
    wrongOptionId: string;
    twinAssetId: string;
    twinPromptSnippet: string;
    twinCorrectOptionId: string;
    twinWrongOptionId: string;
  }>;
}

function longestPlainRun(markdown: string): string {
  return markdown
    .replace(/\s+/g, ' ')
    .split(/[`*]/)
    .map((run) => run.trim())
    .reduce((longest, run) => (run.length > longest.length ? run : longest), '');
}

async function createFull38TwinsFixture(options: {
  includeNewTwins: boolean;
  versionSuffix: string;
}): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), `introspect-e2e-twins-${options.versionSuffix}-`)
  );

  const syllabus = parseYaml(
    await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'syllabus.yaml'), 'utf8')
  ) as Record<string, unknown>;
  await fs.writeFile(
    path.join(dir, 'syllabus.yaml'),
    stringifyYaml({ ...syllabus, syllabus_scope: 'subset' }),
    'utf8'
  );
  await fs.cp(path.join(PUBLIC_CONTENT_DIR, 'lessons'), path.join(dir, 'lessons'), {
    recursive: true,
  });
  await fs.cp(path.join(PUBLIC_CONTENT_DIR, 'assets'), path.join(dir, 'assets'), {
    recursive: true,
  });
  await fs.cp(path.join(MILESTONE_1_DIR, 'topic-tests'), path.join(dir, 'topic-tests'), {
    recursive: true,
  });
  await fs.cp(path.join(MILESTONE_1_DIR, 'mock-exams'), path.join(dir, 'mock-exams'), {
    recursive: true,
  });

  const prodManifest = parseYaml(
    await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'release-manifest.yaml'), 'utf8')
  ) as {
    version_label: string;
    corpus_version?: string;
    lessons: string[];
    widget_assets: string[];
  };

  const widgetAssets = options.includeNewTwins
    ? [...prodManifest.widget_assets]
    : prodManifest.widget_assets.filter((relPath) => {
        if (!relPath.endsWith('_twin.yaml')) return true;
        return ISSUE_184_TWINS.has(path.basename(relPath, '.yaml'));
      });

  const manifest = {
    schema_version: 1,
    version_label: `${prodManifest.version_label}-e2e-${options.versionSuffix}`,
    pinecone_namespace: NAMESPACE,
    corpus_version: prodManifest.corpus_version ?? '2026-12-23',
    syllabus: 'syllabus.yaml',
    lessons: prodManifest.lessons,
    widget_assets: widgetAssets,
    topic_tests: ['topic-tests/tt-1-3-end.yaml'],
    mock_exams: ['mock-exams/mock-1-fixture/manifest.yaml'],
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const m1Approvals = parseYaml(
    await fs.readFile(path.join(MILESTONE_1_DIR, 'approvals.yaml'), 'utf8')
  ) as { approvals: Array<Record<string, unknown>> };

  const approvals = {
    schema_version: 1,
    approvals: [
      ...loaded.lessons.map((bundle) => ({
        target_type: 'lesson',
        target_id: bundle.lesson.lesson_id,
        content_sha256: computeLessonBundleSha256(
          bundle.lesson as unknown as Record<string, unknown>,
          bundle.assets.map((a) => a.asset)
        ),
        approved_by: 'e2e-twins-185-186@introspect.test',
        approved_at: '2026-12-29T00:00:00Z',
        adjudications: [],
      })),
      ...m1Approvals.approvals.filter((a) => a.target_type !== 'lesson'),
    ],
  };
  await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

async function configureAdapter(page: Page, fixedNowIso: string): Promise<void> {
  const origin = page.url().startsWith('http')
    ? new URL(page.url()).origin
    : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`;
  const res = await page.request.post('/api/tutor/test-adapter', {
    headers: { 'content-type': 'application/json', origin },
    data: {
      reset: true,
      namespace: NAMESPACE,
      chunks: [],
      fixedNowIso,
      deterministicShuffle: true,
      replies: [],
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

async function completeLessonWithQ1Miss(page: Page, info: LessonQuizAndTwinInfo): Promise<void> {
  await page.goto(`/lessons/${info.lessonId}?step=${info.totalBeats}`);
  await expect(page.getByTestId('step-indicator')).toHaveText(
    `Step ${info.totalBeats} of ${info.totalBeats}`,
    { timeout: 20_000 }
  );
  await expect(page.getByTestId('take-quiz-button')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(550);
  await page.getByTestId('take-quiz-button').click();
  await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible({ timeout: 15_000 });

  for (let qIdx = 0; qIdx < 3; qIdx += 1) {
    const q = info.quizzes[qIdx];
    const optionToPick = qIdx === 0 ? q.wrongOptionId : q.correctOptionId;
    const card = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
    await expect(card).toBeVisible({ timeout: 15_000 });
    await card.getByTestId(`concept-check-option-${optionToPick}`).click();
    await card.getByTestId('concept-check-submit').click();
    await expect(card.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(550);
    if (qIdx < 2) {
      await page.getByTestId('quiz-next-button').click();
    } else {
      await page.getByTestId('quiz-finish-button').click();
    }
  }

  await expect(page.getByTestId('lesson-end-screen')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('lesson-quiz-score')).toHaveText('You got 2 out of 3');
}

test.describe('Recall twins across all 5 Domains (#185 & #186)', () => {
  let preCleanup: (() => Promise<void>) | null = null;
  let fullCleanup: (() => Promise<void>) | null = null;
  const lessonInfoById = new Map<string, LessonQuizAndTwinInfo>();

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    const loaded = await loadContentRelease({
      dir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
    });
    for (const lessonId of FIVE_DOMAIN_LESSONS) {
      const bundle = loaded.lessons.find((b) => b.lesson.lesson_id === lessonId)!;
      const quizzes = bundle.lesson.quiz_asset_ids.map((quizAssetId) => {
        const quiz = bundle.assets.find((a) => a.asset.asset_id === quizAssetId)!
          .asset as ConceptCheckAssetDocument;
        const twin = bundle.assets.find(
          (a) =>
            a.asset.widget_kind === 'concept_check' && a.asset.twin_of_asset_id === quizAssetId
        )!.asset as ConceptCheckAssetDocument;

        const correctOptionId = quiz.server_only.correct_option_ids[0];
        const wrongOptionId = quiz.options.find((o) => o.option_id !== correctOptionId)!.option_id;
        const twinCorrectOptionId = twin.server_only.correct_option_ids[0];
        const twinWrongOptionId = twin.options.find(
          (o) => o.option_id !== twinCorrectOptionId
        )!.option_id;

        return {
          assetId: quizAssetId,
          coversBeatId: quiz.covers_beat_id!,
          correctOptionId,
          wrongOptionId,
          twinAssetId: twin.asset_id,
          twinPromptSnippet: longestPlainRun(twin.prompt_markdown).slice(0, 60),
          twinCorrectOptionId,
          twinWrongOptionId,
        };
      });

      lessonInfoById.set(lessonId, {
        lessonId,
        lessonTitle: bundle.lesson.learner_title ?? bundle.lesson.title,
        totalBeats: bundle.lesson.teaching_beats.length,
        quizzes,
      });
    }

    const [preFixture, fullFixture] = await Promise.all([
      createFull38TwinsFixture({ includeNewTwins: false, versionSuffix: 'pre185186' }),
      createFull38TwinsFixture({ includeNewTwins: true, versionSuffix: 'full114' }),
    ]);
    preCleanup = preFixture.cleanup;
    fullCleanup = fullFixture.cleanup;

    await publishRelease({
      dir: preFixture.dir,
      releaseId: RELEASE_PRE_ID,
      namespace: NAMESPACE,
      releaseProfile: 'fixture_slice',
      requireApprovals: true,
      actor: 'e2e-twins-185-186',
      databaseUrl: TEST_DB_URL,
    });
    await publishRelease({
      dir: fullFixture.dir,
      releaseId: RELEASE_FULL_ID,
      namespace: NAMESPACE,
      releaseProfile: 'fixture_slice',
      requireApprovals: true,
      actor: 'e2e-twins-185-186',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: RELEASE_FULL_ID,
      namespace: NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-twins-185-186',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterEach(async ({ page }) => {
    const origin = page.url().startsWith('http')
      ? new URL(page.url()).origin
      : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`;
    await page.request.post('/api/tutor/test-adapter', {
      headers: { 'content-type': 'application/json', origin },
      data: { reset: true, fixedNowIso: null, deterministicShuffle: false },
    });
    await activateRelease({
      releaseId: RELEASE_FULL_ID,
      namespace: NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-twins-185-186',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(`DELETE FROM learners WHERE workos_user_id LIKE 'wos_e2e_twins185186_%'`);
    } finally {
      await pool.end();
    }
    if (preCleanup) await preCleanup();
    if (fullCleanup) await fullCleanup();
  });

  test('completing Lessons 1.2.1, 3.2.1 (#185) and 2.3.1, 4.2.1, 5.2.1 (#186) queues real recall twins on /course and /questions next day', async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const uid = `wos_e2e_twins185186_all5_${testInfo.project.name}_${Date.now()}`;

    await configureAdapter(page, DAY_1_ISO);
    await page.clock.setFixedTime(new Date(DAY_1_ISO));
    await signInLearner(page, uid);

    // Complete all 5 target Lessons (1 per Exam Domain), missing Q1 on each so each queues its twin for tomorrow
    for (let idx = 0; idx < FIVE_DOMAIN_LESSONS.length; idx += 1) {
      const lessonId = FIVE_DOMAIN_LESSONS[idx];
      const stepIso = `2026-07-10T14:0${idx}:00.000Z`;
      await configureAdapter(page, stepIso);
      await page.clock.setFixedTime(new Date(stepIso));
      await completeLessonWithQ1Miss(page, lessonInfoById.get(lessonId)!);
    }

    // Advance clock to Day 2 -> Course Home suggests "Worth another look" / "5 questions from earlier lessons"
    await configureAdapter(page, DAY_2_ISO);
    await page.clock.setFixedTime(new Date(DAY_2_ISO));
    await signInLearner(page, uid);
    await page.goto('/course');

    const primaryBlock = page.getByTestId('course-home-primary-action');
    await expect(primaryBlock).toHaveAttribute('data-priority-kind', 'recall_questions', {
      timeout: 15_000,
    });
    await expect(primaryBlock).toContainText('Worth another look');
    await expect(primaryBlock).toContainText('5 questions from earlier lessons');
    await expect(primaryBlock).toContainText('The same ideas in new cases');
    await expect(page.getByTestId('primary-action-cta')).toHaveText('Answer 5 questions');

    await page.getByTestId('primary-action-cta').click();
    await page.waitForURL('**/questions', { timeout: 15_000 });
    await expect(page.getByTestId('questions-header-title')).toHaveText(
      'Questions from earlier lessons'
    );

    // Pre-answer zero-leak check on /questions before answering Q1
    const firstInfo = lessonInfoById.get(FIVE_DOMAIN_LESSONS[0])!;
    const qCard = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
    await expect(qCard).toBeVisible({ timeout: 20_000 });
    const preAnswerText = await page.locator('main').innerText();
    expect(preAnswerText).not.toContain(firstInfo.lessonId);
    expect(preAnswerText).not.toContain(firstInfo.lessonTitle);
    expect(preAnswerText).not.toContain(firstInfo.quizzes[0].coversBeatId);

    // Walk all 5 real recall twins in queued order: 1.2.1, 3.2.1, 2.3.1, 4.2.1, 5.2.1
    for (let idx = 0; idx < FIVE_DOMAIN_LESSONS.length; idx += 1) {
      const info = lessonInfoById.get(FIVE_DOMAIN_LESSONS[idx])!;
      const twin = info.quizzes[0];

      await expect(page.getByTestId('quiz-progress-indicator')).toContainText(
        `Question ${idx + 1} of 5`
      );
      await expect(qCard).toContainText(twin.twinPromptSnippet, { timeout: 15_000 });

      // Miss Q1 (1.2.1 twin) to verify refresher box + link; answer Q2..Q5 right
      const optionId = idx === 0 ? twin.twinWrongOptionId : twin.twinCorrectOptionId;
      await qCard.getByTestId(`concept-check-option-${optionId}`).click();
      await qCard.getByTestId('concept-check-submit').click();
      await expect(qCard.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 15_000 });

      if (idx === 0) {
        const callout = page.getByTestId('quiz-missed-step-callout');
        await expect(callout).toContainText(
          `Need a quick refresher? This question is from ${info.lessonTitle}.`,
          { timeout: 10_000 }
        );
        const href = await page.getByTestId('quiz-missed-step-link').getAttribute('href');
        expect(href).toContain(`/lessons/${info.lessonId}`);
        expect(href).toContain('from=questions');
      } else {
        await expect(page.getByTestId('quiz-missed-step-callout')).toHaveCount(0);
      }

      await page.waitForTimeout(550);
      if (idx < FIVE_DOMAIN_LESSONS.length - 1) {
        await page.getByTestId('quiz-next-button').click();
      } else {
        await page.getByTestId('quiz-finish-button').click();
      }
    }

    const endScreen = page.getByTestId('lesson-end-screen');
    await expect(endScreen).toBeVisible({ timeout: 15_000 });
    await expect(endScreen).toContainText('Done for today');
    await expect(page.getByTestId('lesson-quiz-score')).toHaveText('You got 4 out of 5');
    await expect(endScreen).toContainText('The one you missed comes back tomorrow.');
    await expect(page.getByTestId('end-missed-step-link-0')).toHaveText('Open the step');
  });

  test('pre-existing mistakes in domain-2, domain-4, and domain-5 surface on /questions once #186 twins publish without re-taking old Lessons', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const uid = `wos_e2e_twins185186_pre_${testInfo.project.name}_${Date.now()}`;

    // 1. Activate pre-#185/#186 release (Domains 2, 4, 5 have NO twins yet)
    await activateRelease({
      releaseId: RELEASE_PRE_ID,
      namespace: NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-twins-185-186',
      databaseUrl: TEST_DB_URL,
    });

    await configureAdapter(page, DAY_2_ISO);
    await page.clock.setFixedTime(new Date(DAY_2_ISO));
    const { learnerId } = await signInLearner(page, uid);

    // Seed pre-existing Day-1 completed Lessons + missed Q2 items in Domains 2, 4, and 5
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      for (const [idx, lessonId] of PRE_EXISTING_LESSONS.entries()) {
        const info = lessonInfoById.get(lessonId)!;
        const q2 = info.quizzes[1];
        await pool.query(
          `INSERT INTO lesson_progress (
             learner_id, lesson_id, status, current_beat_index, total_beats,
             completed_beats_json, completed_at, updated_at, last_worked_at,
             last_quiz_correct_count, last_quiz_total_count, last_quiz_missed_beats_json
           )
           VALUES ($1, $2, 'completed', $3, $4, '[0,1,2,3]', $5, $5, $5, 2, 3, '[1]')`,
          [learnerId, lessonId, info.totalBeats - 1, info.totalBeats, DAY_1_ISO]
        );
        await pool.query(
          `INSERT INTO recall_items (
             id, learner_id, target_key, lesson_id, beat_id, preferred_quiz_asset_id,
             source_kind, stage, due_local_date, queued_at, created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, 'missed', 'pending_first', '2026-07-11', $7, $8, $8)`,
          [
            `ri_e2e_pre_${idx}_${Date.now()}`,
            learnerId,
            `${lessonId}::${q2.coversBeatId}::${q2.assetId}`,
            lessonId,
            q2.coversBeatId,
            q2.assetId,
            `2026-07-10T14:0${idx}:00.000Z`,
            DAY_1_ISO,
          ]
        );
      }
    } finally {
      await pool.end();
    }

    // 2. While twins are absent, /course has no recall card and /questions redirects to /course
    await page.goto('/course');
    await expect(page.getByTestId('course-home-primary-action')).not.toHaveAttribute(
      'data-priority-kind',
      'recall_questions'
    );
    await page.goto('/questions');
    await page.waitForURL('**/course', { timeout: 15_000 });

    // 3. Activate the full 114-twin release WITHOUT re-taking any of those 3 old Lessons
    await activateRelease({
      releaseId: RELEASE_FULL_ID,
      namespace: NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-twins-185-186',
      databaseUrl: TEST_DB_URL,
    });

    await page.goto('/course');
    const primaryBlock = page.getByTestId('course-home-primary-action');
    await expect(primaryBlock).toHaveAttribute('data-priority-kind', 'recall_questions', {
      timeout: 15_000,
    });
    await expect(primaryBlock).toContainText('Worth another look');
    await expect(primaryBlock).toContainText('3 questions from earlier lessons');
    await expect(page.getByTestId('primary-action-cta')).toHaveText('Answer 3 questions');

    await page.getByTestId('primary-action-cta').click();
    await page.waitForURL('**/questions', { timeout: 15_000 });
    await expect(page.getByTestId('questions-header-title')).toHaveText(
      'Questions from earlier lessons'
    );

    const qCard = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
    for (let idx = 0; idx < PRE_EXISTING_LESSONS.length; idx += 1) {
      const info = lessonInfoById.get(PRE_EXISTING_LESSONS[idx])!;
      const q2 = info.quizzes[1];
      await expect(page.getByTestId('quiz-progress-indicator')).toContainText(
        `Question ${idx + 1} of 3`
      );
      await expect(qCard).toContainText(q2.twinPromptSnippet, { timeout: 15_000 });
      await qCard.getByTestId(`concept-check-option-${q2.twinCorrectOptionId}`).click();
      await qCard.getByTestId('concept-check-submit').click();
      await expect(qCard.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(550);
      if (idx < PRE_EXISTING_LESSONS.length - 1) {
        await page.getByTestId('quiz-next-button').click();
      } else {
        await page.getByTestId('quiz-finish-button').click();
      }
    }

    const endScreen = page.getByTestId('lesson-end-screen');
    await expect(endScreen).toBeVisible({ timeout: 15_000 });
    await expect(endScreen).toContainText('Done for today');
    await expect(page.getByTestId('lesson-quiz-score')).toHaveText('You got 3 out of 3');
    await expect(endScreen).toContainText('Nice work.');

    // Verify all 3 old lesson_progress rows stayed completely untouched at DAY_1_ISO
    const poolCheck = new Pool({ connectionString: TEST_DB_URL });
    try {
      const lpRes = await poolCheck.query<{ lesson_id: string; last_worked_at: Date | string }>(
        `SELECT lesson_id, last_worked_at
           FROM lesson_progress
          WHERE learner_id = $1
          ORDER BY lesson_id ASC`,
        [learnerId]
      );
      expect(lpRes.rows.map((r) => [r.lesson_id, new Date(r.last_worked_at).toISOString()])).toEqual(
        [
          ['topic-2-3-lesson-1', DAY_1_ISO],
          ['topic-4-2-lesson-1', DAY_1_ISO],
          ['topic-5-2-lesson-1', DAY_1_ISO],
        ]
      );
    } finally {
      await poolCheck.end();
    }
  });
});
