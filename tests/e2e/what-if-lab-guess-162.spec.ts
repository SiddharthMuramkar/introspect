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

import { textContrast } from './helpers/text-contrast';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t162-what-if-guess-v1';
const E2E_NAMESPACE = 'ns-e2e-t162-what-if-guess-v1';

const STEP2_SURFACE_TESTID = 'lesson-surface-stage_asset_d1_t1_l1_stop_rule_lab';
const STEP4_SURFACE_TESTID = 'lesson-surface-stage_asset_d1_t1_l1_round_limit_lab';
const STEP2_IGNORES_CUTOFF_NOTE =
  "This rule never checks why the reply stopped, so 'When a reply is cut off' has no effect here.";

async function createLesson111Fixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-t162-'));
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
    approved_by: 'e2e-t162@introspect.test',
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

async function configureTutorAdapter(page: Page): Promise<void> {
  const status = await page.evaluate(async (namespace) => {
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
            matchUserText: 'Explain this result.',
            content:
              'Checking `stop_reason` handled all four replies, and resending `max_tokens` with a higher limit recovered both cut-offs [2].',
            finishReason: 'stop',
            delayMs: 20,
          },
        ],
      }),
    });
    return res.status;
  }, E2E_NAMESPACE);
  expect(status).toBe(200);
}

async function closeTutorIfMobile(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const sheet = page.getByTestId('tutor-sheet');
  if (await sheet.isVisible()) {
    await page.getByTestId('tutor-sheet-close').click();
    await expect(sheet).toHaveCount(0);
  }
}

async function openStepLab(page: Page, step: 2 | 4): Promise<Locator> {
  await page.goto(`/lessons/topic-1-1-lesson-1?step=${step}`);
  await expect(page.getByTestId('step-indicator')).toHaveText(`Step ${step} of 4`, {
    timeout: 20_000,
  });
  const surface = page.getByTestId(step === 2 ? STEP2_SURFACE_TESTID : STEP4_SURFACE_TESTID);
  await expect(surface).toBeVisible({ timeout: 20_000 });
  const widget = surface.getByTestId('what-if-lab-widget');
  await expect(widget).toBeVisible({ timeout: 20_000 });
  return widget;
}

async function clickRunAndWait(
  page: Page,
  widget: Locator,
  options?: { waitCooldown?: boolean }
): Promise<void> {
  if (options?.waitCooldown !== false) {
    // Respect useLab's 500 ms double-click cooldown (#145).
    await page.waitForTimeout(550);
  }
  const runBtn = widget.getByTestId('lab-act-button');
  await expect(runBtn).toBeEnabled();
  const rpcPromise = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      new URL(res.url()).pathname === '/api/a2ui/rpc' &&
      res.status() === 200,
    { timeout: 15_000 }
  );
  await runBtn.click();
  await rpcPromise;
  await expect(widget).not.toHaveAttribute('data-lab-busy', 'true', { timeout: 10_000 });
}

async function clickResetAndWait(page: Page, widget: Locator): Promise<void> {
  await page.waitForTimeout(550);
  const resetBtn = widget.getByTestId('lab-reset-button');
  await expect(resetBtn).toBeEnabled();
  const rpcPromise = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      new URL(res.url()).pathname === '/api/a2ui/rpc' &&
      res.status() === 200,
    { timeout: 15_000 }
  );
  await resetBtn.click();
  await rpcPromise;
  await expect(widget).not.toHaveAttribute('data-lab-busy', 'true', { timeout: 10_000 });
}

async function waitForDraftPatch200(page: Page, action: () => Promise<void>): Promise<void> {
  const patchPromise = page.waitForResponse(
    (res) =>
      res.request().method() === 'PATCH' &&
      new URL(res.url()).pathname.startsWith('/api/a2ui/surfaces/') &&
      res.status() === 200,
    { timeout: 10_000 }
  );
  await action();
  await patchPromise;
}

async function measureWidgetHeight(widget: Locator): Promise<number> {
  await widget.page().evaluate(async () => {
    await document.fonts.ready;
  });
  const box = await widget.boundingBox();
  expect(box).not.toBeNull();
  return Math.ceil(box!.height);
}

async function assertVisibleTogetherWithoutScrolling(
  page: Page,
  changedTestId: string,
  label: string
): Promise<void> {
  await expect
    .poll(
      async () =>
        page.evaluate((targetTestId) => {
          const pane = document.querySelector('[data-testid="lesson-teaching-pane"]');
          const changed = document.querySelector(`[data-testid="${targetTestId}"]`);
          const resultLine = document.querySelector('[data-testid="lab-result"] p');
          if (!pane || !changed || !resultLine) {
            return { ok: false, reason: 'missing element' };
          }
          const paneRect = pane.getBoundingClientRect();
          const changedRect = changed.getBoundingClientRect();
          const resultRect = resultLine.getBoundingClientRect();
          const changedInPane =
            changedRect.top >= paneRect.top - 1 && changedRect.bottom <= paneRect.bottom + 1;
          const resultInPane =
            resultRect.top >= paneRect.top - 1 && resultRect.bottom <= paneRect.bottom + 1;
          const changedInViewport =
            changedRect.top >= -1 && changedRect.bottom <= window.innerHeight + 1;
          const resultInViewport =
            resultRect.top >= -1 && resultRect.bottom <= window.innerHeight + 1;
          return {
            ok: changedInPane && resultInPane && changedInViewport && resultInViewport,
            paneTop: Math.round(paneRect.top),
            paneBottom: Math.round(paneRect.bottom),
            changedTop: Math.round(changedRect.top),
            changedBottom: Math.round(changedRect.bottom),
            resultTop: Math.round(resultRect.top),
            resultBottom: Math.round(resultRect.bottom),
            viewportHeight: window.innerHeight,
          };
        }, changedTestId),
      { timeout: 3_000, message: `Visible-together failed for ${label} (${changedTestId})` }
    )
    .toMatchObject({ ok: true });
}

