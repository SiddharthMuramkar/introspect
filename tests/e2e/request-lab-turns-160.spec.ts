import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { LESSON_111_ASSET_IDS } from '../helpers/lesson-assets';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-160-request-lab-turns-v1';
const E2E_NAMESPACE = 'ns-e2e-160-request-lab-turns-v1';

const STEP1_SURFACE_TEST_ID = 'lesson-surface-stage_asset_d1_t1_l1_visit_request';
const VISIT_GOAL = "Move Ana's dental visit to Friday morning.";
const RESEND_NOTE = 'The whole list goes again. Claude remembers nothing between two requests.';
const CHECK_SLOTS_NOTE = "Claude can't look into the calendar. It asks you to.";
const BOOK_SLOT_NOTE = "Claude can't book the visit. It asks you to.";
const CONFIRM_VISIT_NOTE =
  'No tool request this time—Claude answered Ana directly and the loop ended. Pick the other result below and click Send to Claude to see a different path.';
const ASK_ANOTHER_DAY_NOTE =
  'No tool request this time—Claude asked Ana for another day and the loop ended. Pick the other result below and click Send to Claude to see a different path.';
const ALL_PATHS_NOTE =
  'Same program, same tools—no fixed script or up-front tool runs. Claude read each result and chose the next step.';
const NO_ANSWER_MESSAGE = 'No answer from the server. Press the button again.';
const CHANGED_ELSEWHERE_MESSAGE =
  'You changed this in another tab. This is the newest version.';

const INTERNAL_IDS = [
  'ask_slots',
  'ask_book',
  'slot_free',
  'friday_full',
  'slot_booked',
  'confirm_visit',
  'ask_another_day',
] as const;

async function createVisitRequestE2eFixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-160-'));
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

  // Subset fixture omits topic-1-1-lesson-2 (which owns the agentic_loop simulator).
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
  for (const assetFile of LESSON_111_ASSET_IDS.map((id) => `${id}.yaml`)) {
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
  manifest.widget_assets.unshift(...LESSON_111_ASSET_IDS.map((id) => `assets/${id}.yaml`));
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
    approved_by: 'e2e-160@introspect.test',
    approved_at: '2026-12-28T00:00:00Z',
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
  const origin = new URL(page.url()).origin;
  const res = await page.request.post(`${origin}/auth/test-session`, {
    headers: { origin },
    data: { workosUserId, email: `${workosUserId}@example.com` },
  });
  expect(res.status()).toBe(200);
}

async function configureTutorAdapter(
  page: Page,
  replies: Array<{
    matchUserText?: string;
    matchPromptText?: string;
    content: string;
    finishReason?: 'stop' | 'length' | 'tool_calls';
    delayMs?: number;
  }>
): Promise<void> {
  if (!page.url().startsWith('http')) {
    await page.goto('/');
  }
  const origin = new URL(page.url()).origin;
  const res = await page.request.post(`${origin}/api/tutor/test-adapter`, {
    headers: { origin },
    data: {
      reset: true,
      namespace: E2E_NAMESPACE,
      chunks: [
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
          id: 'platform/handle-tool-calls#steps#000',
          chunkText:
            'Claude emits a tool_use block, your program runs the tool, and you send the full message list plus the tool_result back.',
          headingPath: 'Claude API > Handle tool calls',
          sectionKey: 'platform/handle-tool-calls#steps',
          docSlug: 'platform/handle-tool-calls',
          docTitle: 'Claude API — Handle Tool Calls and Errors',
          citationUrl:
            'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls#steps',
          docVersion: '2026-12-23',
        },
      ],
      replies,
    },
  });
  expect(res.status()).toBe(200);
}

async function closeTutorIfMobile(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const sheet = page.getByTestId('tutor-sheet');
  if (await sheet.isVisible()) {
    await page.getByTestId('tutor-sheet-close').click();
    await expect(sheet).toHaveCount(0);
  }
}

function optionCard(widget: Locator, label: string): Locator {
  return widget.locator('label[data-testid^="lab-option-"]', { hasText: label });
}

