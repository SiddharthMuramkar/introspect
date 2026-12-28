import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t67-guest-v1';
const E2E_NAMESPACE = 'ns-e2e-t67-guest-v1';

async function createGuestE2eFixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-t67-'));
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

  for (const lessonFile of ['topic-1-1-lesson-1.yaml', 'topic-1-1-lesson-2.yaml']) {
    await fs.copyFile(
      path.join(PUBLIC_CONTENT_DIR, 'lessons/domain-1', lessonFile),
      path.join(dir, 'lessons', lessonFile)
    );
  }
  for (const assetFile of [
    'asset_d1_t1_l1_loop_arch.yaml',
    'asset_d1_t1_l1_stop_reason_check.yaml',
    'asset_d1_t1_l1_limit_check.yaml',
    'asset_d1_t1_l1_quiz_1.yaml',
    'asset_d1_t1_l1_quiz_2.yaml',
    'asset_d1_t1_l1_quiz_3.yaml',
    'asset_d1_t1_l2_loop_sim.yaml',
    'asset_d1_t1_l2_recovery_check.yaml',
    'asset_d1_t1_l2_quiz_1.yaml',
    'asset_d1_t1_l2_quiz_2.yaml',
    'asset_d1_t1_l2_quiz_3.yaml',
  ]) {
    await fs.copyFile(
      path.join(PUBLIC_CONTENT_DIR, 'assets/domain-1', assetFile),
      path.join(dir, 'assets', assetFile)
    );
  }

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    lessons: string[];
    widget_assets: string[];
  };
  manifest.lessons.unshift('lessons/topic-1-1-lesson-1.yaml', 'lessons/topic-1-1-lesson-2.yaml');
  manifest.widget_assets.unshift(
    'assets/asset_d1_t1_l1_loop_arch.yaml',
    'assets/asset_d1_t1_l1_stop_reason_check.yaml',
    'assets/asset_d1_t1_l1_limit_check.yaml',
    'assets/asset_d1_t1_l1_quiz_1.yaml',
    'assets/asset_d1_t1_l1_quiz_2.yaml',
    'assets/asset_d1_t1_l1_quiz_3.yaml',
    'assets/asset_d1_t1_l2_loop_sim.yaml',
    'assets/asset_d1_t1_l2_recovery_check.yaml',
    'assets/asset_d1_t1_l2_quiz_1.yaml',
    'assets/asset_d1_t1_l2_quiz_2.yaml',
    'assets/asset_d1_t1_l2_quiz_3.yaml'
  );
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    approvals: Array<Record<string, unknown>>;
  };
  for (const lid of ['topic-1-1-lesson-1', 'topic-1-1-lesson-2']) {
    const entry = loaded.lessons.find((l) => l.lesson.lesson_id === lid)!;
    const sha = computeLessonBundleSha256(
      entry.lesson as unknown as Record<string, unknown>,
      entry.assets.map((a) => a.asset)
    );
    approvals.approvals.push({
      target_type: 'lesson',
      target_id: lid,
      content_sha256: sha,
      approved_by: 'e2e-guest@introspect.test',
      approved_at: '2026-12-25T00:00:00Z',
      adjudications: [],
    });
  }
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    manifestHash: loaded.manifestHash,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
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

