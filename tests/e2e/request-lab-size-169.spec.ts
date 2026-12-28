import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test_169';

const E2E_169_RELEASE_PREFIX = 'rel-e2e-169-request-lab-size';
const E2E_169_NAMESPACE = 'ns-e2e-169-request-lab-size';
const LAPTOP_VIEWPORTS = [
  { width: 1512, height: 850 },
  { width: 1728, height: 990 },
] as const;

async function createPublicLessonsFixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-169-'));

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
      version_label: `${prodManifest.version_label}-e2e-169`,
      pinecone_namespace: E2E_169_NAMESPACE,
      corpus_version: prodManifest.corpus_version ?? '2026-12-28',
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
          approved_by: 'e2e-169@introspect.test',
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

async function configureTutorAdapter(page: Page, replies: Array<Record<string, unknown>>): Promise<void> {
  const status = await page.evaluate(
    async ({ namespace, adapterReplies }) => {
      const res = await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          quotaOverride: { maxStartsPerMinute: 60, maxLogicalTurnsPer24h: 100 },
          replies: adapterReplies,
        }),
      });
      return res.status;
    },
    { namespace: E2E_169_NAMESPACE, adapterReplies: replies }
  );
  expect(status).toBe(200);
}

async function readProgramSendPartIds(widget: Locator): Promise<string[]> {
  return widget
    .getByTestId('lab-program-sends')
    .locator('[data-testid^="lab-part-"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));
}

async function assertNoProgramSendsOverflow(widget: Locator, label: string): Promise<void> {
  const metrics = await widget
    .getByTestId('lab-program-sends')
    .locator('[data-code-block="true"]')
    .evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
  expect(
    metrics.scrollHeight,
    `${label}: lab-program-sends scrolled vertically (${metrics.scrollHeight} > ${metrics.clientHeight})`
  ).toBeLessThanOrEqual(metrics.clientHeight + 2);
}

test.describe('Ticket #169 — Request Lab size form (Lesson 5.1.1 Steps 1–3)', () => {
  test.describe.configure({ mode: 'serial' });

  let fixtureCleanup: (() => Promise<void>) | null = null;
  let activeReleaseId = '';

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    const fixture = await createPublicLessonsFixture();
    fixtureCleanup = fixture.cleanup;
    activeReleaseId = `${E2E_169_RELEASE_PREFIX}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId: activeReleaseId,
      namespace: E2E_169_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-169',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: activeReleaseId,
      namespace: E2E_169_NAMESPACE,
      actor: 'e2e-169',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) await fixtureCleanup();
  });

  test('1. mouse flow across Steps 1, 2, and 3 including addedParts, part reordering, Reset, and Ask about this', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_169_mouse_${testInfo.project.name}_${Date.now()}`);
    await configureTutorAdapter(page, [
      {
        matchUserText: 'Explain this reply from Claude.',
        content:
          'All fifty tools filled about a quarter of the window, making it easier for Claude to pick a similar pool check-in tool.',
        finishReason: 'stop',
      },
    ]);

    // -------------------------------------------------------------------------
    // Step 1: Tools in the request (16 combinations, 2,000 -> 52,000)
    // -------------------------------------------------------------------------
    await page.goto('/lessons/topic-5-1-lesson-1?step=1');
    const widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    await expect(widget.getByTestId('lab-goal')).toHaveText('Check in a guest');
    await expect(widget.getByTestId('lab-tick-arrival')).toBeChecked();
    await expect(widget.getByTestId('lab-tick-pool')).toBeChecked();
    await expect(widget.getByTestId('lab-tick-kiosk')).toBeChecked();
    await expect(widget.getByTestId('lab-tick-repair')).toBeChecked();

    const sizeLine = widget.getByTestId('lab-size-line');
    await expect(sizeLine).toContainText('About 52,000 of 200,000 tokens');
    await expect(sizeLine.locator('[role="progressbar"]')).toHaveAttribute('aria-valuenow', '52000');

    expect(await readProgramSendPartIds(widget)).toEqual([
      'lab-part-tools',
      'lab-part-rules',
      'lab-part-guest',
    ]);
    await expect(widget.getByTestId('lab-part-tools')).toContainText('about 50,000');
    await expect(widget.getByTestId('lab-part-rules')).toContainText('about 1,900');
    await expect(widget.getByTestId('lab-part-guest')).toContainText('about 100');
    if (!isMobile) {
      await assertNoProgramSendsOverflow(widget, 'Step 1 open');
    }

    await expect(widget).not.toContainText(/Request Lab|What-if Lab/i);
    await expect(widget).not.toContainText(/\b\d+\s+messages?\b/i);
    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
    await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);

    // Send with all 50 tools -> wrong pool_guest_checkin reply
    const sendBtn = widget.getByTestId('lab-act-button');
    await sendBtn.click();
    const replyBox = widget.getByTestId('lab-claude-replies');
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(replyBox).toContainText('Example reply');
    await expect(replyBox).toContainText('pool_guest_checkin');
    await expect(widget).toContainText(/pool check-in tool/i);
    await expect(widget).toContainText(/can happen/i);
    await expect(widget.getByTestId('lab-ask-button')).toBeVisible();

    // Ask about this sends prompt to Tutor (and keeps focus on desktop)
    await widget.getByTestId('lab-ask-button').click();
    if (isMobile) {
      const sheet = page.getByTestId('tutor-sheet');
      await expect(sheet).toBeVisible({ timeout: 10_000 });
      await expect(sheet).toContainText('All fifty tools filled about a quarter of the window', {
        timeout: 15_000,
      });
      await page.getByTestId('tutor-sheet-close').click();
      await expect(sheet).toBeHidden({ timeout: 10_000 });
    } else {
      await expect(page.getByTestId('workspace-tutor-pane')).toContainText(
        'All fifty tools filled about a quarter of the window',
        { timeout: 15_000 }
      );
      const activeTestId = await page.evaluate(
        () => document.activeElement?.getAttribute('data-testid') ?? null
      );
      expect(activeTestId).toBe('lab-ask-button');
    }

    // Untick 15 pool tools -> size drops immediately to 37,000, reply disappears
    await widget.getByTestId('lab-tick-pool').uncheck();
    await expect(sizeLine).toContainText('About 37,000 of 200,000 tokens');
    await expect(replyBox).toHaveCount(0);
    await expect(widget.getByTestId('lab-announcement')).toContainText(
      'About 37,000 of 200,000 tokens.'
    );

    // Wait past 500 ms same-action cooldown, then Send -> right arrival_guest_checkin tool
    await page.waitForTimeout(550);
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(replyBox).toContainText('arrival_guest_checkin');

    // Keep only 5 arrival tools -> 7,000 tokens
    await widget.getByTestId('lab-tick-kiosk').uncheck();
    await widget.getByTestId('lab-tick-repair').uncheck();
    await expect(sizeLine).toContainText('About 7,000 of 200,000 tokens');
    await expect(replyBox).toHaveCount(0);

    await page.waitForTimeout(550);
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(replyBox).toContainText('arrival_guest_checkin');
    await expect(widget).toContainText(/only the five arrival tools/i);

    // Untick 5 arrival tools -> 2,000 tokens, Tool definitions part omitted, cannot check in
    await widget.getByTestId('lab-tick-arrival').uncheck();
    await expect(sizeLine).toContainText('About 2,000 of 200,000 tokens');
    expect(await readProgramSendPartIds(widget)).toEqual(['lab-part-rules', 'lab-part-guest']);
    await expect(replyBox).toHaveCount(0);

    await page.waitForTimeout(550);
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(replyBox).toContainText("I don't have a pitch check-in tool");

    // Reset restores all 4 ticks, 52,000 tokens, and clears reply
    await widget.getByTestId('lab-reset-button').click();
    await expect(sizeLine).toContainText('About 52,000 of 200,000 tokens', { timeout: 10_000 });
    await expect(widget.getByTestId('lab-tick-arrival')).toBeChecked();
    await expect(widget.getByTestId('lab-tick-pool')).toBeChecked();
    await expect(widget.getByTestId('lab-tick-kiosk')).toBeChecked();
    await expect(widget.getByTestId('lab-tick-repair')).toBeChecked();
    await expect(replyBox).toHaveCount(0);

    // -------------------------------------------------------------------------
    // Step 2: Guides in the request (C1 fire rule + C2 tools when guides: index)
    // -------------------------------------------------------------------------
    await page.goto('/lessons/topic-5-1-lesson-1?step=2');
    await expect(widget.getByTestId('lab-goal')).toHaveText(
      'Answer a guest who asks what they may bring',
      { timeout: 20_000 }
    );
    await expect(widget.getByTestId('lab-option-all').locator('input')).toBeChecked();
    await expect(widget.getByTestId('lab-option-tent').locator('input')).toBeChecked();
    await expect(sizeLine).toContainText('About 41,600 of 200,000 tokens');
    expect(await readProgramSendPartIds(widget)).toEqual([
      'lab-part-core_rules',
      'lab-part-all_guides',
      'lab-part-guest_tent',
    ]);

    // Switch to A short index -> 2,600 tokens, tools + guide_index appear (4 parts)
    await widget.getByTestId('lab-option-index').click();
    await expect(sizeLine).toContainText('About 2,600 of 200,000 tokens');
    expect(await readProgramSendPartIds(widget)).toEqual([
      'lab-part-tools',
      'lab-part-core_rules',
      'lab-part-guide_index',
      'lab-part-guest_tent',
    ]);

    // Send with index + tent -> stays 2,600, no guide fetched
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(sizeLine).toContainText('About 2,600 of 200,000 tokens');
    await expect(widget.getByTestId('lab-part-guide_call')).toHaveCount(0);
    await expect(widget.getByTestId('lab-part-guide_text')).toHaveCount(0);
    await expect(replyBox).toContainText('one tent per pitch');

    // Switch to A gas heater + Send -> grows by +3,500 to 6,100 with 2 added parts
    await widget.getByTestId('lab-option-heater').click();
    await expect(replyBox).toHaveCount(0);
    await expect(sizeLine).toContainText('About 2,600 of 200,000 tokens');

    await page.waitForTimeout(550);
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(sizeLine).toContainText('About 6,100 of 200,000 tokens');
    expect(await readProgramSendPartIds(widget)).toEqual([
      'lab-part-tools',
      'lab-part-core_rules',
      'lab-part-guide_index',
      'lab-part-guest_heater',
      'lab-part-guide_call',
      'lab-part-guide_text',
    ]);
    await expect(widget.getByTestId('lab-part-guide_call')).toContainText('about 100');
    await expect(widget.getByTestId('lab-part-guide_text')).toContainText('about 3,400');
    await expect(replyBox).toContainText(/pine-wood fire risk|fire risk/i);
    await expect(replyBox).toContainText(/electric heaters/i);
    await expect(replyBox).not.toContainText(/awning/i);
    await expect(widget).toContainText(/3,500/);
    await expect(widget).toContainText(/fire rule/i);
    if (!isMobile) {
      await assertNoProgramSendsOverflow(widget, 'Step 2 index+heater post-Send');
    }

    // Switch to No guides -> 2 added parts + tools vanish immediately (1,600 tokens)
    await widget.getByTestId('lab-option-none').click();
    await expect(sizeLine).toContainText('About 1,600 of 200,000 tokens');
    await expect(widget.getByTestId('lab-part-guide_call')).toHaveCount(0);
    await expect(widget.getByTestId('lab-part-guide_text')).toHaveCount(0);
    await expect(widget.getByTestId('lab-part-tools')).toHaveCount(0);
    await expect(replyBox).toHaveCount(0);
    expect(await readProgramSendPartIds(widget)).toEqual([
      'lab-part-core_rules',
      'lab-part-guest_heater',
    ]);

    await page.waitForTimeout(550);
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(replyBox).toContainText(/generally fine outdoors/i);
    await expect(replyBox).not.toContainText(/inside a tent awning/i);
    await expect(widget).toContainText(/wrong for this campsite/i);

    // -------------------------------------------------------------------------
    // Step 3: Fields of each pitch & condition placement (C6 right_edges)
    // -------------------------------------------------------------------------
    await page.goto('/lessons/topic-5-1-lesson-1?step=3');
    await expect(widget.getByTestId('lab-goal')).toHaveText('Offer a pitch that suits the guest', {
      timeout: 20_000,
    });
    await expect(sizeLine).toContainText('About 37,600 of 200,000 tokens');
    expect(await readProgramSendPartIds(widget)).toEqual([
      'lab-part-rules',
      'lab-part-lookup_meadow',
      'lab-part-note_middle',
      'lab-part-lookup_woods',
      'lab-part-lookup_lakeside',
    ]);

    // Send as opened -> misses small children, offers lakeside L-04
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(replyBox).toContainText('L-04');
    await expect(widget).toContainText(/missed more often/i);
    await expect(widget).toContainText(/not always/i);

    // Move condition At the start -> note_first moves before lookup_meadow, Send gives safe M-12
    await widget.getByTestId('lab-option-first').click();
    await expect(replyBox).toHaveCount(0);
    expect(await readProgramSendPartIds(widget)).toEqual([
      'lab-part-rules',
      'lab-part-note_first',
      'lab-part-lookup_meadow',
      'lab-part-lookup_woods',
      'lab-part-lookup_lakeside',
    ]);

    await page.waitForTimeout(550);
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(replyBox).toContainText('M-12');
    await expect(widget).toContainText(/placing key facts at the start or end helps in a long request/i);

    // Move condition At the end -> note_last sits after all 3 lookups
    await widget.getByTestId('lab-option-last').click();
    await expect(replyBox).toHaveCount(0);
    expect(await readProgramSendPartIds(widget)).toEqual([
      'lab-part-rules',
      'lab-part-lookup_meadow',
      'lab-part-lookup_woods',
      'lab-part-lookup_lakeside',
      'lab-part-note_last',
    ]);

    // Return to In the middle and untick Everything else -> 12,100 tokens -> safe M-12 (notes Name and photos cost)
    await widget.getByTestId('lab-option-middle').click();
    await widget.getByTestId('lab-tick-extra').uncheck();
    await expect(sizeLine).toContainText('About 12,100 of 200,000 tokens');

    await page.waitForTimeout(550);
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(replyBox).toContainText('M-12');
    await expect(widget).toContainText(/Name and photos/i);
    await expect(widget).toContainText(/about 6,000 tokens/i);

    // Untick Name and photos -> 6,100 tokens -> lean safe M-12 without extra photo overhead note
    await widget.getByTestId('lab-tick-photos').uncheck();
    await expect(sizeLine).toContainText('About 6,100 of 200,000 tokens');

    await page.waitForTimeout(550);
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(replyBox).toContainText('M-12');
    await expect(widget).not.toContainText(/6,000 tokens/i);

    // Untick Size, power and distance to the lake -> 3,100 tokens -> cannot tell
    await widget.getByTestId('lab-tick-essentials').uncheck();
    await expect(sizeLine).toContainText('About 3,100 of 200,000 tokens');

    await page.waitForTimeout(550);
    await sendBtn.click();
    await expect(replyBox).toBeVisible({ timeout: 10_000 });
    await expect(replyBox).toContainText("I can't tell which pitches");
  });

  test('2. keyboard navigation, focus management, and polite screen-reader announcements', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_169_kbd_${testInfo.project.name}_${Date.now()}`);

    // Step 1: tick Space toggle, Enter on Send keeps focus, Enter on Reset focuses first control
    await page.goto('/lessons/topic-5-1-lesson-1?step=1');
    const widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    const poolTick = widget.getByTestId('lab-tick-pool');
    await poolTick.focus();
    await page.keyboard.press('Space');
    await expect(poolTick).not.toBeChecked();
    await expect(widget.getByTestId('lab-size-line')).toContainText(
      'About 37,000 of 200,000 tokens'
    );
    await expect(
      widget.getByTestId('lab-size-line').locator('[role="progressbar"]')
    ).toHaveAttribute('aria-valuetext', 'About 37,000 of 200,000 tokens');
    await expect(widget.getByTestId('lab-announcement')).toContainText(
      'About 37,000 of 200,000 tokens.'
    );

    const sendBtn = widget.getByTestId('lab-act-button');
    await sendBtn.focus();
    await page.keyboard.press('Enter');
    await expect(widget.getByTestId('lab-claude-replies')).toBeVisible({ timeout: 10_000 });
    await expect(widget.getByTestId('lab-announcement')).toContainText('Claude replies.');
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? 'NONE')
      )
      .toBe('lab-act-button');

    const resetBtn = widget.getByTestId('lab-reset-button');
    await resetBtn.focus();
    await page.keyboard.press('Enter');
    await expect(widget.getByTestId('lab-size-line')).toContainText(
      'About 52,000 of 200,000 tokens',
      { timeout: 10_000 }
    );
    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
    await expect(widget.getByTestId('lab-announcement')).toContainText(
      'Reset. About 52,000 of 200,000 tokens.'
    );
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? 'NONE')
      )
      .toBe('lab-tick-arrival');

    // Step 2: ArrowRight switches option cards and Send with addedParts announces BOTH size & reply
    await page.goto('/lessons/topic-5-1-lesson-1?step=2');
    await expect(widget.getByTestId('lab-goal')).toHaveText(
      'Answer a guest who asks what they may bring',
      { timeout: 20_000 }
    );

    const allRadio = widget.getByTestId('lab-option-all').locator('input[type="radio"]');
    await allRadio.focus();
    await page.keyboard.press('ArrowRight');
    await expect(widget.getByTestId('lab-option-index').locator('input[type="radio"]')).toBeChecked();
    await expect(widget.getByTestId('lab-size-line')).toContainText(
      'About 2,600 of 200,000 tokens'
    );
    await expect(widget.getByTestId('lab-announcement')).toContainText(
      'About 2,600 of 200,000 tokens.'
    );

    const tentRadio = widget.getByTestId('lab-option-tent').locator('input[type="radio"]');
    await tentRadio.focus();
    await page.keyboard.press('ArrowRight');
    await expect(widget.getByTestId('lab-option-heater').locator('input[type="radio"]')).toBeChecked();

    await sendBtn.focus();
    await page.keyboard.press('Enter');
    await expect(widget.getByTestId('lab-claude-replies')).toBeVisible({ timeout: 10_000 });
    await expect(widget.getByTestId('lab-announcement')).toContainText(
      'About 6,100 of 200,000 tokens. Claude replies.'
    );
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? 'NONE')
      )
      .toBe('lab-act-button');
  });

  test('3. reload persistence preserves Step 2 post-Send addedParts and Step 1 unsent draft changes', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_169_reload_${testInfo.project.name}_${Date.now()}`);

    // Step 2 post-Send (index + heater = 6,100 + 2 added parts + reply) survives reload
    await page.goto('/lessons/topic-5-1-lesson-1?step=2');
    const widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    await widget.getByTestId('lab-option-index').click();
    await widget.getByTestId('lab-option-heater').click();
    await widget.getByTestId('lab-act-button').click();
    await expect(widget.getByTestId('lab-size-line')).toContainText(
      'About 6,100 of 200,000 tokens',
      { timeout: 10_000 }
    );
    await expect(widget.getByTestId('lab-part-guide_call')).toBeVisible();
    await expect(widget.getByTestId('lab-part-guide_text')).toBeVisible();
    await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();

    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-option-index').locator('input')).toBeChecked();
    await expect(widget.getByTestId('lab-option-heater').locator('input')).toBeChecked();
    await expect(widget.getByTestId('lab-size-line')).toContainText(
      'About 6,100 of 200,000 tokens'
    );
    await expect(widget.getByTestId('lab-part-guide_call')).toBeVisible();
    await expect(widget.getByTestId('lab-part-guide_text')).toBeVisible();
    await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();

    // Step 1 unsent draft change (450 ms PATCH save) survives reload with no reply
    await page.goto('/lessons/topic-5-1-lesson-1?step=1');
    await expect(widget.getByTestId('lab-goal')).toHaveText('Check in a guest', {
      timeout: 20_000,
    });
    const draftSaved = page.waitForResponse(
      (res) =>
        res.url().includes('/api/a2ui/surfaces/') &&
        res.request().method() === 'PATCH' &&
        res.status() === 200
    );
    await widget.getByTestId('lab-tick-pool').uncheck();
    await expect(widget.getByTestId('lab-size-line')).toContainText(
      'About 37,000 of 200,000 tokens'
    );
    await draftSaved;

    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-tick-pool')).not.toBeChecked();
    await expect(widget.getByTestId('lab-size-line')).toContainText(
      'About 37,000 of 200,000 tokens'
    );
    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
  });

  test('4. two-tab 409 conflict refreshes stale tab to newest state and keeps focus inside widget', async ({
    browser,
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const learnerUid = `wos_169_conflict_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerUid);

    const ctx2 = await browser.newContext({
      viewport: page.viewportSize() ?? { width: 1280, height: 800 },
    });
    const page2 = await ctx2.newPage();
    try {
      await authenticateLearner(page2, learnerUid);

      await page.goto('/lessons/topic-5-1-lesson-1?step=1');
      await page2.goto('/lessons/topic-5-1-lesson-1?step=1');

      const w1 = page.getByTestId('request-lab-widget');
      const w2 = page2.getByTestId('request-lab-widget');
      await expect(w1.getByTestId('lab-size-line')).toContainText(
        'About 52,000 of 200,000 tokens',
        { timeout: 20_000 }
      );
      await expect(w2.getByTestId('lab-size-line')).toContainText(
        'About 52,000 of 200,000 tokens',
        { timeout: 20_000 }
      );

      // Tab 2 unticks pool tools and Sends -> server actionCount advances 0 -> 1
      await w2.getByTestId('lab-tick-pool').uncheck();
      await w2.getByTestId('lab-act-button').click();
      await expect(w2.getByTestId('lab-claude-replies')).toContainText('arrival_guest_checkin', {
        timeout: 10_000,
      });

      // Tab 1 (still at actionCount 0) triggers Send via keyboard -> 409 refreshes to Tab 2's state
      const tab1Send = w1.getByTestId('lab-act-button');
      await tab1Send.focus();
      await page.keyboard.press('Enter');

      const errorAlert = w1.getByTestId('lab-error');
      await expect(errorAlert).toBeVisible({ timeout: 10_000 });
      await expect(errorAlert).toContainText(
        'You changed this in another tab. This is the newest version.'
      );
      await expect(errorAlert).not.toContainText('Details');

      await expect(w1.getByTestId('lab-tick-pool')).not.toBeChecked({ timeout: 10_000 });
      await expect(w1.getByTestId('lab-size-line')).toContainText('About 37,000 of 200,000 tokens');
      await expect(w1.getByTestId('lab-claude-replies')).toContainText('arrival_guest_checkin');

      // Focus stays on a usable enabled control inside request-lab-widget (never BODY)
      await expect
        .poll(() =>
          page.evaluate(() => {
            const el = document.activeElement as HTMLElement | null;
            if (!el || el.tagName === 'BODY') return { ok: false, tag: el?.tagName ?? 'NONE' };
            const inside = Boolean(el.closest('[data-testid="request-lab-widget"]'));
            const disabled = el.matches(':disabled');
            return { ok: inside && !disabled, tag: el.tagName };
          })
        )
        .toEqual(expect.objectContaining({ ok: true }));
    } finally {
      await ctx2.close();
    }
  });

  test('5. lost request and lost reply recover cleanly without duplicate POST (#151)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_169_lost_${testInfo.project.name}_${Date.now()}`);

    await page.goto('/lessons/topic-5-1-lesson-1?step=1');
    const widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    const sendBtn = widget.getByTestId('lab-act-button');
    const replyBox = widget.getByTestId('lab-claude-replies');
    const errorAlert = widget.getByTestId('lab-error');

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
      // 1. Drop request before it reaches server
      await sendBtn.click();
      await expect(errorAlert).toBeVisible({ timeout: 10_000 });
      await expect(errorAlert).toContainText('No answer from the server. Press the button again.');
      await expect(errorAlert).not.toContainText('Details');
      await expect(errorAlert).not.toContainText(/Failed to fetch|Load failed|NetworkError/i);
      await expect(replyBox).toHaveCount(0);

      // Retry succeeds and renders reply
      await page.waitForTimeout(550);
      await sendBtn.click();
      await expect(replyBox).toBeVisible({ timeout: 10_000 });
      await expect(replyBox).toContainText('pool_guest_checkin');
      await expect(errorAlert).toHaveCount(0);

      // 2. Change control and drop ONLY the reply (server executes and persists lastSubmissionId)
      await widget.getByTestId('lab-tick-pool').uncheck();
      await expect(replyBox).toHaveCount(0);
      const rpcCountBeforeDropReply = rpcCount;
      rpcMode = 'drop_reply';

      await page.waitForTimeout(550);
      await sendBtn.click();
      await expect(errorAlert).toBeVisible({ timeout: 10_000 });
      await expect(errorAlert).toContainText('No answer from the server. Press the button again.');
      expect(rpcCount).toBe(rpcCountBeforeDropReply + 1);
      await expect(replyBox).toHaveCount(0);

      // Next press checks GET /api/lesson/session first and recovers saved reply with ZERO second POST
      await page.waitForTimeout(550);
      await sendBtn.click();
      await expect(replyBox).toBeVisible({ timeout: 10_000 });
      await expect(replyBox).toContainText('arrival_guest_checkin');
      await expect(errorAlert).toHaveCount(0);
      expect(rpcCount).toBe(rpcCountBeforeDropReply + 1);
    } finally {
      await page.unroute('**/api/a2ui/rpc', rpcHandler);
    }
  });

  test('6. double-click debounce sends only one POST within 500 ms cooldown (#145)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_169_dbl_${testInfo.project.name}_${Date.now()}`);

    await page.goto('/lessons/topic-5-1-lesson-1?step=1');
    const widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    let rpcCount = 0;
    const countHandler = async (route: Route) => {
      if (route.request().method() === 'POST') {
        rpcCount += 1;
      }
      await route.continue();
    };
    await page.route('**/api/a2ui/rpc', countHandler);

    try {
      const sendBtn = widget.getByTestId('lab-act-button');
      await sendBtn.scrollIntoViewIfNeeded();
      const box = await sendBtn.boundingBox();
      expect(box).not.toBeNull();
      const cx = box!.x + box!.width / 2;
      const cy = box!.y + box!.height / 2;

      // Rapid double click < 100 ms apart -> exactly 1 POST fires
      await page.mouse.click(cx, cy);
      await page.waitForTimeout(60);
      await page.mouse.click(cx, cy);

      await expect(widget.getByTestId('lab-claude-replies')).toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(150);
      expect(rpcCount).toBe(1);

      // After waiting past 500 ms cooldown and changing a control, a second Send fires cleanly
      await page.waitForTimeout(550);
      await widget.getByTestId('lab-tick-pool').uncheck();
      await sendBtn.click();
      await expect(widget.getByTestId('lab-claude-replies')).toContainText('arrival_guest_checkin', {
        timeout: 10_000,
      });
      expect(rpcCount).toBe(2);
    } finally {
      await page.unroute('**/api/a2ui/rpc', countHandler);
    }
  });

  test('7. desktop layout at 1512x850 and 1728x990 keeps heights <= 1,140 px, parts non-scrolling, and controls+size / button+reply visible together', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name.includes('mobile'),
      'Desktop laptop viewport height and visible-together checks run on desktop-chrome'
    );
    test.setTimeout(120_000);
    await authenticateLearner(page, `wos_169_layout_${Date.now()}`);

    const assertWidgetHeight = async (label: string) => {
      const box = await page.getByTestId('request-lab-widget').boundingBox();
      expect(box, `${label}: widget boundingBox missing`).not.toBeNull();
      expect(box!.height, `${label}: height ${box!.height} exceeded 1140 px`).toBeLessThanOrEqual(
        1_140
      );
    };

    const assertControlsAndSizeVisibleTogether = async (label: string) => {
      // Bring goal line into view as when reading the widget, then assert all controls + size line fit together in the pane
      await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
        const goal = document.querySelector<HTMLElement>('[data-testid="lab-goal"]');
        if (!pane || !goal) return;
        const paneRect = pane.getBoundingClientRect();
        const goalRect = goal.getBoundingClientRect();
        if (goalRect.top < paneRect.top || goalRect.bottom > paneRect.bottom) {
          pane.scrollTop += goalRect.top - paneRect.top - 12;
        }
      });

      const geometry = await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
        const controls = [...document.querySelectorAll<HTMLElement>('[data-testid^="lab-control-"]')];
        const sizeEl = document.querySelector<HTMLElement>('[data-testid="lab-size-line"]');
        if (!pane || controls.length === 0 || !sizeEl) return null;
        const paneRect = pane.getBoundingClientRect();
        const controlsTop = Math.min(...controls.map((c) => c.getBoundingClientRect().top));
        const sizeRect = sizeEl.getBoundingClientRect();
        return {
          paneTop: paneRect.top,
          paneBottom: paneRect.bottom,
          paneHeight: paneRect.height,
          controlsTop,
          sizeBottom: sizeRect.bottom,
          combinedSpan: sizeRect.bottom - controlsTop,
        };
      });

      expect(geometry, `${label}: missing layout elements`).not.toBeNull();
      expect(
        geometry!.combinedSpan,
        `${label}: controls + size line span (${geometry!.combinedSpan}px) exceeds pane height (${geometry!.paneHeight}px)`
      ).toBeLessThanOrEqual(geometry!.paneHeight);
      // Scroll slightly if needed so controlsTop starts inside pane; both must fit inside pane simultaneously
      if (geometry!.sizeBottom > geometry!.paneBottom + 2) {
        await page.evaluate(() => {
          const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
          const firstControl = document.querySelector<HTMLElement>('[data-testid^="lab-control-"]');
          if (!pane || !firstControl) return;
          pane.scrollTop += firstControl.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12;
        });
      }
      const after = await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
        const controls = [...document.querySelectorAll<HTMLElement>('[data-testid^="lab-control-"]')];
        const sizeEl = document.querySelector<HTMLElement>('[data-testid="lab-size-line"]');
        if (!pane || controls.length === 0 || !sizeEl) return null;
        const paneRect = pane.getBoundingClientRect();
        return {
          paneTop: paneRect.top,
          paneBottom: paneRect.bottom,
          controlsTop: Math.min(...controls.map((c) => c.getBoundingClientRect().top)),
          sizeBottom: sizeEl.getBoundingClientRect().bottom,
        };
      });
      expect(after!.controlsTop, `${label}: controls top clipped above pane`).toBeGreaterThanOrEqual(
        after!.paneTop - 2
      );
      expect(after!.sizeBottom, `${label}: size line clipped below pane`).toBeLessThanOrEqual(
        after!.paneBottom + 2
      );
    };

    const assertButtonAndReplyVisibleTogether = async (label: string) => {
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const pane = document.querySelector<HTMLElement>('[data-testid="lesson-teaching-pane"]');
              const btn = document.querySelector<HTMLElement>('[data-testid="lab-act-button"]');
              const reply = document.querySelector<HTMLElement>('[data-testid="lab-claude-replies"]');
              if (!pane || !btn || !reply) return false;
              const paneRect = pane.getBoundingClientRect();
              const btnRect = btn.getBoundingClientRect();
              const replyRect = reply.getBoundingClientRect();
              return btnRect.top >= paneRect.top - 2 && replyRect.bottom <= paneRect.bottom + 2;
            }),
          { message: `${label}: Send button and Claude replies box were not visible together`, timeout: 3_000 }
        )
        .toBe(true);
    };

    for (const vp of LAPTOP_VIEWPORTS) {
      await page.setViewportSize(vp);
      const vpTag = `${vp.width}x${vp.height}`;

      // Step 1
      await page.goto('/lessons/topic-5-1-lesson-1?step=1');
      const widget = page.getByTestId('request-lab-widget');
      await expect(widget.getByTestId('lab-goal')).toHaveText('Check in a guest', {
        timeout: 20_000,
      });
      // Reset in case previous viewport left a reply open
      if ((await widget.getByTestId('lab-claude-replies').count()) > 0) {
        await widget.getByTestId('lab-reset-button').click();
        await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
      }
      await assertWidgetHeight(`${vpTag} Step 1 open`);
      await assertNoProgramSendsOverflow(widget, `${vpTag} Step 1 open`);
      await assertControlsAndSizeVisibleTogether(`${vpTag} Step 1 open`);

      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-claude-replies')).toBeVisible({ timeout: 10_000 });
      await assertWidgetHeight(`${vpTag} Step 1 post-Send`);
      await assertNoProgramSendsOverflow(widget, `${vpTag} Step 1 post-Send`);
      await assertButtonAndReplyVisibleTogether(`${vpTag} Step 1 post-Send`);

      // Step 2 (initial + index/heater with 2 added parts)
      await page.goto('/lessons/topic-5-1-lesson-1?step=2');
      await expect(widget.getByTestId('lab-goal')).toHaveText(
        'Answer a guest who asks what they may bring',
        { timeout: 20_000 }
      );
      if ((await widget.getByTestId('lab-claude-replies').count()) > 0) {
        await widget.getByTestId('lab-reset-button').click();
        await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
      }
      await assertWidgetHeight(`${vpTag} Step 2 open`);
      await assertNoProgramSendsOverflow(widget, `${vpTag} Step 2 open`);
      await assertControlsAndSizeVisibleTogether(`${vpTag} Step 2 open`);

      await widget.getByTestId('lab-option-index').click();
      await widget.getByTestId('lab-option-heater').click();
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-part-guide_text')).toBeVisible({ timeout: 10_000 });
      await assertWidgetHeight(`${vpTag} Step 2 index+heater post-Send`);
      await assertNoProgramSendsOverflow(widget, `${vpTag} Step 2 index+heater post-Send`);
      await assertButtonAndReplyVisibleTogether(`${vpTag} Step 2 index+heater post-Send`);

      // #29: Step 2 index+heater post-Send must stay <= 1,140 px even when lab-error is shown simultaneously.
      const abortNextRpc = async (route: Route) => {
        if (route.request().method() === 'POST') {
          await route.abort('failed');
          return;
        }
        await route.continue();
      };
      await page.route('**/api/a2ui/rpc', abortNextRpc);
      try {
        await page.waitForTimeout(550);
        await widget.getByTestId('lab-act-button').click();
        await expect(widget.getByTestId('lab-error')).toBeVisible({ timeout: 10_000 });
        await expect(widget.getByTestId('lab-part-guide_text')).toBeVisible();
        await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();
        await assertWidgetHeight(`${vpTag} Step 2 index+heater post-Send + lab-error`);
      } finally {
        await page.unroute('**/api/a2ui/rpc', abortNextRpc);
      }

      // Step 3 (initial all-ticked + middle, then post-Send)
      await page.goto('/lessons/topic-5-1-lesson-1?step=3');
      await expect(widget.getByTestId('lab-goal')).toHaveText('Offer a pitch that suits the guest', {
        timeout: 20_000,
      });
      if ((await widget.getByTestId('lab-claude-replies').count()) > 0) {
        await widget.getByTestId('lab-reset-button').click();
        await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
      }
      await assertWidgetHeight(`${vpTag} Step 3 open`);
      await assertNoProgramSendsOverflow(widget, `${vpTag} Step 3 open`);
      await assertControlsAndSizeVisibleTogether(`${vpTag} Step 3 open`);

      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-claude-replies')).toBeVisible({ timeout: 10_000 });
      await assertWidgetHeight(`${vpTag} Step 3 post-Send`);
      await assertNoProgramSendsOverflow(widget, `${vpTag} Step 3 post-Send`);
      await assertButtonAndReplyVisibleTogether(`${vpTag} Step 3 post-Send`);
    }
  });
});
