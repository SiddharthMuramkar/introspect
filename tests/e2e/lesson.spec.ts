import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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

const E2E_RELEASE_ID = 'rel-e2e-t61-lesson-v3';
const E2E_NAMESPACE = 'ns-e2e-t61-lesson-v3';

async function createCombinedLessonFixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-t61-'));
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

  await fs.copyFile(
    path.join(PUBLIC_CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-1.yaml'),
    path.join(dir, 'lessons/topic-1-1-lesson-1.yaml')
  );
  for (const assetFile of [
    'asset_d1_t1_l1_loop_arch.yaml',
    'asset_d1_t1_l1_stop_reason_check.yaml',
    'asset_d1_t1_l1_limit_check.yaml',
    'asset_d1_t1_l1_quiz_1.yaml',
    'asset_d1_t1_l1_quiz_2.yaml',
    'asset_d1_t1_l1_quiz_3.yaml',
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
    'assets/asset_d1_t1_l1_loop_arch.yaml',
    'assets/asset_d1_t1_l1_stop_reason_check.yaml',
    'assets/asset_d1_t1_l1_limit_check.yaml',
    'assets/asset_d1_t1_l1_quiz_1.yaml',
    'assets/asset_d1_t1_l1_quiz_2.yaml',
    'assets/asset_d1_t1_l1_quiz_3.yaml'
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
    manifestHash: loaded.manifestHash,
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

async function assertBottomBarInViewAndNotOverlapping(
  page: Page,
  navTestId: 'step-navigation' | 'quiz-navigation',
  isMobile: boolean
): Promise<void> {
  const layout = await page.evaluate((targetNavTestId) => {
    const pane = document.querySelector('[data-testid="lesson-teaching-pane"]');
    const bar = document.querySelector('[data-testid="lesson-bottom-bar"]');
    const nav = document.querySelector(`[data-testid="${targetNavTestId}"]`);
    if (!pane || !bar || !nav) return null;
    const paneRect = pane.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    const navRect = nav.getBoundingClientRect();
    const askBtn = bar.querySelector('[data-testid="open-tutor-sheet-button"]');
    const askRect = askBtn ? askBtn.getBoundingClientRect() : null;
    return {
      viewportHeight: window.innerHeight,
      paneBottom: paneRect.bottom,
      barTop: barRect.top,
      barBottom: barRect.bottom,
      navBottom: navRect.bottom,
      barContainsNav: bar.contains(nav),
      askVisible: askRect ? askRect.width > 0 && askRect.height > 0 : false,
      askBottom: askRect?.bottom ?? null,
    };
  }, navTestId);

  expect(layout, `${navTestId} missing persistent bottom bar`).not.toBeNull();
  expect(layout!.barContainsNav).toBe(true);
  expect(layout!.barTop).toBeGreaterThanOrEqual(layout!.paneBottom - 1);
  expect(layout!.barBottom).toBeLessThanOrEqual(layout!.viewportHeight + 1);
  expect(layout!.navBottom).toBeLessThanOrEqual(layout!.viewportHeight + 1);
  if (isMobile) {
    expect(layout!.askVisible).toBe(true);
    expect(layout!.askBottom!).toBeLessThanOrEqual(layout!.viewportHeight + 1);
  }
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

async function jumpToStep(page: Page, beatIndex: number): Promise<void> {
  const segment = page.getByTestId(`step-segment-${beatIndex}`);
  if ((await segment.count()) > 0) {
    await segment.click();
    return;
  }
  await page.getByTestId('step-indicator').click();
  await expect(page.getByTestId('step-menu-list')).toBeVisible();
  await page.getByTestId(`step-menu-item-${beatIndex}`).click();
}

type VisibleTranscriptItem = {
  kind: 'divider' | 'opener' | 'user' | 'reply';
  text: string;
};

async function readVisibleTranscriptItems(
  page: Page,
  isMobile: boolean
): Promise<VisibleTranscriptItem[]> {
  const rootSelector = isMobile
    ? '[data-testid="tutor-sheet"]'
    : '[data-testid="workspace-tutor-pane"]';
  return page.evaluate((selector) => {
    const root = document.querySelector(selector);
    if (!root) return [];
    const nodes = root.querySelectorAll(
      '[data-testid="tutor-step-divider"], [data-testid="message-assistant"], [data-testid="message-user"]'
    );
    return Array.from(nodes).map((el) => {
      const testId = el.getAttribute('data-testid');
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (testId === 'tutor-step-divider') {
        return { kind: 'divider' as const, text };
      }
      if (testId === 'message-user') {
        return { kind: 'user' as const, text };
      }
      const msgKind = el.getAttribute('data-message-kind');
      return {
        kind: msgKind === 'opener' ? ('opener' as const) : ('reply' as const),
        text,
      };
    });
  }, rootSelector);
}

async function assertLatestOpenerScrolledIntoView(
  page: Page,
  isMobile: boolean
): Promise<void> {
  const rootSelector = isMobile
    ? '[data-testid="tutor-sheet"]'
    : '[data-testid="workspace-tutor-pane"]';
  await expect
    .poll(async () =>
      page.evaluate((selector) => {
        const root = document.querySelector(selector);
        const container = root?.querySelector('[data-testid="tutor-scroll-container"]');
        const openers = root?.querySelectorAll(
          '[data-testid="message-assistant"][data-message-kind="opener"]'
        );
        const latest = openers && openers.length > 0 ? openers[openers.length - 1] : null;
        if (!container || !latest) return false;
        const cRect = container.getBoundingClientRect();
        const mRect = latest.getBoundingClientRect();
        return mRect.top >= cRect.top - 2 && mRect.bottom <= cRect.bottom + 2;
      }, rootSelector)
    )
    .toBe(true);
}

test.describe('Production Lesson Screen v2 (/lessons/[lessonId])', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createCombinedLessonFixture();
    fixtureCleanup = fixture.cleanup;
    const releaseId = `${E2E_RELEASE_ID}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-test',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-test',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) {
      await fixtureCleanup();
    }
  });

  test('redirects signed-out visitors to /sign-in with internal returnTo', async ({ request }) => {
    const res = await request.get('/lessons/topic-1-3-lesson-3', {
      maxRedirects: 0,
    });
    expect([302, 303, 307]).toContain(res.status());
    const location = res.headers()['location'] ?? '';
    expect(location).toContain('/sign-in?returnTo=');
    expect(decodeURIComponent(location)).toContain('/lessons/topic-1-3-lesson-3');
  });

  test('Lesson 1.1.1 opens teaching on the left and Tutor on the right with zero LithosAI requests, supports step navigation, openers, named sources, mobile sheet, focus order, aria-live, and Tutor outage/quota resilience', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_l111_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerKey);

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
              matchUserText: 'What is max_tokens for?',
              content:
                '`max_tokens` tells your harness Claude ran out of output space mid-reply, not that the task finished [2].',
              finishReason: 'stop',
              delayMs: 30,
            },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);

    // Track /api/tutor network calls during open & navigation -> MUST stay 0!
    let tutorCalls = 0;
    const countTutorCalls = (req: { url: () => string }) => {
      if (new URL(req.url()).pathname === '/api/tutor') {
        tutorCalls += 1;
      }
    };
    page.on('request', countTutorCalls);

    await page.goto('/lessons/topic-1-1-lesson-1');

    // AC 1: Title, Topic eyebrow, heading hierarchy, Step 1 of 4, explanation, try_it, widget inline, zero LithosAI calls
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'How an agent knows when to stop'
    );
    await expect(page.getByTestId('lesson-topic-link')).toHaveText('How agent loops work');
    await expect(page.getByTestId('lesson-topic-link')).toHaveAttribute('href', '/topics/topic-1-1');
    // Single-lesson Topic in this fixture omits "Lesson 1 of 1"
    await expect(page.getByTestId('lesson-topic-position')).toHaveCount(0);

    // Issue #87 AC #4: <h1> stays Lesson title (smaller) and <h2> step title is strictly larger
    const headingSizes = await page.evaluate(() => {
      const h1 = document.querySelector('h1');
      const h2 = document.querySelector('[data-testid="step-title"]');
      if (!h1 || !h2) return null;
      return {
        h1Size: parseFloat(window.getComputedStyle(h1).fontSize),
        h2Size: parseFloat(window.getComputedStyle(h2).fontSize),
        activeTestId: document.activeElement?.getAttribute('data-testid') ?? null,
      };
    });
    expect(headingSizes).not.toBeNull();
    expect(headingSizes!.h2Size).toBeGreaterThan(headingSizes!.h1Size);
    // Initial mount does NOT steal focus onto step-title
    expect(headingSizes!.activeTestId).not.toBe('step-title');

    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('step-title')).toHaveText('An agent is a loop');
    await expect(page.getByTestId('step-explanation')).toContainText("Claude can't run your code.");
    await expect(page.getByTestId('step-try-it')).toContainText(
      'Start at User Request and follow the arrows.'
    );
    const step1Surface = page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch');
    await expect(step1Surface).toBeVisible();
    await expect(step1Surface.getByTestId('architecture-diagram-widget')).toBeVisible();
    // Issue #87: authored step widget hides its duplicate built-in header
    await expect(step1Surface.locator('h3')).toHaveCount(0);
    // Issue #87 AC #1: persistent bottom bar visible without scrolling and never covers teaching pane
    await assertBottomBarInViewAndNotOverlapping(page, 'step-navigation', isMobile);
    expect(tutorCalls).toBe(0);

    // AC 5: All removed v1 controls, counters, numbered pills bar, and Stage tab bar are GONE
    await expect(page.getByTestId('skip-beat-button')).toHaveCount(0);
    await expect(page.getByTestId('toggle-followup-button')).toHaveCount(0);
    await expect(page.getByTestId('complete-lesson-button')).toHaveCount(0);
    await expect(page.getByTestId('completed-beats-count')).toHaveCount(0);
    await expect(page.getByTestId('skipped-beats-count')).toHaveCount(0);
    await expect(page.getByTestId('followups-count')).toHaveCount(0);
    await expect(page.getByTestId('stage-tab-list')).toHaveCount(0);
    await expect(page.getByTestId('mobile-pane-switcher')).toHaveCount(0);
    await expect(page.getByTestId('beat-indicator')).toHaveCount(0);
    await expect(page.locator('[data-testid="lesson-teaching-pane"] .citation-pill')).toHaveCount(0);
    await expect(page.getByText('Skip beat')).toHaveCount(0);
    await expect(page.getByText('Save follow-up')).toHaveCount(0);
    await expect(page.getByText('Complete lesson')).toHaveCount(0);
    await expect(page.getByText('Walk me through this beat')).toHaveCount(0);
    await expect(page.getByText('PreToolUse')).toHaveCount(0);

    // Issue #96: Header step bars are gone; step-indicator opens accessible LessonStepMenu
    const lessonHeader = page.getByTestId('lesson-teaching-pane').locator('header').first();
    await expect(page.getByTestId('step-progress-segments')).toHaveCount(0);
    await expect(page.locator('[data-testid^="step-segment-"]')).toHaveCount(0);
    await expect(lessonHeader.getByText('Visited')).toHaveCount(0);
    await expect(lessonHeader.getByText('Upcoming')).toHaveCount(0);
    await expect(lessonHeader.locator('select')).toHaveCount(0);

    const stepIndicator = page.getByTestId('step-indicator');
    await expect(stepIndicator).toHaveAttribute('aria-expanded', 'false');
    if (isMobile) {
      const indicatorBox = await stepIndicator.boundingBox();
      expect(indicatorBox).not.toBeNull();
      expect(indicatorBox!.height).toBeGreaterThanOrEqual(44);
    }

    // Keyboard: Enter opens menu with all 4 step titles and Current marker on Step 1; Escape restores focus
    await stepIndicator.focus();
    await page.keyboard.press('Enter');
    const stepMenu = page.getByTestId('step-menu-list');
    await expect(stepMenu).toBeVisible();
    await expect(stepIndicator).toHaveAttribute('aria-expanded', 'true');
    await expect(stepMenu.getByTestId('step-menu-item-0')).toContainText('An agent is a loop');
    await expect(stepMenu.getByTestId('step-menu-item-0')).toHaveAttribute('aria-current', 'step');
    await expect(stepMenu.getByTestId('step-menu-item-0')).toContainText('Current');
    await expect(stepMenu.getByTestId('step-menu-item-1')).toContainText(
      'One field says what to do next'
    );
    await expect(stepMenu.getByTestId('step-menu-item-1')).not.toHaveAttribute(
      'aria-current',
      'step'
    );
    await expect(stepMenu.getByTestId('step-menu-item-2')).toContainText(
      'Match every answer to its request'
    );
    await expect(stepMenu.getByTestId('step-menu-item-3')).toContainText(
      'A safety limit is not the finish line'
    );
    const openMenuBounds = await page.evaluate(() => {
      const menu = document.querySelector('[data-testid="step-menu-list"]');
      const rect = menu?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        left: rect?.left ?? -1,
        right: rect?.right ?? Number.POSITIVE_INFINITY,
        viewportWidth: window.innerWidth,
      };
    });
    expect(openMenuBounds.overflow).toBeLessThanOrEqual(1);
    expect(openMenuBounds.left).toBeGreaterThanOrEqual(0);
    expect(openMenuBounds.right).toBeLessThanOrEqual(openMenuBounds.viewportWidth + 1);
    await page.keyboard.press('Escape');
    await expect(stepMenu).toHaveCount(0);
    await expect(stepIndicator).toHaveAttribute('aria-expanded', 'false');
    await expect(stepIndicator).toBeFocused();

    // Keyboard: Space opens menu; re-selecting current step closes it and focuses step-title
    await page.keyboard.press('Space');
    await expect(stepMenu).toBeVisible();
    await stepMenu.getByTestId('step-menu-item-0').click();
    await expect(stepMenu).toHaveCount(0);
    await expect(page.getByTestId('step-title')).toBeFocused();

    // Layout check: desktop split (Lesson left, ~400px Tutor right) vs mobile 390px full width + sheet
    if (!isMobile) {
      const lessonBox = await page.getByTestId('lesson-teaching-pane').boundingBox();
      const tutorBox = await page.getByTestId('workspace-tutor-pane').boundingBox();
      expect(lessonBox).not.toBeNull();
      expect(tutorBox).not.toBeNull();
      expect(lessonBox!.x).toBeLessThan(tutorBox!.x);
      expect(tutorBox!.width).toBeGreaterThanOrEqual(380);
      expect(tutorBox!.width).toBeLessThanOrEqual(420);

      // Step 1 opener & 3 step-specific suggested questions visible immediately with 0 model calls
      await expect(page.getByTestId('message-assistant').first()).toContainText(
        'Follow the arrows in the diagram and tell me which box sends you back round the loop.'
      );
      await expect(page.getByTestId('tutor-starter-0')).toHaveText('What does the harness do?');
      await expect(page.getByTestId('tutor-starter-1')).toHaveText('Show me a real example');
      await expect(page.getByTestId('tutor-starter-2')).toHaveText('Why not script the steps?');

      // AC 7: Focus order is text -> widget -> step buttons -> Tutor
      const domOrder = await page.evaluate(() => {
        const textEl = document.querySelector('[data-testid="step-explanation"]');
        const widgetEl = document.querySelector('[data-testid="step-widget-region"]');
        const navEl = document.querySelector('[data-testid="step-navigation"]');
        const tutorEl = document.querySelector('[data-testid="workspace-tutor-pane"]');
        if (!textEl || !widgetEl || !navEl || !tutorEl) return null;
        return {
          textBeforeWidget: Boolean(
            textEl.compareDocumentPosition(widgetEl) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
          widgetBeforeNav: Boolean(
            widgetEl.compareDocumentPosition(navEl) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
          navBeforeTutor: Boolean(
            navEl.compareDocumentPosition(tutorEl) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
        };
      });
      expect(domOrder).toEqual({
        textBeforeWidget: true,
        widgetBeforeNav: true,
        navBeforeTutor: true,
      });

      // Verify keyboard Tab order moves from step Next button directly into Tutor controls
      await page.getByTestId('step-next-button').focus();
      await page.keyboard.press('Tab');
      const focusedAfterNext = await page.evaluate(() =>
        document.activeElement?.getAttribute('data-testid')
      );
      expect(focusedAfterNext).toBe('tutor-starter-0');
    } else {
      // AC 6: At 390px, Lesson is full width, "Ask the Tutor" opens sheet, closing restores scroll & focus
      const lessonBox = await page.getByTestId('lesson-teaching-pane').boundingBox();
      expect(lessonBox).not.toBeNull();
      expect(lessonBox!.width).toBeGreaterThanOrEqual(385);

      const lessonPane = page.getByTestId('lesson-teaching-pane');
      await lessonPane.evaluate((el) => {
        el.scrollTop = 220;
      });
      const scrollBeforeSheet = await lessonPane.evaluate((el) => el.scrollTop);
      expect(scrollBeforeSheet).toBeGreaterThan(100);

      const askBtn = page.getByTestId('open-tutor-sheet-button');
      await expect(askBtn).toHaveText('Ask the Tutor');
      await askBtn.click();

      const sheet = page.getByTestId('tutor-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet.getByTestId('message-assistant').first()).toContainText(
        'Follow the arrows in the diagram and tell me which box sends you back round the loop.'
      );
      await expect(sheet.getByTestId('tutor-starter-0')).toHaveText('What does the harness do?');

      await page.getByTestId('tutor-sheet-close').click();
      await expect(sheet).toHaveCount(0);

      const scrollAfterClose = await lessonPane.evaluate((el) => el.scrollTop);
      expect(Math.abs(scrollAfterClose - scrollBeforeSheet)).toBeLessThanOrEqual(2);
      const focusedAfterClose = await page.evaluate(() =>
        document.activeElement?.getAttribute('data-testid')
      );
      expect(focusedAfterClose).toBe('open-tutor-sheet-button');
    }

    // AC 4: Named document sources appear under the widget and open the source card
    const sourcesSection = page.getByTestId('lesson-sources');
    await expect(sourcesSection).toBeVisible();
    await expect(sourcesSection).toContainText('Agent loop');
    await expect(sourcesSection).toContainText('Handling stop reasons');
    await sourcesSection.getByRole('button', { name: 'Handling stop reasons' }).click();
    const sourceCard = page.locator('#source-card');
    await expect(sourceCard).toBeVisible();
    await expect(sourceCard).toContainText('Handling stop reasons');
    await expect(sourceCard.getByTestId('source-card-excerpt')).toContainText('Check stop_reason');
    await page.keyboard.press('Escape');

    // AC 2 & AC 3: Click Next step -> Step 2 via advance_beat (recording Step 1 completed), appends Step 2 opener, swaps 3 suggested questions, 0 LithosAI calls!
    const [nextStepReq, nextStepRes] = await Promise.all([
      page.waitForRequest(
        (req) =>
          req.method() === 'POST' && new URL(req.url()).pathname === '/api/lesson/progress'
      ),
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname === '/api/lesson/progress'
      ),
      page.getByTestId('step-next-button').click(),
    ]);
    expect(nextStepReq.postDataJSON()).toMatchObject({
      action: 'advance_beat',
      beatIndex: 0,
    });
    const nextStepBody = (await nextStepRes.json()) as {
      progress?: { currentBeatIndex?: number; completedBeats?: number[] };
    };
    expect(nextStepBody.progress?.currentBeatIndex).toBe(1);
    expect(nextStepBody.progress?.completedBeats).toEqual([0]);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await expect(page.getByTestId('step-title')).toHaveText('One field says what to do next');
    await expect(
      page.getByTestId('lesson-surface-inline_asset_d1_t1_l1_stop_reason_check')
    ).toBeVisible();
    // Issue #87 AC #1 & #2: focus moves to new step <h2>, pane resets to top, bar stays in view
    const step2FocusAndScroll = await page.evaluate(() => ({
      activeTestId: document.activeElement?.getAttribute('data-testid') ?? null,
      scrollTop: document.querySelector('[data-testid="lesson-teaching-pane"]')?.scrollTop ?? -1,
    }));
    expect(step2FocusAndScroll).toEqual({ activeTestId: 'step-title', scrollTop: 0 });
    await assertBottomBarInViewAndNotOverlapping(page, 'step-navigation', isMobile);
    expect(tutorCalls).toBe(0);

    // AC 7: Screen-reader aria-live announces the newly appended Step 2 opener
    await expect(page.getByTestId('tutor-live-announcement')).toContainText(
      'The code in this step has a bug that makes the agent quit early.'
    );

    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'The code in this step has a bug that makes the agent quit early.'
    );
    await expect(page.getByTestId('tutor-starter-0')).toHaveText('What is max_tokens for?');
    await expect(page.getByTestId('tutor-starter-1')).toHaveText(
      'Why is checking for DONE risky?'
    );
    await expect(page.getByTestId('tutor-starter-2')).toHaveText('Show me the correct loop');

    // Click a suggested starter -> real Tutor turn streams & updates aria-live announcement
    page.off('request', countTutorCalls);
    await page.getByTestId('tutor-starter-0').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'ran out of output space mid-reply',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('tutor-live-announcement')).toContainText(
      'ran out of output space mid-reply'
    );
    await closeTutorIfMobile(page, isMobile);

    // AC 2 / Issue #96: Jump via step menu directly to Step 4 -> shows asset_d1_t1_l1_limit_check & stays on Step 4 on reload!
    await page.getByTestId('step-indicator').click();
    await expect(page.getByTestId('step-menu-list')).toBeVisible();
    await expect(page.getByTestId('step-menu-item-1')).toHaveAttribute('aria-current', 'step');
    await expect(page.getByTestId('step-menu-item-1')).toContainText('Current');
    await page.getByTestId('step-menu-item-3').click();
    await expect(page.getByTestId('step-menu-list')).toHaveCount(0);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
    await expect(page.getByTestId('step-title')).toHaveText(
      'A safety limit is not the finish line'
    );
    expect(
      await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    ).toBe('step-title');
    await assertBottomBarInViewAndNotOverlapping(page, 'step-navigation', isMobile);
    const limitCard = page.getByTestId('lesson-surface-inline_asset_d1_t1_l1_limit_check');
    await expect(limitCard).toBeVisible();
    await expect(limitCard).toContainText('eight warehouses');

    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
    await expect(page.getByTestId('step-title')).toHaveText(
      'A safety limit is not the finish line'
    );

    // AC 8: Simulate Tutor unavailable (503) & quota exceeded (429) -> text, widget & step buttons STILL work!
    let mockStatus: 503 | 429 = 503;
    await page.route('**/api/tutor', async (route) => {
      if (mockStatus === 503) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Live Tutor is temporarily unavailable.',
            degradationMode: 'lithosai_unavailable',
            retryAfterSeconds: 30,
          }),
        });
      } else {
        await route.fulfill({
          status: 429,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Daily Tutor usage limit reached.',
            degradationMode: 'quota_exceeded',
            retryAfterSeconds: 300,
          }),
        });
      }
    });

    try {
      await openTutorIfMobile(page, isMobile);
      await page.getByTestId('tutor-starter-0').click();
      await expect(page.getByTestId('degradation-notice')).toHaveAttribute(
        'data-degradation-mode',
        'lithosai_unavailable'
      );

      mockStatus = 429;
      await page.getByTestId('tutor-starter-1').click();
      await expect(page.getByTestId('degradation-notice')).toHaveAttribute(
        'data-degradation-mode',
        'quota_exceeded'
      );
      await closeTutorIfMobile(page, isMobile);

      // Even while Tutor quota is exhausted, answering Step 4's widget & navigating Back work smoothly!
      await limitCard.getByTestId('concept-check-option-opt_v6n3x8b5').click();
      await limitCard.getByTestId('concept-check-submit').click();
      await expect(limitCard.getByTestId('concept-check-feedback')).toContainText('Correct.');
      await expect(limitCard.getByTestId('concept-check-option-opt_v6n3x8b5')).toContainText(
        "The loop ended because the counter ran out. Claude wasn't finished, and nothing told the customer."
      );

      await page.getByTestId('step-back-button').click();
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
      await expect(page.getByTestId('step-title')).toHaveText(
        'Match every answer to its request'
      );
      expect(
        await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
      ).toBe('step-title');
      await assertBottomBarInViewAndNotOverlapping(page, 'step-navigation', isMobile);

      // Issue #87 #1: failed step transition shows its error alert inside the persistent bottom bar
      await page.route('**/api/lesson/progress', async (route) => {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Temporary progress outage' }),
        });
      });
      try {
        await page.getByTestId('step-back-button').click();
        const barError = page
          .getByTestId('step-navigation')
          .getByTestId('step-navigation-error');
        await expect(barError).toBeVisible();
        await expect(barError).toHaveAttribute('role', 'alert');
      } finally {
        await page.unroute('**/api/lesson/progress');
      }
    } finally {
      await page.unroute('**/api/tutor');
    }

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('topic-1-3-lesson-3 opens with learner text, seeded opener & starters, and preserves streaming, Stop fencing, safe retry & XSS-safe [1] citations', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_fallback_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerKey);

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
              id: 'agent-sdk/hooks#outputs#000',
              chunkText:
                'PreToolUse hooks return hookSpecificOutput with permissionDecision "deny" to block refunds over $500. Untrusted literal check: <img src=x onerror="window.__xss=1"><script>window.__xss=2</script>',
              headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
              sectionKey: 'agent-sdk/hooks#outputs',
              docSlug: 'agent-sdk/hooks',
              docTitle: 'Claude Agent SDK — Hooks',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              docVersion: '2026-12-23',
            },
            {
              id: 'agent-sdk/hooks#how-hooks-work#000',
              chunkText: 'Unallowlisted domain MUST be rejected.',
              headingPath: 'Fake > Hooks',
              sectionKey: 'agent-sdk/hooks#how-hooks-work',
              docSlug: 'agent-sdk/hooks',
              docTitle: 'Evil Blog',
              citationUrl: 'https://evil-untrusted.example/hooks',
              docVersion: '2026-12-23',
            },
          ],
          replies: [
            {
              matchUserText: 'slow reasoning check',
              content: 'SHOULD_BE_STOPPED_BEFORE_COMMIT',
              reasoning: 'SECRET_E2E_REASONING_NEVER_SHOWN',
              finishReason: 'stop',
              delayMs: 8_000,
            },
            {
              matchUserText: 'Explain PreToolUse permissionDecision deny',
              content: 'Truncated partial reply...',
              finishReason: 'length',
              delayMs: 50,
            },
            {
              matchUserText: 'Explain PreToolUse permissionDecision deny',
              content:
                'PreToolUse hooks return `permissionDecision: "deny"` [1]. Raw probe: <img src=x onerror="window.__xss=3"> and [click evil](https://evil.example/phish).',
              reasoning: 'SECRET_RETRY_REASONING_NEVER_SHOWN',
              finishReason: 'stop',
              delayMs: 50,
            },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);

    // Open topic-1-3-lesson-3 in the v2 layout
    await page.goto('/lessons/topic-1-3-lesson-3?stillWorkingMs=250');

    const header = page.locator('header').first();
    await expect(header).toBeVisible();
    const headerBox = await header.boundingBox();
    expect(Math.round(headerBox!.height)).toBe(56);
    await expect(page.locator('aside')).toHaveCount(0);
    await expect(page.locator('select')).toHaveCount(0);

    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      "Lab: stop a refund your agent shouldn't make"
    );
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('step-title')).toContainText(
      'Block order tools until the customer is verified'
    );
    await expect(page.getByTestId('step-explanation')).not.toBeEmpty();
    await expect(
      page.getByTestId('lesson-surface-stage_asset_ex1_hook_lifecycle_sim')
    ).toBeVisible();

    await openTutorIfMobile(page, isMobile);

    // Step 1 opens with 3 authored starters, Show me another way button, and its seeded Tutor opener
    await expect(page.getByTestId('tutor-starters').locator('button')).toHaveCount(3);
    await expect(page.getByTestId('show-another-way-button')).toBeVisible();
    await expect(page.getByTestId('message-assistant').first()).toContainText(
      'Run the rules once to see what fails first'
    );

    // Turn 1 (slow) -> thinking status -> still-working notice -> Stop!
    const composer = page.locator('#lesson-tutor-composer');
    await composer.fill('Walk me through a slow reasoning check');
    const [slowTurnRequest] = await Promise.all([
      page.waitForRequest((request) => new URL(request.url()).pathname === '/api/tutor'),
      page.getByTestId('tutor-send-button').click(),
    ]);
    const slowTurnId = slowTurnRequest.postDataJSON().logicalTurnId;
    expect(slowTurnId).toEqual(expect.any(String));

    await expect(page.getByTestId('tutor-reasoning-status')).toBeVisible();
    await expect(page.getByTestId('tutor-still-working')).toContainText('Still working', {
      timeout: 3_000,
    });

    const stopButton = page.getByTestId('tutor-stop-button');
    const [stopRequest] = await Promise.all([
      page.waitForRequest((request) => new URL(request.url()).pathname === '/api/tutor/stop'),
      stopButton.click(),
    ]);
    expect(stopRequest.postDataJSON().logicalTurnId).toBe(slowTurnId);
    await expect(page.getByTestId('tutor-status-notice')).toContainText('Reply stopped.');
    await expect(page.getByText('SHOULD_BE_STOPPED_BEFORE_COMMIT')).toHaveCount(0);
    await expect(page.getByText('SECRET_E2E_REASONING_NEVER_SHOWN')).toHaveCount(0);

    // Turn 2 (length-stopped) -> Retry reply without duplicating user message!
    await composer.fill('Explain PreToolUse permissionDecision deny.');
    await page.getByTestId('tutor-send-button').click();

    await expect(page.getByTestId('incomplete-reply-banner')).toBeVisible({ timeout: 5_000 });
    await page.getByTestId('retry-reply-button').click();

    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'PreToolUse hooks return',
      { timeout: 5_000 }
    );
    await expect(page.getByTestId('incomplete-reply-banner')).toHaveCount(0);
    await expect(page.getByTestId('message-user')).toHaveCount(1);
    await expect(page.getByText('SECRET_RETRY_REASONING_NEVER_SHOWN')).toHaveCount(0);

    // Click inline [1] citation -> official source card & XSS-safe untrusted rendering!
    const citationPill = page
      .getByTestId('message-assistant')
      .last()
      .locator('button.citation-pill[data-citation-index="1"]');
    await expect(citationPill).toBeVisible();
    await citationPill.click();

    const sourceCard = page.locator('#source-card');
    await expect(sourceCard).toBeVisible();
    await expect(sourceCard).toContainText('Claude Agent SDK — Hooks');
    await expect(sourceCard).toContainText('Claude Agent SDK Hooks > Hook Outputs');
    await expect(sourceCard.getByTestId('source-card-url')).toContainText(
      'https://code.claude.com/docs/en/agent-sdk/hooks#outputs'
    );
    await expect(sourceCard.getByTestId('source-card-excerpt')).toContainText(
      'block refunds over $500'
    );

    const securityAudit = await page.evaluate(() => {
      const prose = document.querySelector('.prose-tutor');
      const card = document.querySelector('#source-card');
      return {
        xssGlobal: (window as unknown as Record<string, unknown>).__xss ?? null,
        proseScripts: prose?.querySelectorAll('script').length ?? 0,
        proseImgs: prose?.querySelectorAll('img').length ?? 0,
        proseAnchors: prose?.querySelectorAll('a').length ?? 0,
        cardScripts: card?.querySelectorAll('script').length ?? 0,
        cardImgs: card?.querySelectorAll('img').length ?? 0,
      };
    });
    expect(securityAudit).toEqual({
      xssGlobal: null,
      proseScripts: 0,
      proseImgs: 0,
      proseAnchors: 0,
      cardScripts: 0,
      cardImgs: 0,
    });

    await page.keyboard.press('Escape');
    await closeTutorIfMobile(page, isMobile);

    // Step navigation + reload persistence on fallback lesson
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');

    const overflowAfter = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflowAfter).toBeLessThanOrEqual(1);
  });

  test('Show me another way button & typed requests build extra per-step widgets under "Another way to see it", survive reload, cap at 2 per step, and never show an error panel on widget failure (#66)', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_t66_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerKey);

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
          ],
          replies: [
            // Turn 1 (Button press before any learner chat on Step 1): opens SimulationLab (different from authored ArchitectureDiagram!)
            {
              matchUserText: 'Show me another way',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_t66_sim_1',
                      name: 'open_simulation_lab',
                      args: {
                        surfaceId: 'alt_loop_sim_1',
                        archetype: 'agentic_loop',
                        title: 'Try stepping through the loop',
                        scenarioSummary:
                          'Step through tool_use and end_turn transitions to see when the loop repeats.',
                        citations: [1],
                      },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  content:
                    'Here is an interactive loop simulator for the same idea [1]. Press Next to watch how tool_use sends you back round the loop.',
                  finishReason: 'stop',
                },
              ],
            },
            // Turn 2 (Typed request "draw this for me" on Step 1): calls show_another_way -> opens ScenarioWalkthrough (2nd extra widget on Step 1)
            {
              matchUserText: 'draw this for me',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_t66_saw_typed',
                      name: 'show_another_way',
                      args: { learnerGoal: 'draw this for me' },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  toolCalls: [
                    {
                      id: 'call_t66_scn_2',
                      name: 'open_scenario_walkthrough',
                      args: {
                        surfaceId: 'alt_loop_walk_2',
                        title: 'Walk through one agent turn',
                        stages: [
                          {
                            stageId: 's1',
                            promptMarkdown: 'Claude replies with stop_reason="tool_use". What should your harness do next?',
                            choices: [
                              {
                                choiceId: 'run_tool',
                                label: 'Run the requested tool and send the result back',
                                consequenceMarkdown: 'Claude now has the real tool output to finish the task.',
                                nextStageId: null,
                              },
                              {
                                choiceId: 'stop_now',
                                label: 'Stop the loop immediately',
                                consequenceMarkdown: 'The task stops half-finished before the tool ever runs.',
                                nextStageId: null,
                              },
                            ],
                          },
                        ],
                        citations: [1],
                      },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  content:
                    'Here is a quick decision walkthrough of one turn [1]. Pick what the harness should do when Claude asks for a tool.',
                  finishReason: 'stop',
                },
              ],
            },
            // Turn 3 (3rd press of "Show me another way" on Step 1 -> cap reached -> plain words only!)
            {
              matchUserText: 'Show me another way',
              content:
                'Think of the loop like texting a colleague who asks you to check a spreadsheet [1]. You look up the number and text it back until they say they have everything they need.',
              finishReason: 'stop',
            },
            // Turn 4 (Step 2 widget build failure -> 2 bad attempts -> plain explanation, ZERO error panel!)
            {
              matchUserText: 'Show me another way',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_t66_bad_1',
                      name: 'open_architecture_diagram',
                      args: {
                        title: 'Broken Attempt 1',
                        layout: 'dag_tb',
                        nodes: [
                          { id: 'a', label: 'A', role: 'agent' },
                          { id: 'b', label: 'B', role: 'tool' },
                        ],
                        edges: [{ from: 'a', to: 'ghost', label: 'bad', kind: 'data' }],
                      },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  toolCalls: [
                    {
                      id: 'call_t66_bad_2',
                      name: 'open_architecture_diagram',
                      args: {
                        title: 'Broken Attempt 2',
                        layout: 'dag_tb',
                        nodes: [
                          { id: 'a', label: 'A', role: 'agent' },
                          { id: 'b', label: 'B', role: 'tool' },
                        ],
                        edges: [{ from: 'a', to: 'still_ghost', label: 'bad', kind: 'data' }],
                      },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  content:
                    'Each reply carries stop_reason so your code never has to guess [1]: tool_use means keep going, while end_turn means Claude is done.',
                  finishReason: 'stop',
                },
              ],
            },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch')).toBeVisible();

    // 1. Button is present beside suggested questions BEFORE any learner message has been sent
    await openTutorIfMobile(page, isMobile);
    const showAnotherBtn = page.getByTestId('show-another-way-button');
    await expect(showAnotherBtn).toBeVisible();
    await expect(showAnotherBtn).toHaveText('Show me another way');
    await expect(page.getByTestId('message-user')).toHaveCount(0);

    // Click "Show me another way" -> verify showAnotherWay: true & X-Introspect-Reasoning-Effort: low!
    const [turn1Req, turn1Res] = await Promise.all([
      page.waitForRequest((req) => new URL(req.url()).pathname === '/api/tutor'),
      page.waitForResponse((res) => new URL(res.url()).pathname === '/api/tutor'),
      showAnotherBtn.click(),
    ]);
    expect(turn1Req.postDataJSON().showAnotherWay).toBe(true);
    expect(turn1Res.headers()['x-introspect-reasoning-effort']).toBe('low');

    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Here is an interactive loop simulator',
      { timeout: 10_000 }
    );
    await closeTutorIfMobile(page, isMobile);

    // Extra widget renders beneath the authored widget under heading "Another way to see it", NEVER replacing authored widget!
    // Authored step widget hides its built-in header, while Tutor extra widgets keep theirs (#87).
    const authoredStepSurface = page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch');
    await expect(authoredStepSurface).toBeVisible();
    await expect(authoredStepSurface.locator('h3')).toHaveCount(0);
    await expect(page.getByTestId('another-way-heading')).toHaveText('Another way to see it');
    const extraSimSurface = page.getByTestId('lesson-surface-stage_alt_loop_sim_1');
    await expect(extraSimSurface).toBeVisible();
    await expect(extraSimSurface.locator('h3')).toContainText('Try stepping through the loop');

    // Verify DOM order: authored widget appears BEFORE "Another way to see it" extra widget
    const extraAfterAuthored = await page.evaluate(() => {
      const authored = document.querySelector(
        '[data-testid="lesson-surface-stage_asset_d1_t1_l1_loop_arch"]'
      );
      const extra = document.querySelector('[data-testid="extra-widgets-region"]');
      if (!authored || !extra) return false;
      return Boolean(authored.compareDocumentPosition(extra) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(extraAfterAuthored).toBe(true);

    // Reload -> authored widget AND "Another way to see it" widget persist!
    await page.reload();
    await expect(page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch')).toBeVisible();
    await expect(page.getByTestId('another-way-heading')).toHaveText('Another way to see it');
    await expect(page.getByTestId('lesson-surface-stage_alt_loop_sim_1')).toBeVisible();

    // 2. Typed request "draw this for me" follows the same path -> adds 2nd extra widget on Step 1
    await openTutorIfMobile(page, isMobile);
    await page.locator('#lesson-tutor-composer').fill('draw this for me');
    const [typedRes] = await Promise.all([
      page.waitForResponse((res) => new URL(res.url()).pathname === '/api/tutor'),
      page.getByTestId('tutor-send-button').click(),
    ]);
    expect(typedRes.headers()['x-introspect-reasoning-effort']).toBe('low');
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'quick decision walkthrough',
      { timeout: 10_000 }
    );
    await closeTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('lesson-surface-stage_alt_loop_walk_2')).toBeVisible();

    // 3. 3rd press of "Show me another way" on Step 1 -> explains in words instead, NO 3rd extra widget!
    await openTutorIfMobile(page, isMobile);
    await page.getByTestId('show-another-way-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'texting a colleague who asks you to check a spreadsheet',
      { timeout: 10_000 }
    );
    await closeTutorIfMobile(page, isMobile);
    await expect(
      page.locator('[data-testid="extra-widgets-region"] > [data-surface-id]')
    ).toHaveCount(2);

    // 4. Move to Step 2 -> Step 1 extra widgets do NOT bleed in; button still present; widget failure gives plain explanation & ZERO error panel!
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await expect(page.getByTestId('extra-widgets-region')).toHaveCount(0);

    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('show-another-way-button')).toBeVisible();
    await page.getByTestId('show-another-way-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Each reply carries stop_reason so your code never has to guess',
      { timeout: 10_000 }
    );
    // NEVER show an error panel when a Tutor widget fails to build!
    await expect(page.getByTestId('widget-fallback-banner')).toHaveCount(0);
    await expect(page.getByTestId('tutor-turn-error')).toHaveCount(0);
    await closeTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('extra-widgets-region')).toHaveCount(0);

    // 5. Move back to Step 1 -> Step 1's 2 extra widgets under "Another way to see it" are still preserved!
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('another-way-heading')).toHaveText('Another way to see it');
    await expect(
      page.locator('[data-testid="extra-widgets-region"] > [data-surface-id]')
    ).toHaveCount(2);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('keeps the learner\'s work and place through a dropped connection, a failed refresh, a step change during a reply, and replaced content', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_e2e_resilience_${testInfo.project.name}_${Date.now()}`);
    const adapterStatus = await page.evaluate(async (namespace) => {
      const res = await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          replies: [
            { matchUserText: 'slow question', content: 'TOO_LATE', finishReason: 'stop', delayMs: 8_000 },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);
    await page.goto('/lessons/topic-1-3-lesson-3');
    const sim = page.getByTestId('lesson-surface-stage_asset_ex1_hook_lifecycle_sim');
    await expect(sim).toBeVisible();
    const composer = page.locator('#lesson-tutor-composer');

    // Dropped connection + failed refresh: the message goes back in the composer, the Lesson stays
    let offline = true;
    await page.route('**/api/tutor', (route) => (offline ? route.abort() : route.fallback()));
    await page.route('**/api/lesson/session*', (route) =>
      offline
        ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' })
        : route.fallback()
    );
    await openTutorIfMobile(page, isMobile);
    await composer.fill('My long question');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('tutor-turn-error')).toContainText('try again');
    await expect(composer).toHaveValue('My long question');
    await expect(page.getByTestId('message-user')).toHaveCount(0);
    await closeTutorIfMobile(page, isMobile);
    await expect(sim).toBeVisible();
    const refreshNotice = page.getByTestId('lesson-refresh-notice');
    await expect(refreshNotice).toBeVisible();
    offline = false;
    await refreshNotice.getByRole('button', { name: 'Try again' }).click();
    await expect(refreshNotice).toHaveCount(0);

    // A draft save names the content the edit was made against
    const patchSaved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
    await sim.getByTestId('learner-notes').fill('Gate first');
    expect((await patchSaved).request().postDataJSON().expectedAuthoredContentSha256).toMatch(
      /^[0-9a-f]{64}$/
    );

    // Changing step during a reply stops it first, and its late refresh does not undo the change
    await openTutorIfMobile(page, isMobile);
    await composer.fill('A slow question');
    const [slowRequest] = await Promise.all([
      page.waitForRequest((r) => new URL(r.url()).pathname === '/api/tutor'),
      page.getByTestId('tutor-send-button').click(),
    ]);
    // Saved surfaces are not sent: the Tutor reads them from the database
    expect(slowRequest.postDataJSON().surfaceProjections).toBeUndefined();
    await expect(page.getByTestId('tutor-stop-button')).toBeVisible();
    await closeTutorIfMobile(page, isMobile);
    const order: string[] = [];
    page.on('request', (r) => {
      const { pathname } = new URL(r.url());
      if (pathname === '/api/tutor/stop' || pathname === '/api/lesson/progress') order.push(pathname);
    });
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    expect(order).toEqual(['/api/tutor/stop', '/api/lesson/progress']);
    await openTutorIfMobile(page, isMobile);
    await expect(composer).toHaveValue('A slow question');
    await expect(page.getByTestId('tutor-send-button')).toBeEnabled();
    await closeTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(sim.getByTestId('learner-notes')).toHaveValue('Gate first');

    // Replaced content: the request names hash and release, and a 409 shows the server's activity
    await page.route('**/api/a2ui/surfaces/**', (route) => route.abort());
    await page.route('**/api/a2ui/rpc', async (route) => {
      const sent = route.request().postDataJSON();
      expect(sent.expectedAuthoredContentSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(sent.expectedContentReleaseId).toContain(E2E_RELEASE_ID);
      const session = await page.evaluate(async () => {
        const res = await fetch('/api/lesson/session?lessonId=topic-1-3-lesson-3');
        return res.json();
      });
      const current = session.surfaces.find(
        (s: { surfaceId: string }) => s.surfaceId === sent.surfaceId
      );
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'surface_stale_conflict',
          surfaceId: sent.surfaceId,
          surface: { ...current, authoredContentSha256: 'f'.repeat(64) },
        }),
      });
    });
    await sim.getByTestId('learner-notes').fill('Edit to the old version');
    await sim.getByTestId('sim-step-button').or(sim.getByTestId('sim-run-config-button')).first().click();
    await expect(sim).toContainText('This activity changed since you opened it');
    await expect(sim.getByTestId('learner-notes')).toHaveValue('Gate first');
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).filter((k) => k.startsWith('introspect:draft:'))
      )
    ).toEqual([]);
  });

  test('hides older unanswered repeated Tutor openers on 1 -> 2 -> 3 -> 4 -> 1 across desktop, 390px sheet, reload, and screen-reader announcements while keeping stored messages & Tutor context intact (#97)', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_e2e_t97_dedup_${testInfo.project.name}_${Date.now()}`);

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
          ],
          replies: [
            {
              matchUserText: 'What does the harness do?',
              content:
                'The harness executes tools Claude asks for and sends each result back into the loop [1].',
              finishReason: 'stop',
              delayMs: 25,
            },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);

    let tutorCalls = 0;
    const countTutorCalls = (req: { url: () => string }) => {
      if (new URL(req.url()).pathname === '/api/tutor') {
        tutorCalls += 1;
      }
    };
    page.on('request', countTutorCalls);

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');

    const liveRegion = page.getByTestId('tutor-live-announcement');
    await expect(liveRegion).toHaveAttribute('role', 'status');
    await expect(liveRegion).toHaveAttribute('aria-live', 'polite');
    await expect(liveRegion).toHaveAttribute('aria-atomic', 'true');
    await expect(liveRegion).toHaveText('');

    // Fresh Step 1 opens with a single opener and zero step dividers
    await openTutorIfMobile(page, isMobile);
    const initialItems = await readVisibleTranscriptItems(page, isMobile);
    expect(initialItems).toHaveLength(1);
    expect(initialItems[0]).toMatchObject({
      kind: 'opener',
      text: expect.stringContaining('Follow the arrows in the diagram'),
    });
    await closeTutorIfMobile(page, isMobile);

    // Record every polite screen-reader announcement during 1 -> 2 -> 3 -> 4 -> 1
    await page.evaluate(() => {
      const announcements: string[] = [];
      (window as unknown as { __t97Announcements?: string[] }).__t97Announcements = announcements;
      const region = document.querySelector('[data-testid="tutor-live-announcement"]');
      if (!region) return;
      const observer = new MutationObserver(() => {
        const text = (region.textContent ?? '').replace(/\u200B/g, '').trim();
        if (text) announcements.push(text);
      });
      observer.observe(region, { childList: true, characterData: true, subtree: true });
    });

    // Step 1 -> Step 2 -> Step 3 -> Step 4 -> Step 1 without asking anything
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await expect(liveRegion).toContainText('The code in this step has a bug');

    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
    await expect(liveRegion).toContainText('Say Claude asks for two tools at once');

    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
    await expect(liveRegion).toContainText('A loop that stops after 3 rounds');

    await jumpToStep(page, 0);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(liveRegion).toContainText('Follow the arrows in the diagram');
    expect(tutorCalls).toBe(0);

    // Only the 4 newly entered openers were announced; hidden older Step 1 copy was never announced
    const recordedAnnouncements = await page.evaluate(
      () => (window as unknown as { __t97Announcements?: string[] }).__t97Announcements ?? []
    );
    expect(recordedAnnouncements).toHaveLength(4);
    expect(recordedAnnouncements[0]).toContain('The code in this step has a bug');
    expect(recordedAnnouncements[1]).toContain('Say Claude asks for two tools at once');
    expect(recordedAnnouncements[2]).toContain('A loop that stops after 3 rounds');
    expect(recordedAnnouncements[3]).toContain('Follow the arrows in the diagram');

    // Re-selecting already-active Step 1 does not emit a spurious duplicate announcement
    await jumpToStep(page, 0);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    expect(
      await page.evaluate(
        () => (window as unknown as { __t97Announcements?: string[] }).__t97Announcements?.length ?? 0
      )
    ).toBe(4);

    const assertFourDeduplicatedOpeners = async () => {
      await openTutorIfMobile(page, isMobile);
      const items = await readVisibleTranscriptItems(page, isMobile);
      expect(items).toHaveLength(8);
      expect(items[0]).toMatchObject({
        kind: 'divider',
        text: 'Step 2 · One field says what to do next',
      });
      expect(items[1]).toMatchObject({
        kind: 'opener',
        text: expect.stringContaining('The code in this step has a bug'),
      });
      expect(items[2]).toMatchObject({
        kind: 'divider',
        text: 'Step 3 · Match every answer to its request',
      });
      expect(items[3]).toMatchObject({
        kind: 'opener',
        text: expect.stringContaining('Say Claude asks for two tools at once'),
      });
      expect(items[4]).toMatchObject({
        kind: 'divider',
        text: 'Step 4 · A safety limit is not the finish line',
      });
      expect(items[5]).toMatchObject({
        kind: 'opener',
        text: expect.stringContaining('A loop that stops after 3 rounds'),
      });
      expect(items[6]).toMatchObject({
        kind: 'divider',
        text: 'Step 1 · An agent is a loop',
      });
      expect(items[7]).toMatchObject({
        kind: 'opener',
        text: expect.stringContaining('Follow the arrows in the diagram'),
      });
      await assertLatestOpenerScrolledIntoView(page, isMobile);
    };

    await assertFourDeduplicatedOpeners();

    // Stored messages in the backend session remain untouched (all 5 raw step openers still persisted)
    const fetchStoredMessages = () =>
      page.evaluate(async () => {
        const res = await fetch('/api/lesson/session?lessonId=topic-1-1-lesson-1', {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        const data = (await res.json()) as {
          messages?: Array<{ id: string; role: string }>;
        };
        return data.messages ?? [];
      });

    const storedBeforeReload = await fetchStoredMessages();
    expect(storedBeforeReload).toHaveLength(5);
    expect(storedBeforeReload[0].id).toMatch(/^step_opener_beat_1_loop_structure_\d+$/);
    expect(storedBeforeReload[1].id).toMatch(/^step_opener_beat_2_stop_reason_branching_\d+$/);
    expect(storedBeforeReload[2].id).toMatch(/^step_opener_beat_3_tool_result_feedback_\d+$/);
    expect(storedBeforeReload[3].id).toMatch(/^step_opener_beat_4_termination_antipatterns_\d+$/);
    expect(storedBeforeReload[4].id).toMatch(/^step_opener_beat_1_loop_structure_\d+$/);
    expect(storedBeforeReload[4].id).not.toBe(storedBeforeReload[0].id);

    // Reload shows the exact same deduplicated chat and stays silent in aria-live
    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('tutor-live-announcement')).toHaveText('');
    await assertFourDeduplicatedOpeners();
    expect(await fetchStoredMessages()).toHaveLength(5);

    // Sending a Tutor question after dedup keeps the unchanged /api/tutor payload & all 5 stored openers
    page.off('request', countTutorCalls);
    await page.locator('#lesson-tutor-composer').fill('What does the harness do?');
    const [tutorReq] = await Promise.all([
      page.waitForRequest(
        (req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/tutor'
      ),
      page.getByTestId('tutor-send-button').click(),
    ]);
    const sentPayload = tutorReq.postDataJSON() as {
      sessionId?: string;
      retry?: boolean;
      messages?: Array<{ role?: string }>;
    };
    expect(sentPayload.sessionId).toEqual(expect.any(String));
    expect(sentPayload.retry).toBe(false);
    expect(sentPayload.messages).toHaveLength(1);
    expect(sentPayload.messages?.[0]?.role).toBe('user');

    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'executes tools Claude asks for',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('tutor-send-button')).toBeVisible();
    await expect(page.getByTestId('tutor-live-announcement')).toContainText(
      'executes tools Claude asks for'
    );

    // 7 persisted messages (5 openers + 1 user + 1 reply), 6 visible messages (4 openers + 1 user + 1 reply)
    expect(await fetchStoredMessages()).toHaveLength(7);
    const afterAskItems = await readVisibleTranscriptItems(page, isMobile);
    expect(afterAskItems.filter((item) => item.kind === 'opener')).toHaveLength(4);
    expect(afterAskItems.filter((item) => item.kind === 'user')).toHaveLength(1);
    expect(afterAskItems.filter((item) => item.kind === 'reply')).toHaveLength(1);
    await closeTutorIfMobile(page, isMobile);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('preserves answered step openers with their step dividers while hiding unanswered duplicates across revisiting and reload on desktop and 390px sheet (#97)', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_e2e_t97_answered_${testInfo.project.name}_${Date.now()}`);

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
              matchUserText: 'What is max_tokens for?',
              content:
                '`max_tokens` tells your harness Claude ran out of output space mid-reply, not that the task finished [1].',
              finishReason: 'stop',
              delayMs: 25,
            },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);

    // Phase A: 1 (unanswered) -> 2 (learner asks + Tutor replies) -> 3 -> 2
    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');

    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');

    await openTutorIfMobile(page, isMobile);
    await page.locator('#lesson-tutor-composer').fill('What is max_tokens for?');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'ran out of output space mid-reply',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('tutor-send-button')).toBeVisible();
    await closeTutorIfMobile(page, isMobile);

    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');

    await openTutorIfMobile(page, isMobile);
    const phaseAItems = await readVisibleTranscriptItems(page, isMobile);
    expect(phaseAItems.map((item) => item.kind)).toEqual([
      'opener', // Step 1 (single visit so far)
      'divider', // Step 2
      'opener', // Step 2 (older duplicate, KEPT because learner replied!)
      'user', // Q1
      'reply', // R1
      'divider', // Step 3
      'opener', // Step 3 (single visit so far)
      'divider', // Step 2
      'opener', // Step 2 (newest copy, last!)
    ]);
    expect(phaseAItems[1].text).toBe('Step 2 · One field says what to do next');
    expect(phaseAItems[2].text).toContain('The code in this step has a bug');
    expect(phaseAItems[3].text).toContain('What is max_tokens for?');
    expect(phaseAItems[4].text).toContain('ran out of output space mid-reply');
    expect(phaseAItems[8].text).toContain('The code in this step has a bug');
    await assertLatestOpenerScrolledIntoView(page, isMobile);
    await closeTutorIfMobile(page, isMobile);

    // Phase B: Continue -> 4 -> 1 -> 3 (hides unanswered O1_1 & O3_5 while keeping answered O2_2 + its Step 2 divider AND O2_6's Step 2 divider!)
    await jumpToStep(page, 3);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
    await jumpToStep(page, 0);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await jumpToStep(page, 2);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
    await expect(page.getByTestId('tutor-live-announcement')).toContainText(
      'Say Claude asks for two tools at once'
    );

    const assertPhaseBTranscript = async () => {
      await openTutorIfMobile(page, isMobile);
      const items = await readVisibleTranscriptItems(page, isMobile);
      expect(items.map((item) => item.kind)).toEqual([
        'divider', // Step 2 · One field says what to do next (kept even after O1_1 hides!)
        'opener', // Step 2 (answered older copy)
        'user', // Q1
        'reply', // R1
        'divider', // Step 2 · One field says what to do next (separates O2_6 after R1 even after O3_5 hides!)
        'opener', // Step 2 (newest copy)
        'divider', // Step 4
        'opener', // Step 4
        'divider', // Step 1
        'opener', // Step 1
        'divider', // Step 3
        'opener', // Step 3 (current step, last!)
      ]);
      expect(items[0].text).toBe('Step 2 · One field says what to do next');
      expect(items[1].text).toContain('The code in this step has a bug');
      expect(items[2].text).toContain('What is max_tokens for?');
      expect(items[3].text).toContain('ran out of output space mid-reply');
      expect(items[4].text).toBe('Step 2 · One field says what to do next');
      expect(items[5].text).toContain('The code in this step has a bug');
      expect(items[6].text).toBe('Step 4 · A safety limit is not the finish line');
      expect(items[7].text).toContain('A loop that stops after 3 rounds');
      expect(items[8].text).toBe('Step 1 · An agent is a loop');
      expect(items[9].text).toContain('Follow the arrows in the diagram');
      expect(items[10].text).toBe('Step 3 · Match every answer to its request');
      expect(items[11].text).toContain('Say Claude asks for two tools at once');
      await assertLatestOpenerScrolledIntoView(page, isMobile);
      return items;
    };

    const phaseBBeforeReload = await assertPhaseBTranscript();

    // All 9 messages remain persisted in the backend session (O1_1, O2_2, Q1, R1, O3_5, O2_6, O4_7, O1_8, O3_9)
    const fetchStoredMessages = () =>
      page.evaluate(async () => {
        const res = await fetch('/api/lesson/session?lessonId=topic-1-1-lesson-1', {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        const data = (await res.json()) as {
          messages?: Array<{ id: string; role: string }>;
        };
        return data.messages ?? [];
      });

    const storedMessages = await fetchStoredMessages();
    expect(storedMessages).toHaveLength(9);
    expect(storedMessages[0].id).toMatch(/^step_opener_beat_1_loop_structure_\d+$/);
    expect(storedMessages[1].id).toMatch(/^step_opener_beat_2_stop_reason_branching_\d+$/);
    expect(storedMessages[2].role).toBe('user');
    expect(storedMessages[3].role).toBe('assistant');
    expect(storedMessages[3].id).not.toMatch(/^step_opener_/);
    expect(storedMessages[4].id).toMatch(/^step_opener_beat_3_tool_result_feedback_\d+$/);
    expect(storedMessages[5].id).toMatch(/^step_opener_beat_2_stop_reason_branching_\d+$/);
    expect(storedMessages[6].id).toMatch(/^step_opener_beat_4_termination_antipatterns_\d+$/);
    expect(storedMessages[7].id).toMatch(/^step_opener_beat_1_loop_structure_\d+$/);
    expect(storedMessages[8].id).toMatch(/^step_opener_beat_3_tool_result_feedback_\d+$/);

    // Phase C: Reload shows the exact same transcript and stays silent in aria-live
    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
    await expect(page.getByTestId('tutor-live-announcement')).toHaveText('');
    const phaseBAfterReload = await assertPhaseBTranscript();
    expect(phaseBAfterReload).toEqual(phaseBBeforeReload);
    expect(await fetchStoredMessages()).toHaveLength(9);
    await closeTutorIfMobile(page, isMobile);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('folds suggested questions after the first ask on a step, keeps focus and <=150px desktop footer height, expands/re-folds, unfolds on new step, and preserves starters on 503/429 rollback (#98)', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_t98_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerKey);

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
          ],
          replies: [
            {
              matchUserText: 'What does the harness do?',
              content:
                'Your harness sends messages to Claude, executes requested tools, and returns tool results [1].',
              finishReason: 'stop',
              delayMs: 30,
            },
            {
              matchUserText: 'Show me a real example',
              content:
                'For example, your harness runs a file search tool and passes the results back to Claude [1].',
              finishReason: 'stop',
              delayMs: 30,
            },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');

    await openTutorIfMobile(page, isMobile);

    // 1. Fresh step shows all 3 suggested questions unfolded, no toggle button, and Show me another way visible
    await expect(page.getByTestId('tutor-starters').locator('button')).toHaveCount(3);
    await expect(page.getByTestId('tutor-starter-0')).toHaveText('What does the harness do?');
    await expect(page.getByTestId('tutor-starter-1')).toHaveText('Show me a real example');
    await expect(page.getByTestId('tutor-starter-2')).toHaveText('Why not script the steps?');
    await expect(page.getByTestId('tutor-starters-toggle')).toHaveCount(0);
    await expect(page.getByTestId('show-another-way-button')).toBeVisible();
    await expect(page.getByTestId('show-another-way-button')).toHaveText('Show me another way');

    // 2. Activating a starter via keyboard folds starters and moves focus to composer (never document.body)
    await page.getByTestId('tutor-starter-0').focus();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('tutor-starters')).toHaveCount(0);
    const toggleBtn = page.getByTestId('tutor-starters-toggle');
    const showAnotherBtn = page.getByTestId('show-another-way-button');
    await expect(toggleBtn).toBeVisible();
    await expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(toggleBtn).toHaveText('Suggested questions');
    await expect(showAnotherBtn).toBeVisible();
    await expect(showAnotherBtn).toHaveText('Show me another way');

    const activeAfterFold = await page.evaluate(() => ({
      id: document.activeElement?.id ?? null,
      tag: document.activeElement?.tagName ?? null,
    }));
    expect(activeAfterFold).toEqual({ id: 'lesson-tutor-composer', tag: 'TEXTAREA' });

    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Your harness sends messages to Claude',
      { timeout: 10_000 }
    );
    const activeAfterReply = await page.evaluate(() => document.activeElement?.tagName ?? null);
    expect(activeAfterReply).not.toBe('BODY');

    // 3. Folded footer height <= 150px on desktop (single row) and full labels without truncation on both viewports
    const foldedMetrics = await page.evaluate(() => {
      const footer = document.querySelector('[data-testid="tutor-footer"]') as HTMLElement | null;
      const toggle = document.querySelector(
        '[data-testid="tutor-starters-toggle"]'
      ) as HTMLElement | null;
      const showAnother = document.querySelector(
        '[data-testid="show-another-way-button"]'
      ) as HTMLElement | null;
      if (!footer || !toggle || !showAnother) return null;
      const fRect = footer.getBoundingClientRect();
      const tRect = toggle.getBoundingClientRect();
      const sRect = showAnother.getBoundingClientRect();
      return {
        footerHeight: fRect.height,
        footerRight: fRect.right,
        toggleY: tRect.y,
        toggleRight: tRect.right,
        toggleTruncated: toggle.scrollWidth > toggle.clientWidth + 1,
        showAnotherY: sRect.y,
        showAnotherRight: sRect.right,
        showAnotherTruncated: showAnother.scrollWidth > showAnother.clientWidth + 1,
      };
    });
    expect(foldedMetrics).not.toBeNull();
    expect(foldedMetrics!.toggleTruncated).toBe(false);
    expect(foldedMetrics!.showAnotherTruncated).toBe(false);
    expect(foldedMetrics!.toggleRight).toBeLessThanOrEqual(foldedMetrics!.footerRight + 1);
    expect(foldedMetrics!.showAnotherRight).toBeLessThanOrEqual(foldedMetrics!.footerRight + 1);
    if (!isMobile) {
      expect(foldedMetrics!.footerHeight).toBeLessThanOrEqual(150);
      expect(Math.abs(foldedMetrics!.toggleY - foldedMetrics!.showAnotherY)).toBeLessThanOrEqual(4);
    }

    // 4. Expand and re-fold via toggle, then expand and pick a starter (re-folds + focuses composer)
    await toggleBtn.click();
    await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('tutor-starters').locator('button')).toHaveCount(3);

    await toggleBtn.click();
    await expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('tutor-starters')).toHaveCount(0);
    expect(
      await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    ).toBe('tutor-starters-toggle');

    await toggleBtn.click();
    await expect(page.getByTestId('tutor-starter-1')).toBeVisible();
    await page.getByTestId('tutor-starter-1').click();
    await expect(page.getByTestId('tutor-starters')).toHaveCount(0);
    await expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(
      await page.evaluate(() => ({
        id: document.activeElement?.id ?? null,
        tag: document.activeElement?.tagName ?? null,
      }))
    ).toEqual({ id: 'lesson-tutor-composer', tag: 'TEXTAREA' });
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'runs a file search tool',
      { timeout: 10_000 }
    );

    // 5. Reload stays folded on the step where the learner already asked
    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('tutor-starters')).toHaveCount(0);
    await expect(page.getByTestId('tutor-starters-toggle')).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    await expect(page.getByTestId('show-another-way-button')).toBeVisible();
    await closeTutorIfMobile(page, isMobile);

    // 6. Advancing to Step 2 automatically unfolds Step 2's 3 starters
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('tutor-starters').locator('button')).toHaveCount(3);
    await expect(page.getByTestId('tutor-starter-0')).toHaveText('What is max_tokens for?');
    await expect(page.getByTestId('tutor-starters-toggle')).toHaveCount(0);

    // 7. 503 and 429 optimistic rollbacks preserve all 3 starters unfolded on an unasked step
    let mockStatus: 503 | 429 = 503;
    await page.route('**/api/tutor', async (route) => {
      if (mockStatus === 503) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Live Tutor is temporarily unavailable.',
            degradationMode: 'lithosai_unavailable',
            retryAfterSeconds: 30,
          }),
        });
      } else {
        await route.fulfill({
          status: 429,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Daily Tutor usage limit reached.',
            degradationMode: 'quota_exceeded',
            retryAfterSeconds: 300,
          }),
        });
      }
    });

    try {
      await page.getByTestId('tutor-starter-0').click();
      await expect(page.getByTestId('degradation-notice')).toHaveAttribute(
        'data-degradation-mode',
        'lithosai_unavailable'
      );
      await expect(page.getByTestId('tutor-starters').locator('button')).toHaveCount(3);
      await expect(page.getByTestId('tutor-starters-toggle')).toHaveCount(0);

      mockStatus = 429;
      await page.getByTestId('tutor-starter-1').click();
      await expect(page.getByTestId('degradation-notice')).toHaveAttribute(
        'data-degradation-mode',
        'quota_exceeded'
      );
      await expect(page.getByTestId('tutor-starters').locator('button')).toHaveCount(3);
      await expect(page.getByTestId('tutor-starters-toggle')).toHaveCount(0);
    } finally {
      await page.unroute('**/api/tutor');
    }

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

