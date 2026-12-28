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

const E2E_143_RELEASE_ID = 'rel-e2e-143-config-steps-v1';
const E2E_143_NAMESPACE = 'ns-e2e-143-config-steps-v1';

async function createPublicLessonsFixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-143-'));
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

  const manifest = {
    schema_version: 1,
    version_label: `${prodManifest.version_label}-e2e-143`,
    pinecone_namespace: E2E_143_NAMESPACE,
    corpus_version: prodManifest.corpus_version ?? '2026-12-27',
    syllabus: 'syllabus.yaml',
    lessons: prodManifest.lessons,
    widget_assets: prodManifest.widget_assets,
    topic_tests: ['topic-tests/tt-1-3-end.yaml'],
    mock_exams: ['mock-exams/mock-1-fixture/manifest.yaml'],
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );

  const loaded = await loadContentRelease({
    dir,
    requireApprovals: false,
  });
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
        approved_by: 'e2e-143@introspect.test',
        approved_at: '2026-12-27T00:00:00Z',
        adjudications: [],
      })),
      ...m1Approvals.approvals.filter((a) => a.target_type !== 'lesson'),
    ],
  };
  await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml(approvals), 'utf8');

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

test.describe('Ticket #143: Step-scoped config validation, cursor placement, Reset, Step switch, and Check again', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    const fixture = await createPublicLessonsFixture();
    fixtureCleanup = fixture.cleanup;

    const releaseId = `${E2E_143_RELEASE_ID}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_143_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-143',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_143_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-143',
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
      await fixtureCleanup().catch(() => {});
    }
  });

  test('3.1.1 Step 3 -> Step 4: Step-scoped result box, cursor click edits exact line, Check again persists across reload without jump, Reset & Step switch clear results, and live region announces checks', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_e2e_143_311_${testInfo.project.name}_${Date.now()}`);
    await page.goto('/lessons/topic-3-1-lesson-1');

    // Navigate to Step 3 (first ConfigInspector step in 3.1.1)
    for (const step of [2, 3]) {
      if (step > 2) await page.waitForTimeout(550);
      await page.getByTestId('step-next-button').click();
      await expect(page.getByTestId('step-indicator')).toHaveText(`Step ${step} of 4`);
    }

    const widget = page.getByTestId('config-inspector-widget');
    const editor = widget.getByTestId('config-inspector-editor');
    const summary = widget.getByTestId('config-validation-summary');
    const liveRegion = widget.getByTestId('config-validation-live');
    await expect(widget).toBeVisible();

    // 1. Check untouched Step 3 -> Step 3 problems ONLY + closed Step 4 disclosure line
    await widget.getByTestId('config-inspector-validate-btn').click();
    const diagBox = widget.getByTestId('config-inspector-diagnostics');
    await expect(diagBox).toBeVisible({ timeout: 10_000 });
    await expect(summary).toHaveText('2 things to fix in this Step');
    await expect(summary).toHaveClass(/text-bad/);
    await expect(liveRegion).toContainText('2 things to fix in this Step');

    // Marked line for broken import is exact line 3 (NOT blank line 2!)
    const importDiag = widget.locator('[data-testid^="config-diagnostic-"]').first();
    await expect(importDiag).toHaveAttribute('data-line', '3');
    await expect(
      widget.getByTestId('config-editor-gutter').locator('[data-line="2"][data-highlighted="true"]')
    ).toHaveCount(0);
    await expect(
      widget.getByTestId('config-editor-gutter').locator('[data-line="3"][data-highlighted="true"]')
    ).toHaveCount(1);

    // Closed disclosure line at end of box for Step 4
    const otherDetails = widget.getByTestId('config-other-steps-details');
    await expect(otherDetails).toBeVisible();
    await expect(otherDetails).not.toHaveAttribute('open', '');
    await expect(widget.getByTestId('config-other-steps-summary')).toContainText(
      '2 things left for Step 4'
    );
    // Measure closed height (at most one compact disclosure line taller than without it)
    const closedDetailsHeight = await otherDetails.evaluate((el) => el.getBoundingClientRect().height);
    expect(closedDetailsHeight).toBeLessThanOrEqual(48);

    // Open the disclosure line -> shows file, line, message with NO severity tags or colours
    await widget.getByTestId('config-other-steps-summary').click();
    await expect(widget.getByTestId('config-other-steps-list')).toBeVisible();
    const otherListText = await widget.getByTestId('config-other-steps-list').textContent();
    expect(otherListText).toContain('.claude/CLAUDE.md');
    expect(otherListText).toContain('Line 6');
    expect(otherListText).toContain('Line 9');
    expect(otherListText).not.toMatch(/\bError\b|\bWarning\b/);
    // Close it back
    await widget.getByTestId('config-other-steps-summary').click();

    // 2. Clicking a diagnostic ("Line 3") and typing ONE letter changes THAT exact line (not line 1!)
    const beforeLines = (await editor.inputValue()).split('\n');
    await importDiag.locator('button', { hasText: 'Line 3' }).click();
    await page.keyboard.type('X');
    const afterLines = (await editor.inputValue()).split('\n');
    expect(afterLines[0]).toBe(beforeLines[0]);
    expect(afterLines[2]).toBe(`X${beforeLines[2]}`);

    // 3. After that edit: result box stayed in place (no layout jump), heading is "Check again" in grey,
    //    no icon/tint, gutter line marks cleared, list & counts stayed!
    await expect(summary).toHaveText('Check again');
    await expect(summary).toHaveClass(/text-ink-faint/);
    await expect(
      widget.getByTestId('config-editor-gutter').locator('[data-highlighted="true"]')
    ).toHaveCount(0);
    await expect(widget.getByTestId('config-diagnostic-0')).toBeVisible();

    // Wait for draft save & verify "Check again" persists across full page reload!
    await page.waitForTimeout(700);
    await page.reload();
    await expect(page.getByTestId('config-validation-summary')).toHaveText('Check again', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('config-validation-summary')).toHaveClass(/text-ink-faint/);
    await expect(
      page.getByTestId('config-editor-gutter').locator('[data-highlighted="true"]')
    ).toHaveCount(0);

    // 4. Open Reference diff, then click Reset -> removes result, marks, counts, and Reference diff!
    await page.getByTestId('config-inspector-diff-toggle').click();
    await expect(page.getByTestId('config-inspector-reference-diff')).toBeVisible();
    await page.getByTestId('config-reset-file').click();
    await expect(page.getByTestId('config-inspector-diagnostics')).toHaveCount(0);
    await expect(page.getByTestId('config-inspector-reference-diff')).toHaveCount(0);
    await expect(page.getByTestId('config-inspector-diff-toggle')).toHaveCount(0);
    expect((await page.getByTestId('config-inspector-editor').inputValue()).split('\n')[2]).toBe(
      beforeLines[2]
    );
    // Reload confirms Reset persisted!
    await page.reload();
    await expect(page.getByTestId('config-inspector-widget')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('config-inspector-diagnostics')).toHaveCount(0);

    // 5. Fix ONLY Step 3 tasks (import path + remove contradictory Never line), check -> green "Step 3 done. 2 things are left for Step 4."
    const step3OnlyFixed = beforeLines
      .map((line) =>
        line.replace('@docs/architecture-overview.md', '@../docs/architecture-overview.md')
      )
      .filter((line) => !line.includes('Never run pnpm test'))
      .join('\n');
    await page.getByTestId('config-inspector-editor').fill(step3OnlyFixed);
    await page.getByTestId('config-inspector-validate-btn').click();
    await expect(page.getByTestId('config-validation-summary')).toHaveText(
      'Step 3 done. 2 things are left for Step 4.',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('config-validation-summary')).toHaveClass(/text-ok/);
    await expect(page.getByTestId('config-validation-live')).toContainText(
      'Step 3 done. 2 things are left for Step 4.'
    );

    // Verify bounding-box vertical position does NOT jump when editing after check
    const boxBeforeEdit = await page.getByTestId('config-inspector-diagnostics').boundingBox();
    expect(boxBeforeEdit).not.toBeNull();
    // Reload keeps the Step 3 result!
    await page.waitForTimeout(700);
    await page.reload();
    await expect(page.getByTestId('config-validation-summary')).toHaveText(
      'Step 3 done. 2 things are left for Step 4.',
      { timeout: 15_000 }
    );

    // Edit once -> box stays at exact same position & height inside widget (zero layout jump) and says "Check again"
    const editorAfterReload = page.getByTestId('config-inspector-editor');
    await editorAfterReload.focus();
    const measureRelativeDiagBox = async () => {
      const widgetBox = await page.getByTestId('config-inspector-widget').boundingBox();
      const diagBox = await page.getByTestId('config-inspector-diagnostics').boundingBox();
      expect(widgetBox && diagBox).toBeTruthy();
      return { relY: diagBox!.y - widgetBox!.y, height: diagBox!.height };
    };
    const boxPreEdit = await measureRelativeDiagBox();
    await page.keyboard.type(' ');
    await expect(page.getByTestId('config-validation-summary')).toHaveText('Check again');
    const boxPostEdit = await measureRelativeDiagBox();
    expect(Math.abs(boxPostEdit.relY - boxPreEdit.relY)).toBeLessThanOrEqual(2);
    expect(Math.abs(boxPostEdit.height - boxPreEdit.height)).toBeLessThanOrEqual(2);

    // Re-check before switching to Step 4 so there is an active result + Reference diff
    await page.getByTestId('config-inspector-validate-btn').click();
    await expect(page.getByTestId('config-validation-summary')).toHaveClass(/text-ok/, {
      timeout: 10_000,
    });
    await page.getByTestId('config-inspector-diff-toggle').click();
    await expect(page.getByTestId('config-inspector-reference-diff')).toBeVisible();

    // 6. Switch to Step 4 -> result, marks, counts, and Reference diff are cleared; going back to Step 3 does NOT restore them!
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
    await expect(page.getByTestId('config-inspector-diagnostics')).toHaveCount(0);
    await expect(page.getByTestId('config-inspector-reference-diff')).toHaveCount(0);
    await expect(page.getByTestId('config-inspector-diff-toggle')).toHaveCount(0);

    // Go back to Step 3 -> old results do NOT come back!
    await page.waitForTimeout(550);
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
    await expect(page.getByTestId('config-inspector-diagnostics')).toHaveCount(0);
    await expect(page.getByTestId('config-inspector-diff-toggle')).toHaveCount(0);
  });

  test('2.3.1 multi-tab: clicking a diagnostic on another tab switches tab and typing one letter edits that exact line', async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await authenticateLearner(page, `wos_e2e_143_231_${testInfo.project.name}_${Date.now()}`);
    await page.goto('/lessons/topic-2-3-lesson-1');

    // Go to Step 2 (ConfigInspector with 2 tabs: .mcp.json and ~/.claude.json)
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');

    const widget = page.getByTestId('config-inspector-widget');
    await expect(widget).toBeVisible();
    await widget.getByTestId('config-inspector-validate-btn').click();
    await expect(widget.getByTestId('config-inspector-diagnostics')).toBeVisible({
      timeout: 10_000,
    });
    await expect(widget.getByTestId('config-validation-summary')).toHaveText(
      '2 things to fix in this Step'
    );

    // Tab 1 (.mcp.json) is active; click the diagnostic for Tab 2 (~/.claude.json)
    const userTabDiag = widget
      .locator('[data-testid^="config-diagnostic-"]')
      .filter({ hasText: '~/.claude.json' })
      .first();
    const targetLineNum = Number(await userTabDiag.getAttribute('data-line'));
    expect(targetLineNum).toBeGreaterThan(1);

    await userTabDiag.locator('button', { hasText: `Line ${targetLineNum}` }).click();
    const editor = widget.getByTestId('config-inspector-editor');
    await expect(editor).toHaveAttribute('data-active-file-id', 'user_claude_mcp');
    const beforeLines = (await editor.inputValue()).split('\n');

    // Type one letter immediately -> edits THAT exact line on ~/.claude.json (NOT line 1!)
    await page.keyboard.type('Z');
    const afterLines = (await editor.inputValue()).split('\n');
    expect(afterLines[0]).toBe(beforeLines[0]);
    expect(afterLines[targetLineNum - 1]).toBe(`Z${beforeLines[targetLineNum - 1]}`);
  });

  test('Ticket #144: yellow "1 line to compare" with screen-reader announcement and working Next step (1.3.2), plus 4.2.1 strict mode and enum list items', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_e2e_144_${testInfo.project.name}_${Date.now()}`);

    // 1. 1.3.2 Step 2: unjudgable inline hook command -> yellow "1 line to compare", no "Step 2 done", Next step still works
    await page.goto('/lessons/topic-1-3-lesson-2');
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');

    const widget = page.getByTestId('config-inspector-widget');
    const editor = widget.getByTestId('config-inspector-editor');
    const summary = widget.getByTestId('config-validation-summary');
    const liveRegion = widget.getByTestId('config-validation-live');
    await expect(widget).toBeVisible();

    const compareHooksJson = JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: '^mcp__billing__issue_account_credit$',
              hooks: [
                {
                  type: 'command',
                  command: "jq -e '.tool_input.amount <= 500'",
                },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: '^mcp__billing__fetch_ledger_entry$',
              hooks: [
                {
                  type: 'command',
                  command: 'node scripts/normalize-ledger-payload.mjs',
                },
              ],
            },
          ],
        },
      },
      null,
      2
    );

    await editor.fill(compareHooksJson);
    await widget.getByTestId('config-inspector-validate-btn').click();

    await expect(widget.getByTestId('config-inspector-diagnostics')).toBeVisible({
      timeout: 10_000,
    });
    await expect(summary).toHaveText('1 line to compare');
    await expect(summary).toHaveClass(/text-warn/);
    await expect(summary).not.toContainText('Step 2 done');
    await expect(liveRegion).toContainText('1 line to compare');

    const diagRow = widget.getByTestId('config-diagnostic-0');
    await expect(diagRow).toContainText("We can't judge this line. Compare it in Reference diff.");
    await expect(diagRow).toContainText('Warning');
    const cmdLineNum = Number(await diagRow.getAttribute('data-line'));
    expect(cmdLineNum).toBeGreaterThan(1);
    await expect(
      widget
        .getByTestId('config-editor-gutter')
        .locator(`[data-line="${cmdLineNum}"][data-highlighted="true"]`)
    ).toHaveCount(1);

    // Next step still works normally while a compare line is present
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');

    // 2. 4.2.1 Step 3: updated Try it copy, strict mode required, enum items accepted
    await page.goto('/lessons/topic-4-2-lesson-1');
    for (const step of [2, 3]) {
      if (step > 2) await page.waitForTimeout(550);
      await page.getByTestId('step-next-button').click();
      await expect(page.getByTestId('step-indicator')).toHaveText(`Step ${step} of 4`);
    }

    await expect(page.locator('body')).toContainText('below and make it strict,');
    await expect(page.locator('body')).toContainText(
      'Then open Reference diff to compare how you handle unusual billing schedules.'
    );

    const schemaWidget = page.getByTestId('config-inspector-widget');
    const schemaEditor = schemaWidget.getByTestId('config-inspector-editor');
    const schemaSummary = schemaWidget.getByTestId('config-validation-summary');

    const schemaWithoutStrict = {
      name: 'extract_vendor_contract',
      description:
        'Extract key commercial terms from a parsed vendor agreement text. Use null for any clause not explicitly stated in the source contract.',
      input_schema: {
        type: 'object',
        properties: {
          vendor_name: { type: 'string', description: 'Legal vendor name on the contract.' },
          billing_cadence: {
            type: 'string',
            enum: ['monthly', 'quarterly', 'annual'],
            description: 'Recurring billing cadence.',
          },
          renewal_notice_days: {
            type: ['integer', 'null'],
            description: 'Notice days before auto-renewal, or null if absent.',
          },
          termination_fee_usd: {
            type: ['number', 'null'],
            description: 'Early termination fee in USD, or null if absent.',
          },
          covered_regions: {
            type: 'array',
            description: 'Covered contract regions.',
            items: { enum: ['NA', 'EMEA', 'APAC'] },
          },
        },
        required: [
          'vendor_name',
          'billing_cadence',
          'renewal_notice_days',
          'termination_fee_usd',
          'covered_regions',
        ],
        additionalProperties: false,
      },
    };

    await schemaEditor.fill(JSON.stringify(schemaWithoutStrict, null, 2));
    await schemaWidget.getByTestId('config-inspector-validate-btn').click();
    await expect(schemaSummary).toHaveText('1 thing to fix in this Step', { timeout: 10_000 });
    await expect(schemaSummary).toHaveClass(/text-bad/);

    // Add strict: true -> passes green even with enum-based covered_regions.items!
    await schemaEditor.fill(JSON.stringify({ ...schemaWithoutStrict, strict: true }, null, 2));
    await schemaWidget.getByTestId('config-inspector-validate-btn').click();
    await expect(schemaSummary).toHaveText('Step 3 done.', { timeout: 10_000 });
    await expect(schemaSummary).toHaveClass(/text-ok/);
  });
});
