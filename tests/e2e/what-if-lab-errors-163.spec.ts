import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { LAB_CHANGED_ELSEWHERE_MESSAGE } from '@/lib/labs/shared/form';
import { LESSON_NO_ANSWER_MESSAGE } from '@/lib/a2ui/step-resilience';
import { LOOK_LOCK_VIEWPORTS } from '@/lib/look-lock/manifest';

const REAL_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_163_RELEASE_PREFIX = 'rel-e2e-163-lesson-2-2-1';
const E2E_163_NAMESPACE = 'ns-e2e-163-lesson-2-2-1';
const LESSON_ID = 'topic-2-2-lesson-1';
const ALL_SEVEN_FAMILIES = ['fam_1', 'fam_2', 'fam_3', 'fam_4', 'fam_5', 'fam_6', 'fam_7'] as const;

async function buildLesson221TempReleaseDir(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-163-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });

  const realSyllabus = parseYaml(
    await fs.readFile(path.join(REAL_CONTENT_DIR, 'syllabus.yaml'), 'utf8')
  ) as {
    exam_domains: Array<Record<string, unknown>>;
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
    out_of_scope_rules: Array<Record<string, unknown>>;
  };

  const fixtureSyllabusPath = path.join(dir, 'syllabus.yaml');
  const fixtureSyllabus = parseYaml(await fs.readFile(fixtureSyllabusPath, 'utf8')) as {
    exam_domains: Array<Record<string, unknown>>;
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
    out_of_scope_rules: Array<Record<string, unknown>>;
  };

  fixtureSyllabus.exam_domains.push(
    ...realSyllabus.exam_domains.filter((d) => d.domain_id === 'd2')
  );
  fixtureSyllabus.task_statements.push(
    ...realSyllabus.task_statements.filter((ts) => ts.domain_id === 'd2')
  );
  fixtureSyllabus.topics.push(...realSyllabus.topics.filter((t) => t.domain_id === 'd2'));
  const existingRuleIds = new Set(fixtureSyllabus.out_of_scope_rules.map((r) => String(r.rule_id)));
  for (const rule of realSyllabus.out_of_scope_rules) {
    if (!existingRuleIds.has(String(rule.rule_id))) {
      fixtureSyllabus.out_of_scope_rules.push(rule);
    }
  }
  await fs.writeFile(fixtureSyllabusPath, stringifyYaml(fixtureSyllabus), 'utf8');

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    version_label: string;
    pinecone_namespace?: string;
    lessons: string[];
    widget_assets: string[];
  };
  manifest.version_label = 'e2e-163-lesson-2-2-1';
  manifest.pinecone_namespace = E2E_163_NAMESPACE;

  const srcLessonPath = path.join(REAL_CONTENT_DIR, `lessons/domain-2/${LESSON_ID}.yaml`);
  const destRelLesson = `lessons/${LESSON_ID}.yaml`;
  await fs.copyFile(srcLessonPath, path.join(dir, destRelLesson));
  manifest.lessons.push(destRelLesson);

  const parsedLesson = parseYaml(await fs.readFile(srcLessonPath, 'utf8')) as {
    widget_asset_ids?: string[];
    quiz_asset_ids?: string[];
  };
  const copiedAssets = new Set<string>();
  for (const assetId of [
    ...(parsedLesson.widget_asset_ids ?? []),
    ...(parsedLesson.quiz_asset_ids ?? []),
  ]) {
    if (copiedAssets.has(assetId)) continue;
    copiedAssets.add(assetId);
    const destRelAsset = `assets/${assetId}.yaml`;
    await fs.copyFile(
      path.join(REAL_CONTENT_DIR, `assets/domain-2/${assetId}.yaml`),
      path.join(dir, destRelAsset)
    );
    manifest.widget_assets.push(destRelAsset);
  }
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loadedPre = await loadContentRelease({ dir, requireApprovals: false });
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    schema_version: 1;
    approvals: Array<Record<string, unknown>>;
  };
  const bundle = loadedPre.lessons.find((b) => b.lesson.lesson_id === LESSON_ID)!;
  const sha = computeLessonBundleSha256(
    bundle.lesson as unknown as Record<string, unknown>,
    bundle.assets.map((a) => a.asset)
  );
  approvals.approvals.push({
    target_type: 'lesson',
    target_id: LESSON_ID,
    content_sha256: sha,
    approved_by: 'e2e-163@introspect.test',
    approved_at: '2026-12-28T00:00:00Z',
    adjudications: [],
  });
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    manifestHash: loadedPre.manifestHash,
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