test.describe('Ticket #162 — What-if Lab (guess_and_run) in Lesson 1.1.1 Steps 2 and 4', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createLesson111Fixture();
    fixtureCleanup = fixture.cleanup;
    const releaseId = `${E2E_RELEASE_ID}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t162',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t162',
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

  test('Step 2 mouse walkthrough: opening state, guess gate, Run again, selective Changed markers, goal reached, Ask about this, and Reset', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_162_s2_${testInfo.project.name}_${Date.now()}`);
    await configureTutorAdapter(page);

    const widget = await openStepLab(page, 2);

    // Internal kind names NEVER appear anywhere on screen
    const pageText = await page.locator('body').innerText();
    expect(pageText).not.toMatch(/What-if Lab/i);
    expect(pageText).not.toMatch(/Request Lab/i);

    // Opening state: goal unreached, 4 unmarked rows, Run disabled until guess picked, starting options checked
    const goal = widget.getByTestId('lab-goal');
    await expect(goal).toHaveText('Handle all four example replies the right way.');
    await expect(goal).not.toHaveAttribute('data-reached', 'true');
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);

    const rowFinished = widget.getByTestId('lab-row-finished');
    const rowToolWithText = widget.getByTestId('lab-row-tool_with_text');
    const rowCutoffText = widget.getByTestId('lab-row-cutoff_text');
    const rowCutoffTool = widget.getByTestId('lab-row-cutoff_tool');
    for (const row of [rowFinished, rowToolWithText, rowCutoffText, rowCutoffTool]) {
      await expect(row).toBeVisible();
      await expect(row).not.toHaveAttribute('data-right', /.+/);
    }

    await expect(widget.getByTestId('lab-option-done').locator('input')).toBeChecked();
    await expect(widget.getByTestId('lab-option-show_final').locator('input')).toBeChecked();
    await expect(
      widget.getByTestId('lab-control-guess').locator('input[type="radio"]:checked')
    ).toHaveCount(0);
    await expect(widget.getByTestId('lab-act-button')).toHaveText('Run');
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await expect(widget.getByTestId('lab-reset-button')).toBeEnabled();

    // Run 1: has_text + show_final + guess "All 4" -> 1 of 4, guess banner, Ask about this visible, no Changed badges
    await widget.getByTestId('lab-option-has_text').click();
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await widget.getByTestId('lab-option-all_4').click();
    await expect(widget.getByTestId('lab-act-button')).toBeEnabled();

    await clickRunAndWait(page, widget, { waitCooldown: false });

    const result = widget.getByTestId('lab-result');
    await expect(result).toBeVisible();
    await expect(result).toHaveAttribute('data-tone', 'wrong');
    await expect(result).toContainText('You expected: All 4. It handled 1 of 4.');
    await expect(result).toContainText(STEP2_IGNORES_CUTOFF_NOTE);
    await expect(widget.getByTestId('lab-ask-button')).toBeVisible();
    await expect(widget.getByTestId('lab-ask-button')).toHaveText('Ask about this');
    await expect(
      widget.getByTestId('lab-control-guess').locator('input[type="radio"]:checked')
    ).toHaveCount(0);
    // After Run 1, guess is optional so Run stays enabled
    await expect(widget.getByTestId('lab-act-button')).toBeEnabled();

    await expect(rowFinished).toHaveAttribute('data-right', 'true');
    await expect(rowToolWithText).toHaveAttribute('data-right', 'false');
    await expect(rowCutoffText).toHaveAttribute('data-right', 'false');
    await expect(rowCutoffTool).toHaveAttribute('data-right', 'false');
    await expect(widget.getByTestId('lab-rows')).not.toContainText('Changed');

    // Changing rule switches ResultBox to neutral "Run again" without wiping prior rows; changing back restores prior result
    await widget.getByTestId('lab-option-stop_reason').click();
    await expect(result).toHaveAttribute('data-tone', 'neutral');
    await expect(result).toHaveText('Run again');
    await expect(rowFinished).toHaveAttribute('data-right', 'true');
    await expect(rowToolWithText).toHaveAttribute('data-right', 'false');

    await widget.getByTestId('lab-option-has_text').click();
    await expect(result).toHaveAttribute('data-tone', 'wrong');
    await expect(result).toContainText('You expected: All 4. It handled 1 of 4.');

    // Choosing a guess alone does NOT mark the prior result out of date
    await widget.getByTestId('lab-option-two_or_three').click();
    await expect(result).toHaveAttribute('data-tone', 'wrong');

    // Run 2: stop_reason + show_final + guess "2 or 3" -> 2 of 4, tool_with_text flips to pass & shows Changed
    await widget.getByTestId('lab-option-stop_reason').click();
    await expect(result).toHaveText('Run again');
    await clickRunAndWait(page, widget);

    await expect(result).toHaveAttribute('data-tone', 'wrong');
    await expect(result).toContainText('You expected: 2 or 3. It handled 2 of 4.');
    await expect(result).not.toContainText(STEP2_IGNORES_CUTOFF_NOTE);
    await expect(rowFinished).toHaveAttribute('data-right', 'true');
    await expect(rowToolWithText).toHaveAttribute('data-right', 'true');
    await expect(rowToolWithText).toContainText('Changed');
    await expect(rowCutoffText).toHaveAttribute('data-right', 'false');
    await expect(rowCutoffTool).toHaveAttribute('data-right', 'false');

    // Run 3: stop_reason + retry_higher (NO guess) -> 4 of 4 goal reached, selective Changed ONLY on the 2 cut-off rows!
    await widget.getByTestId('lab-option-retry_higher').click();
    await expect(result).toHaveText('Run again');
    await clickRunAndWait(page, widget);

    await expect(goal).toHaveAttribute('data-reached', 'true');
    await expect(result).toHaveAttribute('data-tone', 'right');
    await expect(result).toContainText('It handled 4 of 4.');
    await expect(result).not.toContainText('You expected:');
    await expect(result).toContainText(
      "Run nothing from a cut-off reply—discard it and resend the prior messages with a higher max_tokens, since resending may ask for an earlier tool again and run it twice. Cut-off text can also be continued (asking Claude to finish where it left off), while a cut-off tool request can't."
    );
    await expect(rowFinished).toHaveAttribute('data-right', 'true');
    await expect(rowFinished).not.toContainText('Changed');
    await expect(rowToolWithText).toHaveAttribute('data-right', 'true');
    await expect(rowToolWithText).not.toContainText('Changed');
    await expect(rowCutoffText).toHaveAttribute('data-right', 'true');
    await expect(rowCutoffText).toContainText('Changed');
    await expect(rowCutoffTool).toHaveAttribute('data-right', 'true');
    await expect(rowCutoffTool).toContainText('Changed');

    // Changing a control after reaching the goal removes goal green & shows "Run again"; changing back restores it
    await widget.getByTestId('lab-option-done').click();
    await expect(goal).not.toHaveAttribute('data-reached', 'true');
    await expect(result).toHaveAttribute('data-tone', 'neutral');
    await expect(result).toHaveText('Run again');
    const changed = rowCutoffText.getByText('Changed', { exact: true });
    await expect(changed).toBeVisible();
    expect(await textContrast(changed)).toBeGreaterThanOrEqual(4.5);
    await widget.getByTestId('lab-option-stop_reason').click();
    await expect(goal).toHaveAttribute('data-reached', 'true');
    await expect(result).toHaveAttribute('data-tone', 'right');

    // "Ask about this" sends "Explain this result." to the Tutor and renders the reply
    const [tutorReq] = await Promise.all([
      page.waitForRequest(
        (req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/tutor'
      ),
      widget.getByTestId('lab-ask-button').click(),
    ]);
    expect(JSON.stringify(tutorReq.postDataJSON())).toContain('Explain this result.');
    await expect(page.getByTestId('message-user').last()).toContainText('Explain this result.');
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'handled all four replies',
      { timeout: 10_000 }
    );
    await closeTutorIfMobile(page, isMobile);

    // "Reset" restores clean opening state (no result, no marks, starting options, Run disabled)
    await clickResetAndWait(page, widget);

    await expect(goal).not.toHaveAttribute('data-reached', 'true');
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);
    for (const row of [rowFinished, rowToolWithText, rowCutoffText, rowCutoffTool]) {
      await expect(row).not.toHaveAttribute('data-right', /.+/);
    }
    await expect(widget.getByTestId('lab-option-done').locator('input')).toBeChecked();
    await expect(widget.getByTestId('lab-option-show_final').locator('input')).toBeChecked();
    await expect(
      widget.getByTestId('lab-control-guess').locator('input[type="radio"]:checked')
    ).toHaveCount(0);
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('Step 4 mouse walkthrough: number validation, boundaries (3, 8, 10, 15), selective Changed, 9-14 note, and invalid post-run entry', async ({
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_162_s4_${testInfo.project.name}_${Date.now()}`);

    const widget = await openStepLab(page, 4);

    const pageText = await page.locator('body').innerText();
    expect(pageText).not.toMatch(/What-if Lab/i);
    expect(pageText).not.toMatch(/Request Lab/i);

    const goal = widget.getByTestId('lab-goal');
    const limitInput = widget.getByRole('textbox', { name: 'Limit on rounds' });
    const limitGroup = widget.getByTestId('lab-control-limit');
    const runBtn = widget.getByTestId('lab-act-button');
    const rowStock = widget.getByTestId('lab-row-stock_check');
    const rowStuck = widget.getByTestId('lab-row-stuck_job');

    // Opening state: 3 + "Return what it has", Run disabled until guess picked
    await expect(limitInput).toHaveValue('3');
    await expect(widget.getByTestId('lab-option-return').locator('input')).toBeChecked();
    await expect(runBtn).toBeDisabled();
    await expect(rowStock).not.toHaveAttribute('data-right', /.+/);
    await expect(rowStuck).not.toHaveAttribute('data-right', /.+/);

    // Pick guess so number validation alone gates Run
    await widget.getByTestId('lab-option-both').click();
    await expect(runBtn).toBeEnabled();

    const limitError = limitGroup.getByTestId('lab-number-error');
    for (const invalid of ['', '0', '51', '2.5']) {
      await limitInput.fill(invalid);
      if (invalid === '') {
        // Empty input suppresses mid-keystroke error while focused and validates on blur
        await limitInput.blur();
      }
      await expect(limitInput).toHaveAttribute('aria-invalid', 'true');
      await expect(limitError).toHaveAttribute('role', 'status');
      await expect(limitError).toHaveText('Enter a whole number from 1 to 50.');
      await expect(runBtn).toBeDisabled();
    }

    for (const valid of ['4', '10', '3']) {
      await limitInput.fill(valid);
      await expect(limitInput).not.toHaveAttribute('aria-invalid', 'true');
      await expect(limitError).toHaveText('');
      await expect(runBtn).toBeEnabled();
    }

    // Run 1: default 3 + Return what it has + guess "Both go right" -> 0/2 pass
    await clickRunAndWait(page, widget, { waitCooldown: false });

    const result = widget.getByTestId('lab-result');
    await expect(result).toHaveAttribute('data-tone', 'wrong');
    await expect(result).toContainText('You expected: Both go right. Neither went right.');
    await expect(rowStock).toHaveAttribute('data-right', 'false');
    await expect(rowStock).toContainText('3 warehouses');
    await expect(rowStock).toContainText('misses 5');
    await expect(rowStock).not.toContainText('Changed');
    await expect(rowStuck).toHaveAttribute('data-right', 'false');
    await expect(rowStuck).toContainText('Ran 3 rounds');
    await expect(rowStuck).not.toContainText('Changed');

    // Boundary run: 8 + Return what it has -> all 8 lookups ran, no round left for report
    await limitInput.fill('8');
    await expect(result).toHaveAttribute('data-tone', 'neutral');
    await expect(result).toHaveText('Run again');
    await clickRunAndWait(page, widget);

    await expect(result).toHaveAttribute('data-tone', 'wrong');
    await expect(result).toContainText('Neither went right.');
    await expect(rowStock).toHaveAttribute('data-right', 'false');
    await expect(rowStock).toContainText('All 8 lookups ran, with no round left for the report.');
    await expect(rowStock).toContainText('Changed');
    await expect(rowStuck).toHaveAttribute('data-right', 'false');
    await expect(rowStuck).toContainText('Ran 8 rounds');
    await expect(rowStuck).toContainText('Changed');

    // Run 2: 10 + Return what it has -> stock_check passes (Changed), stuck_job fails ("ran for 10 rounds")
    await limitInput.fill('10');
    await clickRunAndWait(page, widget);

    await expect(result).toHaveAttribute('data-tone', 'wrong');
    await expect(result).toContainText('Only one went right.');
    await expect(result).toContainText('ran for 10 rounds');
    await expect(rowStock).toHaveAttribute('data-right', 'true');
    await expect(rowStock).toContainText('9 rounds');
    await expect(rowStock).toContainText('Changed');
    await expect(rowStuck).toHaveAttribute('data-right', 'false');
    await expect(rowStuck).toContainText('Ran 10 rounds');
    await expect(rowStuck).toContainText('Changed');

    // Run 3: 10 + Report what's missing -> both pass, goal reached, 9-14 warning note, ONLY stuck_job Changed!
    await widget.getByTestId('lab-option-report').click();
    await clickRunAndWait(page, widget);

    await expect(goal).toHaveAttribute('data-reached', 'true');
    await expect(result).toHaveAttribute('data-tone', 'right');
    await expect(result).toContainText('Both went right.');
    await expect(result).toContainText('A few repeated lookups would cut this job off.');
    await expect(rowStock).toHaveAttribute('data-right', 'true');
    await expect(rowStock).not.toContainText('Changed');
    await expect(rowStuck).toHaveAttribute('data-right', 'true');
    await expect(rowStuck).toContainText('Changed');

    // Run 4: 15 + Report what's missing -> goal reached WITHOUT the 9-14 warning note or any contradicting advice
    await limitInput.fill('15');
    await clickRunAndWait(page, widget);

    await expect(goal).toHaveAttribute('data-reached', 'true');
    await expect(result).toHaveAttribute('data-tone', 'right');
    await expect(result).toContainText('Both went right.');
    await expect(result).toContainText('8 lookups plus 1 round to write the report');
    await expect(result).not.toContainText('A few repeated lookups would cut this job off.');
    await expect(result).not.toContainText('still burns');
    await expect(result).not.toContainText('keep the limit close');

    // Run 5: 50 + Report what's missing -> goal reached cleanly with NO contradicting high-limit note
    await limitInput.fill('50');
    await clickRunAndWait(page, widget);

    await expect(goal).toHaveAttribute('data-reached', 'true');
    await expect(result).toHaveAttribute('data-tone', 'right');
    await expect(result).toContainText('Both went right.');
    await expect(result).toContainText('8 lookups plus 1 round to write the report');
    await expect(result).not.toContainText('A few repeated lookups would cut this job off.');
    await expect(result).not.toContainText('still burns');
    await expect(result).not.toContainText('keep the limit close');

    // Invalid entry after a completed run: goal loses green, ResultBox says "Run again", error shows, old rows stay
    await limitInput.fill('51');
    await expect(goal).not.toHaveAttribute('data-reached', 'true');
    await expect(result).toHaveAttribute('data-tone', 'neutral');
    await expect(result).toHaveText('Run again');
    await expect(limitError).toHaveText('Enter a whole number from 1 to 50.');
    await expect(runBtn).toBeDisabled();
    await expect(rowStock).toHaveAttribute('data-right', 'true');
    await expect(rowStuck).toHaveAttribute('data-right', 'true');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('Desktop layout height (<= 1,140 px) and visible-together after Run on Steps 2 and 4 at 1512x850 and 1728x990 @desktop-only', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const viewports = [
      { width: 1512, height: 850 },
      { width: 1728, height: 990 },
    ] as const;

    for (const vp of viewports) {
      const vpLabel = `${vp.width}x${vp.height}`;
      await page.setViewportSize(vp);
      await authenticateLearner(page, `wos_162_layout_${vpLabel}_${Date.now()}`);

      // --- Step 2 ---
      const step2 = await openStepLab(page, 2);
      expect(await measureWidgetHeight(step2), `Step 2 opening @ ${vpLabel}`).toBeLessThanOrEqual(
        1140
      );

      // Wrong run changing top control (rule)
      await step2.getByTestId('lab-option-has_text').click();
      await step2.getByTestId('lab-option-all_4').click();
      await clickRunAndWait(page, step2, { waitCooldown: false });
      expect(await measureWidgetHeight(step2), `Step 2 run 1 @ ${vpLabel}`).toBeLessThanOrEqual(
        1140
      );
      await assertVisibleTogetherWithoutScrolling(
        page,
        'lab-option-has_text',
        `Step 2 run 1 @ ${vpLabel}`
      );

      // Second run with Changed markers (top control row 2)
      await step2.getByTestId('lab-option-stop_reason').click();
      await clickRunAndWait(page, step2);
      expect(await measureWidgetHeight(step2), `Step 2 run 2 @ ${vpLabel}`).toBeLessThanOrEqual(
        1140
      );
      await assertVisibleTogetherWithoutScrolling(
        page,
        'lab-option-stop_reason',
        `Step 2 run 2 @ ${vpLabel}`
      );

      // Goal reached changing bottom control (cut_off)
      await step2.getByTestId('lab-option-retry_higher').click();
      await clickRunAndWait(page, step2);
      expect(await measureWidgetHeight(step2), `Step 2 goal @ ${vpLabel}`).toBeLessThanOrEqual(
        1140
      );
      await assertVisibleTogetherWithoutScrolling(
        page,
        'lab-option-retry_higher',
        `Step 2 goal @ ${vpLabel}`
      );

      // Out-of-date "Run again" state
      await step2.getByTestId('lab-option-done').click();
      expect(await measureWidgetHeight(step2), `Step 2 run-again @ ${vpLabel}`).toBeLessThanOrEqual(
        1140
      );

      // --- Step 4 ---
      const step4 = await openStepLab(page, 4);
      const limitInput = step4.getByRole('textbox', { name: 'Limit on rounds' });
      expect(await measureWidgetHeight(step4), `Step 4 opening @ ${vpLabel}`).toBeLessThanOrEqual(
        1140
      );

      // Wrong run changing top control (limit)
      await limitInput.fill('4');
      await step4.getByTestId('lab-option-both').click();
      await clickRunAndWait(page, step4, { waitCooldown: false });
      expect(await measureWidgetHeight(step4), `Step 4 run 1 @ ${vpLabel}`).toBeLessThanOrEqual(
        1140
      );
      await assertVisibleTogetherWithoutScrolling(
        page,
        'lab-control-limit',
        `Step 4 run 1 @ ${vpLabel}`
      );

      // Second run with Changed markers
      await limitInput.fill('10');
      await clickRunAndWait(page, step4);
      expect(await measureWidgetHeight(step4), `Step 4 run 2 @ ${vpLabel}`).toBeLessThanOrEqual(
        1140
      );
      await assertVisibleTogetherWithoutScrolling(
        page,
        'lab-control-limit',
        `Step 4 run 2 @ ${vpLabel}`
      );

      // Goal reached with 9-14 note changing bottom control (at_limit)
      await step4.getByTestId('lab-option-report').click();
      await clickRunAndWait(page, step4);
      expect(await measureWidgetHeight(step4), `Step 4 goal @ ${vpLabel}`).toBeLessThanOrEqual(
        1140
      );
      await assertVisibleTogetherWithoutScrolling(
        page,
        'lab-option-report',
        `Step 4 goal @ ${vpLabel}`
      );

      // Out-of-date + invalid number error
      await limitInput.fill('51');
      expect(await measureWidgetHeight(step4), `Step 4 invalid @ ${vpLabel}`).toBeLessThanOrEqual(
        1140
      );
    }
  });

  test('Keyboard accessibility: Tab, Arrow keys, Space/Enter, typing digits, focus retention, and screen reader announcements', async ({
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_162_kbd_${testInfo.project.name}_${Date.now()}`);

    // --- Step 2: keyboard-only ---
    const step2 = await openStepLab(page, 2);
    const announcement = step2.getByTestId('lab-announcement');
    await expect(announcement).toHaveAttribute('role', 'status');
    await expect(announcement).toHaveAttribute('aria-live', 'polite');
    await expect(announcement).toHaveAttribute('aria-atomic', 'true');

    const tabUntil = async (predicate: () => Promise<boolean>, label: string, maxTabs = 80) => {
      for (let i = 0; i < maxTabs; i += 1) {
        if (await predicate()) return;
        await page.keyboard.press('Tab');
      }
      expect(await predicate(), `Failed to reach ${label} via Tab`).toBe(true);
    };

    // Tab into Rule control group and switch from done -> has_text using ArrowRight
    await tabUntil(
      () =>
        page.evaluate(() =>
          Boolean(document.activeElement?.closest('[data-testid="lab-control-rule"]'))
        ),
      'Step 2 rule control'
    );
    await page.keyboard.press('ArrowRight');
    await expect(step2.getByTestId('lab-option-has_text').locator('input')).toBeChecked();

    // Tab to Guess control group and choose first guess via Space
    await tabUntil(
      () =>
        page.evaluate(() =>
          Boolean(document.activeElement?.closest('[data-testid="lab-control-guess"]'))
        ),
      'Step 2 guess control'
    );
    await page.keyboard.press('Space');
    await expect(step2.getByTestId('lab-option-all_4').locator('input')).toBeChecked();

    // Tab to Run button and activate with Enter
    await tabUntil(
      () =>
        page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'lab-act-button'),
      'Step 2 Run button'
    );
    const run1Rpc = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/a2ui/rpc' &&
        res.status() === 200
    );
    await page.keyboard.press('Enter');
    await run1Rpc;
    await expect(step2).not.toHaveAttribute('data-lab-busy', 'true');

    await expect(announcement).toContainText('You expected: All 4. It handled 1 of 4.');
    await expect(announcement).toContainText(STEP2_IGNORES_CUTOFF_NOTE);
    await expect(step2.getByTestId('lab-act-button')).toBeFocused();

    // Identical re-run still re-announces (toggling \u200B in useLab)
    await page.waitForTimeout(550);
    const run2Rpc = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/a2ui/rpc' &&
        res.status() === 200
    );
    await page.keyboard.press('Enter');
    await run2Rpc;
    await expect(step2).not.toHaveAttribute('data-lab-busy', 'true');
    const rawAnnouncementRun2 = (await announcement.textContent()) ?? '';
    expect(rawAnnouncementRun2).toContain('It handled 1 of 4.');
    expect(rawAnnouncementRun2).not.toContain('You expected:');

    await page.waitForTimeout(550);
    const run3Rpc = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/a2ui/rpc' &&
        res.status() === 200
    );
    await page.keyboard.press('Enter');
    await run3Rpc;
    await expect(step2).not.toHaveAttribute('data-lab-busy', 'true');
    const rawAnnouncementRun3 = (await announcement.textContent()) ?? '';
    expect(rawAnnouncementRun3.replace(/\u200B/g, '')).toBe(
      rawAnnouncementRun2.replace(/\u200B/g, '')
    );
    expect(rawAnnouncementRun3).not.toBe(rawAnnouncementRun2);

    // Tab to Reset and press Enter -> announces reset and moves focus to first enabled lab input (not BODY)
    await page.keyboard.press('Tab');
    await expect(step2.getByTestId('lab-reset-button')).toBeFocused();
    await page.waitForTimeout(550);
    const resetRpc = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/a2ui/rpc' &&
        res.status() === 200
    );
    await page.keyboard.press('Enter');
    await resetRpc;
    await expect(step2).not.toHaveAttribute('data-lab-busy', 'true');

    await expect(announcement).toContainText('Reset to starting settings.');
    await expect
      .poll(async () =>
        page.evaluate(() => ({
          tag: document.activeElement?.tagName ?? null,
          inRule: Boolean(document.activeElement?.closest('[data-testid="lab-control-rule"]')),
        }))
      )
      .toEqual({ tag: 'INPUT', inRule: true });

    // --- Step 4: keyboard typing digits + Arrow key + Space + Enter ---
    const step4 = await openStepLab(page, 4);
    const step4Announcement = step4.getByTestId('lab-announcement');

    await tabUntil(
      () =>
        page.evaluate(() =>
          Boolean(
            document.activeElement?.tagName === 'INPUT' &&
              document.activeElement?.closest('[data-testid="lab-control-limit"]')
          )
        ),
      'Step 4 limit input'
    );
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('10');
    await expect(step4.getByRole('textbox', { name: 'Limit on rounds' })).toHaveValue('10');

    // Tab to at_limit radio group and press ArrowLeft to switch from return -> report
    await tabUntil(
      () =>
        page.evaluate(() =>
          Boolean(document.activeElement?.closest('[data-testid="lab-control-at_limit"]'))
        ),
      'Step 4 at_limit control'
    );
    await page.keyboard.press('ArrowLeft');
    await expect(step4.getByTestId('lab-option-report').locator('input')).toBeChecked();

    // Tab to guess group and press Space to choose "Both go right"
    await tabUntil(
      () =>
        page.evaluate(() =>
          Boolean(document.activeElement?.closest('[data-testid="lab-control-guess"]'))
        ),
      'Step 4 guess control'
    );
    await page.keyboard.press('Space');
    await expect(step4.getByTestId('lab-option-both').locator('input')).toBeChecked();

    // Tab to Run and activate via Space
    await tabUntil(
      () =>
        page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'lab-act-button'),
      'Step 4 Run button'
    );
    const step4Rpc = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/a2ui/rpc' &&
        res.status() === 200
    );
    await page.keyboard.press('Space');
    await step4Rpc;
    await expect(step4).not.toHaveAttribute('data-lab-busy', 'true');

    await expect(step4.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
    await expect(step4Announcement).toContainText('Goal reached.');
    await expect(step4Announcement).toContainText('You expected: Both go right. Both went right.');
    await expect(step4.getByTestId('lab-act-button')).toBeFocused();
  });

  test('Reload persistence: pre-run draft, post-run result & guess comparison, goal reached, and Step 4 invalid number entry', async ({
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_162_reload_${testInfo.project.name}_${Date.now()}`);

    // Pre-run draft persistence on Step 2
    let step2 = await openStepLab(page, 2);
    await waitForDraftPatch200(page, () => step2.getByTestId('lab-option-no_tool').click());
    await waitForDraftPatch200(page, () => step2.getByTestId('lab-option-two_or_three').click());

    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4', { timeout: 20_000 });
    step2 = page.getByTestId(STEP2_SURFACE_TESTID).getByTestId('what-if-lab-widget');
    await expect(step2.getByTestId('lab-option-no_tool').locator('input')).toBeChecked();
    await expect(step2.getByTestId('lab-option-two_or_three').locator('input')).toBeChecked();
    await expect(step2.getByTestId('lab-act-button')).toBeEnabled();
    await expect(step2.getByTestId('lab-result')).toHaveCount(0);

    // Post-run result, guess comparison, and row outcomes persist across reload
    await clickRunAndWait(page, step2, { waitCooldown: false });
    await expect(step2.getByTestId('lab-result')).toContainText(
      'You expected: 2 or 3. It handled 2 of 4.'
    );

    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4', { timeout: 20_000 });
    step2 = page.getByTestId(STEP2_SURFACE_TESTID).getByTestId('what-if-lab-widget');
    await expect(step2.getByTestId('lab-option-no_tool').locator('input')).toBeChecked();
    await expect(step2.getByTestId('lab-option-show_final').locator('input')).toBeChecked();
    await expect(
      step2.getByTestId('lab-control-guess').locator('input[type="radio"]:checked')
    ).toHaveCount(0);
    await expect(step2.getByTestId('lab-result')).toHaveAttribute('data-tone', 'wrong');
    await expect(step2.getByTestId('lab-result')).toContainText(
      'You expected: 2 or 3. It handled 2 of 4.'
    );
    await expect(step2.getByTestId('lab-row-finished')).toHaveAttribute('data-right', 'true');
    await expect(step2.getByTestId('lab-row-tool_with_text')).toHaveAttribute('data-right', 'true');
    await expect(step2.getByTestId('lab-row-cutoff_text')).toHaveAttribute('data-right', 'false');
    await expect(step2.getByTestId('lab-row-cutoff_tool')).toHaveAttribute('data-right', 'false');
    await expect(step2.getByTestId('lab-ask-button')).toBeVisible();

    // Solved state persists across reload
    await step2.getByTestId('lab-option-stop_reason').click();
    await step2.getByTestId('lab-option-retry_higher').click();
    await clickRunAndWait(page, step2);
    await expect(step2.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');

    await page.reload();
    step2 = page.getByTestId(STEP2_SURFACE_TESTID).getByTestId('what-if-lab-widget');
    await expect(step2.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
    await expect(step2.getByTestId('lab-result')).toHaveAttribute('data-tone', 'right');
    await expect(step2.getByTestId('lab-result')).toContainText('It handled 4 of 4.');

    // Step 4 invalid number entry + "Run again" persist across reload
    let step4 = await openStepLab(page, 4);
    await step4.getByTestId('lab-option-both').click();
    await clickRunAndWait(page, step4, { waitCooldown: false });
    await waitForDraftPatch200(page, () =>
      step4.getByRole('textbox', { name: 'Limit on rounds' }).fill('51')
    );

    await page.reload();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4', { timeout: 20_000 });
    step4 = page.getByTestId(STEP4_SURFACE_TESTID).getByTestId('what-if-lab-widget');
    await expect(step4.getByRole('textbox', { name: 'Limit on rounds' })).toHaveValue('51');
    await expect(step4.getByTestId('lab-control-limit').getByTestId('lab-number-error')).toHaveText(
      'Enter a whole number from 1 to 50.'
    );
    await expect(step4.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
    await expect(step4.getByTestId('lab-result')).toHaveText('Run again');
    await expect(step4.getByTestId('lab-act-button')).toBeDisabled();
  });

  test('Two tabs: 409 conflict refreshes stale tab to newest state, shows conflict notice, preserves focus, and lets next run succeed', async ({
    context,
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_162_tabs_${testInfo.project.name}_${Date.now()}`);

    // Tab A opens Step 2 and saves a guess so Run is enabled at actionCount = 0
    const widgetA = await openStepLab(page, 2);
    await waitForDraftPatch200(page, () => widgetA.getByTestId('lab-option-all_4').click());
    await expect(widgetA.getByTestId('lab-act-button')).toBeEnabled();

    // Tab B opens Step 2 in the same signed-in context and completes Run 1 (actionCount -> 1)
    const pageB = await context.newPage();
    try {
      const widgetB = await openStepLab(pageB, 2);
      await widgetB.getByTestId('lab-option-has_text').click();
      await widgetB.getByTestId('lab-option-all_4').click();
      await clickRunAndWait(pageB, widgetB, { waitCooldown: false });
      await expect(widgetB.getByTestId('lab-result')).toContainText(
        'You expected: All 4. It handled 1 of 4.'
      );
      await expect(widgetB.getByTestId('lab-row-finished')).toHaveAttribute('data-right', 'true');

      // Tab A (stale at actionCount = 0) focuses Run via keyboard and presses Enter -> 409 conflict
      await page.bringToFront();
      const runBtnA = widgetA.getByTestId('lab-act-button');
      await runBtnA.focus();
      await expect(runBtnA).toBeFocused();

      const [conflictRes, refreshRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/a2ui/rpc'
        ),
        page.waitForResponse(
          (res) =>
            res.request().method() === 'GET' &&
            new URL(res.url()).pathname === '/api/lesson/session' &&
            res.status() === 200
        ),
        page.keyboard.press('Enter'),
      ]);
      expect(conflictRes.status()).toBe(409);
      expect(refreshRes.status()).toBe(200);
      await expect(widgetA).not.toHaveAttribute('data-lab-busy', 'true');

      // Conflict notice shown, Tab A synced to Tab B's Run 1 state, and focus stays inside the lab
      const errorA = widgetA.getByTestId('lab-error');
      await expect(errorA).toBeVisible();
      await expect(errorA).toHaveAttribute('role', 'alert');
      await expect(errorA).toContainText(
        'You changed this in another tab. This is the newest version.'
      );
      await expect(widgetA.getByTestId('lab-result')).toContainText(
        'You expected: All 4. It handled 1 of 4.'
      );
      await expect(widgetA.getByTestId('lab-row-finished')).toHaveAttribute('data-right', 'true');

      await expect
        .poll(async () =>
          page.evaluate(() => ({
            tag: document.activeElement?.tagName ?? null,
            inLab: Boolean(document.activeElement?.closest('[data-testid="what-if-lab-widget"]')),
          }))
        )
        .toMatchObject({ inLab: true });
      const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? null);
      expect(activeTag).not.toBe('BODY');

      // Next action in Tab A runs at refreshed actionCount = 1, clears error, and succeeds
      await widgetA.getByTestId('lab-option-stop_reason').click();
      await expect(widgetA.getByTestId('lab-error')).toHaveCount(0);
      await clickRunAndWait(page, widgetA);
      await expect(widgetA.getByTestId('lab-error')).toHaveCount(0);
      await expect(widgetA.getByTestId('lab-result')).toContainText('It handled 2 of 4.');
    } finally {
      await pageB.close();
    }
  });

  test('Lost request and lost reply recover cleanly without duplicate POST (#151)', async ({
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_162_lost_${testInfo.project.name}_${Date.now()}`);

    const widget = await openStepLab(page, 2);
    await widget.getByTestId('lab-option-all_4').click();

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
      const runBtn = widget.getByTestId('lab-act-button');

      // 1. Lost request: aborted before reaching server -> friendly error, retry succeeds cleanly
      await runBtn.click();
      const labError = widget.getByTestId('lab-error');
      await expect(labError).toBeVisible();
      await expect(labError).toHaveAttribute('role', 'alert');
      await expect(labError).toContainText('No answer from the server. Press the button again.');
      await expect(labError).not.toContainText(/Failed to fetch|Load failed|NetworkError/i);
      await expect(widget.getByTestId('lab-result')).toHaveCount(0);
      await expect(runBtn).toBeEnabled();
      expect(rpcCount).toBe(1);

      const retryRes = page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname === '/api/a2ui/rpc' &&
          res.status() === 200
      );
      await runBtn.click();
      await retryRes;
      await expect(widget).not.toHaveAttribute('data-lab-busy', 'true');
      await expect(widget.getByTestId('lab-error')).toHaveCount(0);
      await expect(widget.getByTestId('lab-result')).toContainText(
        'You expected: All 4. It handled 1 of 4.'
      );
      expect(rpcCount).toBe(2);

      // 2. Lost reply: server commits Run 2, reply dropped -> next press syncs via GET without a 2nd POST!
      await waitForDraftPatch200(page, () => widget.getByTestId('lab-option-stop_reason').click());
      await expect(widget.getByTestId('lab-result')).toHaveText('Run again');
      await page.waitForTimeout(550);

      const rpcCountBeforeDropReply = rpcCount;
      rpcMode = 'drop_reply';
      await runBtn.click();
      await expect(labError).toContainText('No answer from the server. Press the button again.');
      expect(rpcCount).toBe(rpcCountBeforeDropReply + 1);

      const syncSessionRes = page.waitForResponse(
        (res) =>
          res.request().method() === 'GET' &&
          new URL(res.url()).pathname === '/api/lesson/session' &&
          res.status() === 200
      );
      await runBtn.click();
      await syncSessionRes;
      await expect(widget).not.toHaveAttribute('data-lab-busy', 'true');
      await expect(widget.getByTestId('lab-error')).toHaveCount(0);
      await expect(widget.getByTestId('lab-result')).toContainText('It handled 2 of 4.');
      expect(rpcCount).toBe(rpcCountBeforeDropReply + 1);
    } finally {
      await page.unroute('**/api/a2ui/rpc', rpcHandler);
    }
  });

  test('Double-click guard: rapid double click on Run within 500 ms triggers only one POST (#145)', async ({
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_162_dbl_${testInfo.project.name}_${Date.now()}`);

    const widget = await openStepLab(page, 2);
    await widget.getByTestId('lab-option-all_4').click();
    await clickRunAndWait(page, widget, { waitCooldown: false });

    // Wait out Run 1 cooldown, change setting, then rapidly click Run twice within 500 ms
    await waitForDraftPatch200(page, () => widget.getByTestId('lab-option-stop_reason').click());
    await page.waitForTimeout(550);

    let rpcPosts = 0;
    const countRpc = (req: { method: () => string; url: () => string }) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/a2ui/rpc') {
        rpcPosts += 1;
      }
    };
    page.on('request', countRpc);

    try {
      const runBtn = widget.getByTestId('lab-act-button');
      await runBtn.scrollIntoViewIfNeeded();
      const box = await runBtn.boundingBox();
      expect(box).not.toBeNull();

      const firstRpc = page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname === '/api/a2ui/rpc' &&
          res.status() === 200
      );
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.waitForTimeout(80);
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await firstRpc;
      await expect(widget).not.toHaveAttribute('data-lab-busy', 'true');
      await expect(widget.getByTestId('lab-result')).toContainText('It handled 2 of 4.');
      await page.waitForTimeout(250);
      expect(rpcPosts).toBe(1);

      // After the 500 ms cooldown elapses, a subsequent click sends a 2nd POST cleanly
      await page.waitForTimeout(400);
      await widget.getByTestId('lab-option-retry_higher').click();
      await clickRunAndWait(page, widget, { waitCooldown: false });
      expect(rpcPosts).toBe(2);
      await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
    } finally {
      page.off('request', countRpc);
    }
  });

  test('Guest visitor can run Step 2 and Step 4 What-if Labs without signing in', async ({
    page,
  }) => {
    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-1$/);
    await expect(page.getByTestId('guest-lesson-header')).toBeVisible();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');

    // Advance to Step 2 and reach goal as a guest
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    const step2 = page.getByTestId(STEP2_SURFACE_TESTID).getByTestId('what-if-lab-widget');
    await expect(step2).toBeVisible();

    await step2.getByTestId('lab-option-stop_reason').click();
    await step2.getByTestId('lab-option-retry_higher').click();
    await step2.getByTestId('lab-option-all_4').click();
    await clickRunAndWait(page, step2, { waitCooldown: false });
    await expect(step2.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
    await expect(step2.getByTestId('lab-result')).toContainText(
      'You expected: All 4. It handled 4 of 4.'
    );

    // Jump to Step 4 and reach goal as a guest
    await page.getByTestId('step-indicator').click();
    await expect(page.getByTestId('step-menu-list')).toBeVisible();
    await page.getByTestId('step-menu-item-3').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
    const step4 = page.getByTestId(STEP4_SURFACE_TESTID).getByTestId('what-if-lab-widget');
    await expect(step4).toBeVisible();

    await step4.getByRole('textbox', { name: 'Limit on rounds' }).fill('12');
    await step4.getByTestId('lab-option-report').click();
    await step4.getByTestId('lab-option-both').click();
    await clickRunAndWait(page, step4, { waitCooldown: false });
    await expect(step4.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
    await expect(step4.getByTestId('lab-result')).toContainText(
      'You expected: Both go right. Both went right.'
    );
    await expect(step4.getByTestId('lab-result')).toContainText(
      'A few repeated lookups would cut this job off.'
    );
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-1$/);
    await expect(page.getByTestId('guest-lesson-header')).toBeVisible();
  });
});