test.describe('Ticket #67 — Guest access to Lesson 1.1.1, 5-message Tutor limit, protected routes & progress transfer', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createGuestE2eFixture();
    fixtureCleanup = fixture.cleanup;
    const releaseId = `${E2E_RELEASE_ID}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-guest',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-guest',
      databaseUrl: TEST_DB_URL,
    });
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

  test('visitor answers landing question, opens Lesson 1.1.1 as guest, hits 5-message Tutor limit while text/widgets/quiz keep working, stays blocked on other routes, and keeps progress after sign-up', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');

    // 1. Landing page: configure deterministic Tutor & Pinecone adapter (same-origin) + interactive question
    await page.goto('/');
    const adapterStatus = await page.evaluate(async (namespace) => {
      const res = await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          chunks: [
            {
              id: 'agent-sdk/agent-loop#overview#000',
              chunkText:
                'An agentic loop sends messages and tool schemas to Claude until stop_reason is end_turn.',
              headingPath: 'Agent SDK > The Agent Loop',
              sectionKey: 'agent-sdk/agent-loop#overview',
              docSlug: 'agent-sdk/agent-loop',
              docTitle: 'Agent loop',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#overview',
              docVersion: '2026-12-23',
            },
            {
              id: 'platform/handling-stop-reasons#values#000',
              chunkText:
                'Check stop_reason: tool_use runs tools, end_turn finishes, and max_tokens means the reply was cut off.',
              headingPath: 'Messages API > Handling stop reasons',
              sectionKey: 'platform/handling-stop-reasons#values',
              docSlug: 'platform/handling-stop-reasons',
              docTitle: 'Handling stop reasons',
              citationUrl:
                'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#values',
              docVersion: '2026-12-23',
            },
          ],
          replies: [
            {
              content: 'Check `stop_reason` to see whether to run tools or finish [2].',
              finishReason: 'stop',
              delayMs: 10,
            },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);

    await page.getByTestId('landing-preview-question-harness').click();
    await expect(page.getByTestId('landing-preview-tutor-response')).toContainText(
      "It's the program around Claude."
    );
    await page.getByTestId('landing-preview-question-example').click();
    await expect(page.getByTestId('landing-preview-tutor-response')).toContainText(
      'A customer wants a refund.'
    );

    await Promise.all([
      page.waitForURL('**/lessons/topic-1-1-lesson-1'),
      page.locator('.btn-primary').first().click(),
    ]);

    // 2. Lesson 1.1.1 opens as a guest with zero redirect and zero horizontal overflow
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'How an agent knows when to stop'
    );
    await expect(page.getByTestId('guest-lesson-header')).toBeVisible();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch')).toBeVisible();

    const guestOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(guestOverflow).toBeLessThanOrEqual(1);

    // 3. Guest sends 5 Tutor messages -> after 5th, Tutor pane offers "Create a free account"
    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('guest-tutor-remaining')).toContainText('5 of 5 free left');

    for (let i = 1; i <= 5; i++) {
      if (i > 1) {
        await page.waitForTimeout(550);
      }
      await page.locator('#lesson-tutor-composer').fill(`Guest question ${i}`);
      await page.getByTestId('tutor-send-button').click();
      await expect(page.getByTestId('message-user')).toHaveCount(i);
      await expect(page.getByTestId('tutor-reasoning-status')).toHaveCount(0);
    }

    await expect(page.getByTestId('guest-tutor-limit-prompt')).toBeVisible();
    await expect(page.getByTestId('guest-tutor-signup-link')).toHaveText('Create a free account');
    await expect(page.locator('#lesson-tutor-composer')).toHaveCount(0);

    // Reload preserves the 5 messages and the free-account prompt
    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('guest-tutor-limit-prompt')).toBeVisible();
    await expect(page.getByTestId('message-user')).toHaveCount(5);
    await closeTutorIfMobile(page, isMobile);

    // 4. After 5 Tutor messages, text, widgets, step navigation & 3-question quiz STILL work!
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await expect(
      page.getByTestId('lesson-surface-inline_asset_d1_t1_l1_stop_reason_check')
    ).toBeVisible();

    // Jump to Step 4 and take the 3-question quiz
    await page.getByTestId('step-indicator').click();
    await page.getByTestId('step-menu-item-3').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
    await page.waitForTimeout(550);
    await page.getByTestId('take-quiz-button').click();
    await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible();

    // Answer Q1, Q2, Q3 and finish the quiz
    const quizOptionIds = ['opt_v3p9k6w4', 'opt_j4v7b6q3', 'opt_w9f3k7m2'] as const;
    for (let q = 0; q < quizOptionIds.length; q++) {
      await expect(page.getByTestId('quiz-progress-indicator')).toContainText(
        `Question ${q + 1} of 3`
      );
      await page.getByTestId(`concept-check-option-${quizOptionIds[q]}`).click();
      await page.getByTestId('concept-check-submit').click();
      await expect(page.getByTestId('concept-check-feedback')).toBeVisible();
      await page.waitForTimeout(550);
      if (q < quizOptionIds.length - 1) {
        await page.getByTestId('quiz-next-button').click();
      } else {
        await page.getByTestId('quiz-finish-button').click();
      }
    }

    // End screen shows score + Create a free account linking to Lesson 1.1.2
    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
    await expect(page.getByTestId('lesson-end-guest-note')).toBeVisible();
    await expect(page.getByTestId('lesson-end-next-cta')).toHaveAttribute(
      'href',
      '/sign-up?returnTo=%2Flessons%2Ftopic-1-1-lesson-2'
    );

    // 5. While still a guest, every other Lesson, Course Home, Topic, Topic Test & Mock Exam asks to sign in!
    for (const protectedPath of [
      '/lessons/topic-1-1-lesson-2',
      '/course',
      '/topics/topic-1-1',
      '/topics/topic-1-3/tests/tt-1-3-end',
      '/mocks',
    ]) {
      await page.goto(protectedPath);
      await expect(page, protectedPath).toHaveURL(/\/sign-in\?returnTo=/);
    }

    // 6. Signing up/in transfers the guest's completed Lesson 1.1.1 progress, chat & quiz to the account
    const newAccountId = `wos_e2e_guest_conv_${testInfo.project.name}_${Date.now()}`;
    const transferRes = await page.evaluate(async (uid) => {
      const r = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId: uid, email: `${uid}@example.com` }),
      });
      return { status: r.status, body: await r.json() };
    }, newAccountId);
    expect(transferRes.status).toBe(200);
    expect(transferRes.body.guestTransferOutcome).toBe('transferred');

    // Account can now open Lesson 1.1.2 directly without redirect
    await page.goto('/lessons/topic-1-1-lesson-2');
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-2/);
    await expect(page.getByTestId('guest-lesson-header')).toHaveCount(0);

    // Returning to Lesson 1.1.1 shows completed end screen & transferred 5 Tutor messages (with composer unlocked!)
    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
    await expect(page.getByTestId('lesson-end-guest-note')).toHaveCount(0);
    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('message-user')).toHaveCount(5);
    await expect(page.getByTestId('guest-tutor-limit-prompt')).toHaveCount(0);
    await expect(page.locator('#lesson-tutor-composer')).toBeVisible();
  });
});