async function seedTutorChunks(page: Page): Promise<void> {
  const status = await page.evaluate(async (namespace) => {
    const res = await fetch('/api/tutor/test-adapter', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reset: true,
        namespace,
        deterministicShuffle: true,
        chunks: [
          {
            id: 'mcp/spec-server-tools#error-handling#000',
            chunkText:
              'MCP separates protocol errors from tool execution errors marked with isError: true.',
            headingPath: 'MCP > Tools > Error Handling',
            sectionKey: 'mcp/spec-server-tools#error-handling',
            docSlug: 'mcp/spec-server-tools',
            docTitle: 'MCP Specification: Server Tools',
            citationUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools',
            docVersion: '2026-12-28',
          },
          {
            id: 'platform/handle-tool-calls#errors#000',
            chunkText:
              'When a client tool fails, send a tool_result block with is_error set to true.',
            headingPath: 'Platform Docs > Handle tool calls > Errors',
            sectionKey: 'platform/handle-tool-calls#errors',
            docSlug: 'platform/handle-tool-calls',
            docTitle: 'Handle tool calls',
            citationUrl:
              'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
            docVersion: '2026-12-28',
          },
        ],
        replies: [],
      }),
    });
    return res.status;
  }, E2E_163_NAMESPACE);
  expect(status).toBe(200);
}

async function pressRun(widget: Locator): Promise<void> {
  const page = widget.page();
  const runBtn = widget.getByTestId('lab-act-button');
  await expect(runBtn).toBeEnabled({ timeout: 10_000 });
  // Respect 500 ms same-action cooldown (#145)
  await page.waitForTimeout(560);
  const rpcDone = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/a2ui/rpc' &&
      res.request().method() === 'POST' &&
      res.status() === 200,
    { timeout: 15_000 }
  );
  await runBtn.click();
  await rpcDone;
  await expect(widget).not.toHaveAttribute('data-lab-busy', 'true');
}

async function pressReset(widget: Locator): Promise<void> {
  const page = widget.page();
  const resetBtn = widget.getByTestId('lab-reset-button');
  await expect(resetBtn).toBeEnabled({ timeout: 10_000 });
  await page.waitForTimeout(560);
  const rpcDone = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/a2ui/rpc' &&
      res.request().method() === 'POST' &&
      res.status() === 200,
    { timeout: 15_000 }
  );
  await resetBtn.click();
  await rpcDone;
  await expect(widget).not.toHaveAttribute('data-lab-busy', 'true');
}

async function advanceStep(page: Page, expectedStepNumber: number): Promise<void> {
  await page.waitForTimeout(560);
  await page.getByTestId('step-next-button').click();
  await expect(page.getByTestId('step-indicator')).toHaveText(
    `Step ${expectedStepNumber} of 4`,
    { timeout: 15_000 }
  );
}

async function assertNoForbiddenLabNames(page: Page): Promise<void> {
  const bodyText = (await page.locator('body').textContent()) ?? '';
  expect(bodyText).not.toMatch(/\bWhat-?if\s+Lab\b/i);
  expect(bodyText).not.toMatch(/\bRequest\s+Lab\b/i);
}

async function waitTwoAnimationFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

async function assertFocusInsideLab(page: Page, label: string): Promise<void> {
  await waitTwoAnimationFrames(page);
  const focusInfo = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    const tag = active?.tagName ?? 'NONE';
    const inLab = Boolean(active?.closest('[data-testid="what-if-lab-widget"]'));
    return { tag, inLab };
  });
  expect(focusInfo.tag, `${label}: focus dropped to ${focusInfo.tag}`).not.toBe('BODY');
  expect(
    focusInfo.inLab,
    `${label}: activeElement (${focusInfo.tag}) left what-if-lab-widget`
  ).toBe(true);
}

async function assertHeightAtMost1140(widget: Locator, label: string): Promise<void> {
  const height = await widget.evaluate((el) => Math.ceil(el.getBoundingClientRect().height));
  expect(height, `${label}: height ${height}px exceeds 1140px`).toBeLessThanOrEqual(1140);
}

async function assertVisibleTogetherAfterRun(
  widget: Locator,
  lastChangedTestId: string,
  label: string
): Promise<void> {
  await waitTwoAnimationFrames(widget.page());
  const metrics = await widget.evaluate((root, testId) => {
    const pane = root.closest('[data-testid="lesson-teaching-pane"]') as HTMLElement | null;
    const paneRect = pane
      ? pane.getBoundingClientRect()
      : { top: 0, bottom: window.innerHeight };
    const controlEl = root.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
    const resultLineEl = root.querySelector('[data-testid="lab-result"] p') as HTMLElement | null;
    const ctrlRect = controlEl?.getBoundingClientRect();
    const lineRect = resultLineEl?.getBoundingClientRect();
    return {
      hasControl: Boolean(controlEl),
      hasResultLine: Boolean(resultLineEl),
      paneTop: Math.round(paneRect.top),
      paneBottom: Math.round(paneRect.bottom),
      ctrlTop: ctrlRect ? Math.round(ctrlRect.top) : -1,
      ctrlBottom: ctrlRect ? Math.round(ctrlRect.bottom) : -1,
      lineTop: lineRect ? Math.round(lineRect.top) : -1,
      lineBottom: lineRect ? Math.round(lineRect.bottom) : -1,
    };
  }, lastChangedTestId);

  expect(metrics.hasControl, `${label}: missing control ${lastChangedTestId}`).toBe(true);
  expect(metrics.hasResultLine, `${label}: missing first <p> in lab-result`).toBe(true);
  expect(
    metrics.ctrlTop,
    `${label}: last-changed control clipped above pane (${JSON.stringify(metrics)})`
  ).toBeGreaterThanOrEqual(metrics.paneTop - 2);
  expect(
    metrics.ctrlBottom,
    `${label}: last-changed control clipped below pane (${JSON.stringify(metrics)})`
  ).toBeLessThanOrEqual(metrics.paneBottom + 2);
  expect(
    metrics.lineTop,
    `${label}: result line clipped above pane (${JSON.stringify(metrics)})`
  ).toBeGreaterThanOrEqual(metrics.paneTop - 2);
  expect(
    metrics.lineBottom,
    `${label}: result line clipped below pane (${JSON.stringify(metrics)})`
  ).toBeLessThanOrEqual(metrics.paneBottom + 2);
}