interface SourceCardSnapshot {
  title: string;
  headingPath: string;
  excerpt: string;
  url: string;
  linkText: string;
  linkHref: string;
}

// Section keys are ordered lexicographically within each document so selectPreloadChunks's
// round-robin deterministically assigns [1]..[5] to the 5 verified docs, [6]..[7] to the
// secondary chunks (guarding against any 4-chunk cutoff), and filters rejected URLs cleanly.
const L111_ALL_FIVE_CHUNKS_WITH_MULTI_CHUNK_GUARD = [
  {
    id: 'agent-sdk/agent-loop#overview#000',
    chunkText:
      'An agentic loop sends messages and tool schemas to Claude until stop_reason is end_turn.',
    headingPath: 'Agent SDK > The Agent Loop',
    sectionKey: 'agent-sdk/agent-loop#overview',
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#overview',
    docVersion: '2026-12-23',
  },
  {
    id: 'agent-sdk/agent-loop#turns#001',
    chunkText:
      'Keep appending assistant content and matched tool_result blocks on every tool_use turn.',
    headingPath: 'Agent SDK > The Agent Loop > Turns',
    sectionKey: 'agent-sdk/agent-loop#turns',
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#turns',
    docVersion: '2026-12-23',
  },
  {
    id: 'platform/handling-stop-reasons#values#000',
    chunkText:
      'Check stop_reason programmatically: tool_use runs tools, end_turn finishes, and max_tokens indicates truncation.',
    headingPath: 'Messages API > Handling Stop Reasons',
    sectionKey: 'platform/handling-stop-reasons#values',
    docSlug: 'platform/handling-stop-reasons',
    docTitle: 'Claude API — Handling Stop Reasons',
    citationUrl:
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#values',
    docVersion: '2026-12-23',
  },
  {
    id: 'platform/handling-stop-reasons#wrapping-truncation#001',
    chunkText:
      'Treat max_tokens as an incomplete response rather than a finished answer.',
    headingPath: 'Messages API > Handling Stop Reasons > Truncation',
    sectionKey: 'platform/handling-stop-reasons#wrapping-truncation',
    docSlug: 'platform/handling-stop-reasons',
    docTitle: 'Claude API — Handling Stop Reasons',
    citationUrl:
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#wrapping-truncation',
    docVersion: '2026-12-23',
  },
  {
    id: 'platform/handle-tool-calls#tool-results#000',
    chunkText:
      'Return one tool_result block matching each tool_use_id in the next user message.',
    headingPath: 'Messages API > Handle Tool Calls and Errors',
    sectionKey: 'platform/handle-tool-calls#tool-results',
    docSlug: 'platform/handle-tool-calls',
    docTitle: 'Claude API — Handle Tool Calls and Errors',
    citationUrl:
      'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls#tool-results',
    docVersion: '2026-12-23',
  },
  {
    id: 'agent-sdk/overview#architecture#000',
    chunkText:
      'The Claude Agent SDK packages the production harness loop, built-in tools, and session state.',
    headingPath: 'Agent SDK > Overview',
    sectionKey: 'agent-sdk/overview#architecture',
    docSlug: 'agent-sdk/overview',
    docTitle: 'Claude Agent SDK — Overview',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/overview#architecture',
    docVersion: '2026-12-23',
  },
  {
    id: 'anthropic-research/building-effective-agents#workflows-and-agents#000',
    chunkText:
      'Agents dynamically direct their own tool usage in a loop rather than following predefined code paths.',
    headingPath: 'Anthropic Research > Building Effective Agents',
    sectionKey: 'anthropic-research/building-effective-agents#workflows-and-agents',
    docSlug: 'anthropic-research/building-effective-agents',
    docTitle: 'Anthropic Research — Building Effective Agents',
    citationUrl:
      'https://www.anthropic.com/research/building-effective-agents#workflows-and-agents',
    docVersion: '2026-12-23',
  },
  {
    id: 'agent-sdk/overview#zz-evil#999',
    chunkText: 'Untrusted external domain chunk must be rejected.',
    headingPath: 'Untrusted > Overview',
    sectionKey: 'agent-sdk/overview#zz-evil',
    docSlug: 'agent-sdk/overview',
    docTitle: 'Evil Mirror Overview',
    citationUrl: 'https://evil-untrusted.example/agent-sdk/overview',
    docVersion: '2026-12-23',
  },
  {
    id: 'platform/handling-stop-reasons#zz-bedrock#998',
    chunkText: 'Third-party cloud provider subtree must be rejected.',
    headingPath: 'Out of scope > Bedrock',
    sectionKey: 'platform/handling-stop-reasons#zz-bedrock',
    docSlug: 'platform/handling-stop-reasons',
    docTitle: 'Bedrock Out of Scope',
    citationUrl: 'https://platform.claude.com/docs/en/amazon-bedrock/overview',
    docVersion: '2026-12-23',
  },
];

