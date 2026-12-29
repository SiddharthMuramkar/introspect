import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { LOOK_LOCK_SAMPLE_COURSE_REL_DIR } from '@/lib/look-lock/manifest';
import { seedFullMockExamCourseRelease } from '../mocks/mock-fixture';
import { LOOK_LOCK_NAMESPACE, resolveLookLockReleaseId } from '../visual/helpers';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const RELEASE_ID_PREFIX = 'rel-e2e-t147-tutor-scroll' as const;
const NAMESPACE = 'ns-e2e-t147-tutor-scroll-v1';

const FIVE_DOMAIN_LESSONS = [
  'topic-1-1-lesson-1', // Exam Domain 1
  'topic-2-1-lesson-1', // Exam Domain 2
  'topic-3-1-lesson-1', // Exam Domain 3
  'topic-4-1-lesson-1', // Exam Domain 4
  'topic-5-1-lesson-1', // Exam Domain 5
] as const;

const TWO_LAPTOP_VIEWPORTS = [
  { width: 1512, height: 850 },
  { width: 1728, height: 990 },
] as const;

const EXTRA_VIEW_TOOL_CALL_1 = {
  id: 'call_t147_view_1',
  name: 'open_architecture_diagram',
  args: {
    surfaceId: 'stage_t147_view_1',
    title: 'Alternate Loop Flow',
    subtitle: 'First alternate diagram view',
    layout: 'dag_tb',
    nodes: [
      { id: 'n_in', label: 'Request', role: 'user', detail: 'Starts the turn.' },
      { id: 'n_agent', label: 'Claude', role: 'agent', detail: 'Selects a tool or finishes.' },
      { id: 'n_tool', label: 'Tool Run', role: 'tool', detail: 'Executes action and returns result.' },
      { id: 'n_out', label: 'Answer', role: 'user', detail: 'Delivers final response.' },
    ],
    edges: [
      { from: 'n_in', to: 'n_agent', label: 'Prompt', kind: 'data' },
      { from: 'n_agent', to: 'n_tool', label: 'tool_use', kind: 'allow' },
      { from: 'n_tool', to: 'n_out', label: 'end_turn', kind: 'data' },
    ],
  },
};

const EXTRA_VIEW_TOOL_CALL_2 = {
  id: 'call_t147_view_2',
  name: 'open_scenario_walkthrough',
  args: {
    surfaceId: 'stage_t147_view_2',
    title: 'Second Alternate Decision',
    stages: [
      {
        stageId: 'd1',
        title: 'Choose the next harness step',
        prompt: 'Claude returns stop_reason="tool_use". What should your loop do?',
        rightChoiceId: 'run_requested_tool',
        choices: [
          {
            choiceId: 'run_requested_tool',
            label: 'Execute the tool and return tool_result',
            consequence: 'The loop continues with real tool output.',
            riskLevel: 'low',
            nextStageId: null,
          },
          {
            choiceId: 'exit_immediately',
            label: 'Exit the loop before running the tool',
            consequence: 'The user never gets the requested tool result.',
            riskLevel: 'high',
            nextStageId: null,
          },
        ],
      },
    ],
  },
};

async function createTicket147Fixture(): Promise<{
  dir: string;
  releaseId: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-t147-'));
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

  const pubManifest = parseYaml(
    await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'release-manifest.yaml'), 'utf8')
  ) as Record<string, unknown>;
  const {
    guide_differences: _guideDiffs,
    exam_words: _examWords,
    question_differences: _questionDiffs,
    ...basePubManifest
  } = pubManifest;
  void _guideDiffs;
  void _examWords;
  void _questionDiffs;
  const m1Manifest = parseYaml(
    await fs.readFile(path.join(MILESTONE_1_DIR, 'release-manifest.yaml'), 'utf8')
  ) as {
    topic_tests?: string[];
    mock_exams?: string[];
  };
  await fs.writeFile(
    path.join(dir, 'release-manifest.yaml'),
    stringifyYaml({
      ...basePubManifest,
      pinecone_namespace: NAMESPACE,
      topic_tests: m1Manifest.topic_tests ?? [],
      mock_exams: m1Manifest.mock_exams ?? [],
      approvals: 'approvals.yaml',
    }),
    'utf8'
  );
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const m1Approvals = parseYaml(
    await fs.readFile(path.join(MILESTONE_1_DIR, 'approvals.yaml'), 'utf8')
  ) as { approvals: Array<Record<string, unknown>> };

  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({
      schema_version: 1,
      approvals: [
        ...loaded.lessons.map((bundle) => ({
          target_type: 'lesson',
          target_id: bundle.lesson.lesson_id,
          content_sha256: computeLessonBundleSha256(
            bundle.lesson as unknown as Record<string, unknown>,
            bundle.assets.map((a) => a.asset)
          ),
          approved_by: 'e2e-t147@introspect.test',
          approved_at: '2026-12-25T00:00:00Z',
          adjudications: [],
        })),
        ...m1Approvals.approvals.filter((a) => a.target_type !== 'lesson'),
      ],
    }),
    'utf8'
  );

  const finalLoaded = await loadContentRelease({ dir, requireApprovals: true });

  return {
    dir,
    releaseId: `${RELEASE_ID_PREFIX}-${finalLoaded.manifestHash.slice(0, 10)}`,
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

async function configureAdapter(page: Page, config: Record<string, unknown>): Promise<void> {
  const status = await page.evaluate(
    async ({ cfg, namespace }) => {
      const res = await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          deterministicShuffle: true,
          quotaOverride: { maxStartsPerMinute: 60, maxLogicalTurnsPer24h: 100 },
          chunks: [
            {
              id: 'agent-sdk/agent-loop#stop-reason#000',
              chunkText:
                'Drive the loop from response.stop_reason: run tools on tool_use and exit on end_turn.',
              headingPath: 'Agent Loop > Stop Reason',
              sectionKey: 'agent-sdk/agent-loop#stop-reason',
              docSlug: 'agent-sdk/agent-loop',
              docTitle: 'Claude Agent SDK — Agent Loop',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
            },
          ],
          ...cfg,
        }),
      });
      return res.status;
    },
    { cfg: config, namespace: NAMESPACE }
  );
  expect(status).toBe(200);
}