test.describe('Ticket #163 — Lesson 2.2.1 What-if Labs (Steps 1, 2, and 4)', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await buildLesson221TempReleaseDir();
    fixtureCleanup = fixture.cleanup;
    const releaseId = `${E2E_163_RELEASE_PREFIX}-${fixture.manifestHash.slice(0, 10)}`;

    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_163_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-163',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_163_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-163',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) {
      await fixtureCleanup();
    }
  });

  test('mouse flow across Steps 1, 2, and 4 (plus Step 2 JSON code box and untouched Step 3 Quick check)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await authenticateLearner(page, `wos_163_mouse_${testInfo.project.name}_${Date.now()}`);
    await seedTutorChunks(page);

    await page.goto(`/lessons/${LESSON_ID}`);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4', { timeout: 20_000 });
    await assertNoForbiddenLabNames(page);

    // -------------------------------------------------------------------------
    // Step 1: asset_d2_t2_l1_visible_failure_lab
    // -------------------------------------------------------------------------
    const widget = page.getByTestId('what-if-lab-widget');
    await expect(widget).toBeVisible({ timeout: 15_000 });
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);
    await expect(widget.getByTestId('lab-rows').locator('> li')).toHaveCount(2);
    expect(await widget.getByTestId('lab-row-claude_reads').getAttribute('data-right')).toBeNull();
    expect(await widget.getByTestId('lab-row-parent_reply').getAttribute('data-right')).toBeNull();

    // Pick guess -> Run -> wrong result + Ask about this
    await widget.getByTestId('lab-option-guess_lookup_failed').click();
    await pressRun(widget);
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'wrong');
    await expect(widget.getByTestId('lab-ask-button')).toBeVisible();
    await expect(widget.getByTestId('lab-row-claude_reads')).toHaveAttribute('data-right', 'false');
    await expect(widget.getByTestId('lab-row-parent_reply')).toHaveAttribute('data-right', 'false');
    await expect(
      widget.getByTestId('lab-option-guess_lookup_failed').locator('input[type="radio"]')
    ).not.toBeChecked();

    // Change control -> neutral "Run again"
    await widget.getByTestId('lab-option-protocol_error').click();
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
    await expect(widget.getByTestId('lab-result')).toContainText('Run again');

    // Run again without guess -> Changed tags appear
    await pressRun(widget);
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'wrong');
    await expect(widget.getByTestId('lab-row-claude_reads')).toContainText('Changed');
    await expect(widget.getByTestId('lab-row-parent_reply')).toContainText('Changed');

    // Run winning combo -> goal reached
    await widget.getByTestId('lab-option-is_error_true').click();
    await pressRun(widget);
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'right');
    await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
    await expect(widget.getByTestId('lab-row-claude_reads')).toHaveAttribute('data-right', 'true');
    await expect(widget.getByTestId('lab-row-parent_reply')).toHaveAttribute('data-right', 'true');

    // Change control -> goal loses data-reached
    await widget.getByTestId('lab-option-text_no_flag').click();
    await expect(widget.getByTestId('lab-goal')).not.toHaveAttribute('data-reached', 'true');
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');

    // Reset -> back to opening state
    await pressReset(widget);
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await expect(
      widget.getByTestId('lab-option-empty_list').locator('input[type="radio"]')
    ).toBeChecked();

    // -------------------------------------------------------------------------
    // Step 2: asset_d2_t2_l1_error_fields_lab + explain JSON code box
    // -------------------------------------------------------------------------
    await advanceStep(page, 2);
    await assertNoForbiddenLabNames(page);
    await expect(widget).toBeVisible({ timeout: 15_000 });

    const step2Code = page.getByTestId('step-explanation').locator('pre code').first();
    await expect(step2Code).toBeVisible();
    const step2CodeText = (await step2Code.textContent()) ?? '';
    expect(step2CodeText).toMatch(/"isError"\s*:\s*true/);
    expect(step2CodeText).toContain('validation');
    expect(step2CodeText).toContain('isRetryable');

    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);
    await expect(widget.getByTestId('lab-rows').locator('> li')).toHaveCount(2);
    expect(await widget.getByTestId('lab-row-lock_case').getAttribute('data-right')).toBeNull();
    expect(await widget.getByTestId('lab-row-access_case').getAttribute('data-right')).toBeNull();

    // Run 1 (opening wrong combo)
    await widget.getByTestId('lab-option-guess_both').click();
    await pressRun(widget);
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'wrong');
    await expect(widget.getByTestId('lab-ask-button')).toBeVisible();

    // Change ONLY Cause 1 -> neutral "Run again" -> run without guess -> only lock_case shows Changed
    await widget.getByTestId('lab-option-lock_transient').click();
    await widget.getByTestId('lab-tick-lock_retry').check();
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
    await expect(widget.getByTestId('lab-result')).toContainText('Run again');
    await pressRun(widget);
    await expect(widget.getByTestId('lab-row-lock_case')).toHaveAttribute('data-right', 'true');
    await expect(widget.getByTestId('lab-row-lock_case')).toContainText('Changed');
    await expect(widget.getByTestId('lab-row-access_case')).toHaveAttribute('data-right', 'false');
    await expect(widget.getByTestId('lab-row-access_case')).not.toContainText('Changed');

    // Switch Cause 2 to permission (tick remains off) -> winning combo
    await widget.getByTestId('lab-option-access_permission').click();
    await pressRun(widget);
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'right');
    await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
    await expect(widget.getByTestId('lab-row-access_case')).toContainText('Changed');
    await expect(widget.getByTestId('lab-row-lock_case')).not.toContainText('Changed');

    // Change control -> goal loses data-reached -> Reset restores opening
    await widget.getByTestId('lab-tick-access_retry').check();
    await expect(widget.getByTestId('lab-goal')).not.toHaveAttribute('data-reached', 'true');
    await pressReset(widget);
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await expect(
      widget.getByTestId('lab-option-lock_business').locator('input[type="radio"]')
    ).toBeChecked();
    await expect(
      widget.getByTestId('lab-option-access_business').locator('input[type="radio"]')
    ).toBeChecked();
    await expect(widget.getByTestId('lab-tick-lock_retry')).not.toBeChecked();
    await expect(widget.getByTestId('lab-tick-access_retry')).not.toBeChecked();

    // -------------------------------------------------------------------------
    // Step 3: renders cleanly (owned by #164 — What-if Lab change_a_fact)
    // -------------------------------------------------------------------------
    await advanceStep(page, 3);
    await expect(page.getByTestId('what-if-lab-widget')).toBeVisible({ timeout: 15_000 });

    // -------------------------------------------------------------------------
    // Step 4: asset_d2_t2_l1_partial_invites_lab
    // -------------------------------------------------------------------------
    await advanceStep(page, 4);
    await assertNoForbiddenLabNames(page);
    await expect(widget).toBeVisible({ timeout: 15_000 });
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);
    await expect(widget.getByTestId('lab-rows').locator('> li')).toHaveCount(7);
    for (const id of ALL_SEVEN_FAMILIES) {
      expect(await widget.getByTestId(`lab-row-${id}`).getAttribute('data-right')).toBeNull();
    }

    // Run 1 (done, nothing)
    await widget.getByTestId('lab-option-guess_all_one').click();
    await pressRun(widget);
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'wrong');
    await expect(widget.getByTestId('lab-ask-button')).toBeVisible();

    // Switch to (error_only, whole_call) -> Run again -> Run -> all 7 Changed
    await widget.getByTestId('lab-option-error_only').click();
    await widget.getByTestId('lab-option-whole_call').click();
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
    await expect(widget.getByTestId('lab-result')).toContainText('Run again');
    await pressRun(widget);
    for (const id of ALL_SEVEN_FAMILIES) {
      await expect(widget.getByTestId(`lab-row-${id}`)).toContainText('Changed');
    }

    // Switch to winning (itemized, failed_only) -> goal reached; only fam_1..fam_4 Changed
    await widget.getByTestId('lab-option-itemized').click();
    await widget.getByTestId('lab-option-failed_only').click();
    await pressRun(widget);
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'right');
    await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
    for (const id of ['fam_1', 'fam_2', 'fam_3', 'fam_4'] as const) {
      await expect(widget.getByTestId(`lab-row-${id}`)).toHaveAttribute('data-right', 'true');
      await expect(widget.getByTestId(`lab-row-${id}`)).toContainText('Changed');
    }
    for (const id of ['fam_5', 'fam_6', 'fam_7'] as const) {
      await expect(widget.getByTestId(`lab-row-${id}`)).toHaveAttribute('data-right', 'true');
      await expect(widget.getByTestId(`lab-row-${id}`)).not.toContainText('Changed');
    }

    // Change control -> loses goal reached -> Reset restores opening
    await widget.getByTestId('lab-option-nothing').click();
    await expect(widget.getByTestId('lab-goal')).not.toHaveAttribute('data-reached', 'true');
    await pressReset(widget);
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await expect(widget.getByTestId('lab-option-done').locator('input[type="radio"]')).toBeChecked();
    await expect(
      widget.getByTestId('lab-option-nothing').locator('input[type="radio"]')
    ).toBeChecked();
  });

  test('keyboard navigation, screen reader live announcement, and focus preservation on Step 2', async ({
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_163_kbd_${testInfo.project.name}_${Date.now()}`);
    await seedTutorChunks(page);

    await page.goto(`/lessons/${LESSON_ID}?step=2`);
    const widget = page.getByTestId('what-if-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    // Focus lock_business radio and move via ArrowLeft/ArrowRight
    const lockBusinessRadio = widget
      .getByTestId('lab-option-lock_business')
      .locator('input[type="radio"]');
    await lockBusinessRadio.focus();
    await expect(lockBusinessRadio).toBeFocused();

    await page.keyboard.press('ArrowRight');
    await expect(
      widget.getByTestId('lab-option-lock_permission').locator('input[type="radio"]')
    ).toBeChecked();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect(
      widget.getByTestId('lab-option-lock_transient').locator('input[type="radio"]')
    ).toBeChecked();

    // Tab to joined checkbox lab-tick-lock_retry and press Space
    await page.keyboard.press('Tab');
    const lockRetryCheckbox = widget.getByTestId('lab-tick-lock_retry');
    await expect(lockRetryCheckbox).toBeFocused();
    await page.keyboard.press('Space');
    await expect(lockRetryCheckbox).toBeChecked();

    // Select a guess via keyboard
    const guessRadio = widget.getByTestId('lab-option-guess_one').locator('input[type="radio"]');
    await guessRadio.focus();
    await page.keyboard.press('Space');
    await expect(guessRadio).toBeChecked();

    // Focus Run button and press Enter
    const runBtn = widget.getByTestId('lab-act-button');
    await expect(runBtn).toBeEnabled();
    await runBtn.focus();
    await expect(runBtn).toBeFocused();
    await page.waitForTimeout(560);
    const runDone = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/a2ui/rpc' &&
        res.request().method() === 'POST' &&
        res.status() === 200,
      { timeout: 15_000 }
    );
    await page.keyboard.press('Enter');
    await runDone;
    await expect(widget).not.toHaveAttribute('data-lab-busy', 'true');

    await expect(widget.getByTestId('lab-result')).toBeVisible();
    const liveAnnouncement = widget.getByTestId('lab-announcement');
    await expect(liveAnnouncement).toHaveAttribute('role', 'status');
    expect(((await liveAnnouncement.textContent()) ?? '').trim().length).toBeGreaterThan(0);
    await assertFocusInsideLab(page, 'Step 2 after keyboard Run');

    // Focus Reset button and press Enter -> resets cleanly and preserves focus inside lab
    const resetBtn = widget.getByTestId('lab-reset-button');
    await resetBtn.focus();
    await expect(resetBtn).toBeFocused();
    await page.waitForTimeout(560);
    const resetDone = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/a2ui/rpc' &&
        res.request().method() === 'POST' &&
        res.status() === 200,
      { timeout: 15_000 }
    );
    await page.keyboard.press('Enter');
    await resetDone;
    await expect(widget).not.toHaveAttribute('data-lab-busy', 'true');
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await assertFocusInsideLab(page, 'Step 2 after keyboard Reset');
  });

  test('reload persistence preserves changed draft + Run again banner and winning state on Step 4', async ({
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_163_reload_${testInfo.project.name}_${Date.now()}`);
    await seedTutorChunks(page);

    await page.goto(`/lessons/${LESSON_ID}?step=4`);
    const widget = page.getByTestId('what-if-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    // Run wrong combo (done, nothing)
    await widget.getByTestId('lab-option-guess_all_one').click();
    await pressRun(widget);
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'wrong');

    // Change a control -> wait for PATCH /api/a2ui/surfaces/.../state 200
    const draftSaved = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        res.url().includes('/api/a2ui/surfaces/') &&
        res.url().endsWith('/state') &&
        res.status() === 200,
      { timeout: 15_000 }
    );
    await widget.getByTestId('lab-option-itemized').click();
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
    await expect(widget.getByTestId('lab-result')).toContainText('Run again');
    await draftSaved;

    // Reload -> changed setting, Run again banner, and previous run rows persist
    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(
      widget.getByTestId('lab-option-itemized').locator('input[type="radio"]')
    ).toBeChecked();
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
    await expect(widget.getByTestId('lab-result')).toContainText('Run again');
    for (const id of ['fam_1', 'fam_2', 'fam_3', 'fam_4'] as const) {
      await expect(widget.getByTestId(`lab-row-${id}`)).toHaveAttribute('data-right', 'true');
    }
    for (const id of ['fam_5', 'fam_6', 'fam_7'] as const) {
      await expect(widget.getByTestId(`lab-row-${id}`)).toHaveAttribute('data-right', 'false');
    }

    // Complete winning combo (itemized, failed_only) -> reload -> goal & all 7 right rows persist
    await widget.getByTestId('lab-option-failed_only').click();
    await pressRun(widget);
    await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'right');

    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'right');
    for (const id of ALL_SEVEN_FAMILIES) {
      await expect(widget.getByTestId(`lab-row-${id}`)).toHaveAttribute('data-right', 'true');
    }
  });

  test('two-tab 409 conflict refreshes to newest state and preserves keyboard focus inside lab on Step 1', async ({
    context,
    page,
  }, testInfo) => {
    const learnerId = `wos_163_conflict_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerId);
    await seedTutorChunks(page);

    const pageB = await context.newPage();
    try {
      await page.goto(`/lessons/${LESSON_ID}?step=1`);
      await pageB.goto(`/lessons/${LESSON_ID}?step=1`);

      const widgetA = page.getByTestId('what-if-lab-widget');
      const widgetB = pageB.getByTestId('what-if-lab-widget');
      await expect(widgetA).toBeVisible({ timeout: 20_000 });
      await expect(widgetB).toBeVisible({ timeout: 20_000 });

      // On pageA, pick a guess so Run is enabled and flush its draft PATCH before pageB advances
      const patchA = page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          res.url().includes('/api/a2ui/surfaces/') &&
          res.status() === 200,
        { timeout: 15_000 }
      );
      await widgetA.getByTestId('lab-option-guess_lookup_failed').click();
      await expect(widgetA.getByTestId('lab-act-button')).toBeEnabled();
      await patchA;

      // On pageB, switch to winning combo and click Run (actionCount 0 -> 1)
      await widgetB.getByTestId('lab-option-guess_lookup_failed').click();
      await widgetB.getByTestId('lab-option-is_error_true').click();
      await pressRun(widgetB);
      await expect(widgetB.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');

      // On pageA, press Enter on Run -> hits 409, shows message, syncs to winning state, keeps focus in lab
      const runBtnA = widgetA.getByTestId('lab-act-button');
      await runBtnA.focus();
      await expect(runBtnA).toBeFocused();
      const conflictResp = page.waitForResponse(
        (res) =>
          new URL(res.url()).pathname === '/api/a2ui/rpc' && res.request().method() === 'POST',
        { timeout: 15_000 }
      );
      await page.keyboard.press('Enter');
      const rpcRes = await conflictResp;
      expect(rpcRes.status()).toBe(409);

      await expect(widgetA.getByTestId('lab-error')).toContainText(LAB_CHANGED_ELSEWHERE_MESSAGE, {
        timeout: 10_000,
      });
      await expect(widgetA.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true', {
        timeout: 10_000,
      });
      await expect(widgetA).not.toHaveAttribute('data-lab-busy', 'true');
      await assertFocusInsideLab(page, 'Step 1 pageA after 409 conflict');
    } finally {
      await pageB.close();
    }
  });

  test('lost request and lost reply recover cleanly without duplicate POST on Step 4 (#151)', async ({
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_163_lost_${testInfo.project.name}_${Date.now()}`);
    await seedTutorChunks(page);

    await page.goto(`/lessons/${LESSON_ID}?step=4`);
    const widget = page.getByTestId('what-if-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    let mode: 'pass' | 'drop_request' | 'drop_reply' = 'drop_request';
    let postCount = 0;

    const rpcHandler = async (route: Route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      postCount += 1;
      if (mode === 'drop_request') {
        mode = 'pass';
        await route.abort('failed');
        return;
      }
      if (mode === 'drop_reply') {
        mode = 'pass';
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.continue();
    };

    await page.route('**/api/a2ui/rpc', rpcHandler);
    try {
      // (a) Drop request
      await widget.getByTestId('lab-option-guess_all_one').click();
      await widget.getByTestId('lab-act-button').click();

      const errorBox = widget.getByTestId('lab-error');
      await expect(errorBox).toContainText(LESSON_NO_ANSWER_MESSAGE, { timeout: 10_000 });
      await expect(errorBox).not.toContainText('Details');
      await expect(errorBox).not.toContainText(/Failed to fetch|Load failed|NetworkError/i);
      await expect(widget.getByTestId('lab-result')).toHaveCount(0);
      expect(postCount).toBe(1);

      // Retry after cooldown -> succeeds (POST count = 2)
      await page.waitForTimeout(560);
      const retryDone = page.waitForResponse(
        (res) =>
          new URL(res.url()).pathname === '/api/a2ui/rpc' &&
          res.request().method() === 'POST' &&
          res.status() === 200,
        { timeout: 15_000 }
      );
      await widget.getByTestId('lab-act-button').click();
      await retryDone;
      await expect(widget.getByTestId('lab-result')).toBeVisible({ timeout: 10_000 });
      await expect(widget.getByTestId('lab-error')).toHaveCount(0);
      expect(postCount).toBe(2);

      // (b) Drop reply on winning combo
      await widget.getByTestId('lab-option-itemized').click();
      await widget.getByTestId('lab-option-failed_only').click();
      await page.waitForTimeout(560);

      const postCountBefore = postCount;
      mode = 'drop_reply';
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-error')).toContainText(LESSON_NO_ANSWER_MESSAGE, {
        timeout: 10_000,
      });
      expect(postCount).toBe(postCountBefore + 1);

      // Next click refreshes via GET and restores winning state WITHOUT sending a second POST
      await page.waitForTimeout(560);
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true', {
        timeout: 10_000,
      });
      await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'right');
      await expect(widget.getByTestId('lab-error')).toHaveCount(0);
      expect(postCount).toBe(postCountBefore + 1);
    } finally {
      await page.unroute('**/api/a2ui/rpc', rpcHandler);
    }
  });

  test('double-click debounce sends only one POST /api/a2ui/rpc on Step 1 (#145)', async ({
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_163_dbl_${testInfo.project.name}_${Date.now()}`);
    await seedTutorChunks(page);

    await page.goto(`/lessons/${LESSON_ID}?step=1`);
    const widget = page.getByTestId('what-if-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await widget.getByTestId('lab-option-guess_lookup_failed').click();

    let postCount = 0;
    const delayHandler = async (route: Route) => {
      if (route.request().method() === 'POST') {
        postCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      await route.continue();
    };

    await page.route('**/api/a2ui/rpc', delayHandler);
    try {
      const runBtn = widget.getByTestId('lab-act-button');
      await expect(runBtn).toBeEnabled();
      await runBtn.scrollIntoViewIfNeeded();
      const box = await runBtn.boundingBox();
      expect(box).not.toBeNull();

      // Two rapid clicks within < 150 ms
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.waitForTimeout(50);
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

      await expect(widget.getByTestId('lab-result')).toBeVisible({ timeout: 10_000 });
      await expect(widget).not.toHaveAttribute('data-lab-busy', 'true');
      await page.waitForTimeout(300);
      expect(postCount).toBe(1);
    } finally {
      await page.unroute('**/api/a2ui/rpc', delayHandler);
    }
  });

  test('stale in-flight draft PATCH 409 across committed Run preserves new selection and resends on Step 1', async ({
    page,
  }, testInfo) => {
    await authenticateLearner(page, `wos_163_patch409_${testInfo.project.name}_${Date.now()}`);
    await seedTutorChunks(page);

    await page.goto(`/lessons/${LESSON_ID}?step=1`);
    const widget = page.getByTestId('what-if-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });

    let heldFirstPatch = false;
    let markFirstPatchStarted!: () => void;
    const firstPatchStarted = new Promise<void>((resolve) => {
      markFirstPatchStarted = resolve;
    });
    let releaseFirstPatch!: () => void;
    const firstPatchGate = new Promise<void>((resolve) => {
      releaseFirstPatch = resolve;
    });

    const patchHandler = async (route: Route) => {
      if (route.request().method() === 'PATCH' && !heldFirstPatch) {
        heldFirstPatch = true;
        markFirstPatchStarted();
        await firstPatchGate;
      }
      await route.continue();
    };

    await page.route('**/api/a2ui/surfaces/*/state', patchHandler);
    try {
      // Trigger the debounced rev-1 draft PATCH and hold it in flight across Run #1
      await widget.getByTestId('lab-option-guess_lookup_failed').click();
      await firstPatchStarted;

      // Commit Run #1 (advances server and baseNow to rev 2, actionCount 1)
      await pressRun(widget);
      await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'wrong');

      // Select protocol_error on rev 2 while the stale rev-1 PATCH is still in flight
      await widget.getByTestId('lab-option-protocol_error').click();
      await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');

      // Release stale rev-1 PATCH -> server returns 409 (currentRevision === 2 === baseNow.revision)
      // Workspace must resend protocol_error on rev 2 (200) instead of clearing it
      const stale409 = page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          res.url().includes('/api/a2ui/surfaces/') &&
          res.url().endsWith('/state') &&
          res.status() === 409,
        { timeout: 15_000 }
      );
      const resend200 = page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          res.url().includes('/api/a2ui/surfaces/') &&
          res.url().endsWith('/state') &&
          res.status() === 200,
        { timeout: 15_000 }
      );
      releaseFirstPatch();
      await stale409;
      await resend200;

      // Selection must remain protocol_error (not reverted to empty_list), and Run #2 must show Changed
      await expect(
        widget.getByTestId('lab-option-protocol_error').locator('input[type="radio"]')
      ).toBeChecked();
      await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
      await expect(widget.getByTestId('lab-error')).toHaveCount(0);

      await pressRun(widget);
      await expect(widget.getByTestId('lab-row-claude_reads')).toContainText('Changed');
      await expect(widget.getByTestId('lab-result')).toContainText(
        'Claude can be left without a reason.'
      );
    } finally {
      releaseFirstPatch();
      await page.unroute('**/api/a2ui/surfaces/*/state', patchHandler);
    }
  });

  test('desktop heights <= 1,140 px in all 5 states and visible-together after Run at 1512x850 and 1728x990 across Steps 1, 2, and 4', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    test.skip(isMobile, 'Desktop-only viewport height and visible-together check');
    test.setTimeout(180_000);

    for (const vp of LOOK_LOCK_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await authenticateLearner(page, `wos_163_heights_${vp.id}_${Date.now()}`);
      await seedTutorChunks(page);

      // Step 1 — all 5 states
      await page.goto(`/lessons/${LESSON_ID}?step=1`);
      const widget = page.getByTestId('what-if-lab-widget');
      await expect(widget).toBeVisible({ timeout: 20_000 });
      await assertHeightAtMost1140(widget, `${vp.id} Step 1 opening`);

      await widget.getByTestId('lab-option-guess_lookup_failed').click();
      await pressRun(widget);
      await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'wrong');
      await assertHeightAtMost1140(widget, `${vp.id} Step 1 wrong result`);

      await widget.getByTestId('lab-option-protocol_error').click();
      await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
      await assertHeightAtMost1140(widget, `${vp.id} Step 1 Run again`);

      await pressRun(widget);
      await expect(widget.getByTestId('lab-rows')).toContainText('Changed');
      await assertHeightAtMost1140(widget, `${vp.id} Step 1 second run Changed`);
      await assertVisibleTogetherAfterRun(
        widget,
        'lab-option-protocol_error',
        `${vp.id} Step 1 after Run (protocol_error)`
      );

      await widget.getByTestId('lab-option-is_error_true').click();
      await pressRun(widget);
      await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
      await assertHeightAtMost1140(widget, `${vp.id} Step 1 goal reached`);
      await assertVisibleTogetherAfterRun(
        widget,
        'lab-option-is_error_true',
        `${vp.id} Step 1 after Run (is_error_true)`
      );

      // Step 2 — all 5 states
      await page.goto(`/lessons/${LESSON_ID}?step=2`);
      await expect(widget).toBeVisible({ timeout: 20_000 });
      await assertHeightAtMost1140(widget, `${vp.id} Step 2 opening`);

      await widget.getByTestId('lab-option-guess_both').click();
      await pressRun(widget);
      await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'wrong');
      await assertHeightAtMost1140(widget, `${vp.id} Step 2 wrong result`);

      await widget.getByTestId('lab-option-lock_transient').click();
      await widget.getByTestId('lab-tick-lock_retry').check();
      await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
      await assertHeightAtMost1140(widget, `${vp.id} Step 2 Run again`);

      await pressRun(widget);
      await expect(widget.getByTestId('lab-rows')).toContainText('Changed');
      await assertHeightAtMost1140(widget, `${vp.id} Step 2 second run Changed`);
      await assertVisibleTogetherAfterRun(
        widget,
        'lab-tick-lock_retry',
        `${vp.id} Step 2 after Run (lock_retry)`
      );

      await widget.getByTestId('lab-option-access_permission').click();
      await pressRun(widget);
      await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
      await assertHeightAtMost1140(widget, `${vp.id} Step 2 goal reached`);
      await assertVisibleTogetherAfterRun(
        widget,
        'lab-option-access_permission',
        `${vp.id} Step 2 after Run (access_permission)`
      );

      // Step 4 — all 5 states
      await page.goto(`/lessons/${LESSON_ID}?step=4`);
      await expect(widget).toBeVisible({ timeout: 20_000 });
      await assertHeightAtMost1140(widget, `${vp.id} Step 4 opening`);

      await widget.getByTestId('lab-option-guess_all_one').click();
      await pressRun(widget);
      await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'wrong');
      await assertHeightAtMost1140(widget, `${vp.id} Step 4 wrong result`);

      await widget.getByTestId('lab-option-error_only').click();
      await widget.getByTestId('lab-option-whole_call').click();
      await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
      await assertHeightAtMost1140(widget, `${vp.id} Step 4 Run again`);

      await pressRun(widget);
      await expect(widget.getByTestId('lab-rows')).toContainText('Changed');
      await assertHeightAtMost1140(widget, `${vp.id} Step 4 second run Changed`);
      await assertVisibleTogetherAfterRun(
        widget,
        'lab-option-whole_call',
        `${vp.id} Step 4 after Run (whole_call)`
      );

      await widget.getByTestId('lab-option-itemized').click();
      await widget.getByTestId('lab-option-failed_only').click();
      await pressRun(widget);
      await expect(widget.getByTestId('lab-goal')).toHaveAttribute('data-reached', 'true');
      await assertHeightAtMost1140(widget, `${vp.id} Step 4 goal reached`);
      await assertVisibleTogetherAfterRun(
        widget,
        'lab-option-failed_only',
        `${vp.id} Step 4 after Run (failed_only)`
      );
    }
  });
});