async function readRenderedSourceLinks(
  page: Page
): Promise<Array<{ title: string; docSlug: string | null; citationIndex: string | null }>> {
  return page
    .getByTestId('lesson-sources')
    .getByTestId('lesson-source-link')
    .evaluateAll((els) =>
      els.map((el) => ({
        title: (el.textContent ?? '').trim(),
        docSlug: el.getAttribute('data-doc-slug'),
        citationIndex: el.getAttribute('data-citation-index'),
      }))
    );
}

async function readSourceCardSnapshot(page: Page): Promise<SourceCardSnapshot> {
  const card = page.locator('#source-card');
  await expect(card).toBeVisible();
  const isPopoverOpen = await card.evaluate((el) => el.matches(':popover-open'));
  expect(isPopoverOpen).toBe(true);
  const snapshot = await card.evaluate((el) => {
    const title = (el.querySelector('#source-card-title')?.textContent ?? '').trim();
    const headingPath = (el.querySelector('#source-card-title + p')?.textContent ?? '').trim();
    const excerpt = (
      el.querySelector('[data-testid="source-card-excerpt"]')?.textContent ?? ''
    ).trim();
    const url = (el.querySelector('[data-testid="source-card-url"]')?.textContent ?? '').trim();
    const anchor = el.querySelector('a[href]') as HTMLAnchorElement | null;
    return {
      title,
      headingPath,
      excerpt,
      url,
      linkText: (anchor?.textContent ?? '').trim(),
      linkHref: anchor?.getAttribute('href') ?? '',
      linkTarget: anchor?.getAttribute('target') ?? '',
      linkRel: anchor?.getAttribute('rel') ?? '',
    };
  });
  expect(snapshot.linkTarget).toBe('_blank');
  expect(snapshot.linkRel).toContain('noopener');
  expect(snapshot.linkRel).toContain('noreferrer');
  return {
    title: snapshot.title,
    headingPath: snapshot.headingPath,
    excerpt: snapshot.excerpt,
    url: snapshot.url,
    linkText: snapshot.linkText,
    linkHref: snapshot.linkHref,
  };
}

