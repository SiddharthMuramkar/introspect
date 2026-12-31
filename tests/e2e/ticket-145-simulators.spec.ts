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

const E2E_T145_RELEASE_ID = 'rel-e2e-t145-simulators';
const E2E_T145_NAMESPACE = 'ns-e2e-t145-simulators';

async function createPublicLessonsFixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-t145-'));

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

  // Wire the retained simulation_lab assets onto the fixture's temporary Lesson copies so
  // #145's full simulator engine regressions (per-step runs + shared Notes, hook_lifecycle
  // $500 policy boundary, and validation_retry 2x2 outcomes) stay exercised after Spec 4
  // replaced those production Steps with interactive Labs.
  const simOverrides: Array<{ relLesson: string; assetId: string; stepNumbers: number[] }> = [
    { relLesson: 'domain-1/topic-1-1-lesson-2.yaml', assetId: 'asset_d1_t1_l2_loop_sim', stepNumbers: [1, 3] },
    { relLesson: 'domain-2/topic-2-1-lesson-2.yaml', assetId: 'asset_d2_t1_l2_tool_choice_sim', stepNumbers: [2, 4] },
    { relLesson: 'domain-1/topic-1-3-lesson-3.yaml', assetId: 'asset_d1_t3_l3_ex1_hook_lab', stepNumbers: [1, 4] },
    { relLesson: 'domain-4/topic-4-2-lesson-3.yaml', assetId: 'asset_d4_t2_l3_ex3_validation_sim', stepNumbers: [3] },
  ];
  for (const { relLesson, assetId, stepNumbers } of simOverrides) {
    const lessonPath = path.join(dir, 'lessons', relLesson);
    const doc = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
      widget_asset_ids: string[];
      teaching_beats: Array<{ asset_ids?: string[]; another_way_simulators?: string[] }>;
    };
    if (!doc.widget_asset_ids.includes(assetId)) {
      doc.widget_asset_ids.push(assetId);
    }
    for (const stepNumber of stepNumbers) {
      const beat = doc.teaching_beats[stepNumber - 1];
      beat.asset_ids = [assetId];
      // Clear another_way_simulators so the beat never re-lists the same simulator archetype
      // that this fixture now mounts directly on the Step.
      delete beat.another_way_simulators;
    }
    await fs.writeFile(lessonPath, stringifyYaml(doc), 'utf8');
  }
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
    version_label: `${prodManifest.version_label}-e2e-t145`,
    pinecone_namespace: E2E_T145_NAMESPACE,
    corpus_version: prodManifest.corpus_version ?? '2026-12-25',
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

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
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
        approved_by: 'e2e-t145@introspect.test',
        approved_at: '2026-12-25T00:00:00Z',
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

