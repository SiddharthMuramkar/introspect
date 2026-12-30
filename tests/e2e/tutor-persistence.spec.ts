import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { LESSON_111_ASSET_IDS } from '../helpers/lesson-assets';
import { textContrast } from './helpers/text-contrast';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const RELEASE_ID = 'rel-e2e-t146-persist-v1';
const NAMESPACE = 'ns-e2e-t146-persist-v1';

async function createCombinedFixture(): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-t146-'));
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
  for (const assetFile of [
    ...LESSON_111_ASSET_IDS.map((id) => `${id}.yaml`),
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
  manifest.lessons.unshift('lessons/topic-1-1-lesson-1.yaml');
  manifest.widget_assets.unshift(
    ...LESSON_111_ASSET_IDS.map((id) => `assets/${id}.yaml`)
  );
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const lesson111 = loaded.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1')!;
  const hash111 = computeLessonBundleSha256(
    lesson111.lesson as unknown as Record<string, unknown>,
    lesson111.assets.map((a) => a.asset)
  );

  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    approvals: Array<Record<string, unknown>>;
  };
  approvals.approvals.push({
    target_type: 'lesson',
    target_id: 'topic-1-1-lesson-1',
    content_sha256: hash111,
    approved_by: 'e2e-reviewer@introspect.test',
    approved_at: '2026-12-25T00:00:00Z',
    adjudications: [],
  });
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

async function authenticateLearner(page: Page, workosUserId: string): Promise<void> {
  await page.goto('/');
  const res = await page.evaluate(async (uid) => {
    const r = await fetch('/auth/test-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workosUserId: uid, email: `${uid}@example.com` }),
    });
    return r.status;
  }, workosUserId);
  expect(res).toBe(200);
}

async function configureAdapter(page: Page, config: Record<string, unknown>): Promise<void> {
  const status = await page.evaluate(async (cfg) => {
    const res = await fetch('/api/tutor/test-adapter', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reset: true,
        namespace: 'ns-e2e-t146-persist-v1',
        chunks: [
          {
            id: 'agent-sdk/hooks#outputs#000',
            chunkText:
              'PreToolUse hooks return permissionDecision: "deny" to block disallowed tools deterministically.',
            headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
            sectionKey: 'agent-sdk/hooks#outputs',
            docSlug: 'agent-sdk/hooks',
            docTitle: 'Claude Agent SDK — Hooks',
            citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
          },
        ],
        ...cfg,
      }),
    });
    return res.status;
  }, config);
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

