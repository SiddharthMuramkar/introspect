import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

import { textContrast } from './helpers/text-contrast';
import { expectWidgetTextReflow } from './helpers/widget-reflow';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_spec3_t170';

const E2E_170_RELEASE_PREFIX = 'rel-e2e-170-order';
const E2E_170_NAMESPACE = 'ns-e2e-170-order';
const STEP_4_URL = '/lessons/topic-5-1-lesson-1?step=4';

const GOAL_TEXT = 'Answer two guests, with as little as possible read again.';
const INTRO_TEXT =
  'Prompt caching is switched on. Your program marks the end of each of the first four parts for it.';
const FIRST_SENT_LINE = 'First guest, 14:02';
const SECOND_SENT_LINE = 'Second guest, 14:04';
const FIRST_WHY = 'Claude read all five parts. The next request can reuse the start.';
const CLOSING_TEXT = 'What never changes goes first. What changes with each request goes last.';
const ASK_PROMPT = 'Explain this reply from Claude.';
const TUTOR_CANNED_REPLY = 'Claude reused the stable prefix from the cache.';

async function createPublicLessonsFixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-170-'));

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

  await fs.writeFile(
    path.join(dir, 'release-manifest.yaml'),
    stringifyYaml({
      schema_version: 1,
      version_label: `${prodManifest.version_label}-e2e-170`,
      pinecone_namespace: E2E_170_NAMESPACE,
      corpus_version: prodManifest.corpus_version ?? '2026-12-27',
      syllabus: 'syllabus.yaml',
      lessons: prodManifest.lessons,
      widget_assets: prodManifest.widget_assets,
      topic_tests: ['topic-tests/tt-1-3-end.yaml'],
      mock_exams: ['mock-exams/mock-1-fixture/manifest.yaml'],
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
          approved_by: 'e2e-170@introspect.test',
          approved_at: '2026-12-28T00:00:00Z',
          adjudications: [],
        })),
        ...m1Approvals.approvals.filter((a) => a.target_type !== 'lesson'),
      ],
    }),
    'utf8'
  );

  return {
    dir,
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

async function configureTutorAdapter(page: Page, replyText: string): Promise<void> {
  const status = await page.evaluate(
    async ({ namespace, askPrompt, content }) => {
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
              id: 'platform/prompt-caching-overview#prefix#000',
              chunkText:
                'Prompt caching reuses the matching prefix from tools, then system instructions, then messages up to the first changed part.',
              headingPath: 'Prompt Caching > Prefix Matching',
              sectionKey: 'platform/prompt-caching-overview#prefix',
              docSlug: 'platform/prompt-caching-overview',
              docTitle: 'Claude Platform — Prompt Caching',
              citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',
            },
          ],
          replies: [
            {
              matchUserText: askPrompt,
              content,
              finishReason: 'stop',
            },
          ],
        }),
      });
      return res.status;
    },
    { namespace: E2E_170_NAMESPACE, askPrompt: ASK_PROMPT, content: replyText }
  );
  expect(status).toBe(200);
}

async function openStep4(page: Page): Promise<Locator> {
  await page.goto(STEP_4_URL);
  const widget = page.getByTestId('request-lab-widget');
  await expect(widget).toBeVisible({ timeout: 20_000 });
  return widget;
}

async function getPartIds(widget: Locator): Promise<string[]> {
  return widget
    .getByTestId('lab-program-sends')
    .locator('[data-testid^="lab-part-"]')
    .evaluateAll((els) =>
      els
        .map((el) => el.getAttribute('data-testid') ?? '')
        .map((id) => id.replace(/^lab-part-/, ''))
    );
}

async function assertPartTags(
  widget: Locator,
  cacheIds: readonly string[],
  againIds: readonly string[]
): Promise<void> {
  for (const id of cacheIds) {
    const part = widget.getByTestId(`lab-part-${id}`);
    await expect(part).toContainText('Read from cache');
    await expect(part).not.toContainText('Read again');
  }
  for (const id of againIds) {
    const part = widget.getByTestId(`lab-part-${id}`);
    await expect(part).toContainText('Read again');
    await expect(part).not.toContainText('Read from cache');
  }
}

async function getActiveElementInfo(page: Page): Promise<{
  tagName: string | null;
  testId: string | null;
  partTestId: string | null;
  disabled: boolean;
  insideWidget: boolean;
}> {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    const widget = document.querySelector<HTMLElement>('[data-testid="request-lab-widget"]');
    const partEl = active?.closest<HTMLElement>('[data-testid^="lab-part-"]') ?? null;
    return {
      tagName: active?.tagName ?? null,
      testId: active?.getAttribute('data-testid') ?? null,
      partTestId: partEl?.getAttribute('data-testid') ?? null,
      disabled: active instanceof HTMLButtonElement ? active.disabled : false,
      insideWidget: Boolean(widget && active && widget.contains(active)),
    };
  });
}