function assertNoForbiddenApiFields(text: string, label: string): void {
  expect(text, `${label}: leaked forbidden JSON field`).not.toMatch(
    /"(?:id|tool_use_id|stop_reason)"\s*:/
  );
  expect(text, `${label}: leaked tool_use_id`).not.toContain('tool_use_id');
  expect(text, `${label}: leaked stop_reason`).not.toContain('stop_reason');
}

function assertNoInternalIds(text: string, label: string): void {
  for (const id of INTERNAL_IDS) {
    expect(text, `${label}: leaked internal id "${id}"`).not.toContain(id);
  }
}

async function assertWidgetHeightAtMost(
  page: Page,
  widget: Locator,
  maxHeightPx: number,
  label: string
): Promise<void> {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
  const box = await widget.boundingBox();
  expect(box, `${label}: widget boundingBox missing`).not.toBeNull();
  expect(box!.height, `${label}: height ${box!.height}px > ${maxHeightPx}px`).toBeLessThanOrEqual(
    maxHeightPx
  );
}

async function assertActButtonAndReplyCoVisible(page: Page, label: string): Promise<void> {
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const pane = document.querySelector('[data-testid="lesson-teaching-pane"]');
          const act = document.querySelector(
            '[data-testid="request-lab-widget"] [data-testid="lab-act-button"]'
          );
          const reply = document.querySelector(
            '[data-testid="request-lab-widget"] [data-testid="lab-claude-replies"]'
          );
          if (!pane || !act || !reply) return { ok: false, reason: 'missing elements' };
          const paneRect = pane.getBoundingClientRect();
          const actRect = act.getBoundingClientRect();
          const replyRect = reply.getBoundingClientRect();
          const viewTop = Math.max(0, paneRect.top);
          const viewBottom = Math.min(window.innerHeight, paneRect.bottom);
          const actVisible = actRect.top >= viewTop - 2 && actRect.bottom <= viewBottom + 2;
          const replyVisible = replyRect.top >= viewTop - 2 && replyRect.bottom <= viewBottom + 2;
          return {
            ok: actVisible && replyVisible,
            actVisible,
            replyVisible,
            viewTop,
            viewBottom,
            actTop: actRect.top,
            actBottom: actRect.bottom,
            replyTop: replyRect.top,
            replyBottom: replyRect.bottom,
          };
        }),
      { timeout: 5_000, message: `${label}: Send button and Claude replies not co-visible` }
    )
    .toMatchObject({ ok: true });
}

async function tabUntilFocused(
  page: Page,
  locator: Locator,
  maxPresses = 12
): Promise<void> {
  for (let i = 0; i < maxPresses; i += 1) {
    const isFocused = await locator.evaluate((el) => el === document.activeElement);
    if (isFocused) return;
    await page.keyboard.press('Tab');
  }
  await expect(locator).toBeFocused();
}

async function shiftTabUntilFocused(
  page: Page,
  locator: Locator,
  maxPresses = 12
): Promise<void> {
  for (let i = 0; i < maxPresses; i += 1) {
    const isFocused = await locator.evaluate((el) => el === document.activeElement);
    if (isFocused) return;
    await page.keyboard.press('Shift+Tab');
  }
  await expect(locator).toBeFocused();
}