async function assertSourcesStripGeometry(page: Page, isMobile: boolean): Promise<void> {
  const audit = await page.evaluate(() => {
    const strip = document.querySelector('[data-testid="lesson-sources"]') as HTMLElement | null;
    if (!strip) return null;
    const vw = window.innerWidth;
    const stripRect = strip.getBoundingClientRect();
    const buttons = Array.from(strip.querySelectorAll('button')).map((btn) => {
      const r = btn.getBoundingClientRect();
      return {
        testId: btn.getAttribute('data-testid') ?? '',
        text: (btn.textContent ?? '').trim(),
        left: r.left,
        right: r.right,
        width: r.width,
        height: r.height,
        scrollWidth: btn.scrollWidth,
        clientWidth: btn.clientWidth,
      };
    });
    return {
      vw,
      pageOverflow: document.documentElement.scrollWidth - vw,
      stripOverflow: strip.scrollWidth - strip.clientWidth,
      stripLeft: stripRect.left,
      stripRight: stripRect.right,
      buttons,
    };
  });

  expect(audit).not.toBeNull();
  expect(audit!.pageOverflow).toBeLessThanOrEqual(1);
  expect(audit!.stripOverflow).toBeLessThanOrEqual(1);
  expect(audit!.stripLeft).toBeGreaterThanOrEqual(-1);
  expect(audit!.stripRight).toBeLessThanOrEqual(audit!.vw + 1);
  for (const btn of audit!.buttons) {
    expect(btn.width, `Zero-width button: ${btn.text}`).toBeGreaterThan(0);
    expect(btn.height, `Zero-height button: ${btn.text}`).toBeGreaterThan(0);
    expect(btn.left, `Clipped left: ${btn.text}`).toBeGreaterThanOrEqual(-1);
    expect(btn.right, `Clipped right at ${audit!.vw}px: ${btn.text}`).toBeLessThanOrEqual(
      audit!.vw + 1
    );
    expect(btn.scrollWidth - btn.clientWidth, `Text clipped inside button: ${btn.text}`).toBeLessThanOrEqual(
      2
    );
    if (isMobile && btn.testId === 'lesson-sources-more-toggle') {
      expect(btn.height, 'Toggle touch target height at 390px').toBeGreaterThanOrEqual(24);
    }
  }
}