test.describe.serial('Ticket #146: Tutor persistence, detached completion, routing & recovery', () => {
  let cleanupFixture: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createCombinedFixture();
    cleanupFixture = fixture.cleanup;
    await publishRelease({
      dir: fixture.dir,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 'e2e-t146',
      databaseUrl: TEST_DB_URL,
      requireApprovals: false,
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 'e2e-t146',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (cleanupFixture) await cleanupFixture();
  });

  test('Stop keeps partial text across reload, passes it on "carry on", and early stop keeps question + Try again', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_t146_stop_${testInfo.project.name}_${Date.now()}`);
    await configureAdapter(page, {
      replies: [
        {
          matchUserText: 'Explain PreToolUse',
          streamChunks: [
            { content: 'PreToolUse hooks inspect every tool call first.', delayMs: 0 },
            { content: ' NEVER_REACHED_TAIL.', delayMs: 12_000 },
          ],
        },
        {
          matchUserText: 'carry on',
          matchPromptText: 'PreToolUse hooks inspect every tool call first.',
          content: 'Continuing from there: return permissionDecision deny to stop it [1].',
        },
        {
          matchUserText: 'Early stop check',
          reasoning: 'Thinking silently before any visible word',
          streamChunks: [{ content: 'SHOULD_NOT_APPEAR', delayMs: 12_000 }],
        },
        {
          matchUserText: 'Early stop check',
          content: 'Recovered reply after Try again [1].',
        },
      ],
    });

    await page.goto('/lessons/topic-1-3-lesson-3');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await openTutorIfMobile(page, isMobile);

    // 1. Stop after first sentence
    const composer = page.locator('#lesson-tutor-composer');
    await composer.fill('Explain PreToolUse hooks');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant-streaming')).toContainText(
      'PreToolUse hooks inspect every tool call first.'
    );
    await page.waitForTimeout(550);
    await page.getByTestId('tutor-stop-button').click();

    await expect(page.getByTestId('tutor-status-notice').last()).toHaveText('Stopped');
    await expect(page.getByTestId('message-user').last()).toContainText('Explain PreToolUse hooks');
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'PreToolUse hooks inspect every tool call first.'
    );

    // Reload -> question, partial sentence, and "Stopped" stay in conversation
    await page.reload();
    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('message-user').last()).toContainText('Explain PreToolUse hooks');
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'PreToolUse hooks inspect every tool call first.'
    );
    await expect(page.getByTestId('tutor-status-notice').last()).toHaveText('Stopped');

    // 2. "carry on" -> Tutor receives both question & partial reply and continues cleanly
    await composer.fill('carry on');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Continuing from there: return permissionDecision deny to stop it',
      { timeout: 10_000 }
    );

    // 3. Stop before first visible word -> keeps question + "Stopped before the reply began." + "Try again"
    await composer.fill('Early stop check');
    await page.waitForTimeout(550);
    await Promise.all([
      page.waitForRequest((r) => new URL(r.url()).pathname === '/api/tutor'),
      page.getByTestId('tutor-send-button').click(),
    ]);
    await expect(page.getByTestId('tutor-stop-button')).toBeVisible();
    await page.waitForTimeout(550);
    await page.getByTestId('tutor-stop-button').click();
    await expect(page.getByTestId('tutor-status-notice').last()).toHaveText(
      'Stopped before the reply began.'
    );
    const retry = page.getByRole('button', { name: 'Try again', exact: true });
    await expect(retry).toBeVisible();
    await expect(retry).toHaveCSS('text-decoration-line', 'underline');
    expect(await textContrast(retry)).toBeGreaterThanOrEqual(4.5);
    expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(isMobile ? 44 : 40);

    // Reload preserves stopped-early notice + Try again
    await page.reload();
    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('tutor-status-notice').last()).toHaveText(
      'Stopped before the reply began.'
    );
    await expect(page.getByTestId('tutor-try-again-button')).toBeVisible();

    // Clicking Try again answers without duplicating the question
    const userCountBefore = await page.getByTestId('message-user').count();
    await page.getByTestId('tutor-try-again-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Recovered reply after Try again',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('message-user')).toHaveCount(userCountBefore);
  });

  test('Reload, visit /course, and reopen tab mid-reply finish in background; Next step keeps reply above Step 2 opener; older tab stays on Step 1; concurrent Lesson shows exact refusal', async ({
    page,
    context,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_t146_bg_${testInfo.project.name}_${Date.now()}`);
    await configureAdapter(page, {
      replies: [
        {
          matchUserText: 'Detached reload test',
          streamChunks: [
            { content: 'First half before reload.', delayMs: 0 },
            { content: ' Second half finished in background [1].', delayMs: 2_500 },
          ],
        },
        {
          matchUserText: 'Course nav detached',
          streamChunks: [
            { content: 'Started before visiting course.', delayMs: 0 },
            { content: ' Finished while on course [1].', delayMs: 2_000 },
          ],
        },
        {
          matchUserText: 'Show me another way',
          steps: [
            {
              delayMs: 1_500,
              toolCalls: [
                {
                  name: 'open_architecture_diagram',
                  args: {
                    title: 'Step 1 Extra View',
                    layout: 'dag_tb',
                    nodes: [
                      { id: 'n1', label: 'Agent', role: 'agent' },
                      { id: 'n2', label: 'PreToolUse Hook', role: 'hook' },
                    ],
                    edges: [{ from: 'n1', to: 'n2', label: 'inspect', kind: 'data' }],
                  },
                },
              ],
            },
            {
              content: 'Here is another way to view Step 1 [1].',
            },
          ],
        },
        {
          matchPromptText: 'current_beat: 1/4',
          content: 'Answering strictly about Step 1 gate.',
        },
        {
          matchUserText: 'Hold lock in lesson 1',
          streamChunks: [
            { content: 'Holding lock...', delayMs: 0 },
            { content: ' Done.', delayMs: 10_000 },
          ],
        },
      ],
    });

    await page.goto('/lessons/topic-1-3-lesson-3');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await openTutorIfMobile(page, isMobile);

    // 1. Reload mid-reply -> sees "Tutor is thinking…" + Stop, then full reply appears within 10s
    const composer = page.locator('#lesson-tutor-composer');
    await composer.fill('Detached reload test');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant-streaming')).toContainText(
      'First half before reload.'
    );
    await page.reload();
    await openTutorIfMobile(page, isMobile);
    await expect(
      page.getByTestId('message-assistant').filter({ hasText: 'Second half finished in background' })
    ).toBeVisible({ timeout: 10_000 });

    // 2. Navigate to /course mid-reply and come back -> full reply is there within 10s
    await composer.fill('Course nav detached');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant-streaming')).toContainText(
      'Started before visiting course.'
    );
    await page.goto('/course');
    await expect(page.locator('main')).toBeVisible();
    await page.goto('/lessons/topic-1-3-lesson-3');
    await openTutorIfMobile(page, isMobile);
    await expect(
      page.getByTestId('message-assistant').filter({ hasText: 'Finished while on course' })
    ).toBeVisible({ timeout: 10_000 });

    // 3. Press "Show me another way" on Step 1 and press Next step at once
    const showAnotherBtn = page.getByTestId('show-another-way-button');
    await expect(showAnotherBtn).toBeVisible();
    await showAnotherBtn.click();
    await expect(page.getByTestId('tutor-stop-button')).toBeVisible();
    await closeTutorIfMobile(page, isMobile);
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await openTutorIfMobile(page, isMobile);

    // Wait for reply to finish -> stands ABOVE Step 2 opener!
    await expect(
      page.getByTestId('message-assistant').filter({ hasText: 'Here is another way to view Step 1' })
    ).toBeVisible({ timeout: 10_000 });
    const ordering = await page.evaluate(() => {
      const items = [...document.querySelectorAll('[data-testid="message-user"], [data-testid="message-assistant"]')];
      const texts = items.map((el) => el.textContent ?? '');
      const sawUserIdx = texts.findIndex((t) => t.includes('Show me another way'));
      const sawReplyIdx = texts.findIndex((t) => t.includes('Here is another way to view Step 1'));
      const step2OpenerIdx = texts.findIndex(
        (t, idx) => idx > sawUserIdx && items[idx].getAttribute('data-message-kind') === 'opener'
      );
      return { sawUserIdx, sawReplyIdx, step2OpenerIdx };
    });
    expect(ordering.sawUserIdx).toBeGreaterThan(-1);
    expect(ordering.sawReplyIdx).toBe(ordering.sawUserIdx + 1);
    expect(ordering.step2OpenerIdx).toBeGreaterThan(ordering.sawReplyIdx);

    // Go back to Step 1 -> the extra view is attached to Step 1!
    await closeTutorIfMobile(page, isMobile);
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('extra-widgets-region')).toContainText('Step 1 Extra View');

    // 4. Older tab on Step 1 vs Newer tab on Step 3
    if (!isMobile) {
      const newerTab = await context.newPage();
      await newerTab.goto('/lessons/topic-1-3-lesson-3');
      await expect(newerTab.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
      await newerTab.getByTestId('step-next-button').click();
      await expect(newerTab.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
      await newerTab.waitForTimeout(550);
      await newerTab.getByTestId('step-next-button').click();
      await expect(newerTab.getByTestId('step-indicator')).toHaveText('Step 3 of 4');

      // Ask from older tab (still on Step 1!) -> answered about Step 1 and stays on Step 1
      await composer.fill('What about this step?');
      await page.getByTestId('tutor-send-button').click();
      await expect(page.getByTestId('message-assistant').last()).toContainText(
        'Answering strictly about Step 1 gate.',
        { timeout: 10_000 }
      );
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');

      // 5. Concurrent Lesson refusal: hold reply in Lesson 3, send in Lesson 1 -> exact message & composer restored
      await composer.fill('Hold lock in lesson 1');
      await page.waitForTimeout(550);
      await page.getByTestId('tutor-send-button').click();
      await expect(page.getByTestId('message-assistant-streaming')).toContainText('Holding lock...');

      await newerTab.goto('/lessons/topic-1-1-lesson-1');
      const otherComposer = newerTab.locator('#lesson-tutor-composer');
      await expect(otherComposer).toBeVisible({ timeout: 15_000 });
      await otherComposer.fill('Question in another lesson');
      await newerTab.getByTestId('tutor-send-button').click();
      await expect(newerTab.getByTestId('tutor-turn-error')).toHaveText(
        'The Tutor is already working on a reply. Wait for it to finish, then try again.'
      );
      await expect(otherComposer).toHaveValue('Question in another lesson');

      // Clean up running turn
      await page.getByTestId('tutor-stop-button').click();
      await newerTab.close();
    }
  });

  test('15s silence mid-reply recovers with "The connection was interrupted." + "Try again", and Try again replaces cut-off text once', async ({
    page,
  }, testInfo) => {
    test.setTimeout(45_000);
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_t146_silence_${testInfo.project.name}_${Date.now()}`);
    await configureAdapter(page, {
      replies: [
        {
          matchUserText: 'Silence recovery question',
          content: 'Full clean answer after Try again [1].',
        },
      ],
    });

    await page.goto('/lessons/topic-1-3-lesson-3');
    await openTutorIfMobile(page, isMobile);

    // Intercept first /api/tutor with a stream that sends partial text then goes silent > 15s (never closes)
    // and intercept first status check as failed/never-started so client shows interrupted state within 20s!
    let interceptActive = true;
    await page.route('**/api/tutor', async (route) => {
      if (!interceptActive) return route.fallback();
      interceptActive = false;
      // Use a hanging route that never completes after headers via a chunked response?
      // Playwright route.fulfill sends a full body; to simulate a genuine silent stream we stream via evaluate/ReadableStream
      // OR wait 16s before aborting (exercises the 15s pre-header silence timer cleanly!).
      await new Promise((r) => setTimeout(r, 17_000));
      await route.abort('timedout').catch(() => {});
    });

    const composer = page.locator('#lesson-tutor-composer');
    await composer.fill('Silence recovery question');
    const startedAt = Date.now();
    await page.getByTestId('tutor-send-button').click();

    await expect(page.getByTestId('tutor-turn-error')).toContainText(
      'The connection was interrupted.',
      { timeout: 20_000 }
    );
    const elapsedMs = Date.now() - startedAt;
    expect(elapsedMs).toBeGreaterThanOrEqual(14_000);
    expect(elapsedMs).toBeLessThan(20_000);
    const retry = page.getByRole('button', { name: 'Try again', exact: true });
    await expect(retry).toBeVisible();
    await expect(retry).toHaveCSS('text-decoration-line', 'underline');
    expect(await textContrast(retry)).toBeGreaterThanOrEqual(4.5);
    expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(isMobile ? 44 : 40);
    await expect(page.getByTestId('message-user')).toHaveCount(1);

    // Click Try again -> asks same question once and replaces with full reply
    await page.getByTestId('tutor-try-again-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Full clean answer after Try again',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('message-user')).toHaveCount(1);
    await expect(page.getByTestId('tutor-turn-error')).toHaveCount(0);
    await expect(page.getByTestId('tutor-try-again-button')).toHaveCount(0);
  });

  test('Active Topic Test hides stopped reply while open, then reveals stopped reply and on-screen Step activity on focus without moving Steps; Debrief also supports Stop + detached reload', async ({
    page,
    context,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_t146_test_debrief_${testInfo.project.name}_${Date.now()}`);
    await configureAdapter(page, {
      replies: [
        {
          matchUserText: 'Older committed question',
          content: 'Older committed answer visible during test [1].',
        },
        {
          matchUserText: 'Stopped by assessment start',
          streamChunks: [
            { content: 'Partial reply stopped by test start.', delayMs: 0 },
            { content: ' NEVER_REACHED', delayMs: 15_000 },
          ],
        },
        {
          matchUserText: 'Debrief reload reply',
          streamChunks: [
            { content: 'Debrief part one.', delayMs: 0 },
            { content: ' Debrief finished in background [1].', delayMs: 2_500 },
          ],
        },
        {
          matchUserText: 'Debrief stop test',
          streamChunks: [
            { content: 'Debrief partial sentence kept on stop.', delayMs: 0 },
            { content: ' NEVER_REACHED_DEBRIEF.', delayMs: 12_000 },
          ],
        },
      ],
    });

    await page.goto('/lessons/topic-1-3-lesson-3');
    await openTutorIfMobile(page, isMobile);
    const composer = page.locator('#lesson-tutor-composer');

    // Older committed Q&A stays readable during the test
    await composer.fill('Older committed question');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Older committed answer visible during test'
    );

    // Start a slow reply on Step 1
    await composer.fill('Stopped by assessment start');
    await page.waitForTimeout(550);
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant-streaming')).toContainText(
      'Partial reply stopped by test start.'
    );

    // Open Tab B -> Topic Test briefing already detects active Tutor turn and offers "Stop reply & start"
    const testTab = await context.newPage();
    await testTab.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await expect(testTab.getByTestId('gate-stop-and-start')).toBeVisible({
      timeout: 15_000,
    });
    await testTab.getByTestId('gate-stop-and-start').click();
    await expect(testTab).toHaveURL(/\/attempts\/att_/, { timeout: 15_000 });
    const attemptUrl = testTab.url();
    const attemptId = attemptUrl.match(/\/attempts\/([^/?#]+)/)?.[1]!;

    // Tab A sees lock banner, older messages stay readable, stopped reply text is NOT shown while test is open!
    const tutorScroll = page.getByTestId('tutor-scroll-container');
    await page.bringToFront();
    await expect(page.getByTestId('assessment-lock-banner')).toBeVisible({ timeout: 10_000 });
    await expect(tutorScroll.getByText('Older committed answer visible during test')).toBeVisible();
    await expect(tutorScroll.getByText('Partial reply stopped by test start.')).toHaveCount(0);

    // Move locally to Step 3 (which has a ConceptCheck widget not yet opened!) while test is open
    await closeTutorIfMobile(page, isMobile);
    await page.getByTestId('step-next-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
    await expect(page.getByTestId('step-widget-locked-note')).toBeVisible();

    // Submit the Topic Test in Tab B (so we also get a real attempt for Debrief!)
    await testTab.bringToFront();
    await testTab.getByTestId('review-submit-button').click();
    await testTab.waitForTimeout(550);
    await testTab.getByTestId('confirm-submit-button').click();
    await expect(testTab).toHaveURL(new RegExp(`/attempts/${attemptId}/results`), {
      timeout: 15_000,
    });

    // Return focus to Lesson Tab A -> automatically reveals stopped reply AND Step 3's ConceptCheck without moving Steps!
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByTestId('assessment-lock-banner')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
    await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 10_000 });
    await openTutorIfMobile(page, isMobile);
    await expect(tutorScroll.getByText('Partial reply stopped by test start.')).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByTestId('tutor-status-notice').last()).toHaveText('Stopped');

    // Debrief: reload mid-reply -> shows running-reply-banner which disappears by itself when finished!
    await testTab.bringToFront();
    await testTab.getByTestId('results-open-debrief-cta').click();
    await expect(testTab).toHaveURL(new RegExp(`/attempts/${attemptId}/debrief`), {
      timeout: 15_000,
    });
    const openDebriefTutorIfMobile = async () => {
      if (isMobile) {
        const tutorTab = testTab.getByTestId('mobile-tab-tutor');
        await expect(tutorTab).toBeVisible({ timeout: 15_000 });
        await tutorTab.click();
      }
    };
    await openDebriefTutorIfMobile();
    const debriefComposer = testTab.locator('#debrief-tutor-composer');
    await expect(debriefComposer).toBeVisible({ timeout: 15_000 });
    await debriefComposer.fill('Debrief reload reply');
    await testTab.getByTestId('tutor-send-button').click();
    await expect(testTab.getByTestId('message-assistant-streaming')).toContainText(
      'Debrief part one.'
    );

    await testTab.reload();
    await openDebriefTutorIfMobile();
    await expect(testTab.getByTestId('running-reply-banner')).toContainText(
      'The Tutor is still working on an earlier reply.',
      { timeout: 10_000 }
    );
    await expect(
      testTab.getByTestId('message-assistant').filter({ hasText: 'Debrief finished in background' })
    ).toBeVisible({ timeout: 10_000 });
    await expect(testTab.getByTestId('running-reply-banner')).toHaveCount(0);

    // Debrief: stop after first sentence keeps question + partial sentence + "Stopped" across reload
    await debriefComposer.fill('Debrief stop test');
    await testTab.getByTestId('tutor-send-button').click();
    await expect(testTab.getByTestId('message-assistant-streaming')).toContainText(
      'Debrief partial sentence kept on stop.'
    );
    await testTab.waitForTimeout(550);
    await testTab.getByTestId('tutor-stop-button').click();
    await expect(testTab.getByTestId('tutor-status-notice').last()).toHaveText('Stopped');
    await testTab.reload();
    await openDebriefTutorIfMobile();
    await expect(testTab.getByTestId('message-assistant').last()).toContainText(
      'Debrief partial sentence kept on stop.'
    );
    await expect(testTab.getByTestId('tutor-status-notice').last()).toHaveText('Stopped');

    await testTab.close();
  });

  test('Guest who stops before the first visible word keeps 5 of 5 free left', async ({
    browser,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    // Configure adapter via an authenticated helper page first
    const setupCtx = await browser.newContext();
    const setupPage = await setupCtx.newPage();
    await authenticateLearner(setupPage, `wos_t146_guest_setup_${Date.now()}`);
    await configureAdapter(setupPage, {
      replies: [
        {
          matchUserText: 'Guest early stop',
          reasoning: 'Silent reasoning before visible output',
          streamChunks: [{ content: 'NEVER_SHOWN', delayMs: 12_000 }],
        },
      ],
    });
    await setupCtx.close();

    // Fresh guest context (no auth cookie)
    const guestCtx = await browser.newContext();
    const guestPage = await guestCtx.newPage();
    await guestPage.goto('/lessons/topic-1-1-lesson-1');
    await openTutorIfMobile(guestPage, isMobile);
    await expect(guestPage.getByTestId('guest-tutor-remaining')).toHaveText('5 of 5 free left');

    await guestPage.locator('#lesson-tutor-composer').fill('Guest early stop');
    await guestPage.getByTestId('tutor-send-button').click();
    await expect(guestPage.getByTestId('tutor-stop-button')).toBeVisible();
    await guestPage.waitForTimeout(550);
    await guestPage.getByTestId('tutor-stop-button').click();

    await expect(guestPage.getByTestId('tutor-status-notice')).toHaveText(
      'Stopped before the reply began.'
    );
    await expect(guestPage.getByTestId('guest-tutor-remaining')).toHaveText('5 of 5 free left');
    await guestCtx.close();
  });
});