test.describe('Ticket #160 — Request Lab (turns form, Lesson 1.1.1 Step 1)', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;
  let activeReleaseId = '';
  let previousRelease: { content_release_id: string; pinecone_namespace: string } | null = null;

  test.beforeAll(async () => {
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      const prev = await pool.query<{
        content_release_id: string;
        pinecone_namespace: string;
      }>(
        'SELECT content_release_id, pinecone_namespace FROM active_release WHERE singleton_id = 1'
      );
      previousRelease = prev.rows[0] ?? null;
    } catch {
      previousRelease = null;
    } finally {
      await pool.end();
    }

    const fixture = await createVisitRequestE2eFixture();
    fixtureCleanup = fixture.cleanup;
    activeReleaseId = `${E2E_RELEASE_ID}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId: activeReleaseId,
      namespace: E2E_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-160',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: activeReleaseId,
      namespace: E2E_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-160',
      databaseUrl: TEST_DB_URL,
    });

    const resetPool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await resetPool.query('DELETE FROM guest_ip_creations');
    } finally {
      await resetPool.end();
    }
  });

  test.afterAll(async () => {
    if (fixtureCleanup) {
      await fixtureCleanup();
    }
    if (previousRelease && previousRelease.content_release_id !== activeReleaseId) {
      await activateRelease({
        releaseId: previousRelease.content_release_id,
        namespace: previousRelease.pinecone_namespace,
        releaseProfile: 'fixture_slice',
        actor: 'e2e-160-restore',
        databaseUrl: TEST_DB_URL,
      }).catch(() => {});
    }
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query('DELETE FROM guest_ip_creations');
    } finally {
      await pool.end();
    }
  });

  test('Scenario 1: Guest visitor completes both paths with card switching, rewind, desktop heights & co-visibility, and advances to Step 2', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const isMobile = testInfo.project.name.includes('mobile');

    if (!isMobile) {
      await page.setViewportSize({ width: 1512, height: 850 });
    }

    // 1. Visitor opens Lesson 1.1.1 without signing in
    await page.goto('/lessons/topic-1-1-lesson-1');
    const step1Surface = page.getByTestId(STEP1_SURFACE_TEST_ID);
    await expect(step1Surface).toBeVisible({ timeout: 20_000 });
    const widget = step1Surface.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible();

    // Never show kind name "Request Lab" anywhere on page, and no <h3> inside authored step surface
    await expect(page.locator('body')).not.toContainText('Request Lab');
    await expect(step1Surface.locator('h3')).toHaveCount(0);

    // 2. Initial view checks
    await expect(widget.getByTestId('lab-goal')).toHaveText(VISIT_GOAL);
    await expect(widget).toContainText('check_slots');
    await expect(widget).toContainText('book_slot');

    const programSends = widget.getByTestId('lab-program-sends');
    await expect(programSends).toBeVisible();
    await expect(programSends.locator('[data-testid^="lab-part-"]')).toHaveCount(1);
    await expect(programSends).toContainText("Ana's message");
    await expect(programSends).toContainText('"role": "user"');
    await expect(programSends).toContainText(
      "Hi, I'm Ana. Can you move my dental visit to Friday morning?"
    );
    const openCodeLines = await programSends.locator('code').count();
    expect(openCodeLines).toBeGreaterThanOrEqual(4);
    expect(openCodeLines).toBeLessThanOrEqual(14);
    assertNoForbiddenApiFields(await programSends.innerText(), 'open program-sends');

    const actBtn = widget.getByTestId('lab-act-button');
    const resetBtn = widget.getByTestId('lab-reset-button');
    await expect(actBtn).toBeEnabled();
    await expect(actBtn).toHaveText('Send to Claude');
    await expect(resetBtn).toBeEnabled();
    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
    await expect(widget.getByTestId('lab-sent-line')).toHaveCount(0);

    if (!isMobile) {
      await assertWidgetHeightAtMost(page, widget, 538, 'open 1512x850');
      await page.setViewportSize({ width: 1728, height: 990 });
      await assertWidgetHeightAtMost(page, widget, 538, 'open 1728x990');
      await page.setViewportSize({ width: 1512, height: 850 });
    } else {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(overflow).toBeLessThanOrEqual(1);
    }

    // 3. Send 1 -> check_slots reply + two unchecked cards
    await actBtn.click();
    const sentLine = widget.getByTestId('lab-sent-line');
    const claudeReplies = widget.getByTestId('lab-claude-replies');
    await expect(sentLine).toHaveText('1 message sent');
    await expect(sentLine).not.toContainText('Claude remembers nothing');
    await expect(claudeReplies).toBeVisible();
    await expect(claudeReplies).toContainText('Example reply');
    await expect(claudeReplies).toContainText('check_slots');
    assertNoForbiddenApiFields(await claudeReplies.innerText(), 'send 1 reply');
    await expect(widget).toContainText(CHECK_SLOTS_NOTE);
    await expect(widget.getByTestId('lab-ask-button')).toBeVisible();

    const slotFreeCard = optionCard(widget, '10:30 is free');
    const fridayFullCard = optionCard(widget, 'Friday is full');
    await expect(slotFreeCard).toBeVisible();
    await expect(fridayFullCard).toBeVisible();
    await expect(slotFreeCard.locator('input[type="radio"]')).not.toBeChecked();
    await expect(fridayFullCard.locator('input[type="radio"]')).not.toBeChecked();
    await expect(actBtn).toBeDisabled();

    if (!isMobile) {
      await assertActButtonAndReplyCoVisible(page, 'send 1 1512x850');
      await assertWidgetHeightAtMost(page, widget, 1140, 'send 1 1512x850');
      await page.setViewportSize({ width: 1728, height: 990 });
      await assertActButtonAndReplyCoVisible(page, 'send 1 1728x990');
      await assertWidgetHeightAtMost(page, widget, 1140, 'send 1 1728x990');
      await page.setViewportSize({ width: 1512, height: 850 });
    }

    // 4. Card switching before Send replaces rather than duplicates
    await page.waitForTimeout(550);
    await fridayFullCard.click();
    await expect(programSends.locator('[data-testid^="lab-part-"]')).toHaveCount(3);
    await expect(programSends).toContainText('Friday is full');
    await expect(actBtn).toBeEnabled();

    await slotFreeCard.click();
    await expect(programSends.locator('[data-testid^="lab-part-"]')).toHaveCount(3);
    await expect(programSends).toContainText('10:30 is free');
    await expect(programSends).not.toContainText('Friday is full');

    // 5. Send 2 (Path A round 2) -> book_slot reply + single card "Booked for 10:30"
    await actBtn.click();
    await expect(sentLine).toContainText('3 messages sent');
    await expect(sentLine).toContainText(RESEND_NOTE);
    await expect(claudeReplies).toContainText('book_slot');
    assertNoForbiddenApiFields(await claudeReplies.innerText(), 'send 2 reply');
    await expect(widget).toContainText(BOOK_SLOT_NOTE);

    const bookedCard = optionCard(widget, 'Booked for 10:30');
    await expect(bookedCard).toBeVisible();
    await expect(bookedCard.locator('input[type="radio"]')).not.toBeChecked();
    await expect(widget.locator('label[data-testid^="lab-option-"]')).toHaveCount(1);
    await expect(actBtn).toBeDisabled();

    if (!isMobile) {
      await assertActButtonAndReplyCoVisible(page, 'send 2 1512x850');
      await assertWidgetHeightAtMost(page, widget, 1140, 'send 2 1512x850');
    }

    // 6. Pick "Booked for 10:30" -> 5 messages (capped scrollable code box) -> Send 3 (Path A end)
    await page.waitForTimeout(550);
    await bookedCard.click();
    await expect(programSends.locator('[data-testid^="lab-part-"]')).toHaveCount(5);
    await expect(programSends).toContainText('Booked for 10:30');
    if (!isMobile) {
      await assertWidgetHeightAtMost(page, widget, 1140, '5-message draft 1512x850');
      const sendsBodyHeight = await programSends
        .locator('[data-code-block="true"]')
        .evaluate((el) => el.getBoundingClientRect().height);
      expect(sendsBodyHeight).toBeLessThanOrEqual(360);
    }

    await actBtn.click();
    await expect(sentLine).toContainText('5 messages sent');
    await expect(sentLine).toContainText(RESEND_NOTE);
    await expect(claudeReplies).toContainText('10:30');
    await expect(claudeReplies).toContainText('Ana');
    await expect(claudeReplies).not.toContainText('tool_use');
    assertNoForbiddenApiFields(await claudeReplies.innerText(), 'send 3 reply');
    await expect(widget).not.toContainText(BOOK_SLOT_NOTE);
    await expect(widget).toContainText(CONFIRM_VISIT_NOTE);
    await expect(widget).not.toContainText('Same program, same tools.');

    await expect(slotFreeCard).toBeVisible();
    await expect(fridayFullCard).toBeVisible();
    await expect(slotFreeCard.locator('input[type="radio"]')).not.toBeChecked();
    await expect(fridayFullCard.locator('input[type="radio"]')).not.toBeChecked();
    await expect(actBtn).toBeDisabled();

    if (!isMobile) {
      await assertActButtonAndReplyCoVisible(page, 'send 3 1512x850');
      await assertWidgetHeightAtMost(page, widget, 1140, 'send 3 1512x850');
    }

    // 7. Pick "Friday is full" -> rewinds from 5 messages back to 3 -> Send 4 (Path B end)
    await page.waitForTimeout(550);
    await fridayFullCard.click();
    await expect(programSends.locator('[data-testid^="lab-part-"]')).toHaveCount(3);
    await expect(programSends).toContainText('Friday is full');
    await expect(programSends).not.toContainText('book_slot');

    await actBtn.click();
    await expect(sentLine).toContainText('3 messages sent');
    await expect(sentLine).toContainText(RESEND_NOTE);
    await expect(claudeReplies).toContainText('Ana');
    await expect(claudeReplies).not.toContainText('book_slot');
    assertNoForbiddenApiFields(await claudeReplies.innerText(), 'send 4 reply');
    await expect(widget).toContainText(ALL_PATHS_NOTE);
    await expect(widget).not.toContainText(ASK_ANOTHER_DAY_NOTE);

    if (!isMobile) {
      await assertWidgetHeightAtMost(page, widget, 1140, 'send 4 1512x850');
      await assertActButtonAndReplyCoVisible(page, 'send 4 1512x850');
      await page.setViewportSize({ width: 1728, height: 990 });
      await assertWidgetHeightAtMost(page, widget, 1140, 'send 4 1728x990');
      await assertActButtonAndReplyCoVisible(page, 'send 4 1728x990');
    }

    // 8. Next step advances cleanly to Step 2 of 4
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
  });

  test('Scenario 2: Keyboard navigation, focus management, screen-reader announcements & "Ask about this"', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_160_kbd_${testInfo.project.name}_${Date.now()}`);
    await configureTutorAdapter(page, [
      {
        matchUserText: 'Explain this reply from Claude.',
        matchPromptText: 'book_slot',
        content:
          'Claude emitted a `book_slot` request so your program can book Friday at 10:30 for Ana [2].',
        finishReason: 'stop',
        delayMs: 20,
      },
    ]);

    await page.goto('/lessons/topic-1-1-lesson-1');
    const widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    const actBtn = widget.getByTestId('lab-act-button');
    const resetBtn = widget.getByTestId('lab-reset-button');
    const announcement = widget.getByTestId('lab-announcement');
    const programSends = widget.getByTestId('lab-program-sends');

    await expect(announcement).toHaveAttribute('role', 'status');
    await expect(announcement).toHaveAttribute('aria-live', 'polite');

    // Focus Send to Claude and press Enter -> announces reply & focuses first radio input
    await actBtn.focus();
    await expect(actBtn).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(widget.getByTestId('lab-claude-replies')).toContainText('check_slots');
    await expect(announcement).toContainText(CHECK_SLOTS_NOTE);
    assertNoInternalIds(await announcement.innerText(), 'send 1 announcement');

    const slotFreeRadio = optionCard(widget, '10:30 is free').locator('input[type="radio"]');
    const fridayFullRadio = optionCard(widget, 'Friday is full').locator('input[type="radio"]');
    await expect(slotFreeRadio).toBeFocused();

    // Wait out Send 1 cooldown before keyboard selection so Send 2 cancels any pending debounced PATCH
    await page.waitForTimeout(550);

    // Select via Space and switch with ArrowDown / ArrowUp -> updates "Your program sends" live
    await page.keyboard.press('Space');
    await expect(slotFreeRadio).toBeChecked();
    await expect(programSends.locator('[data-testid^="lab-part-"]')).toHaveCount(3);
    await expect(programSends).toContainText('10:30 is free');

    await page.keyboard.press('ArrowDown');
    await expect(fridayFullRadio).toBeChecked();
    await expect(programSends.locator('[data-testid^="lab-part-"]')).toHaveCount(3);
    await expect(programSends).toContainText('Friday is full');

    await page.keyboard.press('ArrowUp');
    await expect(slotFreeRadio).toBeChecked();
    await expect(programSends.locator('[data-testid^="lab-part-"]')).toHaveCount(3);
    await expect(programSends).toContainText('10:30 is free');

    // Tab forward from OptionCards to Send to Claude (LabActions sits below OptionCards) and press Enter -> focuses "Booked for 10:30" radio
    await tabUntilFocused(page, actBtn);
    await page.keyboard.press('Enter');

    await expect(widget.getByTestId('lab-claude-replies')).toContainText('book_slot');
    await expect(announcement).toContainText(BOOK_SLOT_NOTE);
    assertNoInternalIds(await announcement.innerText(), 'send 2 announcement');

    const bookedRadio = optionCard(widget, 'Booked for 10:30').locator('input[type="radio"]');
    await expect(bookedRadio).toBeFocused();

    // Activate "Ask about this" via keyboard -> sends "Explain this reply from Claude." to Tutor
    const askBtn = widget.getByTestId('lab-ask-button');
    await shiftTabUntilFocused(page, askBtn);

    const [tutorReq] = await Promise.all([
      page.waitForRequest(
        (req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/tutor'
      ),
      page.keyboard.press('Enter'),
    ]);
    const rawBody = tutorReq.postData() ?? '';
    expect(rawBody).toContain('Explain this reply from Claude.');
    const parsedBody = tutorReq.postDataJSON() as {
      widgetEvent?: { surfaceId?: string };
    };
    expect(parsedBody.widgetEvent?.surfaceId).toBe('stage_asset_d1_t1_l1_visit_request');

    if (isMobile) {
      const sheet = page.getByTestId('tutor-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet.getByTestId('message-assistant').last()).toContainText('book_slot', {
        timeout: 10_000,
      });
      await expect(page.getByTestId('tutor-reasoning-status')).toHaveCount(0);
      await closeTutorIfMobile(page, isMobile);
    } else {
      await expect(page.getByTestId('message-assistant').last()).toContainText('book_slot', {
        timeout: 10_000,
      });
      await expect(page.getByTestId('tutor-reasoning-status')).toHaveCount(0);
      await expect(askBtn).toBeFocused();
    }

    // Activate Reset via keyboard Enter -> returns to opening state, announces reset, focuses Send to Claude
    await resetBtn.focus();
    await expect(resetBtn).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
    await expect(widget.getByTestId('lab-sent-line')).toHaveCount(0);
    await expect(announcement).toContainText('Started again.');
    await expect(actBtn).toBeEnabled();
    await expect(actBtn).toBeFocused();
  });

  test('Scenario 3: Reload persistence preserves sent turns and saved card draft', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_160_reload_${testInfo.project.name}_${Date.now()}`);

    await page.goto('/lessons/topic-1-1-lesson-1');
    const widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    const actBtn = widget.getByTestId('lab-act-button');
    const programSends = widget.getByTestId('lab-program-sends');
    const claudeReplies = widget.getByTestId('lab-claude-replies');
    const sentLine = widget.getByTestId('lab-sent-line');

    // Send 1 -> check_slots
    await actBtn.click();
    await expect(claudeReplies).toContainText('check_slots');
    await expect(sentLine).toHaveText('1 message sent');

    // Pick "10:30 is free" and wait for debounced draft PATCH 200
    const [patchRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          new URL(res.url()).pathname.includes('/api/a2ui/surfaces/') &&
          new URL(res.url()).pathname.endsWith('/state') &&
          res.status() === 200,
        { timeout: 10_000 }
      ),
      optionCard(widget, '10:30 is free').click(),
    ]);
    expect(patchRes.status()).toBe(200);

    // Reload -> check_slots reply, 1 message sent, checked radio, 3 messages, enabled Send button survive
    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(claudeReplies).toContainText('check_slots');
    await expect(sentLine).toHaveText('1 message sent');
    await expect(optionCard(widget, '10:30 is free').locator('input[type="radio"]')).toBeChecked();
    await expect(programSends.locator('[data-testid^="lab-part-"]')).toHaveCount(3);
    await expect(actBtn).toBeEnabled();

    // Send 2 -> book_slot -> reload -> book_slot reply, 3 messages sent + resend note, unchecked "Booked for 10:30" survive
    await actBtn.click();
    await expect(claudeReplies).toContainText('book_slot');
    await expect(sentLine).toContainText('3 messages sent');
    await expect(sentLine).toContainText(RESEND_NOTE);

    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(claudeReplies).toContainText('book_slot');
    await expect(sentLine).toContainText('3 messages sent');
    await expect(sentLine).toContainText(RESEND_NOTE);
    await expect(
      optionCard(widget, 'Booked for 10:30').locator('input[type="radio"]')
    ).not.toBeChecked();
    await expect(actBtn).toBeDisabled();
  });

  test('Scenario 4: Two-tab reload sync & 409 conflict refreshes state while preserving focus inside the lab', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_160_2tab_${testInfo.project.name}_${Date.now()}`);

    const pageA = page;
    const pageB = await page.context().newPage();
    try {
      await pageA.goto('/lessons/topic-1-1-lesson-1');
      await pageB.goto('/lessons/topic-1-1-lesson-1');

      const widgetA = pageA.getByTestId('request-lab-widget');
      const widgetB = pageB.getByTestId('request-lab-widget');
      await expect(widgetA).toBeVisible({ timeout: 20_000 });
      await expect(widgetB).toBeVisible({ timeout: 20_000 });

      // Tab A performs Send 1 -> reload Tab B shows check_slots, "1 message sent", both cards
      await widgetA.getByTestId('lab-act-button').click();
      await expect(widgetA.getByTestId('lab-claude-replies')).toContainText('check_slots');

      await pageB.reload();
      await expect(widgetB).toBeVisible({ timeout: 20_000 });
      await expect(widgetB.getByTestId('lab-claude-replies')).toContainText('check_slots');
      await expect(widgetB.getByTestId('lab-sent-line')).toHaveText('1 message sent');
      await expect(optionCard(widgetB, '10:30 is free')).toBeVisible();
      await expect(optionCard(widgetB, 'Friday is full')).toBeVisible();

      // Tab A picks "10:30 is free" and commits Send 2 (actionCount -> 2, book_slot)
      await pageA.waitForTimeout(550);
      await optionCard(widgetA, '10:30 is free').click();
      await widgetA.getByTestId('lab-act-button').click();
      await expect(widgetA.getByTestId('lab-claude-replies')).toContainText('book_slot');

      // Tab B (stale actionCount = 1) picks "Friday is full" and presses Send -> HTTP 409 conflict
      await pageB.waitForTimeout(550);
      await optionCard(widgetB, 'Friday is full').click();
      const [conflictRes] = await Promise.all([
        pageB.waitForResponse(
          (res) =>
            res.request().method() === 'POST' &&
            new URL(res.url()).pathname === '/api/a2ui/rpc'
        ),
        widgetB.getByTestId('lab-act-button').click(),
      ]);
      expect(conflictRes.status()).toBe(409);

      // Tab B shows conflict error, refreshes to Tab A's book_slot state, and keeps focus inside request-lab-widget
      await expect(widgetB.getByTestId('lab-error')).toContainText(CHANGED_ELSEWHERE_MESSAGE);
      await expect(widgetB.getByTestId('lab-claude-replies')).toContainText('book_slot');
      await expect(optionCard(widgetB, 'Booked for 10:30')).toBeVisible();

      await expect
        .poll(
          async () =>
            pageB.evaluate(() => {
              const active = document.activeElement;
              const container = document.querySelector('[data-testid="request-lab-widget"]');
              return {
                isBody: active === document.body,
                insideLab: Boolean(active && container && container.contains(active)),
              };
            }),
          { timeout: 5_000, message: 'Focus must stay inside request-lab-widget after 409 refresh' }
        )
        .toEqual({ isBody: false, insideLab: true });
    } finally {
      await pageB.close();
    }
  });

  test('Scenario 5: Lost request & lost reply recover cleanly without duplicate RPC (#151)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_160_lost_${testInfo.project.name}_${Date.now()}`);

    await page.goto('/lessons/topic-1-1-lesson-1');
    const widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    const actBtn = widget.getByTestId('lab-act-button');
    const claudeReplies = widget.getByTestId('lab-claude-replies');
    const sentLine = widget.getByTestId('lab-sent-line');

    let rpcMode: 'pass' | 'drop_request' | 'drop_reply' = 'drop_request';
    let rpcPostCount = 0;

    const rpcHandler = async (route: Route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      rpcPostCount += 1;
      if (rpcMode === 'drop_request') {
        rpcMode = 'pass';
        await route.abort('failed');
        return;
      }
      if (rpcMode === 'drop_reply') {
        rpcMode = 'pass';
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.continue();
    };

    await page.route('**/api/a2ui/rpc', rpcHandler);
    try {
      // 1. Lost request: drop before server -> friendly error, no reply yet
      await actBtn.click();
      const labError = widget.getByTestId('lab-error');
      await expect(labError).toContainText(NO_ANSWER_MESSAGE);
      await expect(labError).not.toContainText('Details');
      await expect(labError).not.toContainText(/Failed to fetch|Load failed|NetworkError/i);
      await expect(claudeReplies).toHaveCount(0);

      // Immediate retry works (error cleared cooldown!) -> Send 1 succeeds cleanly
      await actBtn.click();
      await expect(sentLine).toHaveText('1 message sent');
      await expect(claudeReplies).toContainText('check_slots');
      await expect(labError).toHaveCount(0);

      // 2. Lost reply: server commits Send 2, browser loses HTTP reply
      await page.waitForTimeout(550);
      await optionCard(widget, '10:30 is free').click();
      const rpcCountBeforeLostReply = rpcPostCount;
      rpcMode = 'drop_reply';

      await actBtn.click();
      await expect(labError).toContainText(NO_ANSWER_MESSAGE);
      expect(rpcPostCount).toBe(rpcCountBeforeLostReply + 1);

      // Clicking Send again recovers committed book_slot state via GET /api/lesson/session with ZERO second POST /api/a2ui/rpc
      const [refreshRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === 'GET' &&
            new URL(res.url()).pathname === '/api/lesson/session' &&
            res.status() === 200
        ),
        actBtn.click(),
      ]);
      expect(refreshRes.status()).toBe(200);

      await expect(claudeReplies).toContainText('book_slot');
      await expect(sentLine).toContainText('3 messages sent');
      await expect(sentLine).toContainText(RESEND_NOTE);
      await expect(labError).toHaveCount(0);
      expect(rpcPostCount).toBe(rpcCountBeforeLostReply + 1);
    } finally {
      await page.unroute('**/api/a2ui/rpc', rpcHandler);
    }
  });

  test('Scenario 6: Double-click debounce sends only 1 RPC for Send and 1 RPC for Reset (#145)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_160_dblclick_${testInfo.project.name}_${Date.now()}`);

    await page.goto('/lessons/topic-1-1-lesson-1');
    const widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    let rpcPostCount = 0;
    const countRpc = (req: { method: () => string; url: () => string }) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/a2ui/rpc') {
        rpcPostCount += 1;
      }
    };
    page.on('request', countRpc);

    const actBtn = widget.getByTestId('lab-act-button');
    const resetBtn = widget.getByTestId('lab-reset-button');

    // Double-click "Send to Claude" on open -> exactly 1 POST, advances once to "1 message sent"
    await actBtn.dblclick();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText('1 message sent');
    await expect(widget.getByTestId('lab-claude-replies')).toContainText('check_slots');
    await expect(actBtn).toBeDisabled();
    await page.waitForTimeout(300);
    expect(rpcPostCount).toBe(1);

    // Rapidly click "Reset" twice (< 500 ms) -> exactly 1 POST for reset
    const rpcBeforeReset = rpcPostCount;
    await resetBtn.scrollIntoViewIfNeeded();
    const resetBox = await resetBtn.boundingBox();
    expect(resetBox).not.toBeNull();
    await page.mouse.click(resetBox!.x + resetBox!.width / 2, resetBox!.y + resetBox!.height / 2);
    await page.waitForTimeout(80);
    await page.mouse.click(resetBox!.x + resetBox!.width / 2, resetBox!.y + resetBox!.height / 2);

    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
    await expect(widget.getByTestId('lab-sent-line')).toHaveCount(0);
    await expect(actBtn).toBeEnabled();
    await page.waitForTimeout(300);
    expect(rpcPostCount).toBe(rpcBeforeReset + 1);
  });
});
