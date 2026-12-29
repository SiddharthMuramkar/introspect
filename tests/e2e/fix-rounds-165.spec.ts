import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

const LOOK_LOCK_FIXTURE_DIR = path.resolve(process.cwd(), 'content/fixtures/look-lock');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const RELEASE_ID = `rel-e2e-fix-rounds-165-${Date.now()}`;
const NAMESPACE = 'ns-e2e-fix-rounds-165-v1';
const DAY_1_ISO = '2026-06-15T14:00:00.000Z';
const DAY_1_SUBMIT_ISO = '2026-06-15T14:15:00.000Z';
const DAY_2_ISO = '2026-06-16T10:00:00.000Z';

const SAMPLE_CHUNKS = [
  {
    id: 'chunk-fr165-1',
    chunkText:
      'Drive the agent loop from response.stop_reason and stop cleanly when stop_reason is "end_turn".',
    headingPath: 'Agent Loop > Stop Reasons',
    sectionKey: 'agent-sdk/agent-loop#stop-reasons',
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
    docVersion: '2026-06-15',
  },
];

async function configureAdapter(page: Page, fixedNowIso: string): Promise<void> {
  const origin = page.url().startsWith('http')
    ? new URL(page.url()).origin
    : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`;
  const res = await page.request.post('/api/tutor/test-adapter', {
    headers: { 'content-type': 'application/json', origin },
    data: {
      namespace: NAMESPACE,
      chunks: SAMPLE_CHUNKS,
      fixedNowIso,
      deterministicShuffle: true,
    },
  });
  expect(res.ok(), `adapter config failed: ${res.status()}`).toBe(true);
}

async function signInLearner(page: Page, workosUserId: string): Promise<void> {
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

interface RawScenarioItem {
  item_id: string;
  options: Array<{ option_id: string; [k: string]: unknown }>;
  answer_key: {
    correct_option_id: string;
    per_option_rationales: Record<string, string>;
    [k: string]: unknown;
  };
  [k: string]: unknown;
}

function cloneItem(
  template: RawScenarioItem,
  params: {
    itemId: string;
    taskStatementId: string;
    stemMarkdown: string;
    teachingSteps: Array<{ lesson_id: string; beat_id: string }>;
  }
): RawScenarioItem {
  const optionMap = new Map<string, string>();
  const options = template.options.map((opt, idx) => {
    const newId = `opt_${params.itemId}_${idx}`;
    optionMap.set(opt.option_id, newId);
    return { ...opt, option_id: newId };
  });
  const perOptionRationales: Record<string, string> = {};
  for (const [oldKey, rationale] of Object.entries(template.answer_key.per_option_rationales)) {
    perOptionRationales[optionMap.get(oldKey) ?? oldKey] = rationale;
  }
  return {
    ...template,
    item_id: params.itemId,
    slot_id: null,
    primary_task_statement_id: params.taskStatementId,
    secondary_task_statement_ids: [],
    stem_markdown: params.stemMarkdown,
    options,
    answer_key: {
      ...template.answer_key,
      correct_option_id: optionMap.get(template.answer_key.correct_option_id)!,
      per_option_rationales: perOptionRationales,
    },
    teaching_steps: params.teachingSteps,
  };
}

/**
 * Builds an isolated temp release based on the public look-lock sample Course where:
 * - Mock Exam 1 has 11 questions across 9 objectives and 8 distinct Steps across 5 Lessons
 *   (with question 3 overlapping Step 1 and Step 2 to test single-counting!).
 * - Topic Test `tt-1-1-end` covers 3 distinct Steps for Topic Test round verification.
 */
async function createFixRoundsFixture(): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-fr165-'));
  await fs.cp(LOOK_LOCK_FIXTURE_DIR, dir, { recursive: true });

  // Add extra task statements so Mock Exam 1 raises 9 (> 8) weak objectives
  const syllabusPath = path.join(dir, 'syllabus.yaml');
  const syllabus = parseYaml(await fs.readFile(syllabusPath, 'utf8')) as {
    task_statements: Array<Record<string, unknown>>;
    topics: Array<{ topic_id: string; task_statement_ids: string[]; [k: string]: unknown }>;
  };
  const extraTaskStatements = [
    { id: '1.2', domain: 'd1', order: 2, topicId: 'topic-1-1', title: 'Coordinate multi-step loop checks' },
    { id: '2.2', domain: 'd2', order: 2, topicId: 'topic-2-1', title: 'Handle structured tool failures' },
    { id: '3.2', domain: 'd3', order: 2, topicId: 'topic-3-1', title: 'Attach post-tool cleanup hooks' },
    { id: '4.2', domain: 'd4', order: 2, topicId: 'topic-4-1', title: 'Constrain report fields strictly' },
  ];
  for (const extra of extraTaskStatements) {
    syllabus.task_statements.push({
      task_statement_id: extra.id,
      domain_id: extra.domain,
      title: extra.title,
      description: `Sample coverage for ${extra.title}.`,
      exam_guide_version: '1.2',
      is_v1_2_addition: false,
      display_order: extra.order,
    });
    const topic = syllabus.topics.find((t) => t.topic_id === extra.topicId);
    if (topic) topic.task_statement_ids.push(extra.id);
  }
  await fs.writeFile(syllabusPath, stringifyYaml(syllabus), 'utf8');

  // Patch Mock Exam 1 scenarios (11 items across 9 objectives and 8 Steps across 5 Lessons)
  const s1Path = path.join(dir, 'mock-exams/mock-exam-1/scenarios/s1.yaml');
  const s2Path = path.join(dir, 'mock-exams/mock-exam-1/scenarios/s2.yaml');
  const s3Path = path.join(dir, 'mock-exams/mock-exam-1/scenarios/s3.yaml');
  const s4Path = path.join(dir, 'mock-exams/mock-exam-1/scenarios/s4.yaml');

  const s1 = parseYaml(await fs.readFile(s1Path, 'utf8')) as { items: RawScenarioItem[] };
  const s2 = parseYaml(await fs.readFile(s2Path, 'utf8')) as { items: RawScenarioItem[] };
  const s3 = parseYaml(await fs.readFile(s3Path, 'utf8')) as { items: RawScenarioItem[] };
  const s4 = parseYaml(await fs.readFile(s4Path, 'utf8')) as { items: RawScenarioItem[] };

  const tpl = s1.items[0];
  // Expected greedy order (all 11 wrong):
  //   1. topic-1-1-lesson-1::beat_1_route_flow   (items 1,2,3 -> marginal 3, total 3)
  //   2. topic-2-1-lesson-1::beat_1_tool_boundary (items 3,4,11 -> marginal 2, total 3) [overlap on item 3!]
  //   3. topic-1-1-lesson-1::beat_2_stop_checks  (item 9 -> marginal 1, d1 27%)
  //   4. topic-3-1-lesson-1::beat_1_fix_hook_event (item 6 -> marginal 1, d3 20%, beat 0)
  //   5. topic-3-1-lesson-1::beat_2_add_post_hook (item 7 -> marginal 1, d3 20%, beat 1)
  //   6. topic-4-1-lesson-1::beat_1_review_choices (item 8 -> marginal 1, d4 20%, beat 0)
  //   7. topic-2-1-lesson-1::beat_2_tool_errors  (item 5 -> marginal 1, d2 18%, beat 1)
  //   8. topic-5-1-lesson-1::beat_1_run_loop_sim (item 10 -> marginal 1, d5 15%, beat 0)
  // Covered mistakes = 11 unique out of 11!
  s1.items = [
    cloneItem(tpl, {
      itemId: 'fr165_m1_01',
      taskStatementId: '1.1',
      stemMarkdown:
        'A harbor parcel router receives end_turn after inspecting two crates. What signals the loop to exit cleanly?',
      teachingSteps: [{ lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_1_route_flow' }],
    }),
    cloneItem(tpl, {
      itemId: 'fr165_m1_02',
      taskStatementId: '1.1',
      stemMarkdown:
        'When a shipping assistant sees tool_use instead of completion, which runtime branch executes next?',
      teachingSteps: [{ lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_1_route_flow' }],
    }),
    cloneItem(tpl, {
      itemId: 'fr165_m1_03',
      taskStatementId: '1.2',
      stemMarkdown:
        'During multi-step inventory verification, how should handoffs between planner routing and tool boundaries stay isolated?',
      teachingSteps: [
        { lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_1_route_flow' },
        { lesson_id: 'topic-2-1-lesson-1', beat_id: 'beat_1_tool_boundary' },
      ],
    }),
  ];
  s2.items = [
    cloneItem(s2.items[0], {
      itemId: 'fr165_m1_04',
      taskStatementId: '2.1',
      stemMarkdown:
        'Two bakery search utilities share overlapping descriptions and confuse selection. How do you separate their responsibilities?',
      teachingSteps: [{ lesson_id: 'topic-2-1-lesson-1', beat_id: 'beat_1_tool_boundary' }],
    }),
    cloneItem(s2.items[0], {
      itemId: 'fr165_m1_05',
      taskStatementId: '2.2',
      stemMarkdown:
        'An oven lookup returns an unknown sku error payload. What fields help the model recover without crashing?',
      teachingSteps: [{ lesson_id: 'topic-2-1-lesson-1', beat_id: 'beat_2_tool_errors' }],
    }),
    cloneItem(s2.items[0], {
      itemId: 'fr165_m1_06',
      taskStatementId: '3.1',
      stemMarkdown:
        'Orchard automation wants a guard script triggered strictly before dispatch_shipment runs. Which hook event fits?',
      teachingSteps: [{ lesson_id: 'topic-3-1-lesson-1', beat_id: 'beat_1_fix_hook_event' }],
    }),
  ];
  s3.items = [
    cloneItem(s3.items[0], {
      itemId: 'fr165_m1_07',
      taskStatementId: '3.2',
      stemMarkdown:
        'After writing a mill manifest file, a linter needs to run automatically. Which cleanup hook phase handles it?',
      teachingSteps: [{ lesson_id: 'topic-3-1-lesson-1', beat_id: 'beat_2_add_post_hook' }],
    }),
    cloneItem(s3.items[0], {
      itemId: 'fr165_m1_08',
      taskStatementId: '4.1',
      stemMarkdown:
        'Editors auditing weekly press invoices require repeatable pass/flag decisions. Which rubric structure improves consistency?',
      teachingSteps: [{ lesson_id: 'topic-4-1-lesson-1', beat_id: 'beat_1_review_choices' }],
    }),
  ];
  s4.items = [
    cloneItem(s4.items[0], {
      itemId: 'fr165_m1_09',
      taskStatementId: '4.2',
      stemMarkdown:
        'Pasteurizer compliance exports must never invent missing batch temperatures. Which schema constraint enforces nullable readings?',
      teachingSteps: [{ lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_2_stop_checks' }],
    }),
    cloneItem(s4.items[0], {
      itemId: 'fr165_m1_10',
      taskStatementId: '5.1',
      stemMarkdown:
        'A warehouse simulator flags a policy violation mid-cycle. What transition terminates the stock run safely?',
      teachingSteps: [{ lesson_id: 'topic-5-1-lesson-1', beat_id: 'beat_1_run_loop_sim' }],
    }),
    cloneItem(s4.items[0], {
      itemId: 'fr165_m1_11',
      taskStatementId: '2.1',
      stemMarkdown:
        'Cold-storage agents repeatedly invoke an overly broad catalog action instead of a targeted quote lookup. What narrows selection?',
      teachingSteps: [{ lesson_id: 'topic-2-1-lesson-1', beat_id: 'beat_1_tool_boundary' }],
    }),
  ];

  await fs.writeFile(s1Path, stringifyYaml(s1), 'utf8');
  await fs.writeFile(s2Path, stringifyYaml(s2), 'utf8');
  await fs.writeFile(s3Path, stringifyYaml(s3), 'utf8');
  await fs.writeFile(s4Path, stringifyYaml(s4), 'utf8');

  // Ensure temp lesson task_statement_ids cover the synthetic items referenced above
  const extraLessonCoverage: Record<string, string[]> = {
    'topic-1-1-lesson-1.yaml': ['1.2', '4.2'],
    'topic-2-1-lesson-1.yaml': ['1.1', '1.2', '2.2'],
    'topic-3-1-lesson-1.yaml': ['3.2'],
  };
  for (const [filename, additions] of Object.entries(extraLessonCoverage)) {
    const lessonPath = path.join(dir, 'lessons', filename);
    const lessonYaml = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
      task_statement_ids: string[];
    };
    const merged = new Set([...(lessonYaml.task_statement_ids ?? []), ...additions]);
    lessonYaml.task_statement_ids = [...merged];
    await fs.writeFile(lessonPath, stringifyYaml(lessonYaml), 'utf8');
  }

  // Patch Topic Test `tt-1-1-end.yaml` in temp fixture so 4 misses map to 3 distinct Steps
  const ttPath = path.join(dir, 'topic-tests/tt-1-1-end.yaml');
  const tt = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
    items: Array<Record<string, unknown>>;
  };
  tt.items[0].teaching_steps = [
    { lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_1_route_flow' },
  ];
  tt.items[1].teaching_steps = [
    { lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_1_route_flow' },
  ];
  tt.items[2].teaching_steps = [
    { lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_2_stop_checks' },
  ];
  tt.items[3].teaching_steps = [
    { lesson_id: 'topic-2-1-lesson-1', beat_id: 'beat_1_tool_boundary' },
  ];
  tt.items[4].teaching_steps = [
    { lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_1_route_flow' },
  ];
  await fs.writeFile(ttPath, stringifyYaml(tt), 'utf8');

  // Re-sign synthetic approvals inside the temp fixture so Gate 2 passes on activateRelease
  const approvalsPath = path.join(dir, 'approvals.yaml');
  await fs.writeFile(approvalsPath, stringifyYaml({ schema_version: 1, approvals: [] }), 'utf8');
  const loaded = await loadContentRelease({ dir, requireApprovals: false });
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
        approved_by: 'e2e-fix-rounds-165@introspect.test',
        approved_at: '2026-06-15T12:00:00Z',
        adjudications: [],
      })),
      ...[...loaded.scenarioHashes.entries()].map(([targetId, contentSha256]) => ({
        target_type: 'scenario',
        target_id: targetId,
        content_sha256: contentSha256,
        approved_by: 'e2e-fix-rounds-165@introspect.test',
        approved_at: '2026-06-15T12:00:00Z',
        adjudications: [],
      })),
      ...[...loaded.itemHashes.entries()].map(([targetId, contentSha256]) => ({
        target_type: 'item',
        target_id: targetId,
        content_sha256: contentSha256,
        approved_by: 'e2e-fix-rounds-165@introspect.test',
        approved_at: '2026-06-15T12:00:00Z',
        adjudications: [],
      })),
    ],
  };
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

async function takeMockExamAllWrong(page: Page, mockSlug: string): Promise<string> {
  await page.goto(`/mocks/${mockSlug}`);
  await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('start-mock-button').click();
  await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
  const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

  const totalNavItems = await page.locator('[data-testid^="nav-item-"]').count();
  for (let pos = 0; pos < totalNavItems; pos += 1) {
    if (pos > 0) await page.getByTestId(`nav-item-${pos}`).click();
    // deterministicShuffle: true -> option-A is correct, option-B is wrong
    await page.getByTestId('option-B').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
  }
  await page.getByTestId('review-submit-button').click();
  await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(550);
  await page.getByTestId('confirm-submit-button').click();
  await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
    timeout: 30_000,
  });
  return attemptId;
}

test.describe('Ticket #165 — Fix Rounds across Mock Exam Results, Lessons, Course Home, and Topic Tests', () => {
  let cleanupFixture: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createFixRoundsFixture();
    cleanupFixture = fixture.cleanup;
    await publishRelease({
      dir: fixture.dir,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      requireApprovals: false,
      actor: 'e2e-fix-rounds-165',
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-fix-rounds-165',
    });
  });

  test.afterAll(async () => {
    await cleanupFixture?.();
  });

  test.afterEach(async ({ page }) => {
    const origin = page.url().startsWith('http')
      ? new URL(page.url()).origin
      : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`;
    await page.request.post('/api/tutor/test-adapter', {
      headers: { 'content-type': 'application/json', origin },
      data: { reset: true, fixedNowIso: null, deterministicShuffle: false },
    });
  });

  test('runs an 8-Step round across 5 Lessons with single-counted overlap, double-click safety, unchanged non-current Step buttons, and preserved progress', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const uid = `wos_e2e_fr165_8step_${Date.now()}`;
    await signInLearner(page, uid);
    await configureAdapter(page, DAY_1_ISO);

    // Pre-open Lesson 1 and complete beat 0 so we verify earlier work is never reset
    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('step-next-button')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('take-quiz-button')).toBeVisible({ timeout: 20_000 });

    const attemptId = await takeMockExamAllWrong(page, 'mock-exam-1');

    // Summary header counts overlapping item 3 once (11 of 11, NOT 12), shows 8 rows & 1 primary button
    await expect(page.getByTestId('mock-results-fix-summary')).toHaveText(
      'These 8 steps are behind 11 of your 11 mistakes.'
    );
    await expect(page.locator('[data-testid^="mock-results-fix-step-row-"]')).toHaveCount(8);
    await expect(page.getByTestId('mock-results-fix-step-row-0')).toContainText('3 questions missed');
    await expect(page.getByTestId('mock-results-fix-step-row-1')).toContainText('3 questions missed');
    await expect(page.locator('.btn-primary')).toHaveCount(1);
    await expect(page.locator('.btn-primary')).toContainText('Go over your mistakes');

    // Show/Hide all objectives toggle
    await page.getByTestId('mock-results-toggle-all-objectives').click();
    await expect(page.getByTestId('mock-results-toggle-all-objectives')).toHaveText(
      'Hide all objectives'
    );
    await expect(page.getByTestId('mock-results-all-objectives-list')).toBeVisible();
    await expect(
      page
        .getByTestId('mock-results-all-objectives-list')
        .locator('[data-testid^="mock-results-raised-"]')
    ).toHaveCount(9);
    await page.getByTestId('mock-results-toggle-all-objectives').click();
    await expect(page.getByTestId('mock-results-toggle-all-objectives')).toHaveText(
      'Show all objectives'
    );

    // Clicking "Open Step" must NOT start a round
    await page.getByTestId('mock-results-open-step-0').click();
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-1/, { timeout: 20_000 });
    await expect(page.getByTestId('step-next-button')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('step-next-fix-button')).toHaveCount(0);

    // Return to results and start the 8-Step round
    await page.goto(`/attempts/${attemptId}/results`);
    await page.getByTestId('mock-results-fix-round-cta').click();
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-1/, { timeout: 20_000 });
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Next fix: 2 of 8', {
      timeout: 20_000,
    });

    // Non-current Step inside the same Lesson keeps its normal button
    await page.getByTestId('step-indicator').click();
    await expect(page.getByTestId('step-menu-item-1')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('step-menu-item-1').click();
    await expect(page.getByTestId('take-quiz-button')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('step-next-fix-button')).toHaveCount(0);
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Next fix: 2 of 8', {
      timeout: 15_000,
    });

    // Wait out any cooldown from Back click, then rapid DOUBLE-CLICK "Next fix: 2 of 8" -> advances strictly to Fix 2!
    await page.waitForTimeout(600);
    await page.getByTestId('step-next-fix-button').dblclick();
    await expect(page).toHaveURL(/\/lessons\/topic-2-1-lesson-1/, { timeout: 20_000 });
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Next fix: 3 of 8', {
      timeout: 20_000,
    });

    // Walk remaining fixes 2..8 across all 5 Lessons
    const expectedAfterClick = [
      { url: /\/lessons\/topic-1-1-lesson-1/, label: 'Next fix: 4 of 8' },
      { url: /\/lessons\/topic-3-1-lesson-1/, label: 'Next fix: 5 of 8' },
      { url: /\/lessons\/topic-3-1-lesson-1/, label: 'Next fix: 6 of 8' },
      { url: /\/lessons\/topic-4-1-lesson-1/, label: 'Next fix: 7 of 8' },
      { url: /\/lessons\/topic-2-1-lesson-1/, label: 'Next fix: 8 of 8' },
      { url: /\/lessons\/topic-5-1-lesson-1/, label: 'Back to your results' },
    ];
    for (const step of expectedAfterClick) {
      await page.waitForTimeout(550);
      await page.getByTestId('step-next-fix-button').click();
      await expect(page).toHaveURL(step.url, { timeout: 20_000 });
      await expect(page.getByTestId('step-next-fix-button')).toHaveText(step.label, {
        timeout: 20_000,
      });
    }

    // Finish round
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-fix-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 20_000,
    });
    await expect(page.getByTestId('mock-results-fix-summary')).toHaveText('8 of 8 steps reviewed');
    await expect(page.getByTestId('mock-results-fix-round-cta')).toHaveText('Open mock exam 2');
    await expect(page.getByTestId('mock-results-fix-round-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-2'
    );

    // Earlier Lesson progress must NOT be reset or marked undone
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      const res = await pool.query<{ completed_beats_json: number[] }>(
        `SELECT lp.completed_beats_json
           FROM lesson_progress lp
           JOIN learners l ON l.id = lp.learner_id
          WHERE l.workos_user_id = $1
            AND lp.lesson_id = 'topic-1-1-lesson-1'`,
        [uid]
      );
      const raw = res.rows[0]?.completed_beats_json;
      const completed = Array.isArray(raw) ? raw : JSON.parse(String(raw ?? '[]'));
      expect(completed).toContain(0);
    } finally {
      await pool.end();
    }
  });

  test('persists Fix 4 of 8 across browser close to next day, mirrors on About the exam, keeps top block compact, and stops immediately', async ({
    browser,
  }) => {
    test.setTimeout(120_000);

    const uid = `wos_e2e_fr165_nextday_${Date.now()}`;
    const ctx1 = await browser.newContext({ viewport: { width: 1512, height: 850 } });
    const page1 = await ctx1.newPage();
    await signInLearner(page1, uid);
    await configureAdapter(page1, DAY_1_ISO);

    const attemptId = await takeMockExamAllWrong(page1, 'mock-exam-1');

    // Start round and complete 3 fixes (opening topic-2-1-lesson-1 for the first time!)
    await page1.getByTestId('mock-results-fix-round-cta').click();
    await expect(page1.getByTestId('step-next-fix-button')).toHaveText('Next fix: 2 of 8', {
      timeout: 20_000,
    });
    for (const label of ['Next fix: 3 of 8', 'Next fix: 4 of 8', 'Next fix: 5 of 8']) {
      await page1.waitForTimeout(550);
      await page1.getByTestId('step-next-fix-button').click();
      await expect(page1.getByTestId('step-next-fix-button')).toHaveText(label, {
        timeout: 20_000,
      });
    }
    const step4Title = (await page1.getByTestId('step-title').innerText()).trim();
    await ctx1.close();

    // Next day, fresh browser context
    const ctx2 = await browser.newContext({ viewport: { width: 1512, height: 850 } });
    const page2 = await ctx2.newPage();
    await configureAdapter(page2, DAY_2_ISO);
    await signInLearner(page2, uid);

    await page2.goto('/course');
    const primaryBox = page2.getByTestId('course-home-primary-action');
    await expect(primaryBox).toContainText('Fix 4 of 8', { timeout: 15_000 });
    await expect(primaryBox).toContainText(step4Title);
    await expect(primaryBox).toContainText('Go on');
    await expect(page2.getByTestId('course-stop-fix-round')).toHaveText('Stop this round');

    // Verify "Go on" and "Stop this round" sit on the same line
    const goOnBox = await page2.getByTestId('primary-action-cta').boundingBox();
    const stopBox = await page2.getByTestId('course-stop-fix-round').boundingBox();
    expect(goOnBox && stopBox).toBeTruthy();
    expect(Math.abs(goOnBox!.y + goOnBox!.height / 2 - (stopBox!.y + stopBox!.height / 2))).toBeLessThan(8);

    const heightWithRound = (await primaryBox.boundingBox())!.height;

    // Results page shows "Go on" while round is open
    await page2.goto(`/attempts/${attemptId}/results`);
    await expect(page2.getByTestId('mock-results-fix-round-cta')).toHaveText('Go on');

    // About the exam mirrors "Go on"
    await page2.goto('/course/overview');
    await expect(page2.locator('.btn-primary')).toContainText('Go on');

    // Stop the round on /course via two-step confirmation -> reverts & top block height <= without round
    await page2.goto('/course');
    await page2.getByTestId('course-stop-fix-round').click();
    await expect(page2.getByTestId('course-stop-fix-round-confirm-panel')).toBeVisible();
    await page2.getByTestId('course-stop-fix-round-confirm').click();
    await expect(page2.getByTestId('course-stop-fix-round-confirm-panel')).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(page2.getByTestId('course-stop-fix-round')).toHaveCount(0, { timeout: 15_000 });
    await expect(primaryBox).not.toContainText('Fix 4 of 8');
    const heightWithoutRound = (await primaryBox.boundingBox())!.height;
    expect(heightWithRound).toBeLessThanOrEqual(heightWithoutRound + 2);

    await ctx2.close();
  });

  test('isolates practice retakes, closes open round on another mock first attempt, and switches CTA to Back to course after all four mocks', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const uid = `wos_e2e_fr165_lifecycle_${Date.now()}`;
    await signInLearner(page, uid);
    await configureAdapter(page, DAY_1_SUBMIT_ISO);

    // Mock 1 first attempt -> start round
    await takeMockExamAllWrong(page, 'mock-exam-1');
    await page.getByTestId('mock-results-fix-round-cta').click();
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Next fix: 2 of 8', {
      timeout: 20_000,
    });

    // Mock 1 practice retake -> shows today's text, NO fix list, open round stays open!
    await takeMockExamAllWrong(page, 'mock-exam-1');
    await expect(page.getByTestId('mock-results-fix-summary')).toHaveCount(0);
    await expect(page.getByTestId('mock-results-fix-round-cta')).toHaveCount(0);
    await page.goto('/course');
    await expect(page.getByTestId('course-home-primary-action')).toContainText('Fix 1 of 8');

    // Mock 2 first attempt -> ends the open round from Mock 1!
    await takeMockExamAllWrong(page, 'mock-exam-2');
    await page.goto('/course');
    await expect(page.getByTestId('course-stop-fix-round')).toHaveCount(0);

    // Complete Mock 3 and Mock 4 first attempts -> Mock 4 completed round button says "Back to course"
    await takeMockExamAllWrong(page, 'mock-exam-3');
    await takeMockExamAllWrong(page, 'mock-exam-4');
    // Mock 4 has no teaching steps in look-lock fixture, so verify suggested CTA on Mock 1 completed round instead
    await page.goto('/mocks/mock-exam-1');
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      const firstMockAttempt = await pool.query<{ attempt_id: string }>(
        `SELECT mr.attempt_id
           FROM mock_results mr
           JOIN learners l ON l.id = mr.learner_id
          WHERE l.workos_user_id = $1
            AND mr.stable_form_id = 'mock-exam-1'
            AND mr.attempt_kind = 'first_attempt'`,
        [uid]
      );
      const mock1AttemptId = firstMockAttempt.rows[0].attempt_id;
      await page.goto(`/attempts/${mock1AttemptId}/results`);
      await page.getByTestId('mock-results-fix-round-cta').click();
      for (let i = 0; i < 8; i += 1) {
        await page.waitForTimeout(550);
        await expect(page.getByTestId('step-next-fix-button')).toBeVisible({ timeout: 20_000 });
        await page.getByTestId('step-next-fix-button').click();
      }
      await expect(page).toHaveURL(new RegExp(`/attempts/${mock1AttemptId}/results$`), {
        timeout: 20_000,
      });
      await expect(page.getByTestId('mock-results-fix-round-cta')).toHaveText('Back to course');
      await expect(page.getByTestId('mock-results-fix-round-cta')).toHaveAttribute(
        'href',
        '/course'
      );
    } finally {
      await pool.end();
    }
  });

  test('runs a 3-step Topic Test round without adding extra buttons/lists, updates CTA while open, and finishes with "3 of 3 steps reviewed."', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const uid = `wos_e2e_fr165_tt_${Date.now()}`;
    await signInLearner(page, uid);
    await configureAdapter(page, DAY_1_ISO);

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Q1 right (option-A), Q2..Q5 wrong (option-B) -> 20% < 80%, 4 misses -> 3 Steps
    for (let pos = 0; pos < 5; pos += 1) {
      if (pos > 0) await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(pos === 0 ? 'option-A' : 'option-B').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 15_000,
    });

    const firstLabel = (await page.getByTestId('results-review-first-step-cta').innerText()).trim();
    expect(firstLabel.startsWith('Review this: ')).toBe(true);

    // Click primary CTA -> starts 3-step round
    await page.getByTestId('results-review-first-step-cta').click();
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Next fix: 2 of 3', {
      timeout: 20_000,
    });

    // Advance to fix 2, check Topic Test results button updates to current fix title
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-fix-button').click();
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Next fix: 3 of 3', {
      timeout: 20_000,
    });
    const fix2Title = (await page.getByTestId('step-title').innerText()).trim();

    await page.goto(`/attempts/${attemptId}/results`);
    await expect(page.getByTestId('results-review-first-step-cta')).toHaveText(
      `Review this: ${fix2Title}`
    );

    // Finish round
    await page.getByTestId('results-review-first-step-cta').click();
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-fix-button').click();
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Back to your results', {
      timeout: 20_000,
    });
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-fix-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 20_000,
    });
    await expect(page.getByTestId('attempt-results-view')).toContainText('3 of 3 steps reviewed.');
    await expect(page.getByTestId('results-review-first-step-cta')).toHaveText(firstLabel);

    // Reopening first step after completion must NOT start a new round
    await page.getByTestId('results-review-first-step-cta').click();
    await expect(page.getByTestId('step-next-fix-button')).toHaveCount(0, { timeout: 20_000 });
  });
});