test.describe('Ticket #145 — Simulators say what really happened (real browser + Postgres)', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createPublicLessonsFixture();
    fixtureCleanup = fixture.cleanup;
    const releaseId = `${E2E_T145_RELEASE_ID}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_T145_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-t145',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_T145_NAMESPACE,
      actor: 'e2e-t145',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) await fixtureCleanup();
  });

  test('two quick clicks on Run event advance only once; >= 2 choices leave Run event off until picked', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1512, height: 850 });
    await authenticateLearner(page, `t145-dblclick-${Date.now()}`);

    await page.goto('/lessons/topic-5-1-lesson-2?step=3');
    const sim = page.getByTestId('simulation-lab-widget');
    await expect(sim).toBeVisible({ timeout: 20_000 });
    const stepBtn = sim.getByTestId('sim-step-button');
    const stepCount = sim.getByTestId('simulation-step-count');

    // Step 0 has only 1 choice -> pre-selected, Run event enabled
    await expect(sim.locator('input[type="radio"]:checked')).toHaveCount(1);
    await expect(stepBtn).toBeEnabled();

    // Two quick clicks (< 500 ms apart) must only advance 1 step (not 2)
    await stepBtn.dblclick();
    await expect(stepCount).toContainText('Steps: 1');
    // Wait a moment and confirm step count stayed 1 (and >= 2 choices now leave Run event disabled)
    await page.waitForTimeout(600);
    await expect(stepCount).toContainText('Steps: 1');
    await expect(sim.locator('input[type="radio"]:checked')).toHaveCount(0);
    await expect(stepBtn).toBeDisabled();

    // Pick early compact choice -> enabled -> step -> next single choice pre-selected
    await sim.getByTestId('sim-event-compact_preserve_prefix').click();
    await expect(stepBtn).toBeEnabled();
    await stepBtn.click();
    await expect(stepCount).toContainText('Steps: 2');

    // Rapid second click within 500ms on the now-enabled single-choice Run event is ignored!
    await stepBtn.click();
    await page.waitForTimeout(200);
    await expect(stepCount).toContainText('Steps: 2');

    // After 500ms elapses, clicking Run event finishes cleanly with the early-compaction sentence
    await page.waitForTimeout(400);
    await stepBtn.click();
    await expect(stepCount).toContainText('Steps: 3');
    await expect(sim.getByTestId('simulation-verdict')).toHaveText(
      'Compacted in time. The chat stayed below its ceiling.'
    );
  });

  test('1.1.2 and 2.1.2 keep separate runs per Step while sharing Notes, and preserve finished runs on return', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1512, height: 850 });
    await authenticateLearner(page, `t145-perstep-${Date.now()}`);

    // Lesson 2.1.2 Step 2: finish a run and add Notes
    await page.goto('/lessons/topic-2-1-lesson-2?step=2');
    const sim = page.getByTestId('simulation-lab-widget');
    await expect(sim).toBeVisible({ timeout: 20_000 });
    const stepBtn = sim.getByTestId('sim-step-button');
    const stepCount = sim.getByTestId('simulation-step-count');

    await expect(sim.locator('input[type="radio"]:checked')).toHaveCount(0);
    await expect(stepBtn).toBeDisabled();
    await sim.getByTestId('sim-event-select_none').click();
    await stepBtn.click();
    await expect(stepCount).toContainText('Steps: 1');
    await expect(sim.getByTestId('sim-terminal-cue')).toBeVisible();

    await sim.getByTestId('learner-notes-toggle').click();
    const notesBox = sim.getByLabel('Notes');
    await notesBox.fill('Shared note from Step 2');
    await notesBox.blur();
    await page.waitForTimeout(500);

    // Move to Step 4: must start fresh (Steps: 0) while keeping the shared Note!
    await page.goto('/lessons/topic-2-1-lesson-2?step=4');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4', { timeout: 20_000 });
    await expect(stepCount).toContainText('Steps: 0');
    await expect(sim.getByTestId('sim-terminal-cue')).toHaveCount(0);
    await expect(sim.getByLabel('Notes')).toHaveValue('Shared note from Step 2');

    // Run auto + manual thinking on Step 4
    await sim.getByTestId('sim-event-select_auto').click();
    await stepBtn.click();
    await expect(stepCount).toContainText('Steps: 1');
    await page.waitForTimeout(520);
    await sim.getByTestId('sim-event-enable_thinking_auto').click();
    await stepBtn.click();
    await expect(stepCount).toContainText('Steps: 2');
    await expect(sim.getByTestId('simulation-verdict')).toHaveText(
      'The request went through. Claude thought first, then chose a tool.'
    );

    // Return to Step 2: Step 2's finished 1-step run is still there!
    await page.goto('/lessons/topic-2-1-lesson-2?step=2');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4', { timeout: 20_000 });
    await expect(stepCount).toContainText('Steps: 1');
    await expect(sim.getByTestId('sim-terminal-cue')).toBeVisible();
    await expect(sim.getByLabel('Notes')).toHaveValue('Shared note from Step 2');
  });

  test('1.3.3 fails $0/$50/$400/$5000, passes ONLY $500, switches to neutral "Check again" on edit (persisted across reload), restores on undo, ignores Notes', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1512, height: 850 });
    await authenticateLearner(page, `t145-rules-${Date.now()}`);

    await page.goto('/lessons/topic-1-3-lesson-3?step=4');
    const sim = page.getByTestId('simulation-lab-widget');
    await expect(sim).toBeVisible({ timeout: 20_000 });

    // Configure the 3 other rules correctly first
    await sim.getByRole('checkbox', { name: /Verify the customer first/i }).check();
    await sim.getByRole('checkbox', { name: /Clean up order data/i }).check();
    await sim.getByRole('radio', { name: /Deny and escalate/i }).check();
    await sim.getByRole('checkbox', { name: 'Root cause' }).check();
    await sim.getByRole('checkbox', { name: 'Recommended action' }).check();

    const limitInput = sim.getByRole('textbox', { name: 'When a refund is over $' });
    const checkBtn = sim.getByTestId('sim-run-config-button');
    const verdict = sim.getByTestId('simulation-verdict');

    // Below $500: $0, $50, $400 all fail with exact sentence
    for (const amount of ['0', '50', '400']) {
      await limitInput.fill(amount);
      await limitInput.blur();
      await checkBtn.click();
      await expect(verdict).toContainText("FAIL (3/4): 1 policy check(s) failed — the agent doesn't follow the policy yet.");
      await expect(sim).toContainText('This also stops a refund of $500, which the policy allows.');
    }

    // Above $500: $5000 fails with exact sentence
    await limitInput.fill('5000');
    await limitInput.blur();
    await checkBtn.click();
    await expect(verdict).toContainText("FAIL (3/4): 1 policy check(s) failed — the agent doesn't follow the policy yet.");
    await expect(sim).toContainText('This lets a refund of $501 through, which a person must approve.');

    // Exact $500 passes!
    await limitInput.fill('500');
    await limitInput.blur();
    await checkBtn.click();
    await expect(verdict).toContainText('PASS (4/4)');
    await expect(sim.getByTestId('simulation-score-badge')).toHaveText('4/4 checks passed');

    // Editing Notes does NOT clear PASS
    await sim.getByTestId('learner-notes-toggle').click();
    const notesBox = sim.getByLabel('Notes');
    await notesBox.fill('Checked exact $500 limit');
    await notesBox.blur();
    await expect(verdict).toContainText('PASS (4/4)');
    await expect(sim.getByTestId('simulation-score-badge')).toHaveText('4/4 checks passed');

    // Changing setup ($500 -> $400) turns box to neutral "Check again", removes score badge, keeps 5 rows
    await limitInput.fill('400');
    await limitInput.blur();
    await expect(verdict).toHaveText('Check again');
    await expect(sim.getByTestId('simulation-score-badge')).toHaveCount(0);
    await expect(sim.locator('[aria-label="Hook evaluation trace"] > li')).toHaveCount(5);

    // Wait for draft persistence, reload page -> MUST still show "Check again", NEVER old "PASS"!
    await page.waitForTimeout(1000);
    await page.reload();
    await expect(sim).toBeVisible({ timeout: 20_000 });
    await expect(sim.getByTestId('simulation-verdict')).toHaveText('Check again');
    await expect(sim.getByTestId('simulation-score-badge')).toHaveCount(0);

    // Undoing the change ($400 -> $500) brings PASS (4/4) right back!
    await sim.getByRole('textbox', { name: 'When a refund is over $' }).fill('500');
    await sim.getByRole('textbox', { name: 'When a refund is over $' }).blur();
    await expect(sim.getByTestId('simulation-verdict')).toContainText('PASS (4/4)');
    await expect(sim.getByTestId('simulation-score-badge')).toHaveText('4/4 checks passed');

    // Shared setup across Steps in 1.3.3: Step 1 sees the same setup
    await page.goto('/lessons/topic-1-3-lesson-3?step=1');
    await expect(sim).toBeVisible({ timeout: 20_000 });
    await expect(sim.getByRole('textbox', { name: 'When a refund is over $' })).toHaveValue('500');
  });

  test('1.1.2 keeps per-Step runs with shared Notes, 4.2.3 renders new 2x2 outcomes with zero red on Escalated, and opening heights stay bounded', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1512, height: 850 });
    await authenticateLearner(page, `t145-112-423-${Date.now()}`);

    // 1.1.2 Step 1: finish a run with Notes
    await page.goto('/lessons/topic-1-1-lesson-2?step=1');
    const sim = page.getByTestId('simulation-lab-widget');
    await expect(sim).toBeVisible({ timeout: 20_000 });
    const h112 = (await sim.boundingBox())!.height;
    expect(h112).toBeLessThanOrEqual(1050);

    await sim.getByTestId('sim-step-button').click();
    await expect(sim.getByTestId('simulation-step-count')).toContainText('Steps: 1');
    await page.waitForTimeout(520);
    await sim.getByTestId('sim-event-model_returns_end_turn').click();
    await sim.getByTestId('sim-step-button').click();
    await expect(sim.getByTestId('simulation-step-count')).toContainText('Steps: 2');
    await expect(sim).toContainText("Claude: That's all I need. Here is my answer.");

    await sim.getByTestId('learner-notes-toggle').click();
    await sim.getByLabel('Notes').fill('1.1.2 shared note');
    await sim.getByLabel('Notes').blur();
    await page.waitForTimeout(500);

    // Step 3 starts fresh with shared Notes
    await page.goto('/lessons/topic-1-1-lesson-2?step=3');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4', { timeout: 20_000 });
    await expect(sim.getByTestId('simulation-step-count')).toContainText('Steps: 0');
    await expect(sim.getByLabel('Notes')).toHaveValue('1.1.2 shared note');

    // Return to Step 1: finished 2-step run is still there!
    await page.goto('/lessons/topic-1-1-lesson-2?step=1');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4', { timeout: 20_000 });
    await expect(sim.getByTestId('simulation-step-count')).toContainText('Steps: 2');

    // 2.1.2 case text & opening height
    await page.goto('/lessons/topic-2-1-lesson-2?step=2');
    await expect(sim).toBeVisible({ timeout: 20_000 });
    const h212 = (await sim.boundingBox())!.height;
    expect(h212).toBeLessThanOrEqual(1250);
    await expect(sim).toContainText('A procurement triage agent on Claude Sonnet 4.6 receives');
    await expect(sim).not.toContainText('before deploying the workflow');

    // 4.2.3 case text, opening height, check_error + new Escalated (zero red)
    await page.goto('/lessons/topic-4-2-lesson-3?step=3');
    await expect(sim).toBeVisible({ timeout: 20_000 });
    const h423 = (await sim.boundingBox())!.height;
    expect(h423).toBeLessThanOrEqual(1050);
    await expect(sim).not.toContainText('storage fee');

    await sim.getByTestId('sim-step-button').click();
    await expect(sim.getByTestId('simulation-step-count')).toContainText('Steps: 1');
    await page.waitForTimeout(520);
    await sim.getByTestId('sim-event-inject_waived_fee').click();
    await sim.getByTestId('sim-step-button').click();
    await expect(sim.getByTestId('simulation-step-count')).toContainText('Steps: 2');
    await expect(sim).toContainText('In progress');
    await expect(sim).toContainText('Error reported');
    await expect(sim).toContainText('found by a check');
    await page.waitForTimeout(520);
    await sim.getByTestId('sim-event-repair_semantic_with_difference').click();
    await sim.getByTestId('sim-step-button').click();
    await expect(sim.getByTestId('simulation-step-count')).toContainText('Steps: 3');
    await page.waitForTimeout(520);
    await sim.getByTestId('sim-event-semantic_repair_fails_escalate').click();
    await sim.getByTestId('sim-step-button').click();
    await expect(sim.getByTestId('simulation-step-count')).toContainText('Steps: 4');
    await expect(sim.getByTestId('simulation-verdict')).toHaveText('One repair was wasted.');
    // Nothing red on the new Escalated end
    const redElements = await sim.locator('[class*="text-bad"], [class*="bg-bad"], [class*="border-bad"]').count();
    expect(redElements).toBe(0);
  });
});