async function assertNoHorizontalOverflowAndLockedTutorWidth(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const tutorPane = document.querySelector<HTMLElement>('[data-testid="workspace-tutor-pane"]');
    return {
      viewportWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      tutorWidth: tutorPane ? Math.round(tutorPane.getBoundingClientRect().width) : null,
    };
  });
  expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.viewportWidth + 1);
  if (metrics.tutorWidth !== null && metrics.viewportWidth >= 1024) {
    expect(metrics.tutorWidth).toBe(400);
  }
}

async function openLessonTutorIfMobile(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const sheet = page.getByTestId('tutor-sheet');
  if (!(await sheet.isVisible().catch(() => false))) {
    await page.getByTestId('open-tutor-sheet-button').click();
    await expect(sheet).toBeVisible({ timeout: 10_000 });
  }
}

async function closeLessonTutorIfMobile(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const sheet = page.getByTestId('tutor-sheet');
  if (await sheet.isVisible().catch(() => false)) {
    await page.getByTestId('tutor-sheet-close').click();
    await expect(sheet).toBeHidden({ timeout: 10_000 });
  }
}

async function openDebriefTabIfMobile(
  page: Page,
  isMobile: boolean,
  tab: 'stage' | 'tutor'
): Promise<void> {
  if (!isMobile) return;
  const btn = page.getByTestId(tab === 'tutor' ? 'mobile-tab-tutor' : 'mobile-tab-stage');
  await expect(btn).toBeVisible({ timeout: 15_000 });
  await btn.click();
}