test.describe('Production Lesson Screen v2 (/lessons/[lessonId])', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createCombinedLessonFixture();
    fixtureCleanup = fixture.cleanup;
    const releaseId = `${E2E_RELEASE_ID}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-test',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-test',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) {
      await fixtureCleanup();
    }
  });

  test('redirects signed-out visitors to /sign-in with internal returnTo', async ({ request }) => {
    const res = await request.get('/lessons/topic-1-3-lesson-3', {
      maxRedirects: 0,
    });
    expect([302, 303, 307]).toContain(res.status());
    const location = res.headers()['location'] ?? '';
    expect(location).toContain('/sign-in?returnTo=');
    expect(decodeURIComponent(location)).toContain('/lessons/topic-1-3-lesson-3');
  });

  test('Lesson 1.1.1 opens teaching on the left and Tutor on the right with zero LithosAI requests, supports step navigation, openers, named sources, mobile sheet, focus order, aria-live, and Tutor outage/quota resilience', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_l111_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerKey);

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
              matchUserText: 'What is max_tokens for?',
              content:
                '`max_tokens` tells your harness Claude ran out of output space mid-reply, not that the task finished [2].',
              finishReason: 'stop',
              delayMs: 30,
            },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);

    // Track /api/tutor network calls during open & navigation -> MUST stay 0!
    let tutorCalls = 0;
    const countTutorCalls = (req: { url: () => string }) => {
      if (new URL(req.url()).pathname === '/api/tutor') {
        tutorCalls += 1;
      }
    };
    page.on('request', countTutorCalls);

    await page.goto('/lessons/topic-1-1-lesson-1');

    // AC 1: Title, Topic eyebrow, heading hierarchy, Step 1 of 4, explanation, try_it, widget inline, zero LithosAI calls
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'How an agent knows when to stop'
    );
    await expect(page.getByTestId('lesson-topic-link')).toHaveText('How agent loops work');
    await expect(page.getByTestId('lesson-topic-link')).toHaveAttribute('href', '/topics/topic-1-1');
    // Single-lesson Topic in this fixture omits "Lesson 1 of 1"
    await expect(page.getByTestId('lesson-topic-position')).toHaveCount(0);

    // Issue #87 AC #4: <h1> stays Lesson title (smaller) and <h2> step title is strictly larger
    const headingSizes = await page.evaluate(() => {
      const h1 = document.querySelector('h1');
      const h2 = document.querySelector('[data-testid="step-title"]');
      if (!h1 || !h2) return null;
      return {
        h1Size: parseFloat(window.getComputedStyle(h1).fontSize),
        h2Size: parseFloat(window.getComputedStyle(h2).fontSize),
        activeTestId: document.activeElement?.getAttribute('data-testid') ?? null,
      };
    });
    expect(headingSizes).not.toBeNull();
    expect(headingSizes!.h2Size).toBeGreaterThan(headingSizes!.h1Size);
    // Initial mount does NOT steal focus onto step-title
    expect(headingSizes!.activeTestId).not.toBe('step-title');

    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('step-title')).toHaveText('An agent is a loop');
    await expect(page.getByTestId('step-explanation')).toContainText("Claude can't run your code.");
    await expect(page.getByTestId('step-try-it')).toContainText(
      'Start at User Request and follow the arrows.'
    );
    const step1Surface = page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch');
    await expect(step1Surface).toBeVisible();
    await expect(step1Surface.getByTestId('architecture-diagram-widget')).toBeVisible();
    // Issue #87: authored step widget hides its duplicate built-in header
    await expect(step1Surface.locator('h3')).toHaveCount(0);
    // Issue #87 AC #1: persistent bottom bar visible without scrolling and never covers teaching pane
    await assertBottomBarInViewAndNotOverlapping(page, 'step-navigation', isMobile);
    expect(tutorCalls).toBe(0);

    // AC 5: All removed v1 controls, counters, numbered pills bar, and Stage tab bar are GONE
    await expect(page.getByTestId('skip-beat-button')).toHaveCount(0);
    await expect(page.getByTestId('toggle-followup-button')).toHaveCount(0);
    await expect(page.getByTestId('complete-lesson-button')).toHaveCount(0);
    await expect(page.getByTestId('completed-beats-count')).toHaveCount(0);
    await expect(page.getByTestId('skipped-beats-count')).toHaveCount(0);
    await expect(page.getByTestId('followups-count')).toHaveCount(0);
    await expect(page.getByTestId('stage-tab-list')).toHaveCount(0);
    await expect(page.getByTestId('mobile-pane-switcher')).toHaveCount(0);
    await expect(page.getByTestId('beat-indicator')).toHaveCount(0);
    await expect(page.locator('[data-testid="lesson-teaching-pane"] .citation-pill')).toHaveCount(0);
    await expect(page.getByText('Skip beat')).toHaveCount(0);
    await expect(page.getByText('Save follow-up')).toHaveCount(0);
    await expect(page.getByText('Complete lesson')).toHaveCount(0);
    await expect(page.getByText('Walk me through this beat')).toHaveCount(0);
    await expect(page.getByText('PreToolUse')).toHaveCount(0);

    // Issue #96: Header step bars are gone; step-indicator opens accessible LessonStepMenu
    const lessonHeader = page.getByTestId('lesson-teaching-pane').locator('header').first();
    await expect(page.getByTestId('step-progress-segments')).toHaveCount(0);
    await expect(page.locator('[data-testid^="step-segment-"]')).toHaveCount(0);
    await expect(lessonHeader.getByText('Visited')).toHaveCount(0);
    await expect(lessonHeader.getByText('Upcoming')).toHaveCount(0);
    await expect(lessonHeader.locator('select')).toHaveCount(0);

    const stepIndicator = page.getByTestId('step-indicator');
    await expect(stepIndicator).toHaveAttribute('aria-expanded', 'false');
    if (isMobile) {
      const indicatorBox = await stepIndicator.boundingBox();
      expect(indicatorBox).not.toBeNull();
      expect(indicatorBox!.height).toBeGreaterThanOrEqual(44);
    }

    // Keyboard: Enter opens menu with all 4 step titles and Current marker on Step 1; Escape restores focus
    await stepIndicator.focus();
    await page.keyboard.press('Enter');
    const stepMenu = page.getByTestId('step-menu-list');
    await expect(stepMenu).toBeVisible();
    await expect(stepIndicator).toHaveAttribute('aria-expanded', 'true');
    await expect(stepMenu.getByTestId('step-menu-item-0')).toContainText('An agent is a loop');
    await expect(stepMenu.getByTestId('step-menu-item-0')).toHaveAttribute('aria-current', 'step');
    await expect(stepMenu.getByTestId('step-menu-item-0')).toContainText('Current');
    await expect(stepMenu.getByTestId('step-menu-item-1')).toContainText(
      'One field says what to do next'
    );
    await expect(stepMenu.getByTestId('step-menu-item-1')).not.toHaveAttribute(
      'aria-current',
      'step'
    );
    await expect(stepMenu.getByTestId('step-menu-item-2')).toContainText(
      'Match every answer to its request'
    );
    await expect(stepMenu.getByTestId('step-menu-item-3')).toContainText(
      'A safety limit is not the finish line'
    );
    const openMenuBounds = await page.evaluate(() => {
      const menu = document.querySelector('[data-testid="step-menu-list"]');
      const rect = menu?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        left: rect?.left ?? -1,
        right: rect?.right ?? Number.POSITIVE_INFINITY,
        viewportWidth: window.innerWidth,
      };
    });
    expect(openMenuBounds.overflow).toBeLessThanOrEqual(1);
    expect(openMenuBounds.left).toBeGreaterThanOrEqual(0);
    expect(openMenuBounds.right).toBeLessThanOrEqual(openMenuBounds.viewportWidth + 1);
    await page.keyboard.press('Escape');
    await expect(stepMenu).toHaveCount(0);
    await expect(stepIndicator).toHaveAttribute('aria-expanded', 'false');
    await expect(stepIndicator).toBeFocused();

    // Keyboard: Space opens menu; re-selecting current step closes it and focuses step-title
    await page.keyboard.press('Space');
    await expect(stepMenu).toBeVisible();
    await stepMenu.getByTestId('step-menu-item-0').click();
    await expect(stepMenu).toHaveCount(0);
    await expect(page.getByTestId('step-title')).toBeFocused();

    // Layout check: desktop split (Lesson left, ~400px Tutor right) vs mobile 390px full width + sheet
    if (!isMobile) {
      const lessonBox = await page.getByTestId('lesson-teaching-pane').boundingBox();
      const tutorBox = await page.getByTestId('workspace-tutor-pane').boundingBox();
      expect(lessonBox).not.toBeNull();
      expect(tutorBox).not.toBeNull();
      expect(lessonBox!.x).toBeLessThan(tutorBox!.x);
      expect(tutorBox!.width).toBeGreaterThanOrEqual(380);
      expect(tutorBox!.width).toBeLessThanOrEqual(420);

      // Step 1 opener & 3 step-specific suggested questions visible immediately with 0 model calls
      await expect(page.getByTestId('message-assistant').first()).toContainText(
        'Follow the arrows in the diagram and tell me which box sends you back round the loop.'
      );
      await expect(page.getByTestId('tutor-starter-0')).toHaveText('What does the harness do?');
      await expect(page.getByTestId('tutor-starter-1')).toHaveText('Show me a real example');
      await expect(page.getByTestId('tutor-starter-2')).toHaveText('Why not script the steps?');

      // AC 7: Focus order is text -> widget -> step buttons -> Tutor
      const domOrder = await page.evaluate(() => {
        const textEl = document.querySelector('[data-testid="step-explanation"]');
        const widgetEl = document.querySelector('[data-testid="step-widget-region"]');
        const navEl = document.querySelector('[data-testid="step-navigation"]');
        const tutorEl = document.querySelector('[data-testid="workspace-tutor-pane"]');
        if (!textEl || !widgetEl || !navEl || !tutorEl) return null;
        return {
          textBeforeWidget: Boolean(
            textEl.compareDocumentPosition(widgetEl) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
          widgetBeforeNav: Boolean(
            widgetEl.compareDocumentPosition(navEl) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
          navBeforeTutor: Boolean(
            navEl.compareDocumentPosition(tutorEl) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
        };
      });
      expect(domOrder).toEqual({
        textBeforeWidget: true,
        widgetBeforeNav: true,
        navBeforeTutor: true,
      });

      // Verify keyboard Tab order moves from step Next button directly into Tutor controls
      await page.getByTestId('step-next-button').focus();
      await page.keyboard.press('Tab');
      const focusedAfterNext = await page.evaluate(() =>
        document.activeElement?.getAttribute('data-testid')
      );
      expect(focusedAfterNext).toBe('tutor-starter-0');
    } else {
      // AC 6: At 390px, Lesson is full width, "Ask the Tutor" opens sheet, closing restores scroll & focus
      const lessonBox = await page.getByTestId('lesson-teaching-pane').boundingBox();
      expect(lessonBox).not.toBeNull();
      expect(lessonBox!.width).toBeGreaterThanOrEqual(385);

      const lessonPane = page.getByTestId('lesson-teaching-pane');
      await lessonPane.evaluate((el) => {
        el.scrollTop = 220;
      });
      const scrollBeforeSheet = await lessonPane.evaluate((el) => el.scrollTop);
      expect(scrollBeforeSheet).toBeGreaterThan(100);

      const askBtn = page.getByTestId('open-tutor-sheet-button');
      await expect(askBtn).toHaveText('Ask the Tutor');
      await askBtn.click();

      const sheet = page.getByTestId('tutor-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet.getByTestId('message-assistant').first()).toContainText(
        'Follow the arrows in the diagram and tell me which box sends you back round the loop.'
      );
      await expect(sheet.getByTestId('tutor-starter-0')).toHaveText('What does the harness do?');

      await page.getByTestId('tutor-sheet-close').click();
      await expect(sheet).toHaveCount(0);

      const scrollAfterClose = await lessonPane.evaluate((el) => el.scrollTop);
      expect(Math.abs(scrollAfterClose - scrollBeforeSheet)).toBeLessThanOrEqual(2);
      const focusedAfterClose = await page.evaluate(() =>
        document.activeElement?.getAttribute('data-testid')
      );
      expect(focusedAfterClose).toBe('open-tutor-sheet-button');
    }

    // AC 4: Named document sources appear under the widget and open the source card
    const sourcesSection = page.getByTestId('lesson-sources');
    await expect(sourcesSection).toBeVisible();
    await expect(sourcesSection).toContainText('Agent loop');
    await expect(sourcesSection).toContainText('Handling stop reasons');
    await sourcesSection.getByRole('button', { name: 'Handling stop reasons' }).click();
    const sourceCard = page.locator('#source-card');
    await expect(sourceCard).toBeVisible();
    await expect(sourceCard).toContainText('Handling stop reasons');
    await expect(sourceCard.getByTestId('source-card-excerpt')).toContainText('Check stop_reason');
    await page.keyboard.press('Escape');

    // AC 2 & AC 3: Click Next step -> Step 2 via advance_beat (recording Step 1 completed), appends Step 2 opener, swaps 3 suggested questions, 0 LithosAI calls!
    const [nextStepReq, nextStepRes] = await Promise.all([
      page.waitForRequest(
        (req) =>
          req.method() === 'POST' && new URL(req.url()).pathname === '/api/lesson/progress'
      ),
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname === '/api/lesson/progress'
      ),
      page.getByTestId('step-next-button').click(),
    ]);
    expect(nextStepReq.postDataJSON()).toMatchObject({
      action: 'advance_beat',
      beatIndex: 0,
    });
    const nextStepBody = (await nextStepRes.json()) as {
      progress?: { currentBeatIndex?: number; completedBeats?: number[] };
    };
    expect(nextStepBody.progress?.currentBeatIndex).toBe(1);
    expect(nextStepBody.progress?.completedBeats).toEqual([0]);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await expect(page.getByTestId('step-title')).toHaveText('One field says what to do next');
    await expect(
      page.getByTestId('lesson-surface-inline_asset_d1_t1_l1_stop_reason_check')
    ).toBeVisible();
    // Issue #87 AC #1 & #2: focus moves to new step <h2>, pane resets to top, bar stays in view
    const step2FocusAndScroll = await page.evaluate(() => ({
      activeTestId: document.activeElement?.getAttribute('data-testid') ?? null,
      scrollTop: document.querySelector('[data-testid="lesson-teaching-pane"]')?.scrollTop ?? -1,
    }));
    expect(step2FocusAndScroll).toEqual({ activeTestId: 'step-title', scrollTop: 0 });
    await assertBottomBarInViewAndNotOverlapping(page, 'step-navigation', isMobile);
    expect(tutorCalls).toBe(0);

    // AC 7: Screen-reader aria-live announces the newly appended Step 2 opener
    await expect(page.getByTestId('tutor-live-announcement')).toContainText(
      'The code in this step has a bug that makes the agent quit early.'
    );

    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'The code in this step has a bug that makes the agent quit early.'
    );
    await expect(page.getByTestId('tutor-starter-0')).toHaveText('What is max_tokens for?');
    await expect(page.getByTestId('tutor-starter-1')).toHaveText(
      'Why is checking for DONE risky?'
    );
    await expect(page.getByTestId('tutor-starter-2')).toHaveText('Show me the correct loop');

    // Click a suggested starter -> real Tutor turn streams & updates aria-live announcement
    page.off('request', countTutorCalls);
    await page.getByTestId('tutor-starter-0').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'ran out of output space mid-reply',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('tutor-live-announcement')).toContainText(
      'ran out of output space mid-reply'
    );
    await closeTutorIfMobile(page, isMobile);

    // AC 2 / Issue #96: Jump via step menu directly to Step 4 -> shows asset_d1_t1_l1_limit_check & stays on Step 4 on reload!
    await page.getByTestId('step-indicator').click();
    await expect(page.getByTestId('step-menu-list')).toBeVisible();
    await expect(page.getByTestId('step-menu-item-1')).toHaveAttribute('aria-current', 'step');
    await expect(page.getByTestId('step-menu-item-1')).toContainText('Current');
    await page.getByTestId('step-menu-item-3').click();
    await expect(page.getByTestId('step-menu-list')).toHaveCount(0);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
    await expect(page.getByTestId('step-title')).toHaveText(
      'A safety limit is not the finish line'
    );
    expect(
      await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    ).toBe('step-title');
    await assertBottomBarInViewAndNotOverlapping(page, 'step-navigation', isMobile);
    const limitCard = page.getByTestId('lesson-surface-inline_asset_d1_t1_l1_limit_check');
    await expect(limitCard).toBeVisible();
    await expect(limitCard).toContainText('eight warehouses');

    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
    await expect(page.getByTestId('step-title')).toHaveText(
      'A safety limit is not the finish line'
    );

    // AC 8: Simulate Tutor unavailable (503) & quota exceeded (429) -> text, widget & step buttons STILL work!
    let mockStatus: 503 | 429 = 503;
    await page.route('**/api/tutor', async (route) => {
      if (mockStatus === 503) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Live Tutor is temporarily unavailable.',
            degradationMode: 'lithosai_unavailable',
            retryAfterSeconds: 30,
          }),
        });
      } else {
        await route.fulfill({
          status: 429,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Daily Tutor usage limit reached.',
            degradationMode: 'quota_exceeded',
            retryAfterSeconds: 300,
          }),
        });
      }
    });

    try {
      await openTutorIfMobile(page, isMobile);
      await page.getByTestId('tutor-starter-0').click();
      await expect(page.getByTestId('degradation-notice')).toHaveAttribute(
        'data-degradation-mode',
        'lithosai_unavailable'
      );

      mockStatus = 429;
      await page.getByTestId('tutor-starter-1').click();
      await expect(page.getByTestId('degradation-notice')).toHaveAttribute(
        'data-degradation-mode',
        'quota_exceeded'
      );
      await closeTutorIfMobile(page, isMobile);

      // Even while Tutor quota is exhausted, answering Step 4's widget & navigating Back work smoothly!
      await limitCard.getByTestId('concept-check-option-opt_v6n3x8b5').click();
      await limitCard.getByTestId('concept-check-submit').click();
      await expect(limitCard.getByTestId('concept-check-feedback')).toContainText('Correct.');
      await expect(limitCard.getByTestId('concept-check-option-opt_v6n3x8b5')).toContainText(
        "The loop ended because the counter ran out. Claude wasn't finished, and nothing told the customer."
      );

      await page.getByTestId('step-back-button').click();
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
      await expect(page.getByTestId('step-title')).toHaveText(
        'Match every answer to its request'
      );
      expect(
        await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
      ).toBe('step-title');
      await assertBottomBarInViewAndNotOverlapping(page, 'step-navigation', isMobile);

      // Issue #87 #1: failed step transition shows its error alert inside the persistent bottom bar
      await page.route('**/api/lesson/progress', async (route) => {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Temporary progress outage' }),
        });
      });
      try {
        await page.getByTestId('step-back-button').click();
        const barError = page
          .getByTestId('step-navigation')
          .getByTestId('step-navigation-error');
        await expect(barError).toBeVisible();
        await expect(barError).toHaveAttribute('role', 'alert');
      } finally {
        await page.unroute('**/api/lesson/progress');
      }
    } finally {
      await page.unroute('**/api/tutor');
    }

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('topic-1-3-lesson-3 opens with learner text, seeded opener & starters, and preserves streaming, Stop fencing, safe retry & XSS-safe [1] citations', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_fallback_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerKey);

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
              id: 'agent-sdk/hooks#outputs#000',
              chunkText:
                'PreToolUse hooks return hookSpecificOutput with permissionDecision "deny" to block refunds over $500. Untrusted literal check: <img src=x onerror="window.__xss=1"><script>window.__xss=2</script>',
              headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
              sectionKey: 'agent-sdk/hooks#outputs',
              docSlug: 'agent-sdk/hooks',
              docTitle: 'Claude Agent SDK — Hooks',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              docVersion: '2026-12-23',
            },
            {
              id: 'agent-sdk/hooks#how-hooks-work#000',
              chunkText: 'Unallowlisted domain MUST be rejected.',
              headingPath: 'Fake > Hooks',
              sectionKey: 'agent-sdk/hooks#how-hooks-work',
              docSlug: 'agent-sdk/hooks',
              docTitle: 'Evil Blog',
              citationUrl: 'https://evil-untrusted.example/hooks',
              docVersion: '2026-12-23',
            },
          ],
          replies: [
            {
              matchUserText: 'slow reasoning check',
              content: 'SHOULD_BE_STOPPED_BEFORE_COMMIT',
              reasoning: 'SECRET_E2E_REASONING_NEVER_SHOWN',
              finishReason: 'stop',
              delayMs: 8_000,
            },
            {
              matchUserText: 'Explain PreToolUse permissionDecision deny',
              content: 'Truncated partial reply...',
              finishReason: 'length',
              delayMs: 50,
            },
            {
              matchUserText: 'Explain PreToolUse permissionDecision deny',
              content:
                'PreToolUse hooks return `permissionDecision: "deny"` [1]. Raw probe: <img src=x onerror="window.__xss=3"> and [click evil](https://evil.example/phish).',
              reasoning: 'SECRET_RETRY_REASONING_NEVER_SHOWN',
              finishReason: 'stop',
              delayMs: 50,
            },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);

    // Open topic-1-3-lesson-3 in the v2 layout
    await page.goto('/lessons/topic-1-3-lesson-3?stillWorkingMs=250');

    const header = page.locator('header').first();
    await expect(header).toBeVisible();
    const headerBox = await header.boundingBox();
    expect(Math.round(headerBox!.height)).toBe(56);
    await expect(page.locator('aside')).toHaveCount(0);
    await expect(page.locator('select')).toHaveCount(0);

    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      "Lab: stop a refund your agent shouldn't make"
    );
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('step-title')).toContainText(
      'Block order tools until the customer is verified'
    );
    await expect(page.getByTestId('step-explanation')).not.toBeEmpty();
    await expect(
      page.getByTestId('lesson-surface-stage_asset_ex1_hook_lifecycle_sim')
    ).toBeVisible();

    await openTutorIfMobile(page, isMobile);

    // Step 1 opens with 3 authored starters, Show me another way button, and its seeded Tutor opener
    await expect(page.getByTestId('tutor-starters').locator('button')).toHaveCount(3);
    await expect(page.getByTestId('show-another-way-button')).toBeVisible();
    await expect(page.getByTestId('message-assistant').first()).toContainText(
      'Run the rules once to see what fails first'
    );

    // Turn 1 (slow) -> thinking status -> still-working notice -> Stop!
    const composer = page.locator('#lesson-tutor-composer');
    await composer.fill('Walk me through a slow reasoning check');
    const [slowTurnRequest] = await Promise.all([
      page.waitForRequest((request) => new URL(request.url()).pathname === '/api/tutor'),
      page.getByTestId('tutor-send-button').click(),
    ]);
    const slowTurnId = slowTurnRequest.postDataJSON().logicalTurnId;
    expect(slowTurnId).toEqual(expect.any(String));

    await expect(page.getByTestId('tutor-reasoning-status')).toBeVisible();
    await expect(page.getByTestId('tutor-still-working')).toContainText('Still working', {
      timeout: 3_000,
    });

    const stopButton = page.getByTestId('tutor-stop-button');
    const [stopRequest] = await Promise.all([
      page.waitForRequest((request) => new URL(request.url()).pathname === '/api/tutor/stop'),
      stopButton.click(),
    ]);
    expect(stopRequest.postDataJSON().logicalTurnId).toBe(slowTurnId);
    await expect(page.getByTestId('tutor-status-notice')).toContainText('Reply stopped.');
    await expect(page.getByText('SHOULD_BE_STOPPED_BEFORE_COMMIT')).toHaveCount(0);
    await expect(page.getByText('SECRET_E2E_REASONING_NEVER_SHOWN')).toHaveCount(0);

    // Turn 2 (length-stopped) -> Retry reply without duplicating user message!
    await composer.fill('Explain PreToolUse permissionDecision deny.');
    await page.getByTestId('tutor-send-button').click();

    await expect(page.getByTestId('incomplete-reply-banner')).toBeVisible({ timeout: 5_000 });
    await page.getByTestId('retry-reply-button').click();

    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'PreToolUse hooks return',
      { timeout: 5_000 }
    );
    await expect(page.getByTestId('incomplete-reply-banner')).toHaveCount(0);
    await expect(page.getByTestId('message-user')).toHaveCount(1);
    await expect(page.getByText('SECRET_RETRY_REASONING_NEVER_SHOWN')).toHaveCount(0);

    // Click inline [1] citation -> official source card & XSS-safe untrusted rendering!
    const citationPill = page
      .getByTestId('message-assistant')
      .last()
      .locator('button.citation-pill[data-citation-index="1"]');
    await expect(citationPill).toBeVisible();
    await citationPill.click();

    const sourceCard = page.locator('#source-card');
    await expect(sourceCard).toBeVisible();
    await expect(sourceCard).toContainText('Claude Agent SDK — Hooks');
    await expect(sourceCard).toContainText('Claude Agent SDK Hooks > Hook Outputs');
    await expect(sourceCard.getByTestId('source-card-url')).toContainText(
      'https://code.claude.com/docs/en/agent-sdk/hooks#outputs'
    );
    await expect(sourceCard.getByTestId('source-card-excerpt')).toContainText(
      'block refunds over $500'
    );

    const securityAudit = await page.evaluate(() => {
      const prose = document.querySelector('.prose-tutor');
      const card = document.querySelector('#source-card');
      return {
        xssGlobal: (window as unknown as Record<string, unknown>).__xss ?? null,
        proseScripts: prose?.querySelectorAll('script').length ?? 0,
        proseImgs: prose?.querySelectorAll('img').length ?? 0,
        proseAnchors: prose?.querySelectorAll('a').length ?? 0,
        cardScripts: card?.querySelectorAll('script').length ?? 0,
        cardImgs: card?.querySelectorAll('img').length ?? 0,
      };
    });
    expect(securityAudit).toEqual({
      xssGlobal: null,
      proseScripts: 0,
      proseImgs: 0,
      proseAnchors: 0,
      cardScripts: 0,
      cardImgs: 0,
    });

    await page.keyboard.press('Escape');
    await closeTutorIfMobile(page, isMobile);

    // Step navigation + reload persistence on fallback lesson
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');

    const overflowAfter = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflowAfter).toBeLessThanOrEqual(1);
  });

  test('Show me another way button & typed requests build extra per-step widgets under "Another way to see it", survive reload, cap at 2 per step, and never show an error panel on widget failure (#66)', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_t66_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerKey);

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
          ],
          replies: [
            // Turn 1 (Button press before any learner chat on Step 1): opens SimulationLab (different from authored ArchitectureDiagram!)
            {
              matchUserText: 'Show me another way',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_t66_sim_1',
                      name: 'open_simulation_lab',
                      args: {
                        surfaceId: 'alt_loop_sim_1',
                        archetype: 'agentic_loop',
                        title: 'Try stepping through the loop',
                        scenarioSummary:
                          'Step through tool_use and end_turn transitions to see when the loop repeats.',
                        citations: [1],
                      },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  content:
                    'Here is an interactive loop simulator for the same idea [1]. Press Next to watch how tool_use sends you back round the loop.',
                  finishReason: 'stop',
                },
              ],
            },
            // Turn 2 (Typed request "draw this for me" on Step 1): calls show_another_way -> opens ScenarioWalkthrough (2nd extra widget on Step 1)
            {
              matchUserText: 'draw this for me',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_t66_saw_typed',
                      name: 'show_another_way',
                      args: { learnerGoal: 'draw this for me' },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  toolCalls: [
                    {
                      id: 'call_t66_scn_2',
                      name: 'open_scenario_walkthrough',
                      args: {
                        surfaceId: 'alt_loop_walk_2',
                        title: 'Walk through one agent turn',
                        stages: [
                          {
                            stageId: 's1',
                            promptMarkdown: 'Claude replies with stop_reason="tool_use". What should your harness do next?',
                            choices: [
                              {
                                choiceId: 'run_tool',
                                label: 'Run the requested tool and send the result back',
                                consequenceMarkdown: 'Claude now has the real tool output to finish the task.',
                                nextStageId: null,
                              },
                              {
                                choiceId: 'stop_now',
                                label: 'Stop the loop immediately',
                                consequenceMarkdown: 'The task stops half-finished before the tool ever runs.',
                                nextStageId: null,
                              },
                            ],
                          },
                        ],
                        citations: [1],
                      },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  content:
                    'Here is a quick decision walkthrough of one turn [1]. Pick what the harness should do when Claude asks for a tool.',
                  finishReason: 'stop',
                },
              ],
            },
            // Turn 3 (3rd press of "Show me another way" on Step 1 -> cap reached -> plain words only!)
            {
              matchUserText: 'Show me another way',
              content:
                'Think of the loop like texting a colleague who asks you to check a spreadsheet [1]. You look up the number and text it back until they say they have everything they need.',
              finishReason: 'stop',
            },
            // Turn 4 (Step 2 widget build failure -> 2 bad attempts -> plain explanation, ZERO error panel!)
            {
              matchUserText: 'Show me another way',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_t66_bad_1',
                      name: 'open_architecture_diagram',
                      args: {
                        title: 'Broken Attempt 1',
                        layout: 'dag_tb',
                        nodes: [
                          { id: 'a', label: 'A', role: 'agent' },
                          { id: 'b', label: 'B', role: 'tool' },
                        ],
                        edges: [{ from: 'a', to: 'ghost', label: 'bad', kind: 'data' }],
                      },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  toolCalls: [
                    {
                      id: 'call_t66_bad_2',
                      name: 'open_architecture_diagram',
                      args: {
                        title: 'Broken Attempt 2',
                        layout: 'dag_tb',
                        nodes: [
                          { id: 'a', label: 'A', role: 'agent' },
                          { id: 'b', label: 'B', role: 'tool' },
                        ],
                        edges: [{ from: 'a', to: 'still_ghost', label: 'bad', kind: 'data' }],
                      },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  content:
                    'Each reply carries stop_reason so your code never has to guess [1]: tool_use means keep going, while end_turn means Claude is done.',
                  finishReason: 'stop',
                },
              ],
            },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch')).toBeVisible();

    // 1. Button is present beside suggested questions BEFORE any learner message has been sent
    await openTutorIfMobile(page, isMobile);
    const showAnotherBtn = page.getByTestId('show-another-way-button');
    await expect(showAnotherBtn).toBeVisible();
    await expect(showAnotherBtn).toHaveText('Show me another way');
    await expect(page.getByTestId('message-user')).toHaveCount(0);

    // Click "Show me another way" -> verify showAnotherWay: true & X-Introspect-Reasoning-Effort: low!
    const [turn1Req, turn1Res] = await Promise.all([
      page.waitForRequest((req) => new URL(req.url()).pathname === '/api/tutor'),
      page.waitForResponse((res) => new URL(res.url()).pathname === '/api/tutor'),
      showAnotherBtn.click(),
    ]);
    expect(turn1Req.postDataJSON().showAnotherWay).toBe(true);
    expect(turn1Res.headers()['x-introspect-reasoning-effort']).toBe('low');

    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Here is an interactive loop simulator',
      { timeout: 10_000 }
    );
    await closeTutorIfMobile(page, isMobile);

    // Extra widget renders beneath the authored widget under heading "Another way to see it", NEVER replacing authored widget!
    // Authored step widget hides its built-in header, while Tutor extra widgets keep theirs (#87).
    const authoredStepSurface = page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch');
    await expect(authoredStepSurface).toBeVisible();
    await expect(authoredStepSurface.locator('h3')).toHaveCount(0);
    await expect(page.getByTestId('another-way-heading')).toHaveText('Another way to see it');
    const extraSimSurface = page.getByTestId('lesson-surface-stage_alt_loop_sim_1');
    await expect(extraSimSurface).toBeVisible();
    await expect(extraSimSurface.locator('h3')).toContainText('Try stepping through the loop');

    // Verify DOM order: authored widget appears BEFORE "Another way to see it" extra widget
    const extraAfterAuthored = await page.evaluate(() => {
      const authored = document.querySelector(
        '[data-testid="lesson-surface-stage_asset_d1_t1_l1_loop_arch"]'
      );
      const extra = document.querySelector('[data-testid="extra-widgets-region"]');
      if (!authored || !extra) return false;
      return Boolean(authored.compareDocumentPosition(extra) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(extraAfterAuthored).toBe(true);

    // Reload -> authored widget AND "Another way to see it" widget persist!
    await page.reload();
    await expect(page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch')).toBeVisible();
    await expect(page.getByTestId('another-way-heading')).toHaveText('Another way to see it');
    await expect(page.getByTestId('lesson-surface-stage_alt_loop_sim_1')).toBeVisible();

    // 2. Typed request "draw this for me" follows the same path -> adds 2nd extra widget on Step 1
    await openTutorIfMobile(page, isMobile);
    await page.locator('#lesson-tutor-composer').fill('draw this for me');
    const [typedRes] = await Promise.all([
      page.waitForResponse((res) => new URL(res.url()).pathname === '/api/tutor'),
      page.getByTestId('tutor-send-button').click(),
    ]);
    expect(typedRes.headers()['x-introspect-reasoning-effort']).toBe('low');
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'quick decision walkthrough',
      { timeout: 10_000 }
    );
    await closeTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('lesson-surface-stage_alt_loop_walk_2')).toBeVisible();

    // 3. 3rd press of "Show me another way" on Step 1 -> explains in words instead, NO 3rd extra widget!
    await openTutorIfMobile(page, isMobile);
    await page.getByTestId('show-another-way-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'texting a colleague who asks you to check a spreadsheet',
      { timeout: 10_000 }
    );
    await closeTutorIfMobile(page, isMobile);
    await expect(
      page.locator('[data-testid="extra-widgets-region"] > [data-surface-id]')
    ).toHaveCount(2);

    // 4. Move to Step 2 -> Step 1 extra widgets do NOT bleed in; button still present; widget failure gives plain explanation & ZERO error panel!
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await expect(page.getByTestId('extra-widgets-region')).toHaveCount(0);

    await openTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('show-another-way-button')).toBeVisible();
    await page.getByTestId('show-another-way-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Each reply carries stop_reason so your code never has to guess',
      { timeout: 10_000 }
    );
    // NEVER show an error panel when a Tutor widget fails to build!
    await expect(page.getByTestId('widget-fallback-banner')).toHaveCount(0);
    await expect(page.getByTestId('tutor-turn-error')).toHaveCount(0);
    await closeTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('extra-widgets-region')).toHaveCount(0);

    // 5. Move back to Step 1 -> Step 1's 2 extra widgets under "Another way to see it" are still preserved!
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('another-way-heading')).toHaveText('Another way to see it');
    await expect(
      page.locator('[data-testid="extra-widgets-region"] > [data-surface-id]')
    ).toHaveCount(2);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('keeps the learner\'s work and place through a dropped connection, a failed refresh, a step change during a reply, and replaced content', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_e2e_resilience_${testInfo.project.name}_${Date.now()}`);
    const adapterStatus = await page.evaluate(async (namespace) => {
      const res = await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          replies: [
            { matchUserText: 'slow question', content: 'TOO_LATE', finishReason: 'stop', delayMs: 8_000 },
          ],
        }),
      });
      return res.status;
    }, E2E_NAMESPACE);
    expect(adapterStatus).toBe(200);
    await page.goto('/lessons/topic-1-3-lesson-3');
    const sim = page.getByTestId('lesson-surface-stage_asset_ex1_hook_lifecycle_sim');
    await expect(sim).toBeVisible();
    const composer = page.locator('#lesson-tutor-composer');

    // Dropped connection + failed refresh: the message goes back in the composer, the Lesson stays
    let offline = true;
    await page.route('**/api/tutor', (route) => (offline ? route.abort() : route.fallback()));
    await page.route('**/api/lesson/session*', (route) =>
      offline
        ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' })
        : route.fallback()
    );
    await openTutorIfMobile(page, isMobile);
    await composer.fill('My long question');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('tutor-turn-error')).toContainText('try again');
    await expect(composer).toHaveValue('My long question');
    await expect(page.getByTestId('message-user')).toHaveCount(0);
    await closeTutorIfMobile(page, isMobile);
    await expect(sim).toBeVisible();
    const refreshNotice = page.getByTestId('lesson-refresh-notice');
    await expect(refreshNotice).toBeVisible();
    offline = false;
    await refreshNotice.getByRole('button', { name: 'Try again' }).click();
    await expect(refreshNotice).toHaveCount(0);

    // A draft save names the content the edit was made against
    const patchSaved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
    await sim.getByTestId('learner-notes').fill('Gate first');
    expect((await patchSaved).request().postDataJSON().expectedAuthoredContentSha256).toMatch(
      /^[0-9a-f]{64}$/
    );

    // Changing step during a reply stops it first, and its late refresh does not undo the change
    await openTutorIfMobile(page, isMobile);
    await composer.fill('A slow question');
    const [slowRequest] = await Promise.all([
      page.waitForRequest((r) => new URL(r.url()).pathname === '/api/tutor'),
      page.getByTestId('tutor-send-button').click(),
    ]);
    // Saved surfaces are not sent: the Tutor reads them from the database
    expect(slowRequest.postDataJSON().surfaceProjections).toBeUndefined();
    await expect(page.getByTestId('tutor-stop-button')).toBeVisible();
    await closeTutorIfMobile(page, isMobile);
    const order: string[] = [];
    page.on('request', (r) => {
      const { pathname } = new URL(r.url());
      if (pathname === '/api/tutor/stop' || pathname === '/api/lesson/progress') order.push(pathname);
    });
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    expect(order).toEqual(['/api/tutor/stop', '/api/lesson/progress']);
    await openTutorIfMobile(page, isMobile);
    await expect(composer).toHaveValue('A slow question');
    await expect(page.getByTestId('tutor-send-button')).toBeEnabled();
    await closeTutorIfMobile(page, isMobile);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(sim.getByTestId('learner-notes')).toHaveValue('Gate first');

    // Replaced content: the request names hash and release, and a 409 shows the server's activity
    await page.route('**/api/a2ui/surfaces/**', (route) => route.abort());
    await page.route('**/api/a2ui/rpc', async (route) => {
      const sent = route.request().postDataJSON();
      expect(sent.expectedAuthoredContentSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(sent.expectedContentReleaseId).toContain(E2E_RELEASE_ID);
      const session = await page.evaluate(async () => {
        const res = await fetch('/api/lesson/session?lessonId=topic-1-3-lesson-3');
        return res.json();
      });
      const current = session.surfaces.find(
        (s: { surfaceId: string }) => s.surfaceId === sent.surfaceId
      );
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'surface_stale_conflict',
          surfaceId: sent.surfaceId,
          surface: { ...current, authoredContentSha256: 'f'.repeat(64) },
        }),
      });
    });
    await sim.getByTestId('learner-notes').fill('Edit to the old version');
    await sim.getByTestId('sim-step-button').or(sim.getByTestId('sim-run-config-button')).first().click();
    await expect(sim).toContainText('This activity changed since you opened it');
    await expect(sim.getByTestId('learner-notes')).toHaveValue('Gate first');
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).filter((k) => k.startsWith('introspect:draft:'))
      )
    ).toEqual([]);
  });

  test('Issue #99: Lesson 1.1.1 Step 1 shows its 3 diagram sources and folds the 2 remaining lesson sources behind an accessible toggle across keyboard, touch, step changes, and reload', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_e2e_t99_l111_${testInfo.project.name}_${Date.now()}`);

    const adapterStatus = await page.evaluate(
      async ({ namespace, chunks }) => {
        const res = await fetch('/api/tutor/test-adapter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reset: true, namespace, chunks }),
        });
        return res.status;
      },
      { namespace: E2E_NAMESPACE, chunks: L111_ALL_FIVE_CHUNKS_WITH_MULTI_CHUNK_GUARD }
    );
    expect(adapterStatus).toBe(200);

    let tutorCalls = 0;
    const countTutorCalls = (req: { url: () => string }) => {
      if (new URL(req.url()).pathname === '/api/tutor') tutorCalls += 1;
    };
    page.on('request', countTutorCalls);

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch')).toBeVisible();
    expect(tutorCalls).toBe(0);

    // Step 1 collapsed state: exact 3 diagram sources + "2 more from this lesson" toggle
    const sources = page.getByTestId('lesson-sources');
    await expect(sources).toBeVisible();
    await expect(sources).toHaveAttribute('aria-label', 'Step sources');
    expect(await readRenderedSourceLinks(page)).toEqual([
      {
        title: 'Claude Agent SDK — The Agent Loop',
        docSlug: 'agent-sdk/agent-loop',
        citationIndex: '1',
      },
      {
        title: 'Claude API — Handling Stop Reasons',
        docSlug: 'platform/handling-stop-reasons',
        citationIndex: '2',
      },
      {
        title: 'Claude API — Handle Tool Calls and Errors',
        docSlug: 'platform/handle-tool-calls',
        citationIndex: '3',
      },
    ]);
    await expect(sources).not.toContainText('Claude Agent SDK — Overview');
    await expect(sources).not.toContainText('Anthropic Research — Building Effective Agents');
    await expect(sources).not.toContainText('Evil Mirror Overview');
    await expect(sources).not.toContainText('Bedrock Out of Scope');

    const toggle = sources.getByTestId('lesson-sources-more-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveText('2 more from this lesson');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(sources.getByTestId('lesson-sources-more-list')).toHaveCount(0);
    await assertSourcesStripGeometry(page, isMobile);

    // Expand via touch (mobile) or keyboard Enter (desktop)
    if (isMobile) {
      await toggle.tap();
    } else {
      await toggle.focus();
      await expect(toggle).toBeFocused();
      await page.keyboard.press('Enter');
    }

    await expect(toggle).toHaveText('Show fewer');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const controlsId = await toggle.getAttribute('aria-controls');
    expect(controlsId).toBeTruthy();
    const controlsTestId = await page.evaluate(
      (id) => document.getElementById(id)?.getAttribute('data-testid') ?? null,
      controlsId!
    );
    expect(controlsTestId).toBe('lesson-sources-more-list');

    const expandedLinks = await readRenderedSourceLinks(page);
    expect(expandedLinks).toEqual([
      {
        title: 'Claude Agent SDK — The Agent Loop',
        docSlug: 'agent-sdk/agent-loop',
        citationIndex: '1',
      },
      {
        title: 'Claude API — Handling Stop Reasons',
        docSlug: 'platform/handling-stop-reasons',
        citationIndex: '2',
      },
      {
        title: 'Claude API — Handle Tool Calls and Errors',
        docSlug: 'platform/handle-tool-calls',
        citationIndex: '3',
      },
      {
        title: 'Claude Agent SDK — Overview',
        docSlug: 'agent-sdk/overview',
        citationIndex: '4',
      },
      {
        title: 'Anthropic Research — Building Effective Agents',
        docSlug: 'anthropic-research/building-effective-agents',
        citationIndex: '5',
      },
    ]);
    expect(new Set(expandedLinks.map((l) => l.docSlug)).size).toBe(5);
    expect(new Set(expandedLinks.map((l) => l.title)).size).toBe(5);
    await expect(
      sources.getByTestId('lesson-sources-more-list').getByTestId('lesson-source-link')
    ).toHaveText([
      'Claude Agent SDK — Overview',
      'Anthropic Research — Building Effective Agents',
    ]);
    await assertSourcesStripGeometry(page, isMobile);

    // Collapse via touch (mobile) or keyboard Space (desktop), then re-expand via keyboard Space
    if (isMobile) {
      await toggle.tap();
    } else {
      await toggle.focus();
      await page.keyboard.press('Space');
    }
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveText('2 more from this lesson');
    await expect(sources.getByTestId('lesson-source-link')).toHaveCount(3);
    await expect(sources.getByTestId('lesson-sources-more-list')).toHaveCount(0);

    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(sources.getByTestId('lesson-source-link')).toHaveCount(5);

    // Moving to Step 2 auto-collapses and updates to Step 2's 2 widget sources + "3 more from this lesson"
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-title')).toContainText('One field says what to do next');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveText('3 more from this lesson');
    await expect(sources.getByTestId('lesson-sources-more-list')).toHaveCount(0);
    expect(await readRenderedSourceLinks(page)).toEqual([
      {
        title: 'Claude API — Handling Stop Reasons',
        docSlug: 'platform/handling-stop-reasons',
        citationIndex: '2',
      },
      {
        title: 'Claude Agent SDK — The Agent Loop',
        docSlug: 'agent-sdk/agent-loop',
        citationIndex: '1',
      },
    ]);

    if (isMobile) {
      await toggle.tap();
    } else {
      await toggle.click();
    }
    const step2Expanded = await readRenderedSourceLinks(page);
    expect(step2Expanded).toHaveLength(5);
    expect(new Set(step2Expanded.map((l) => l.docSlug)).size).toBe(5);
    await expect(
      sources.getByTestId('lesson-sources-more-list').getByTestId('lesson-source-link')
    ).toHaveText([
      'Claude API — Handle Tool Calls and Errors',
      'Claude Agent SDK — Overview',
      'Anthropic Research — Building Effective Agents',
    ]);

    // Returning to Step 1 and reloading keeps Step 1 collapsed with its 3 diagram sources
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-title')).toContainText('An agent is a loop');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveText('2 more from this lesson');
    await expect(sources.getByTestId('lesson-source-link')).toHaveCount(3);

    await page.reload();
    await expect(page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch')).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveText('2 more from this lesson');
    expect(await readRenderedSourceLinks(page)).toEqual([
      {
        title: 'Claude Agent SDK — The Agent Loop',
        docSlug: 'agent-sdk/agent-loop',
        citationIndex: '1',
      },
      {
        title: 'Claude API — Handling Stop Reasons',
        docSlug: 'platform/handling-stop-reasons',
        citationIndex: '2',
      },
      {
        title: 'Claude API — Handle Tool Calls and Errors',
        docSlug: 'platform/handle-tool-calls',
        citationIndex: '3',
      },
    ]);
    expect(tutorCalls).toBe(0);
  });

  test('Issue #99: falls back to full lesson source list with no toggle button when the step widget cites no sources or a step has no widget', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(
      page,
      `wos_e2e_t99_empty_real_${testInfo.project.name}_${Date.now()}`
    );

    // Subcase A: Real server path where Step 1 diagram matches 0 preloaded lesson citations
    const uncitedOnlyChunks = L111_ALL_FIVE_CHUNKS_WITH_MULTI_CHUNK_GUARD.filter(
      (c) =>
        c.id === 'agent-sdk/overview#architecture#000' ||
        c.id === 'anthropic-research/building-effective-agents#workflows-and-agents#000'
    );
    const statusA = await page.evaluate(
      async ({ namespace, chunks }) => {
        const res = await fetch('/api/tutor/test-adapter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reset: true, namespace, chunks }),
        });
        return res.status;
      },
      { namespace: E2E_NAMESPACE, chunks: uncitedOnlyChunks }
    );
    expect(statusA).toBe(200);

    const [sessionRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'GET' &&
          new URL(res.url()).pathname === '/api/lesson/session' &&
          res.status() === 200
      ),
      page.goto('/lessons/topic-1-1-lesson-1'),
    ]);
    const sessionJson = (await sessionRes.json()) as {
      citations: unknown[];
      surfaces: Array<{ surfaceId: string; state?: { citations?: unknown[] } }>;
    };
    const diagramSurface = sessionJson.surfaces.find(
      (s) => s.surfaceId === 'stage_asset_d1_t1_l1_loop_arch'
    );
    expect(diagramSurface?.state?.citations).toEqual([]);
    expect(sessionJson.citations).toHaveLength(2);

    const sources = page.getByTestId('lesson-sources');
    await expect(sources).toBeVisible();
    expect(await readRenderedSourceLinks(page)).toEqual([
      {
        title: 'Claude Agent SDK — Overview',
        docSlug: 'agent-sdk/overview',
        citationIndex: '1',
      },
      {
        title: 'Anthropic Research — Building Effective Agents',
        docSlug: 'anthropic-research/building-effective-agents',
        citationIndex: '2',
      },
    ]);
    await expect(page.getByTestId('lesson-sources-more-toggle')).toHaveCount(0);
    await expect(sources).not.toContainText('more from this lesson');
    await expect(sources).not.toContainText('Show fewer');

    const researchBtn = sources.getByRole('button', {
      name: 'Anthropic Research — Building Effective Agents',
    });
    if (isMobile) {
      await researchBtn.tap();
    } else {
      await researchBtn.click();
    }
    const cardSnap = await readSourceCardSnapshot(page);
    expect(cardSnap.title).toBe('Anthropic Research — Building Effective Agents');
    expect(cardSnap.url).toBe(
      'https://www.anthropic.com/research/building-effective-agents#workflows-and-agents'
    );
    expect(cardSnap.excerpt).toContain('dynamically direct their own tool usage');
    await page.keyboard.press('Escape');
    await expect(page.locator('#source-card')).not.toBeVisible();
    await assertSourcesStripGeometry(page, isMobile);

    // Subcase B: Step with 5 verified lesson sources and no step widget -> full list, no toggle
    await authenticateLearner(
      page,
      `wos_e2e_t99_empty_step_${testInfo.project.name}_${Date.now()}`
    );
    const statusB = await page.evaluate(
      async ({ namespace, chunks }) => {
        const res = await fetch('/api/tutor/test-adapter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reset: true, namespace, chunks }),
        });
        return res.status;
      },
      { namespace: E2E_NAMESPACE, chunks: L111_ALL_FIVE_CHUNKS_WITH_MULTI_CHUNK_GUARD }
    );
    expect(statusB).toBe(200);

    await page.route('**/api/lesson/session*', async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as {
        beats?: Array<{ assetIds: string[] }>;
        surfaces?: unknown[];
      };
      if (Array.isArray(json.beats) && json.beats[0]) {
        json.beats[0] = { ...json.beats[0], assetIds: [] };
      }
      json.surfaces = [];
      await route.fulfill({ response, json });
    });

    try {
      await page.goto('/lessons/topic-1-1-lesson-1');
      await expect(page.getByTestId('step-title')).toContainText('An agent is a loop');
      const allFiveLinks = await readRenderedSourceLinks(page);
      expect(allFiveLinks).toHaveLength(5);
      expect(new Set(allFiveLinks.map((l) => l.docSlug)).size).toBe(5);
      await expect(page.getByTestId('lesson-sources-more-toggle')).toHaveCount(0);
      await assertSourcesStripGeometry(page, isMobile);
    } finally {
      await page.unroute('**/api/lesson/session*');
    }
  });

  test('Issue #99: omits the toggle button when the widget already cites every lesson source, shows "1 more from this lesson" when one source is folded, and hides the strip when zero verified sources exist', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_e2e_t99_nomore_${testInfo.project.name}_${Date.now()}`);

    // Part A: Only the 3 docs cited by Step 1's diagram -> 3 visible, NO toggle button
    const onlyDiagramThreeDocs = L111_ALL_FIVE_CHUNKS_WITH_MULTI_CHUNK_GUARD.slice(0, 5);
    const statusA = await page.evaluate(
      async ({ namespace, chunks }) => {
        const res = await fetch('/api/tutor/test-adapter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reset: true, namespace, chunks }),
        });
        return res.status;
      },
      { namespace: E2E_NAMESPACE, chunks: onlyDiagramThreeDocs }
    );
    expect(statusA).toBe(200);

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch')).toBeVisible();

    const sources = page.getByTestId('lesson-sources');
    await expect(sources).toBeVisible();
    expect(await readRenderedSourceLinks(page)).toEqual([
      {
        title: 'Claude Agent SDK — The Agent Loop',
        docSlug: 'agent-sdk/agent-loop',
        citationIndex: '1',
      },
      {
        title: 'Claude API — Handling Stop Reasons',
        docSlug: 'platform/handling-stop-reasons',
        citationIndex: '2',
      },
      {
        title: 'Claude API — Handle Tool Calls and Errors',
        docSlug: 'platform/handle-tool-calls',
        citationIndex: '3',
      },
    ]);
    await expect(page.getByTestId('lesson-sources-more-toggle')).toHaveCount(0);
    await expect(sources).not.toContainText('more from this lesson');
    await expect(sources).not.toContainText('Show fewer');
    await assertSourcesStripGeometry(page, isMobile);

    // Part B: Step 2 cites 2 of the 3 docs -> shows "1 more from this lesson" and expands the 3rd
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-title')).toContainText('One field says what to do next');
    expect(await readRenderedSourceLinks(page)).toEqual([
      {
        title: 'Claude API — Handling Stop Reasons',
        docSlug: 'platform/handling-stop-reasons',
        citationIndex: '2',
      },
      {
        title: 'Claude Agent SDK — The Agent Loop',
        docSlug: 'agent-sdk/agent-loop',
        citationIndex: '1',
      },
    ]);
    const toggle = sources.getByTestId('lesson-sources-more-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveText('1 more from this lesson');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    if (isMobile) {
      await toggle.tap();
    } else {
      await toggle.click();
    }
    await expect(toggle).toHaveText('Show fewer');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const step2AllThree = await readRenderedSourceLinks(page);
    expect(step2AllThree).toHaveLength(3);
    expect(new Set(step2AllThree.map((l) => l.docSlug)).size).toBe(3);
    await expect(
      sources.getByTestId('lesson-sources-more-list').getByTestId('lesson-source-link')
    ).toHaveText(['Claude API — Handle Tool Calls and Errors']);

    // Part C: Zero verified sources -> omits lesson-sources strip cleanly
    await authenticateLearner(
      page,
      `wos_e2e_t99_zerosrc_${testInfo.project.name}_${Date.now()}`
    );
    const onlyUnverified = L111_ALL_FIVE_CHUNKS_WITH_MULTI_CHUNK_GUARD.filter(
      (c) => c.id === 'agent-sdk/overview#zz-evil#999'
    );
    const statusC = await page.evaluate(
      async ({ namespace, chunks }) => {
        const res = await fetch('/api/tutor/test-adapter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reset: true, namespace, chunks }),
        });
        return res.status;
      },
      { namespace: E2E_NAMESPACE, chunks: onlyUnverified }
    );
    expect(statusC).toBe(200);

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch')).toBeVisible();
    await expect(page.getByTestId('lesson-sources')).toHaveCount(0);
  });

  test('Issue #99: visible sources, folded sources, and Tutor inline [1]/[5] citations open the exact same SourceCard at 1280px and 390px', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_e2e_t99_parity_${testInfo.project.name}_${Date.now()}`);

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
            replies: [
              {
                matchUserText: 'Explain loop and agents',
                content:
                  'The harness keeps calling Claude while `stop_reason` is `tool_use` [1] instead of hardcoding every branch [5].',
                finishReason: 'stop',
                delayMs: 25,
              },
            ],
          }),
        });
        return res.status;
      },
      { namespace: E2E_NAMESPACE, chunks: L111_ALL_FIVE_CHUNKS_WITH_MULTI_CHUNK_GUARD }
    );
    expect(adapterStatus).toBe(200);

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('lesson-surface-stage_asset_d1_t1_l1_loop_arch')).toBeVisible();

    const sources = page.getByTestId('lesson-sources');
    const visibleLink1 = sources.locator(
      '[data-testid="lesson-source-link"][data-citation-index="1"]'
    );
    if (isMobile) {
      await visibleLink1.tap();
    } else {
      await visibleLink1.click();
    }
    const stripCard1 = await readSourceCardSnapshot(page);
    expect(stripCard1.title).toBe('Claude Agent SDK — The Agent Loop');
    expect(stripCard1.headingPath).toBe('Agent SDK > The Agent Loop');
    expect(stripCard1.excerpt).toContain('until stop_reason is end_turn');
    expect(stripCard1.url).toBe('https://code.claude.com/docs/en/agent-sdk/agent-loop#overview');
    expect(stripCard1.linkHref).toBe(stripCard1.url);
    expect(stripCard1.linkText).toBe('Read official docs');

    // Switching to another source updates SourceCard cleanly without stale content
    if (isMobile) {
      await page.keyboard.press('Escape');
      await expect(page.locator('#source-card')).not.toBeVisible();
    }
    const visibleLink2 = sources.locator(
      '[data-testid="lesson-source-link"][data-citation-index="2"]'
    );
    if (isMobile) {
      await visibleLink2.tap();
    } else {
      await visibleLink2.click();
    }
    const stripCard2 = await readSourceCardSnapshot(page);
    expect(stripCard2.title).toBe('Claude API — Handling Stop Reasons');
    expect(stripCard2.url).toBe(
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#values'
    );
    await page.locator('#source-card button[popovertargetaction="hide"]').click();
    await expect(page.locator('#source-card')).not.toBeVisible();

    // Expand folded sources, open folded [5] SourceCard, then collapse strip so [5] is folded again
    const toggle = sources.getByTestId('lesson-sources-more-toggle');
    if (isMobile) {
      await toggle.tap();
    } else {
      await toggle.click();
    }
    await expect(toggle).toHaveText('Show fewer');

    const foldedLink5 = sources
      .getByTestId('lesson-sources-more-list')
      .locator('[data-testid="lesson-source-link"][data-citation-index="5"]');
    if (isMobile) {
      await foldedLink5.tap();
    } else {
      await foldedLink5.click();
    }
    const stripCard5 = await readSourceCardSnapshot(page);
    expect(stripCard5.title).toBe('Anthropic Research — Building Effective Agents');
    expect(stripCard5.url).toBe(
      'https://www.anthropic.com/research/building-effective-agents#workflows-and-agents'
    );
    expect(stripCard5.excerpt).toContain('dynamically direct their own tool usage');
    expect(stripCard5.linkHref).toBe(stripCard5.url);
    await page.keyboard.press('Escape');
    await expect(page.locator('#source-card')).not.toBeVisible();

    if (isMobile) {
      await toggle.tap();
    } else {
      await toggle.click();
    }
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveText('2 more from this lesson');

    // Ask Tutor via composer (post-#98 safe) and verify inline [1] & [5] match strip SourceCards identically
    await openTutorIfMobile(page, isMobile);
    await page.locator('#lesson-tutor-composer').fill('Explain loop and agents');
    await page.getByTestId('tutor-send-button').click();

    const lastReply = page.getByTestId('message-assistant').last();
    await expect(lastReply).toContainText('instead of hardcoding every branch', {
      timeout: 10_000,
    });
    await expect(page.locator('[data-testid="lesson-teaching-pane"] .citation-pill')).toHaveCount(
      0
    );

    const pill1 = lastReply.locator('button.citation-pill[data-citation-index="1"]');
    const pill5 = lastReply.locator('button.citation-pill[data-citation-index="5"]');
    await expect(pill1).toBeVisible();
    await expect(pill1).toHaveAttribute(
      'aria-label',
      'Source 1: Claude Agent SDK — The Agent Loop'
    );
    await expect(pill5).toBeVisible();
    await expect(pill5).toHaveAttribute(
      'aria-label',
      'Source 5: Anthropic Research — Building Effective Agents'
    );

    if (isMobile) {
      await pill1.tap();
    } else {
      await pill1.click();
    }
    const tutorCard1 = await readSourceCardSnapshot(page);
    expect(tutorCard1).toEqual(stripCard1);

    const cardInViewport = await page.locator('#source-card').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        left: r.left,
        right: r.right,
        bottom: r.bottom,
        vw: window.innerWidth,
        vh: window.innerHeight,
      };
    });
    expect(cardInViewport.left).toBeGreaterThanOrEqual(-1);
    expect(cardInViewport.right).toBeLessThanOrEqual(cardInViewport.vw + 1);
    expect(cardInViewport.bottom).toBeLessThanOrEqual(cardInViewport.vh + 1);

    await page.keyboard.press('Escape');
    await expect(page.locator('#source-card')).not.toBeVisible();
    if (isMobile) {
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }

    if (isMobile) {
      await pill5.tap();
    } else {
      await pill5.click();
    }
    const tutorCard5 = await readSourceCardSnapshot(page);
    expect(tutorCard5).toEqual(stripCard5);

    await page.keyboard.press('Escape');
    await expect(page.locator('#source-card')).not.toBeVisible();
    await closeTutorIfMobile(page, isMobile);

    // Step 1 strip stays collapsed and layout has zero horizontal overflow
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveText('2 more from this lesson');
    await expect(sources.getByTestId('lesson-source-link')).toHaveCount(3);
    await assertSourcesStripGeometry(page, isMobile);
  });
});