function waitForDraftPatchOk(page: Page) {
  return page.waitForResponse(
    (res) =>
      res.request().method() === 'PATCH' &&
      res.url().includes('/api/a2ui/surfaces/') &&
      res.status() === 200,
    { timeout: 10_000 }
  );
}

test.describe('Ticket #170 — Request Lab, order the parts (Lesson 5.1.1 Step 4)', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;
  let activeReleaseId = '';

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    const fixture = await createPublicLessonsFixture();
    fixtureCleanup = fixture.cleanup;
    activeReleaseId = `${E2E_170_RELEASE_PREFIX}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId: activeReleaseId,
      namespace: E2E_170_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-170',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: activeReleaseId,
      namespace: E2E_170_NAMESPACE,
      actor: 'e2e-170',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) await fixtureCleanup();
  });

  test('mouse E2E flow across all 4 outcome groups, Ask about this, and Reset', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_170_flow_${testInfo.project.name}_${Date.now()}`);
    await configureTutorAdapter(page, TUTOR_CANNED_REPLY);

    const widget = await openStep4(page);

    // Opening state assertions
    const bodyText = await page.evaluate(() => document.body.innerText);
    expect(bodyText).not.toMatch(/Request Lab|What-if Lab/);

    await expect(widget.getByTestId('lab-goal')).toHaveText(GOAL_TEXT);
    await expect(widget).toContainText(INTRO_TEXT);
    await expect(widget.getByTestId('lab-size-line')).toHaveCount(0);

    expect(await getPartIds(widget)).toEqual(['tools', 'pitches', 'rules', 'prices', 'message']);
    await expect(widget.getByTestId('lab-part-pitches')).toContainText('23');
    await expect(widget.getByTestId('lab-part-pitches')).not.toContainText('22');

    // Fixed parts have no move buttons; boundary movable buttons are disabled
    await expect(widget.getByTestId('lab-part-tools').getByTestId('lab-move-up')).toHaveCount(0);
    await expect(widget.getByTestId('lab-part-tools').getByTestId('lab-move-down')).toHaveCount(0);
    await expect(widget.getByTestId('lab-part-message').getByTestId('lab-move-up')).toHaveCount(0);
    await expect(widget.getByTestId('lab-part-message').getByTestId('lab-move-down')).toHaveCount(
      0
    );

    await expectWidgetTextReflow(widget);

    const disabledUp = widget.getByTestId('lab-part-pitches').getByTestId('lab-move-up');
    await expect(disabledUp).toBeDisabled();
    expect(await textContrast(disabledUp)).toBeGreaterThanOrEqual(4.5);
    const targetSize = testInfo.project.name === 'mobile-390' ? 44 : 40;
    for (const move of await widget.getByRole('button', { name: /^(Up|Down):/ }).all()) {
      const target = await move.boundingBox();
      expect(target?.width).toBeGreaterThanOrEqual(targetSize);
      expect(target?.height).toBeGreaterThanOrEqual(targetSize);
    }
    await expect(widget.getByTestId('lab-part-pitches').getByTestId('lab-move-down')).toBeEnabled();
    await expect(widget.getByTestId('lab-part-rules').getByTestId('lab-move-up')).toBeEnabled();
    await expect(widget.getByTestId('lab-part-rules').getByTestId('lab-move-down')).toBeEnabled();
    await expect(widget.getByTestId('lab-part-prices').getByTestId('lab-move-up')).toBeEnabled();
    await expect(widget.getByTestId('lab-part-prices').getByTestId('lab-move-down')).toBeDisabled();

    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
    await expect(widget.getByTestId('lab-sent-line')).toHaveCount(0);
    await expect(widget.getByTestId('lab-act-button')).toBeEnabled();

    // Outcome group 1: [pitches, rules, prices] — Send 1
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
      timeout: 10_000,
    });
    const replyBox = widget.getByTestId('lab-claude-replies');
    await expect(replyBox).toBeVisible();
    await expect(replyBox).toContainText('Example reply');
    await expect(replyBox).toContainText('23');
    await expect(widget).toContainText(FIRST_WHY);
    await expect(widget).not.toContainText('Read from cache');
    await expect(widget).not.toContainText('Read again');
    await expect(widget.getByTestId('lab-act-button')).toBeEnabled();

    // Outcome group 1: [pitches, rules, prices] — Send 2
    await page.waitForTimeout(550);
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
      timeout: 10_000,
    });
    await expect(widget.getByTestId('lab-part-pitches')).toContainText('22');
    await expect(replyBox).toContainText('22');
    await expect(replyBox).toContainText('$32');
    await assertPartTags(widget, ['tools'], ['pitches', 'rules', 'prices', 'message']);
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await expect(widget).not.toContainText(CLOSING_TEXT);

    // Move Rules up -> [rules, pitches, prices]: reply, sent line, and tags vanish immediately
    await widget.getByTestId('lab-part-rules').getByTestId('lab-move-up').click();
    expect(await getPartIds(widget)).toEqual(['tools', 'rules', 'pitches', 'prices', 'message']);
    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
    await expect(widget.getByTestId('lab-sent-line')).toHaveCount(0);
    await expect(widget).not.toContainText('Read from cache');
    await expect(widget).not.toContainText('Read again');
    await expect(widget.getByTestId('lab-part-pitches')).toContainText('23');
    await expect(widget.getByTestId('lab-part-pitches')).not.toContainText('22');
    await expect(widget.getByTestId('lab-act-button')).toBeEnabled();

    // Outcome group 2: [rules, pitches, prices] — Send 1 & Send 2
    await page.waitForTimeout(550);
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
      timeout: 10_000,
    });
    await page.waitForTimeout(550);
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
      timeout: 10_000,
    });
    await assertPartTags(widget, ['tools', 'rules'], ['pitches', 'prices', 'message']);
    await expect(widget).not.toContainText(CLOSING_TEXT);

    // Outcome group 3: [prices, pitches, rules] — move Prices to top and Rules below Pitches
    await widget.getByTestId('lab-part-prices').getByTestId('lab-move-up').click();
    await expect
      .poll(() => getPartIds(widget))
      .toEqual(['tools', 'rules', 'prices', 'pitches', 'message']);
    await widget.getByTestId('lab-part-rules').getByTestId('lab-move-down').click();
    await expect
      .poll(() => getPartIds(widget))
      .toEqual(['tools', 'prices', 'rules', 'pitches', 'message']);
    await widget.getByTestId('lab-part-rules').getByTestId('lab-move-down').click();
    await expect
      .poll(() => getPartIds(widget))
      .toEqual(['tools', 'prices', 'pitches', 'rules', 'message']);

    await page.waitForTimeout(550);
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
      timeout: 10_000,
    });
    await page.waitForTimeout(550);
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
      timeout: 10_000,
    });
    await assertPartTags(widget, ['tools', 'prices'], ['pitches', 'rules', 'message']);
    await expect(widget).not.toContainText(CLOSING_TEXT);

    // Outcome group 4 (optimal): [rules, prices, pitches]
    await widget.getByTestId('lab-part-rules').getByTestId('lab-move-up').click();
    await expect
      .poll(() => getPartIds(widget))
      .toEqual(['tools', 'prices', 'rules', 'pitches', 'message']);
    await widget.getByTestId('lab-part-rules').getByTestId('lab-move-up').click();
    await expect
      .poll(() => getPartIds(widget))
      .toEqual(['tools', 'rules', 'prices', 'pitches', 'message']);

    await page.waitForTimeout(550);
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
      timeout: 10_000,
    });
    await page.waitForTimeout(550);
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
      timeout: 10_000,
    });
    await assertPartTags(widget, ['tools', 'rules', 'prices'], ['pitches', 'message']);
    await expect(widget).toContainText(CLOSING_TEXT);
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();

    // "Ask about this"
    const askBtn = widget.getByTestId('lab-ask-button');
    await expect(askBtn).toBeVisible();
    await askBtn.click();

    if (isMobile) {
      const sheet = page.getByTestId('tutor-sheet');
      if (!(await sheet.isVisible().catch(() => false))) {
        await page.getByTestId('open-tutor-sheet-button').click();
      }
      await expect(sheet).toBeVisible({ timeout: 10_000 });
      await expect(sheet).toContainText(ASK_PROMPT, { timeout: 10_000 });
      await expect(sheet).toContainText(TUTOR_CANNED_REPLY, { timeout: 15_000 });
      await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
      await page.getByTestId('tutor-sheet-close').click();
      await expect(sheet).toBeHidden({ timeout: 10_000 });
    } else {
      await expect(askBtn).toBeFocused();
      const tutorPane = page.getByTestId('tutor-scroll-container');
      await expect(tutorPane).toContainText(ASK_PROMPT, { timeout: 10_000 });
      await expect(tutorPane).toContainText(TUTOR_CANNED_REPLY, { timeout: 15_000 });
      await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
      await expect(askBtn).toBeFocused();
    }

    // Reset restores opening order and clears reply/tags/sent line
    await page.waitForTimeout(550);
    await widget.getByTestId('lab-reset-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveCount(0, { timeout: 10_000 });
    expect(await getPartIds(widget)).toEqual(['tools', 'pitches', 'rules', 'prices', 'message']);
    await expect(widget.getByTestId('lab-part-pitches')).toContainText('23');
    await expect(widget.getByTestId('lab-part-pitches')).not.toContainText('22');
    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
    await expect(widget).not.toContainText('Read from cache');
    await expect(widget).not.toContainText('Read again');
    await expect(widget.getByTestId('lab-act-button')).toBeEnabled();
  });

  test('keyboard navigation, focus continuity, and live announcements', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_170_kbd_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep4(page);

    const rulesPart = widget.getByTestId('lab-part-rules');
    const announcement = widget.getByTestId('lab-announcement');

    // Focus Rules's Up button, press Enter -> moves to top movable slot, Up disables, focus moves to Rules's Down button
    await rulesPart.getByTestId('lab-move-up').focus();
    await page.keyboard.press('Enter');

    await expect
      .poll(() => getPartIds(widget), { timeout: 5_000 })
      .toEqual(['tools', 'rules', 'pitches', 'prices', 'message']);
    await expect(rulesPart.getByTestId('lab-move-up')).toBeDisabled();
    await expect
      .poll(() => getActiveElementInfo(page), { timeout: 5_000 })
      .toMatchObject({
        tagName: 'BUTTON',
        partTestId: 'lab-part-rules',
        testId: 'lab-move-down',
        disabled: false,
        insideWidget: true,
      });
    await expect(announcement).toContainText(/Moved Rules up/i);

    // Press Space twice on Rules's Down button -> reaches bottom movable slot, Down disables, focus moves to Rules's Up button
    await page.keyboard.press('Space');
    await expect
      .poll(() => getPartIds(widget), { timeout: 5_000 })
      .toEqual(['tools', 'pitches', 'rules', 'prices', 'message']);
    await expect
      .poll(() => getActiveElementInfo(page), { timeout: 5_000 })
      .toMatchObject({
        tagName: 'BUTTON',
        partTestId: 'lab-part-rules',
        testId: 'lab-move-down',
        disabled: false,
        insideWidget: true,
      });

    await page.keyboard.press('Space');
    await expect
      .poll(() => getPartIds(widget), { timeout: 5_000 })
      .toEqual(['tools', 'pitches', 'prices', 'rules', 'message']);
    await expect(rulesPart.getByTestId('lab-move-down')).toBeDisabled();
    await expect
      .poll(() => getActiveElementInfo(page), { timeout: 5_000 })
      .toMatchObject({
        tagName: 'BUTTON',
        partTestId: 'lab-part-rules',
        testId: 'lab-move-up',
        disabled: false,
        insideWidget: true,
      });

    // Focus Send to Claude, press Enter (Send 1) -> live announcement + focus stays on Send button
    const actBtn = widget.getByTestId('lab-act-button');
    await actBtn.focus();
    await page.keyboard.press('Enter');
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
      timeout: 10_000,
    });
    await expect(announcement).toContainText(FIRST_SENT_LINE);
    await expect(announcement).toContainText('Claude read all five parts');
    await expect
      .poll(() => getActiveElementInfo(page), { timeout: 5_000 })
      .toMatchObject({
        tagName: 'BUTTON',
        testId: 'lab-act-button',
        disabled: false,
        insideWidget: true,
      });

    // Wait 550 ms, press Enter (Send 2) -> Send button disables, focus moves to enabled lab-reset-button (never BODY)
    await page.waitForTimeout(550);
    await page.keyboard.press('Enter');
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
      timeout: 10_000,
    });
    await expect(actBtn).toBeDisabled();
    await expect
      .poll(() => getActiveElementInfo(page), { timeout: 5_000 })
      .toMatchObject({
        tagName: 'BUTTON',
        testId: 'lab-reset-button',
        disabled: false,
        insideWidget: true,
      });
    await expect(announcement).toContainText('Read from cache');
    await expect(announcement).toContainText('Read again');
    await expect(announcement).toContainText(/tool definitions/i);
    await expect(announcement).toContainText(/23/);
    await expect(announcement).toContainText(/22/);
    await expect(announcement).toContainText(/read.*again/i);

    // Focus Reset, press Enter -> announces "Started again." and focuses an enabled button inside the widget
    const resetBtn = widget.getByTestId('lab-reset-button');
    await resetBtn.focus();
    await page.keyboard.press('Enter');
    await expect(widget.getByTestId('lab-sent-line')).toHaveCount(0, { timeout: 10_000 });
    await expect(announcement).toContainText('Started again.');
    await expect
      .poll(() => getActiveElementInfo(page), { timeout: 5_000 })
      .toMatchObject({
        tagName: 'BUTTON',
        disabled: false,
        insideWidget: true,
      });
  });

  test('reload persistence across pre-Send-1 move, Send 1, Send 2, and post-Send-2 move', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_170_reload_${testInfo.project.name}_${Date.now()}`);
    let widget = await openStep4(page);

    // 1. Move Rules up before Send 1 -> PATCH 200 -> reload -> order persists
    const patchBeforeSend = waitForDraftPatchOk(page);
    await widget.getByTestId('lab-part-rules').getByTestId('lab-move-up').click();
    await patchBeforeSend;

    await page.reload();
    widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });
    expect(await getPartIds(widget)).toEqual(['tools', 'rules', 'pitches', 'prices', 'message']);
    await expect(widget.getByTestId('lab-part-pitches')).toContainText('23');
    await expect(widget.getByTestId('lab-act-button')).toBeEnabled();

    // 2. Send 1 -> reload -> First guest, reply, and order persist
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
      timeout: 10_000,
    });
    await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();

    await page.reload();
    widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE);
    await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();
    expect(await getPartIds(widget)).toEqual(['tools', 'rules', 'pitches', 'prices', 'message']);

    // 3. Send 2 -> reload -> Second guest, 22, cache tags, and disabled Send persist
    await page.waitForTimeout(550);
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
      timeout: 10_000,
    });

    await page.reload();
    widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE);
    await expect(widget.getByTestId('lab-part-pitches')).toContainText('22');
    await assertPartTags(widget, ['tools', 'rules'], ['pitches', 'prices', 'message']);
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();

    // 4. Move Price list up after Send 2 (moved: true) -> PATCH 200 -> reload -> reply/tags stay hidden, 23 shown, Send sends First guest with no error
    const patchAfterSend2 = waitForDraftPatchOk(page);
    await widget.getByTestId('lab-part-prices').getByTestId('lab-move-up').click();
    await patchAfterSend2;

    await page.reload();
    widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });
    expect(await getPartIds(widget)).toEqual(['tools', 'rules', 'prices', 'pitches', 'message']);
    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
    await expect(widget.getByTestId('lab-sent-line')).toHaveCount(0);
    await expect(widget).not.toContainText('Read from cache');
    await expect(widget).not.toContainText('Read again');
    await expect(widget.getByTestId('lab-part-pitches')).toContainText('23');
    await expect(widget.getByTestId('lab-part-pitches')).not.toContainText('22');
    await expect(widget.getByTestId('lab-act-button')).toBeEnabled();

    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
      timeout: 10_000,
    });
    await expect(widget.getByTestId('lab-error')).toHaveCount(0);
  });

  test('two tabs — 409 conflict refreshes state and preserves keyboard focus', async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(90_000);
    const learnerUid = `wos_170_tabs_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerUid);

    const ctxB = await browser.newContext({
      viewport: page.viewportSize() ?? { width: 1280, height: 800 },
    });
    const pageB = await ctxB.newPage();

    try {
      await authenticateLearner(pageB, learnerUid);

      const widgetA = await openStep4(page);
      const widgetB = await openStep4(pageB);

      // Tab B completes Send 1 (actionCount 0 -> 1)
      await widgetB.getByTestId('lab-act-button').click();
      await expect(widgetB.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
        timeout: 10_000,
      });

      // Tab A (stale actionCount = 0) presses Enter on Send -> 409 refreshes to Send 1 and keeps focus inside widget
      await widgetA.getByTestId('lab-act-button').focus();
      await page.keyboard.press('Enter');

      await expect(widgetA.getByTestId('lab-error')).toContainText(
        'You changed this in another tab. This is the newest version.',
        { timeout: 10_000 }
      );
      await expect(widgetA.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
        timeout: 10_000,
      });
      await expect(widgetA.getByTestId('lab-claude-replies')).toBeVisible();
      await expect
        .poll(() => getActiveElementInfo(page), { timeout: 5_000 })
        .toMatchObject({
          tagName: 'BUTTON',
          disabled: false,
          insideWidget: true,
        });

      // Tab B completes Send 2 (actionCount 1 -> 2, Send button now disabled on server)
      await pageB.waitForTimeout(550);
      await widgetB.getByTestId('lab-act-button').click();
      await expect(widgetB.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
        timeout: 10_000,
      });
      await expect(widgetB.getByTestId('lab-act-button')).toBeDisabled();

      // Tab A (stale actionCount = 1, Send still enabled locally) presses Enter -> 409 refreshes to Send 2 where Send disables, focus falls back to an enabled widget button
      await page.waitForTimeout(550);
      await widgetA.getByTestId('lab-act-button').focus();
      await page.keyboard.press('Enter');

      await expect(widgetA.getByTestId('lab-error')).toContainText(
        'You changed this in another tab. This is the newest version.',
        { timeout: 10_000 }
      );
      await expect(widgetA.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
        timeout: 10_000,
      });
      await expect(widgetA).toContainText('Read from cache');
      await expect(widgetA).toContainText('Read again');
      await expect(widgetA.getByTestId('lab-act-button')).toBeDisabled();

      await expect
        .poll(async () => {
          const info = await getActiveElementInfo(page);
          return (
            info.insideWidget &&
            info.tagName === 'BUTTON' &&
            !info.disabled &&
            info.testId !== 'lab-act-button'
          );
        }, { timeout: 5_000 })
        .toBe(true);
    } finally {
      await ctxB.close();
    }
  });

  test('lost request and lost reply recover cleanly without duplicate RPC (#151)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_170_lost_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep4(page);

    let rpcMode: 'pass' | 'drop_request' | 'drop_reply' = 'drop_request';
    let rpcCount = 0;

    const rpcHandler = async (route: Route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      rpcCount += 1;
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
      // 1. drop_request on Send 1
      await widget.getByTestId('lab-act-button').click();
      const errBox = widget.getByTestId('lab-error');
      await expect(errBox).toContainText('No answer from the server. Press the button again.', {
        timeout: 10_000,
      });
      await expect(errBox).not.toContainText('Details');
      await expect(errBox).not.toContainText(/Failed to fetch|Load failed|NetworkError/i);
      await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);

      // Immediate retry succeeds (cooldown cleared on error)
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
        timeout: 10_000,
      });
      await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();
      await expect(widget.getByTestId('lab-error')).toHaveCount(0);

      // 2. drop_reply on Send 2 (reaches server, response aborted)
      await page.waitForTimeout(550);
      const rpcCountBefore = rpcCount;
      rpcMode = 'drop_reply';
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-error')).toContainText(
        'No answer from the server. Press the button again.',
        { timeout: 10_000 }
      );
      expect(rpcCount).toBe(rpcCountBefore + 1);

      // Retry discovers saved server result via GET refresh WITHOUT a second POST /api/a2ui/rpc
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
        timeout: 10_000,
      });
      await expect(widget).toContainText('Read from cache');
      await expect(widget).toContainText('Read again');
      await expect(widget.getByTestId('lab-error')).toHaveCount(0);
      expect(rpcCount).toBe(rpcCountBefore + 1);
    } finally {
      await page.unroute('**/api/a2ui/rpc', rpcHandler);
    }
  });

  test('lost Send-1 reply followed by reordering never triggers a bogus Send-2 cache hit (#170)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_170_lost_move_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep4(page);

    let dropNextRpcReply = true;
    let rpcCount = 0;
    let holdPatch = true;
    const heldPatches: Array<() => void> = [];

    const rpcHandler = async (route: Route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      rpcCount += 1;
      if (dropNextRpcReply) {
        dropNextRpcReply = false;
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.continue();
    };

    const patchHandler = async (route: Route) => {
      if (route.request().method() !== 'PATCH') {
        await route.continue();
        return;
      }
      if (holdPatch) {
        await new Promise<void>((resolve) => {
          heldPatches.push(resolve);
        });
      }
      await route.continue();
    };

    await page.route('**/api/a2ui/rpc', rpcHandler);
    await page.route('**/api/a2ui/surfaces/*/state', patchHandler);
    try {
      // 1. Send 1 on opening order [pitches, rules, prices]: server commits Send 1, HTTP reply drops
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-error')).toContainText(
        'No answer from the server. Press the button again.',
        { timeout: 10_000 }
      );
      expect(rpcCount).toBe(1);
      await expect(widget.getByTestId('lab-sent-line')).toHaveCount(0);

      // 2. While browser still sees sends === 0 (and before any draft PATCH settles), reorder to optimal [rules, prices, pitches]
      await widget.getByTestId('lab-part-rules').getByTestId('lab-move-up').click();
      await widget.getByTestId('lab-part-prices').getByTestId('lab-move-up').click();
      await expect
        .poll(() => getPartIds(widget))
        .toEqual(['tools', 'rules', 'prices', 'pitches', 'message']);

      // 3. Click Send: must recover committed Send 1, preserve the learner's reorder, and restart
      //    at Send 1 for the new order (NEVER a bogus Send 2 cache hit or closing text)
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
        timeout: 10_000,
      });
      await expect(widget.getByTestId('lab-sent-line')).not.toHaveText(SECOND_SENT_LINE);
      await expect(widget).not.toContainText('Read from cache');
      await expect(widget).not.toContainText('Read again');
      await expect(widget).not.toContainText(CLOSING_TEXT);
      await expect(widget.getByTestId('lab-error')).toHaveCount(0);
      expect(rpcCount).toBe(2);
      expect(await getPartIds(widget)).toEqual(['tools', 'rules', 'prices', 'pitches', 'message']);

      // 4. Release any held PATCH (must not revert the preserved order) and confirm 1 more Send
      //    runs Send 2 on the optimal order and completes cleanly
      holdPatch = false;
      while (heldPatches.length > 0) heldPatches.shift()?.();

      await page.waitForTimeout(550);
      expect(await getPartIds(widget)).toEqual(['tools', 'rules', 'prices', 'pitches', 'message']);
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
        timeout: 10_000,
      });
      await assertPartTags(widget, ['tools', 'rules', 'prices'], ['pitches', 'message']);
      await expect(widget).toContainText(CLOSING_TEXT);
      expect(rpcCount).toBe(3);
    } finally {
      holdPatch = false;
      while (heldPatches.length > 0) heldPatches.shift()?.();
      await page.unroute('**/api/a2ui/surfaces/*/state', patchHandler);
      await page.unroute('**/api/a2ui/rpc', rpcHandler);
    }
  });

  test('delayed stale draft PATCH returning 409 does not wipe post-RPC moves (#170)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_170_stale409_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep4(page);

    // 1. Outcome group 1: Send 1 (rev 2) + Send 2 (rev 3, actionCount 2)
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
      timeout: 10_000,
    });
    await page.waitForTimeout(550);
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
      timeout: 10_000,
    });

    // 2. Hold the first PATCH (expectedRevision: 3) while subsequent RPCs advance to rev 5
    let holdFirstPatch = true;
    let notifyFirstPatchHeld!: () => void;
    const firstPatchHeld = new Promise<void>((resolve) => {
      notifyFirstPatchHeld = resolve;
    });
    let releaseFirstPatch!: () => void;
    const firstPatchGate = new Promise<void>((resolve) => {
      releaseFirstPatch = resolve;
    });

    let stalePatchStatus = 0;
    let resavedPatchOk = false;
    let notifyResaveOk!: () => void;
    const resaveOk = new Promise<void>((resolve) => {
      notifyResaveOk = resolve;
    });

    const patchHandler = async (route: Route) => {
      if (route.request().method() !== 'PATCH') {
        await route.continue();
        return;
      }
      if (holdFirstPatch) {
        holdFirstPatch = false;
        notifyFirstPatchHeld();
        await firstPatchGate;
        const response = await route.fetch();
        stalePatchStatus = response.status();
        await route.fulfill({ response });
        return;
      }
      const response = await route.fetch();
      if (response.status() === 200) {
        resavedPatchOk = true;
        notifyResaveOk();
      }
      await route.fulfill({ response });
    };

    await page.route('**/api/a2ui/surfaces/*/state', patchHandler);
    try {
      // Trigger move after Send 2 -> wait until the rev 3 PATCH is actually in flight
      await widget.getByTestId('lab-part-rules').getByTestId('lab-move-up').click();
      expect(await getPartIds(widget)).toEqual(['tools', 'rules', 'pitches', 'prices', 'message']);
      await firstPatchHeld;

      // 3. While rev 3 PATCH is in flight, commit Outcome group 2 Send 1 (rev 4) + Send 2 (rev 5)
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
        timeout: 10_000,
      });
      await page.waitForTimeout(550);
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
        timeout: 10_000,
      });

      // 4. Make 3 post-RPC moves on top of rev 5 -> [prices, pitches, rules]
      await widget.getByTestId('lab-part-prices').getByTestId('lab-move-up').click();
      await widget.getByTestId('lab-part-rules').getByTestId('lab-move-down').click();
      await widget.getByTestId('lab-part-rules').getByTestId('lab-move-down').click();
      await expect
        .poll(() => getPartIds(widget))
        .toEqual(['tools', 'prices', 'pitches', 'rules', 'message']);

      // 5. Release stale rev 3 PATCH -> server returns 409 (currentRevision: 5) -> workspace re-saves post-RPC moves (200)
      releaseFirstPatch();
      await expect.poll(() => stalePatchStatus, { timeout: 10_000 }).toBe(409);
      await resaveOk;
      expect(resavedPatchOk).toBe(true);

      // 6. Post-RPC moves must stay intact (never reverted to Second guest, 14:04 / disabled Send)
      expect(await getPartIds(widget)).toEqual(['tools', 'prices', 'pitches', 'rules', 'message']);
      await expect(widget.getByTestId('lab-part-pitches')).toContainText('23');
      await expect(widget.getByTestId('lab-part-pitches')).not.toContainText('22');
      await expect(widget.getByTestId('lab-sent-line')).toHaveCount(0);
      await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
      await expect(widget.getByTestId('lab-act-button')).toBeEnabled();

      // 7. Clicking Send sends First guest, 14:02 for the preserved order
      await page.waitForTimeout(550);
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
        timeout: 10_000,
      });
    } finally {
      releaseFirstPatch();
      await page.unroute('**/api/a2ui/surfaces/*/state', patchHandler);
    }
  });

  test('double-click debounce sends only one RPC per press (#145)', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_170_dbl_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep4(page);

    let rpcCount = 0;
    const onRequest = (req: { method: () => string; url: () => string }) => {
      if (req.method() === 'POST' && req.url().includes('/api/a2ui/rpc')) {
        rpcCount += 1;
      }
    };
    page.on('request', onRequest);

    try {
      await widget.getByTestId('lab-act-button').dblclick();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
        timeout: 10_000,
      });
      expect(rpcCount).toBe(1);

      await page.waitForTimeout(600);
      expect(rpcCount).toBe(1);
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE);

      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
        timeout: 10_000,
      });
      expect(rpcCount).toBe(2);
    } finally {
      page.off('request', onRequest);
    }
  });

  test('desktop heights <= 1,140 px and visible-together check at 1512x850 and 1728x990 @desktop-only', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const viewports = [
      { width: 1512, height: 850 },
      { width: 1728, height: 990 },
    ] as const;

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await authenticateLearner(page, `wos_170_layout_${vp.width}_${Date.now()}`);
      const widget = await openStep4(page);

      const assertHeightAndNoCodeScroll = async (stateLabel: string) => {
        const box = await widget.boundingBox();
        expect(box, `${stateLabel} boundingBox at ${vp.width}x${vp.height}`).not.toBeNull();
        expect(
          box!.height,
          `${stateLabel} widget height (${box!.height}) at ${vp.width}x${vp.height}`
        ).toBeLessThanOrEqual(1140);

        const codeMetrics = await widget
          .getByTestId('lab-program-sends')
          .locator('[data-code-block="true"]')
          .evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
        expect(
          codeMetrics.scrollHeight,
          `${stateLabel} code box scrollHeight at ${vp.width}x${vp.height}`
        ).toBeLessThanOrEqual(codeMetrics.clientHeight + 2);
      };

      const assertProgramAndActVisibleTogether = async (stateLabel: string) => {
        const result = await page.evaluate(() => {
          const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
          const prog = document.querySelector<HTMLElement>('[data-testid="lab-program-sends"]');
          const btn = document.querySelector<HTMLElement>('[data-testid="lab-act-button"]');
          if (!pane || !prog || !btn) return null;

          const paneRectBefore = pane.getBoundingClientRect();
          const progRectBefore = prog.getBoundingClientRect();
          const btnRectBefore = btn.getBoundingClientRect();
          const combinedHeight = btnRectBefore.bottom - progRectBefore.top;
          const paneClientHeight = pane.clientHeight;

          pane.scrollTop = Math.max(0, pane.scrollTop + (progRectBefore.top - paneRectBefore.top) - 12);

          const paneRect = pane.getBoundingClientRect();
          const progRect = prog.getBoundingClientRect();
          const btnRect = btn.getBoundingClientRect();
          return {
            paneClientHeight,
            combinedHeight,
            bothInBounds:
              progRect.top >= paneRect.top - 4 &&
              progRect.bottom <= paneRect.bottom + 4 &&
              btnRect.top >= paneRect.top - 4 &&
              btnRect.bottom <= paneRect.bottom + 4,
          };
        });
        expect(result, `${stateLabel} visible-together metrics`).not.toBeNull();
        expect(
          result!.combinedHeight,
          `${stateLabel} combined program+button height at ${vp.width}x${vp.height}`
        ).toBeLessThanOrEqual(result!.paneClientHeight);
        expect(
          result!.bothInBounds,
          `${stateLabel} program+button simultaneously in pane at ${vp.width}x${vp.height}`
        ).toBe(true);
      };

      // 1. Open state
      await assertHeightAndNoCodeScroll('open');

      // 2. After Send 1 — check height, no code scroll, and button + reply visible together
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
        timeout: 10_000,
      });
      await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();
      await assertHeightAndNoCodeScroll('send1');

      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const pane = document.querySelector<HTMLElement>(
                '[data-testid="lesson-teaching-pane"]'
              );
              const btn = document.querySelector<HTMLElement>('[data-testid="lab-act-button"]');
              const reply = document.querySelector<HTMLElement>(
                '[data-testid="lab-claude-replies"]'
              );
              if (!pane || !btn || !reply) return false;
              const pr = pane.getBoundingClientRect();
              const br = btn.getBoundingClientRect();
              const rr = reply.getBoundingClientRect();
              return (
                br.top >= pr.top - 4 &&
                br.bottom <= pr.bottom + 4 &&
                rr.top >= pr.top - 4 &&
                rr.bottom <= pr.bottom + 4
              );
            }),
          { timeout: 3_000 }
        )
        .toBe(true);

      // 3. After Send 2 suboptimal ([pitches, rules, prices])
      await page.waitForTimeout(550);
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
        timeout: 10_000,
      });
      await expect(widget).toContainText('Read from cache');
      await expect(widget).toContainText('Read again');
      await assertHeightAndNoCodeScroll('send2-suboptimal');
      await assertProgramAndActVisibleTogether('send2-suboptimal');

      // 4. After moving a part post-Send-2
      await widget.getByTestId('lab-part-rules').getByTestId('lab-move-up').click();
      await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
      await assertHeightAndNoCodeScroll('post-send2-move');

      // 5. After Send 2 optimal ([rules, prices, pitches] with closing sentences)
      await widget.getByTestId('lab-part-prices').getByTestId('lab-move-up').click();
      await expect
        .poll(() => getPartIds(widget))
        .toEqual(['tools', 'rules', 'prices', 'pitches', 'message']);
      await page.waitForTimeout(550);
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(FIRST_SENT_LINE, {
        timeout: 10_000,
      });
      await page.waitForTimeout(550);
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-sent-line')).toHaveText(SECOND_SENT_LINE, {
        timeout: 10_000,
      });
      await expect(widget).toContainText(CLOSING_TEXT);
      await assertHeightAndNoCodeScroll('send2-optimal');
      await assertProgramAndActVisibleTogether('send2-optimal');
    }
  });
});