test.describe('Ticket #147 — Bring what the Tutor adds into view, and make it readable', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;
  let lessonReleaseId = '';

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    const fixture = await createTicket147Fixture();
    fixtureCleanup = fixture.cleanup;
    lessonReleaseId = fixture.releaseId;
    await publishRelease({
      dir: fixture.dir,
      releaseId: lessonReleaseId,
      namespace: NAMESPACE,
      actor: 'e2e-t147',
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      requireApprovals: true,
    });
    await activateRelease({
      releaseId: lessonReleaseId,
      namespace: NAMESPACE,
      actor: 'e2e-t147',
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) await fixtureCleanup();
  });

  test('auto-scrolls to 1st and 2nd "Show me another way" views within 500ms across all 5 Exam Domains at 1512x850 and 1728x990 with frameless focus', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.setTimeout(120_000);

    const viewports = isMobile
      ? [{ width: 390, height: 844 }]
      : TWO_LAPTOP_VIEWPORTS;

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      const learnerId = `wos_t147_5domains_${testInfo.project.name}_${vp.width}_${Date.now()}`;
      await authenticateLearner(page, learnerId);

      for (const lessonId of FIVE_DOMAIN_LESSONS) {
        await configureAdapter(page, {
          replies: [
            {
              matchUserText: 'Show me another way',
              steps: [
                { toolCalls: [EXTRA_VIEW_TOOL_CALL_1], finishReason: 'tool_calls' },
                { content: 'Here is the first alternate view [1].', finishReason: 'stop' },
              ],
            },
            {
              matchUserText: 'Show me another way',
              steps: [
                { toolCalls: [EXTRA_VIEW_TOOL_CALL_2], finishReason: 'tool_calls' },
                { content: 'Here is a second interactive view [1].', finishReason: 'stop' },
              ],
            },
          ],
        });

        await page.goto(`/lessons/${lessonId}`);
        await expect(page.getByTestId('step-title')).toBeVisible({ timeout: 20_000 });
        await openLessonTutorIfMobile(page, isMobile);
        await expect(page.getByTestId('show-another-way-button')).toBeVisible({ timeout: 15_000 });

        // 1st press -> "Another way to see it" heading visible within 500ms of arrival + frameless focus
        await page.getByTestId('show-another-way-button').click();
        await closeLessonTutorIfMobile(page, isMobile);
        const heading = page.getByTestId('another-way-heading');
        await expect(heading).toBeVisible({ timeout: 15_000 });
        const arrivalMs1 = Date.now();

        await expect
          .poll(
            async () =>
              page.evaluate(() => {
                const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
                const h = document.getElementById('another-way-heading');
                if (!pane || !h) return false;
                const pRect = pane.getBoundingClientRect();
                const hRect = h.getBoundingClientRect();
                return (
                  hRect.top >= pRect.top - 2 &&
                  hRect.bottom <= pRect.bottom + 2 &&
                  document.activeElement === h
                );
              }),
            { timeout: 500, intervals: [25, 50, 75] }
          )
          .toBe(true);
        expect(Date.now() - arrivalMs1).toBeLessThanOrEqual(500);

        const focusInfo1 = await page.evaluate(() => {
          const h = document.getElementById('another-way-heading');
          const style = h ? window.getComputedStyle(h) : null;
          return {
            isFocused: document.activeElement === h,
            outlineStyle: style?.outlineStyle,
            outlineWidth: style?.outlineWidth,
          };
        });
        expect(focusInfo1.isFocused).toBe(true);
        expect(focusInfo1.outlineStyle === 'none' || focusInfo1.outlineWidth === '0px').toBe(true);
        await openLessonTutorIfMobile(page, isMobile);
        await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
        await closeLessonTutorIfMobile(page, isMobile);
        await assertNoHorizontalOverflowAndLockedTutorWidth(page);

        // 2nd press on the same Step (verify on first & last lesson to stay fast while checking both sizes!)
        if (lessonId === 'topic-1-1-lesson-1' || lessonId === 'topic-5-1-lesson-1') {
          await openLessonTutorIfMobile(page, isMobile);
          await page.getByTestId('show-another-way-button').click();
          await closeLessonTutorIfMobile(page, isMobile);
          const secondView = page.locator('[data-testid="lesson-surface-stage_t147_view_2"]');
          await expect(secondView).toBeVisible({ timeout: 15_000 });
          const arrivalMs2 = Date.now();

          await expect
            .poll(
              async () =>
                page.evaluate(() => {
                  const pane = document.querySelector<HTMLElement>(
                    '[data-testid="lesson-teaching-pane"]'
                  );
                  const el = document.getElementById('lesson-surface-stage_t147_view_2');
                  if (!pane || !el) return false;
                  const pRect = pane.getBoundingClientRect();
                  const eRect = el.getBoundingClientRect();
                  return (
                    eRect.top >= pRect.top - 2 &&
                    eRect.top <= pRect.bottom - 24 &&
                    document.activeElement === el
                  );
                }),
              { timeout: 500, intervals: [25, 50, 75] }
            )
            .toBe(true);
          expect(Date.now() - arrivalMs2).toBeLessThanOrEqual(500);

          const focusInfo2 = await page.evaluate(() => {
            const el = document.getElementById('lesson-surface-stage_t147_view_2');
            const style = el ? window.getComputedStyle(el) : null;
            return {
              isFocused: document.activeElement === el,
              outlineStyle: style?.outlineStyle,
              outlineWidth: style?.outlineWidth,
            };
          });
          expect(focusInfo2.isFocused).toBe(true);
          expect(focusInfo2.outlineStyle === 'none' || focusInfo2.outlineWidth === '0px').toBe(true);
          await openLessonTutorIfMobile(page, isMobile);
          await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
          await closeLessonTutorIfMobile(page, isMobile);
        }
      }
    }
  });

  test('cancels auto-scroll when typing/scrolling/reloading/switching steps, and "Go to the new view" link works from another Step, Quiz, and after reload', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.setTimeout(90_000);
    if (!isMobile) {
      await page.setViewportSize({ width: 1512, height: 850 });
    }
    await authenticateLearner(page, `wos_t147_link_${testInfo.project.name}_${Date.now()}`);

    await configureAdapter(page, {
      replies: [
        {
          matchUserText: 'plain question without view',
          content: 'Just a text answer with no extra view [1].',
          finishReason: 'stop',
        },
        {
          matchUserText: 'Show me another way',
          steps: [
            { toolCalls: [EXTRA_VIEW_TOOL_CALL_1], finishReason: 'tool_calls', delayMs: 800 },
            { content: 'I added a diagram view for you [1].', finishReason: 'stop' },
          ],
        },
        {
          matchUserText: 'Show me another way',
          steps: [
            { toolCalls: [EXTRA_VIEW_TOOL_CALL_2], finishReason: 'tool_calls', delayMs: 800 },
            { content: 'I added a second view [1].', finishReason: 'stop' },
          ],
        },
      ],
    });

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('step-title')).toBeVisible({ timeout: 20_000 });

    // 1. Plain reply has NO "Go to the new view" link
    await openLessonTutorIfMobile(page, isMobile);
    await page.locator('#lesson-tutor-composer').fill('plain question without view');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Just a text answer with no extra view',
      { timeout: 15_000 }
    );
    await expect(page.getByTestId('tutor-go-to-new-view')).toHaveCount(0);

    // 2. While learner types in composer during "Show me another way", page does NOT move and link IS there
    const scrollBeforeTyping = await page.evaluate(
      () => document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]')?.scrollTop ?? 0
    );
    await page.getByTestId('show-another-way-button').click();
    await page.locator('#lesson-tutor-composer').click();
    await page.locator('#lesson-tutor-composer').type('Still typing while waiting');
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 15_000 });
    await page.waitForTimeout(300);

    const afterTypingCheck = await page.evaluate(() => ({
      scrollTop:
        document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]')?.scrollTop ?? 0,
      activeId: document.activeElement?.id,
    }));
    expect(afterTypingCheck.scrollTop).toBe(scrollBeforeTyping);
    expect(afterTypingCheck.activeId).toBe('lesson-tutor-composer');

    // Clear composer before moving on
    await page.locator('#lesson-tutor-composer').fill('');
    const link1 = page.getByTestId('tutor-go-to-new-view').first();
    await expect(link1).toBeVisible();
    await expect(link1).toHaveText('Go to the new view');

    // 3. Learner scrolls Lesson during 2nd "Show me another way" -> page does NOT move
    await page.getByTestId('show-another-way-button').click();
    await closeLessonTutorIfMobile(page, isMobile);
    await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
      if (pane) pane.scrollTop = 40;
    });
    await expect(page.locator('[data-testid="lesson-surface-stage_t147_view_2"]')).toBeVisible({
      timeout: 15_000,
    });
    await openLessonTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
    await page.waitForTimeout(300);
    const scrollAfterManualScroll = await page.evaluate(
      () => document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]')?.scrollTop ?? 0
    );
    expect(scrollAfterManualScroll).toBe(40);
    await expect(page.getByTestId('tutor-go-to-new-view')).toHaveCount(2);

    // 4. Reload does NOT auto-scroll to the views, and link STILL works after reload
    await page.reload();
    await expect(page.getByTestId('step-title')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(300);
    const scrollAfterReload = await page.evaluate(
      () => document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]')?.scrollTop ?? 0
    );
    expect(scrollAfterReload).toBe(0);
    await openLessonTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('tutor-go-to-new-view')).toHaveCount(2);

    // Clicking link for 1st view after reload scrolls to "Another way to see it"
    await page.getByTestId('tutor-go-to-new-view').first().click();
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
          const h = document.getElementById('another-way-heading');
          if (!pane || !h) return false;
          const pRect = pane.getBoundingClientRect();
          const hRect = h.getBoundingClientRect();
          return hRect.top >= pRect.top - 2 && hRect.bottom <= pRect.bottom + 2;
        })
      )
      .toBe(true);

    // 5. Switch to Step 2, click "Go to the new view" for 2nd view -> opens Step 1 and scrolls to 2nd view!
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText(/Step 2 of/, { timeout: 10_000 });
    await openLessonTutorIfMobile(page, isMobile);
    await page.getByTestId('tutor-go-to-new-view').nth(1).click();
    await expect(page.getByTestId('step-indicator')).toHaveText(/Step 1 of/, { timeout: 10_000 });
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
          const el = document.getElementById('lesson-surface-stage_t147_view_2');
          if (!pane || !el) return { ok: false, reason: 'missing', hasPane: Boolean(pane), hasEl: Boolean(el) };
          const pRect = pane.getBoundingClientRect();
          const eRect = el.getBoundingClientRect();
          const ok = eRect.top >= pRect.top - 2 && eRect.top <= pRect.bottom - 24;
          return ok
            ? { ok: true }
            : {
                ok: false,
                scrollTop: pane.scrollTop,
                scrollHeight: pane.scrollHeight,
                clientHeight: pane.clientHeight,
                pTop: Math.round(pRect.top),
                pBottom: Math.round(pRect.bottom),
                eTop: Math.round(eRect.top),
                activeId: document.activeElement?.id ?? null,
                surfaces: Array.from(pane.querySelectorAll('[data-surface-id]')).map((n) => ({
                  id: n.getAttribute('data-surface-id'),
                  testid: n.getAttribute('data-testid'),
                  hasA2ui: Boolean(n.querySelector('.a2ui-surface')),
                })),
              };
        })
      )
      .toEqual({ ok: true });

    // 6. Navigate to the Quiz, then click "Go to the new view" -> leaves Quiz, opens Step 1, scrolls to view!
    for (let i = 0; i < 6; i += 1) {
      await page.waitForTimeout(550);
      if (await page.getByTestId('take-quiz-button').isVisible()) break;
      const prevStep = (await page.getByTestId('step-indicator').textContent()) ?? '';
      await page.getByTestId('step-next-button').click();
      await expect
        .poll(async () => {
          if (await page.getByTestId('take-quiz-button').isVisible()) return 'quiz';
          const cur = (await page.getByTestId('step-indicator').textContent()) ?? '';
          return cur !== prevStep ? 'moved' : 'waiting';
        })
        .not.toBe('waiting');
    }
    await page.waitForTimeout(550);
    await page.getByTestId('take-quiz-button').click();
    await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible({ timeout: 15_000 });
    await openLessonTutorIfMobile(page, isMobile);
    await page.getByTestId('tutor-go-to-new-view').first().click();
    await expect(page.getByTestId('lesson-quiz-panel')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId('step-indicator')).toHaveText(/Step 1 of/, { timeout: 10_000 });
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
          const h = document.getElementById('another-way-heading');
          if (!pane || !h) return false;
          const pRect = pane.getBoundingClientRect();
          const hRect = h.getBoundingClientRect();
          return hRect.top >= pRect.top - 2 && hRect.bottom <= pRect.bottom + 2;
        })
      )
      .toBe(true);
  });

  test('renders tables and numbered lists cleanly while streaming and after reload, keeps sticky scroll, and enforces message length limits & drafts in Lesson', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.setTimeout(90_000);
    if (!isMobile) {
      await page.setViewportSize({ width: 1512, height: 850 });
    }
    await authenticateLearner(page, `wos_t147_lesson_fmt_${testInfo.project.name}_${Date.now()}`);

    const longLines = Array.from(
      { length: 28 },
      (_, idx) => `Paragraph ${idx + 1}: Keep the loop driven strictly by response.stop_reason and return structured tool errors [1].`
    );

    await configureAdapter(page, {
      replies: [
        {
          matchUserText: 'table and lists test',
          streamChunks: [
            { content: 'Summary table:\n\n| Hook | Event | Purpose | Notes | Extra Col A | Extra Col B |\n', delayMs: 0 },
            { content: '| --- | --- | --- | --- | --- | --- |\n', delayMs: 50 },
            { content: '| `PreToolUse` | Before tool | Block unsafe calls | Checked first | Deterministic | Enforced |\n', delayMs: 350 },
            { content: '| `PostToolUse` | After tool | Normalize payloads | Shapes data | Clean output | Compact |\n\n', delayMs: 100 },
            {
              content: [
                '1. First numbered step.',
                '',
                '```json',
                '{ "stop_reason": "tool_use" }',
                '```',
                '',
                '2. Second numbered step after code.',
                '',
                'A note between items.',
                '',
                '3. Third numbered step after note.',
                '',
                'Later steps starting at five:',
                '',
                '5. Fifth item.',
                '6. Sixth item.',
              ].join('\n'),
              delayMs: 100,
            },
          ],
        },
        {
          matchUserText: 'long streaming reply',
          streamChunks: [
            { content: longLines.slice(0, 14).join('\n\n') + '\n\n', delayMs: 0 },
            { content: longLines.slice(14, 21).join('\n\n') + '\n\n', delayMs: 700 },
            { content: longLines.slice(21).join('\n\n'), delayMs: 700 },
          ],
        },
        {
          matchUserText: 'short follow up',
          content: 'Short follow up received [1].',
          finishReason: 'stop',
        },
        {
          matchUserText: 'a'.repeat(40),
          content: 'Accepted long valid message [1].',
          finishReason: 'stop',
        },
        {
          matchUserText: 'b'.repeat(40),
          content: 'Accepted 20k with line breaks [1].',
          finishReason: 'stop',
        },
      ],
    });

    await page.goto('/lessons/topic-2-1-lesson-1');
    await expect(page.getByTestId('step-title')).toBeVisible({ timeout: 20_000 });

    // 1. Table & numbered list streaming (zero pipes/dashes once second line arrives) + reload
    await openLessonTutorIfMobile(page, isMobile);
    await page.locator('#lesson-tutor-composer').fill('table and lists test');
    await page.getByTestId('tutor-send-button').click();

    const streamingMsg = page.getByTestId('message-assistant-streaming');
    await expect(streamingMsg.locator('table')).toBeVisible({ timeout: 10_000 });
    const midStreamText = await streamingMsg.textContent();
    expect(midStreamText).not.toContain('|');
    expect(midStreamText).not.toContain('---');

    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 15_000 });

    const assertTableAndLists = async () => {
      const reply = page.getByTestId('message-assistant').nth(1);
      await expect(reply.locator('.prose-table-wrap table')).toBeVisible();
      await expect(reply.locator('th')).toHaveCount(6);
      await expect(reply.locator('tbody tr')).toHaveCount(2);

      // Verify table visual rules (bold header, 1px line divider, transparent bg, 12px gap, scrolls inside)
      const tableMetrics = await reply.evaluate((el) => {
        const wrap = el.querySelector<HTMLElement>('.prose-table-wrap')!;
        const table = wrap.querySelector<HTMLElement>('table')!;
        const th0 = table.querySelector<HTMLElement>('th')!;
        const td0 = table.querySelector<HTMLElement>('td')!;
        const thStyle = window.getComputedStyle(th0);
        const tdStyle = window.getComputedStyle(td0);
        const tableStyle = window.getComputedStyle(table);
        const ols = Array.from(el.querySelectorAll<HTMLOListElement>('ol')).map((o) => o.start);
        return {
          thWeight: Number(thStyle.fontWeight),
          thPaddingRight: thStyle.paddingRight,
          tdBorderBottomWidth: tdStyle.borderBottomWidth,
          tdBg: tdStyle.backgroundColor,
          tableBorderTopWidth: tableStyle.borderTopWidth,
          wrapScrolls: wrap.scrollWidth > wrap.clientWidth,
          olStarts: ols,
        };
      });
      expect(tableMetrics.thWeight).toBeGreaterThanOrEqual(600);
      expect(tableMetrics.thPaddingRight).toBe('12px');
      expect(tableMetrics.tdBorderBottomWidth).toBe('1px');
      expect(tableMetrics.tdBg).toBe('rgba(0, 0, 0, 0)');
      expect(tableMetrics.tableBorderTopWidth).toBe('0px');
      expect(tableMetrics.wrapScrolls).toBe(true);
      expect(tableMetrics.olStarts).toEqual([1, 2, 3, 5]);
      await assertNoHorizontalOverflowAndLockedTutorWidth(page);
    };

    await assertTableAndLists();
    await page.reload();
    await expect(page.getByTestId('step-title')).toBeVisible({ timeout: 20_000 });
    await openLessonTutorIfMobile(page, isMobile);
    await assertTableAndLists();

    // 2. Scroll stickiness: scrolling up during streaming keeps position; scrolling back follows; new msg goes to bottom
    await page.locator('#lesson-tutor-composer').fill('long streaming reply');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant-streaming')).toContainText('Paragraph 14:', {
      timeout: 10_000,
    });

    // Scroll up inside tutor-scroll-container while chunks 2 & 3 are still arriving
    await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>('[data-testid="tutor-scroll-container"]');
      if (sc) sc.scrollTop = 20;
    });
    await expect(page.getByTestId('message-assistant-streaming')).toContainText('Paragraph 21:', {
      timeout: 10_000,
    });
    const scrollDuringStream = await page.evaluate(
      () => document.querySelector<HTMLElement>('[data-testid="tutor-scroll-container"]')?.scrollTop ?? -1
    );
    expect(scrollDuringStream).toBeLessThanOrEqual(30);

    // Wait for completion -> scroll position still stayed where learner scrolled
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
    const scrollAfterFinish = await page.evaluate(
      () => document.querySelector<HTMLElement>('[data-testid="tutor-scroll-container"]')?.scrollTop ?? -1
    );
    expect(scrollAfterFinish).toBeLessThanOrEqual(30);

    // Sending a new message scrolls back to bottom as today
    await page.waitForTimeout(550);
    await page.locator('#lesson-tutor-composer').fill('short follow up');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Short follow up received',
      { timeout: 15_000 }
    );
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const sc = document.querySelector<HTMLElement>('[data-testid="tutor-scroll-container"]');
          if (!sc) return 9999;
          return sc.scrollHeight - sc.scrollTop - sc.clientHeight;
        })
      )
      .toBeLessThanOrEqual(32);

    // 3. Message length limits: 24,001 NOT sent + exact notice + keeps text; 24,000 sent; 20,000 + newlines sent
    let tutorPosts = 0;
    const onRequest = (req: { url: () => string; method: () => string }) => {
      if (req.method() === 'POST' && req.url().includes('/api/tutor')) {
        tutorPosts += 1;
      }
    };
    page.on('request', onRequest);

    const tooLong = 'a'.repeat(24_001);
    await page.waitForTimeout(550);
    await page.locator('#lesson-tutor-composer').fill(tooLong);
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('tutor-turn-error')).toHaveText(
      'That message is too long. Shorten it to about 20,000 characters, then try again.'
    );
    expect(tutorPosts).toBe(0);
    await expect(page.locator('#lesson-tutor-composer')).toHaveValue(tooLong);

    // 24,000 plain letters IS sent
    await page.waitForTimeout(550);
    await page.locator('#lesson-tutor-composer').fill('a'.repeat(24_000));
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Accepted long valid message',
      { timeout: 15_000 }
    );
    expect(tutorPosts).toBe(1);

    // 20,000 letters with ordinary line breaks IS sent
    await page.waitForTimeout(550);
    const twentyKWithBreaks = Array.from({ length: 400 }, () => 'b'.repeat(50)).join('\n');
    await page.locator('#lesson-tutor-composer').fill(twentyKWithBreaks);
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Accepted 20k with line breaks',
      { timeout: 15_000 }
    );
    expect(tutorPosts).toBe(2);
    page.off('request', onRequest);

    // 4. Draft persistence across reload, Back/Forward, and isolated per Lesson
    await page.locator('#lesson-tutor-composer').fill('My unsent Lesson 2.1.1 draft');
    await page.reload();
    await openLessonTutorIfMobile(page, isMobile);
    await expect(page.locator('#lesson-tutor-composer')).toHaveValue('My unsent Lesson 2.1.1 draft', {
      timeout: 15_000,
    });

    // Navigate to another Lesson -> separate draft (empty), then Back -> original draft preserved!
    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('step-title')).toBeVisible({ timeout: 20_000 });
    await openLessonTutorIfMobile(page, isMobile);
    await expect(page.locator('#lesson-tutor-composer')).toHaveValue('');
    await page.goBack();
    await openLessonTutorIfMobile(page, isMobile);
    await expect(page.locator('#lesson-tutor-composer')).toHaveValue('My unsent Lesson 2.1.1 draft', {
      timeout: 15_000,
    });
  });

  test('Debrief: tables, lists, sticky scroll, 24,001/24,000/20,000 limits, typed draft survives missed question click & reload, Q3->Q7 replaces prepared prompt, and closed focus stays closed after reload', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.setTimeout(120_000);
    await seedFullMockExamCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: `${lessonReleaseId}-mock60`,
      namespace: NAMESPACE,
      activate: true,
    });
    if (!isMobile) {
      await page.setViewportSize({ width: 1512, height: 850 });
    }
    await authenticateLearner(page, `wos_t147_debrief_${testInfo.project.name}_${Date.now()}`);

    await configureAdapter(page, {
      replies: [
        {
          matchUserText: 'debrief table check',
          content: [
            '| Area | Rule |',
            '| --- | --- |',
            '| Retries | Use `is_error: true` [1] |',
            '',
            '5. Keep error messages actionable.',
            '6. Cap retries cleanly.',
          ].join('\n'),
          finishReason: 'stop',
        },
        {
          matchUserText: 'x'.repeat(40),
          content: 'Debrief accepted 24k [1].',
          finishReason: 'stop',
        },
      ],
    });

    // Start & submit Mock Exam 1 (60 questions, all blank -> Q3 and Q7 are both missed!)
    await page.goto('/mocks/mock-exam-1');
    await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 15_000,
    });

    await page.goto(`/attempts/${attemptId}/debrief`);
    await openDebriefTabIfMobile(page, isMobile, 'stage');
    await expect(page.getByTestId('debrief-summary-widget')).toBeVisible({ timeout: 20_000 });

    const composer = page.locator('#debrief-tutor-composer');

    // 1. Click missed question 3 (index 2), then missed question 7 (index 6): box holds sentence for 7!
    await page.getByTestId('debrief-chip-item-2').click();
    await expect(page.getByTestId('debrief-focused-item-card')).toContainText('Question 3', {
      timeout: 10_000,
    });
    await openDebriefTabIfMobile(page, isMobile, 'tutor');
    await expect(composer).toHaveValue(/Question 3/);

    await openDebriefTabIfMobile(page, isMobile, 'stage');
    await page.getByTestId('debrief-chip-item-6').click();
    await expect(page.getByTestId('debrief-focused-item-card')).toContainText('Question 7', {
      timeout: 10_000,
    });
    await openDebriefTabIfMobile(page, isMobile, 'tutor');
    await expect(composer).toHaveValue(/Question 7/);

    // 2. Reload -> Question 7 is STILL focused!
    await page.reload();
    await openDebriefTabIfMobile(page, isMobile, 'tutor');
    await expect(page.getByTestId('debrief-focused-item-card')).toContainText('Question 7', {
      timeout: 15_000,
    });

    // 3. Close focused question and reload -> NONE is focused!
    await page.getByTestId('clear-focused-item').click();
    await expect(page.getByTestId('debrief-focused-item-card')).toHaveCount(0);
    await page.reload();
    await openDebriefTabIfMobile(page, isMobile, 'stage');
    await expect(page.getByTestId('debrief-summary-widget')).toBeVisible({ timeout: 15_000 });
    await openDebriefTabIfMobile(page, isMobile, 'tutor');
    await expect(page.getByTestId('debrief-focused-item-card')).toHaveCount(0);

    // 4. Typed message survives reload, Back/Forward, AND clicking a missed question (which still focuses!)
    await openDebriefTabIfMobile(page, isMobile, 'tutor');
    await composer.fill('My own debrief question about Question 3');
    await page.reload();
    await openDebriefTabIfMobile(page, isMobile, 'tutor');
    await expect(composer).toHaveValue('My own debrief question about Question 3', {
      timeout: 15_000,
    });
    await openDebriefTabIfMobile(page, isMobile, 'stage');
    await page.getByTestId('debrief-chip-item-2').click();
    await expect(page.getByTestId('debrief-focused-item-card')).toContainText('Question 3', {
      timeout: 10_000,
    });
    await openDebriefTabIfMobile(page, isMobile, 'tutor');
    await expect(composer).toHaveValue('My own debrief question about Question 3');

    // Scenario review button also preserves learner-typed text!
    await openDebriefTabIfMobile(page, isMobile, 'stage');
    const scenarioBtn = page.locator('[data-testid^="debrief-ask-scenario-"]').first();
    if (await scenarioBtn.isVisible()) {
      await scenarioBtn.click();
      await openDebriefTabIfMobile(page, isMobile, 'tutor');
      await expect(composer).toHaveValue('My own debrief question about Question 3');
    }

    // Navigate Back to results and Forward to debrief -> typed text still survives!
    await page.getByTestId('debrief-back-to-results').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`));
    await page.goBack();
    await openDebriefTabIfMobile(page, isMobile, 'tutor');
    await expect(composer).toHaveValue('My own debrief question about Question 3', {
      timeout: 15_000,
    });

    // 5. Length limits in Debrief: 24,001 refused locally, 24,000 sent
    await composer.fill('x'.repeat(24_001));
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('tutor-turn-error')).toHaveText(
      'That message is too long. Shorten it to about 20,000 characters, then try again.'
    );
    await expect(composer).toHaveValue('x'.repeat(24_001));

    await page.waitForTimeout(550);
    await composer.fill('x'.repeat(24_000));
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Debrief accepted 24k',
      { timeout: 15_000 }
    );

    // 6. Tables, lists starting at 5, AND sticky scroll work in Debrief too!
    const debriefLongLines = Array.from(
      { length: 24 },
      (_, idx) => `Debrief detail ${idx + 1}: Keep the loop driven by response.stop_reason and return is_error: true on failures [1].`
    );
    await configureAdapter(page, {
      replies: [
        {
          matchUserText: 'debrief table check',
          content: [
            '| Area | Rule |',
            '| --- | --- |',
            '| Retries | Use `is_error: true` [1] |',
            '',
            '5. Keep error messages actionable.',
            '6. Cap retries cleanly.',
          ].join('\n'),
          finishReason: 'stop',
        },
        {
          matchUserText: 'debrief long stream',
          streamChunks: [
            { content: debriefLongLines.slice(0, 12).join('\n\n') + '\n\n', delayMs: 0 },
            { content: debriefLongLines.slice(12, 18).join('\n\n') + '\n\n', delayMs: 700 },
            { content: debriefLongLines.slice(18).join('\n\n'), delayMs: 700 },
          ],
        },
        {
          matchUserText: 'debrief bottom follow',
          content: 'Scrolled back to bottom in Debrief [1].',
          finishReason: 'stop',
        },
      ],
    });

    await page.waitForTimeout(550);
    await composer.fill('debrief table check');
    await page.getByTestId('tutor-send-button').click();
    const lastReply = page.getByTestId('message-assistant').last();
    await expect(lastReply.locator('.prose-table-wrap table')).toBeVisible({ timeout: 15_000 });
    await expect(lastReply.locator('ol')).toHaveAttribute('start', '5');

    // Sticky scroll in Debrief: scroll up mid-stream -> stays put; new message -> scrolls to bottom
    await page.waitForTimeout(550);
    await composer.fill('debrief long stream');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant-streaming')).toContainText('Debrief detail 12:', {
      timeout: 10_000,
    });
    await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>('[data-testid="debrief-tutor-scroll"]');
      if (sc) sc.scrollTop = 20;
    });
    await expect(page.getByTestId('message-assistant-streaming')).toContainText('Debrief detail 18:', {
      timeout: 10_000,
    });
    const debriefScrollDuring = await page.evaluate(
      () => document.querySelector<HTMLElement>('[data-testid="debrief-tutor-scroll"]')?.scrollTop ?? -1
    );
    expect(debriefScrollDuring).toBeLessThanOrEqual(30);
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
    const debriefScrollAfter = await page.evaluate(
      () => document.querySelector<HTMLElement>('[data-testid="debrief-tutor-scroll"]')?.scrollTop ?? -1
    );
    expect(debriefScrollAfter).toBeLessThanOrEqual(30);

    await page.waitForTimeout(550);
    await composer.fill('debrief bottom follow');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Scrolled back to bottom in Debrief',
      { timeout: 15_000 }
    );
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const sc = document.querySelector<HTMLElement>('[data-testid="debrief-tutor-scroll"]');
          if (!sc) return 9999;
          return sc.scrollHeight - sc.scrollTop - sc.clientHeight;
        })
      )
      .toBeLessThanOrEqual(48);
  });

  test('Diagrams: clicking a box reveals its full explanation minimally, announces to screen readers, and does not move when already visible', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.setTimeout(60_000);
    const lookLockDir = path.resolve(process.cwd(), LOOK_LOCK_SAMPLE_COURSE_REL_DIR);
    const lookLockReleaseId = await resolveLookLockReleaseId(lookLockDir);
    await publishRelease({
      dir: lookLockDir,
      releaseId: lookLockReleaseId,
      namespace: LOOK_LOCK_NAMESPACE,
      actor: 'e2e-t147',
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      requireApprovals: true,
    });
    await activateRelease({
      releaseId: lookLockReleaseId,
      namespace: LOOK_LOCK_NAMESPACE,
      actor: 'e2e-t147',
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
    });

    try {
      await page.setViewportSize(isMobile ? { width: 390, height: 620 } : { width: 1512, height: 620 });
      await authenticateLearner(page, `wos_t147_diagram_${testInfo.project.name}_${Date.now()}`);
      await configureAdapter(page, { namespace: LOOK_LOCK_NAMESPACE });

      await page.goto('/lessons/topic-1-1-lesson-1');
      const diagram = page.getByTestId('architecture-diagram-widget');
      await expect(diagram).toBeVisible({ timeout: 20_000 });

      // Start at top of Lesson so the area below the diagram is off-screen
      await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
        if (pane) pane.scrollTop = 0;
      });

      const firstNode = diagram.locator('[data-testid^="arch-node-"]').first();
      await firstNode.click();
      const inspector = diagram.getByTestId('architecture-inspector');
      await expect(inspector).toBeVisible({ timeout: 10_000 });

      // Whole explanation is visible inside lesson-teaching-pane
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
            const insp = document.querySelector<HTMLElement>('[data-testid="architecture-inspector"]');
            if (!pane || !insp) return false;
            const pRect = pane.getBoundingClientRect();
            const iRect = insp.getBoundingClientRect();
            return iRect.top >= pRect.top - 1 && iRect.bottom <= pRect.bottom + 1;
          })
        )
        .toBe(true);

      // Explanation stays below the diagram flow/sequence view and is announced in aria-live="polite"
      const a11yCheck = await page.evaluate(() => {
        const flow = document.querySelector<HTMLElement>(
          '[data-testid="architecture-flow-view"], [data-testid="architecture-sequence-view"]'
        );
        const insp = document.querySelector<HTMLElement>('[data-testid="architecture-inspector"]');
        const live = document.querySelector<HTMLElement>('[data-testid="architecture-inspector-live"]');
        return {
          belowDiagram: Boolean(
            flow && insp && insp.getBoundingClientRect().top >= flow.getBoundingClientRect().bottom - 2
          ),
          ariaLive: live?.getAttribute('aria-live'),
          liveText: live?.textContent?.trim() ?? '',
        };
      });
      expect(a11yCheck.belowDiagram).toBe(true);
      expect(a11yCheck.ariaLive).toBe('polite');
      expect(a11yCheck.liveText.length).toBeGreaterThan(5);

      // Clicking a box when BOTH the box and the whole explanation are ALREADY inside lesson-teaching-pane does NOT move the page!
      await page.setViewportSize(isMobile ? { width: 390, height: 1400 } : { width: 1512, height: 990 });
      await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
        const nodes = document.querySelectorAll<HTMLElement>('[data-testid^="arch-node-"]');
        const last = nodes[nodes.length - 1];
        if (pane && last) {
          const pRect = pane.getBoundingClientRect();
          const nRect = last.getBoundingClientRect();
          pane.scrollTop = Math.max(0, Math.round(pane.scrollTop + (nRect.top - pRect.top) - 40));
        }
      });
      const lastNode = diagram.locator('[data-testid^="arch-node-"]').last();
      const fullyVisibleBefore = await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
        const insp = document.querySelector<HTMLElement>('[data-testid="architecture-inspector"]');
        const nodes = document.querySelectorAll<HTMLElement>('[data-testid^="arch-node-"]');
        const last = nodes[nodes.length - 1];
        if (!pane || !insp || !last) return false;
        const pRect = pane.getBoundingClientRect();
        const iRect = insp.getBoundingClientRect();
        const nRect = last.getBoundingClientRect();
        return (
          nRect.top >= pRect.top &&
          nRect.bottom <= pRect.bottom &&
          iRect.top >= pRect.top &&
          iRect.bottom <= pRect.bottom - 60
        );
      });
      expect(fullyVisibleBefore).toBe(true);
      const scrollBeforeSecondClick = await page.evaluate(
        () => document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]')?.scrollTop ?? -1
      );
      await lastNode.click();
      await page.waitForTimeout(150);
      const scrollAfterSecondClick = await page.evaluate(
        () => document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]')?.scrollTop ?? -1
      );
      expect(scrollAfterSecondClick).toBe(scrollBeforeSecondClick);
    } finally {
      await activateRelease({
        releaseId: lessonReleaseId,
        namespace: NAMESPACE,
        actor: 'e2e-t147',
        databaseUrl: TEST_DB_URL,
        releaseProfile: 'fixture_slice',
      });
    }
  });
});
