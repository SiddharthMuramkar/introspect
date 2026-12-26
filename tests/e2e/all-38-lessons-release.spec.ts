import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease, type LoadedLessonBundle } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_FULL38_RELEASE_ID = 'rel-e2e-t73-full38-v2';
const E2E_FULL38_NAMESPACE = 'ns-e2e-t73-full38-v2';

function stripInlineMarkdown(text: string): string {
  return text.replace(/`|\*\*/g, '').replace(/\s+/g, ' ').trim();
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

async function createFull38PublicLessonsFixture(): Promise<{
  dir: string;
  lessons: LoadedLessonBundle[];
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-t73-full38-'));

  // Copy real public syllabus, all 38 production Lessons, and all 213 production widget assets
  await fs.copyFile(path.join(PUBLIC_CONTENT_DIR, 'syllabus.yaml'), path.join(dir, 'syllabus.yaml'));
  await fs.cp(path.join(PUBLIC_CONTENT_DIR, 'lessons'), path.join(dir, 'lessons'), {
    recursive: true,
  });
  await fs.cp(path.join(PUBLIC_CONTENT_DIR, 'assets'), path.join(dir, 'assets'), {
    recursive: true,
  });

  // Include public Milestone 1 Topic Test & Mock Exam so fixture_slice publish works secret-free in CI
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

  const manifest = {
    schema_version: 1,
    version_label: `${prodManifest.version_label}-e2e-full38`,
    pinecone_namespace: E2E_FULL38_NAMESPACE,
    corpus_version: prodManifest.corpus_version ?? '2026-12-25',
    syllabus: 'syllabus.yaml',
    lessons: prodManifest.lessons,
    widget_assets: prodManifest.widget_assets,
    topic_tests: ['topic-tests/tt-1-3-end.yaml'],
    mock_exams: ['mock-exams/mock-1-fixture/manifest.yaml'],
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');

  // Seed empty approvals placeholder first, then load & compute exact Lesson hashes + Milestone 1 item approvals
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
        approved_by: 'e2e-t73@introspect.test',
        approved_at: '2026-12-25T00:00:00Z',
        adjudications: [],
      })),
      ...m1Approvals.approvals.filter((a) => a.target_type !== 'lesson'),
    ],
  };
  await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml(approvals), 'utf8');

  return {
    dir,
    lessons: loaded.lessons,
    manifestHash: loaded.manifestHash,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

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

async function openTutorIfMobile(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const sheet = page.getByTestId('tutor-sheet');
  if (!(await sheet.isVisible())) {
    await page.getByTestId('open-tutor-sheet-button').click();
    await expect(sheet).toBeVisible();
  }
}

async function closeTutorIfMobile(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const sheet = page.getByTestId('tutor-sheet');
  if (await sheet.isVisible()) {
    await page.getByTestId('tutor-sheet-close').click();
    await expect(sheet).toHaveCount(0);
  }
}

test.describe('Ticket #73 — Full 38-Lesson v2 release verification & guest-to-signup E2E', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;
  let allLessons: LoadedLessonBundle[] = [];

  test.beforeAll(async () => {
    const fixture = await createFull38PublicLessonsFixture();
    fixtureCleanup = fixture.cleanup;
    allLessons = fixture.lessons;
    expect(allLessons).toHaveLength(38);

    const releaseId = `${E2E_FULL38_RELEASE_ID}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_FULL38_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-t73',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_FULL38_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-t73',
      databaseUrl: TEST_DB_URL,
    });
    // Reset local test DB IP rate-limit counter so repeated local runs stay deterministic
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query('DELETE FROM guest_ip_creations');
    } finally {
      await pool.end();
    }
  });

  test.afterAll(async () => {
    if (fixtureCleanup) {
      await fixtureCleanup();
    }
  });

  test('opens all 38 production Lessons and verifies every step renders learner text, 1 widget (0 widget errors), and Tutor opener with zero console/5xx errors and fast p75 load', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const isMobile = testInfo.project.name.includes('mobile');

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    let tutorApiCalls = 0;

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('response', (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/tutor') {
        tutorApiCalls += 1;
      }
    });

    await authenticateLearner(page, `wos_e2e_t73_all38_${testInfo.project.name}_${Date.now()}`);

    // Seed fast in-memory Pinecone chunks covering all listed doc_slugs across all 38 Lessons
    const uniqueDocSlugs = new Set<string>();
    for (const bundle of allLessons) {
      for (const ref of bundle.lesson.core_source_refs) {
        const slug = ref.ref_type === 'section_key' ? ref.ref_value.split('#')[0] : ref.ref_value;
        uniqueDocSlugs.add(slug);
      }
    }
    const seedChunks = [...uniqueDocSlugs].map((slug, idx) => ({
      id: `${slug}#overview#000`,
      chunkText: `Official CCA-F reference passage for ${slug} (#${idx + 1}).`,
      headingPath: `Official Docs > ${slug}`,
      sectionKey: `${slug}#overview`,
      docSlug: slug,
      docTitle: `Docs: ${slug}`,
      citationUrl: `https://docs.anthropic.com/en/docs/${slug}`,
      docVersion: '2026-12-25',
    }));

    const adapterStatus = await page.evaluate(
      async ({ namespace, chunks }) => {
        const res = await fetch('/api/tutor/test-adapter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reset: true,
            namespace,
            chunks,
            replies: [],
          }),
        });
        return res.status;
      },
      { namespace: E2E_FULL38_NAMESPACE, chunks: seedChunks }
    );
    expect(adapterStatus).toBe(200);

    // Desktop checks ALL 38 Lessons x all 152 steps exhaustively;
    // mobile checks 1 full 4-step Lesson per Exam Domain (5 Lessons = 20 steps) for responsive layout & sheet opener.
    const lessonsToVerify = isMobile
      ? [
          allLessons.find((b) => b.lesson.lesson_id === 'topic-1-1-lesson-1')!,
          allLessons.find((b) => b.lesson.lesson_id === 'topic-2-1-lesson-1')!,
          allLessons.find((b) => b.lesson.lesson_id === 'topic-3-1-lesson-1')!,
          allLessons.find((b) => b.lesson.lesson_id === 'topic-4-1-lesson-1')!,
          allLessons.find((b) => b.lesson.lesson_id === 'topic-5-1-lesson-1')!,
        ]
      : allLessons;

    const lessonOpenLatenciesMs: number[] = [];
    let totalStepsVerified = 0;

    for (const bundle of lessonsToVerify) {
      const lesson = bundle.lesson;
      const t0 = performance.now();
      await page.goto(`/lessons/${lesson.lesson_id}`, { waitUntil: 'domcontentloaded' });

      // Wait until Step 1 learner text AND widget are visible
      const stepTitle = page.getByTestId('step-title');
      const stepExplain = page.getByTestId('step-explanation');
      const stepSurface = page
        .getByTestId('step-widget-region')
        .locator('[data-testid^="lesson-surface-"]');

      await expect(stepTitle, `${lesson.lesson_id} step 1 title`).toHaveText(
        lesson.teaching_beats[0].learner.title,
        { timeout: 15_000 }
      );
      await expect(stepExplain, `${lesson.lesson_id} step 1 explain`).not.toBeEmpty();
      await expect(stepSurface, `${lesson.lesson_id} step 1 widget`).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(stepSurface.first(), `${lesson.lesson_id} step 1 widget visible`).toBeVisible();

      lessonOpenLatenciesMs.push(Math.round(performance.now() - t0));

      // Verify every step (1..N) of this Lesson
      const totalBeats = lesson.teaching_beats.length;
      for (let stepIdx = 0; stepIdx < totalBeats; stepIdx++) {
        const beat = lesson.teaching_beats[stepIdx];
        if (stepIdx > 0) {
          await page.getByTestId('step-next-button').click();
          await expect(page.getByTestId('step-indicator')).toHaveText(
            `Step ${stepIdx + 1} of ${totalBeats}`,
            { timeout: 10_000 }
          );
        }

        await expect(stepTitle, `${lesson.lesson_id} step ${stepIdx + 1} title`).toHaveText(
          beat.learner.title
        );
        await expect(stepExplain, `${lesson.lesson_id} step ${stepIdx + 1} explain`).not.toBeEmpty();
        await expect(
          page.getByTestId('step-widget-error'),
          `${lesson.lesson_id} step ${stepIdx + 1} widget error`
        ).toHaveCount(0);
        await expect(
          page.getByTestId('surface-error-fallback'),
          `${lesson.lesson_id} step ${stepIdx + 1} error boundary`
        ).toHaveCount(0);
        await expect(stepSurface, `${lesson.lesson_id} step ${stepIdx + 1} exact 1 widget`).toHaveCount(
          1
        );
        await expect(stepSurface.first()).toBeVisible();

        // Check authored Tutor opener (desktop pane always visible; mobile via Tutor sheet)
        if (!isMobile || stepIdx === 0) {
          await openTutorIfMobile(page, isMobile);
          const expectedOpenerSnippet = stripInlineMarkdown(beat.learner.opener).slice(0, 40);
          await expect(
            page.getByTestId('message-assistant').last(),
            `${lesson.lesson_id} step ${stepIdx + 1} opener`
          ).toContainText(expectedOpenerSnippet);
          await closeTutorIfMobile(page, isMobile);
        }

        if (stepIdx === totalBeats - 1) {
          await expect(
            page.getByTestId('take-quiz-button'),
            `${lesson.lesson_id} take quiz button`
          ).toBeVisible();
          await expect(page.getByTestId('finish-lesson-button')).toHaveCount(0);
        }

        totalStepsVerified += 1;
      }
    }

    const p50 = percentile(lessonOpenLatenciesMs, 50);
    const p75 = percentile(lessonOpenLatenciesMs, 75);
    const p95 = percentile(lessonOpenLatenciesMs, 95);
    const max = Math.max(...lessonOpenLatenciesMs);
    console.log(
      `[T73 ${testInfo.project.name}] Verified ${lessonsToVerify.length} Lessons (${totalStepsVerified} steps): ` +
        `open-to-text+widget p50=${p50}ms p75=${p75}ms p95=${p95}ms max=${max}ms | ` +
        `tutorApiCalls=${tutorApiCalls} consoleErrors=${consoleErrors.length} serverErrors=${serverErrors.length}`
    );

    if (!isMobile) {
      expect(lessonsToVerify).toHaveLength(38);
      expect(totalStepsVerified).toBe(152);
    }
    expect(tutorApiCalls).toBe(0);
    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(pageErrors, `Page errors: ${pageErrors.join('; ')}`).toEqual([]);
    expect(serverErrors, `Server 5xx errors: ${serverErrors.join('; ')}`).toEqual([]);
    // Enforce the strict <= 2.5s budget when explicitly benchmarking production builds;
    // keep a generous non-hang guard under `next dev` so CI runner jitter does not flake.
    const maxAllowedP75Ms = process.env.PLAYWRIGHT_STRICT_PERF === '1' ? 2_500 : 10_000;
    expect(p75).toBeLessThanOrEqual(maxAllowedP75Ms);
  });

  test('new guest completes Lesson 1.1.1 quiz on the full 38-Lesson release, signs up, and lands on Lesson 1.1.2 with progress kept', async ({
    page,
  }, testInfo) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
    });

    // 1. Visitor opens landing page and starts Lesson 1.1.1 without an account
    await page.goto('/');
    await Promise.all([
      page.waitForURL('**/lessons/topic-1-1-lesson-1'),
      page.locator('.btn-primary').first().click(),
    ]);

    await expect(page.getByTestId('guest-lesson-header')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'How an agent knows when to stop'
    );

    // 2. Step through all 4 steps and complete the 3-question quiz
    for (let stepIdx = 0; stepIdx < 3; stepIdx++) {
      await page.getByTestId('step-next-button').click();
      await expect(page.getByTestId('step-indicator')).toHaveText(`Step ${stepIdx + 2} of 4`);
    }

    await page.getByTestId('take-quiz-button').click();
    await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible();

    const quizAnswers = ['opt_v3p9k6w4', 'opt_j4v7b6q3', 'opt_w9f3k7m2'] as const;
    for (let q = 0; q < quizAnswers.length; q++) {
      await page.getByTestId(`concept-check-option-${quizAnswers[q]}`).click();
      await page.getByTestId('concept-check-submit').click();
      await expect(page.getByTestId('concept-check-feedback')).toBeVisible();
      if (q < quizAnswers.length - 1) {
        await page.getByTestId('quiz-next-button').click();
      } else {
        await page.getByTestId('quiz-finish-button').click();
      }
    }

    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
    await expect(page.getByTestId('lesson-quiz-score')).toContainText('out of 3');
    const signUpCta = page.getByTestId('lesson-end-next-cta');
    await expect(signUpCta).toHaveAttribute(
      'href',
      '/sign-up?returnTo=%2Flessons%2Ftopic-1-1-lesson-2'
    );

    // 3. Sign up (transfers guest progress via /auth/test-session -> follows returnTo=/lessons/topic-1-1-lesson-2)
    const uid = `wos_e2e_t73_signup_${testInfo.project.name}_${Date.now()}`;
    const transfer = await page.evaluate(async (workosUserId) => {
      const r = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId, email: `${workosUserId}@example.com` }),
      });
      return { status: r.status, body: await r.json() };
    }, uid);
    expect(transfer.status).toBe(200);
    expect(transfer.body.guestTransferOutcome).toBe('transferred');

    // 4. Land on Lesson 1.1.2 directly with zero redirect & real v2 content
    await page.goto('/lessons/topic-1-1-lesson-2');
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-2$/);
    await expect(page.getByTestId('guest-lesson-header')).toHaveCount(0);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('step-widget-region').locator('[data-testid^="lesson-surface-"]')).toHaveCount(1);

    // 5. Revisit Lesson 1.1.1 -> completed end screen & score preserved!
    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
    await expect(page.getByTestId('lesson-quiz-score')).toContainText('out of 3');
    await expect(page.getByTestId('lesson-end-next-cta')).toHaveAttribute(
      'href',
      '/lessons/topic-1-1-lesson-2'
    );

    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(pageErrors, `Page errors: ${pageErrors.join('; ')}`).toEqual([]);
    expect(serverErrors, `Server 5xx errors: ${serverErrors.join('; ')}`).toEqual([]);
  });
});
