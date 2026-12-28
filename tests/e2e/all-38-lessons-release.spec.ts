import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease, type LoadedLessonBundle } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { SIMULATION_ARCHETYPE_TABLES } from '@/lib/a2ui/simulations';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_FULL38_RELEASE_ID = 'rel-e2e-t73-full38-v2';
const E2E_FULL38_NAMESPACE = 'ns-e2e-t73-full38-v2';

function stripInlineMarkdown(text: string): string {
  return text.replace(/`|\*\*/g, '').replace(/\s+/g, ' ').trim();
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

async function createFull38PublicLessonsFixture(): Promise<{
  dir: string;
  lessons: LoadedLessonBundle[];
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-t73-full38-'));

  // Copy real public syllabus, all 38 production Lessons, and all 217 production widget assets
  // Marked as a subset: the private graded questions are missing, so this is not a full course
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

  // Include public Milestone 1 Topic Test & Mock Exam so fixture_slice publish works secret-free in CI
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
    version_label: `${prodManifest.version_label}-e2e-full38`,
    pinecone_namespace: E2E_FULL38_NAMESPACE,
    corpus_version: prodManifest.corpus_version ?? '2026-12-25',
    syllabus: 'syllabus.yaml',
    lessons: prodManifest.lessons,
    widget_assets: prodManifest.widget_assets,
    topic_tests: ['topic-tests/tt-1-3-end.yaml'],
    mock_exams: ['mock-exams/mock-1-fixture/manifest.yaml'],
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');

  // Seed empty approvals placeholder first, then load & compute exact Lesson hashes + Milestone 1 item approvals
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
        approved_by: 'e2e-t73@introspect.test',
        approved_at: '2026-12-25T00:00:00Z',
        adjudications: [],
      })),
      ...m1Approvals.approvals.filter((a) => a.target_type !== 'lesson'),
    ],
  };
  await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml(approvals), 'utf8');

  return {
    dir,
    lessons: loaded.lessons,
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

/** Authored YAML; its shape is checked by the content schema tests. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readAsset(relPath: string): Promise<any> {
  return parseYaml(await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'assets', relPath), 'utf8'));
}

/**
 * The runs each simulator Try it line asks for, one list of choices per run. A line may leave a
 * run open ("try each mode"), so a step can hold more runs than its line spells out.
 */
const TRY_IT_RUNS: Array<{
  lessonId: string;
  archetype: keyof typeof SIMULATION_ARCHETYPE_TABLES;
  steps: Record<number, string[][]>;
}> = [
  {
    lessonId: 'topic-1-1-lesson-2',
    archetype: 'agentic_loop',
    steps: {
      1: [
        [
          'Send user request',
          'Model returns stop_reason: "tool_use"',
          'Execute tool and append tool_result',
        ],
      ],
      3: [
        ['Send user request', 'Model returns stop_reason: "end_turn"'],
        ...[
          'Stop retrying and explain the failure',
          'Hand off to a human with error details',
        ].map((ending) => [
          'Send user request',
          'Model returns stop_reason: "tool_use"',
          'Return tool error (is_error: true)',
          'Model adjusts arguments and retries tool_use',
          'Return tool error (is_error: true)',
          ending,
        ]),
      ],
      4: [
        ['Send user request', 'Stop loop by scanning reply text for "DONE"'],
        ...['Run the partial tool_use request as-is', 'Raise max_tokens and re-send the turn'].map(
          (choice) => [
            'Send user request',
            'Model returns stop_reason: "max_tokens" mid-tool-call',
            choice,
          ]
        ),
      ],
    },
  },
  {
    lessonId: 'topic-2-1-lesson-2',
    archetype: 'tool_choice_router',
    steps: {
      2: [
        ['Set tool_choice: { type: "auto" }', 'Model calls lookup tool and replies'],
        ['Set tool_choice: { type: "any" }', 'Model picks one of the available tools'],
        [
          'Set tool_choice: { type: "tool", name: "extract_invoice" }',
          'Model calls extract_invoice with structured input',
        ],
        ['Set tool_choice: { type: "none" }'],
      ],
      4: [
        [
          'Set tool_choice: { type: "tool", name: "extract_invoice" }',
          'Enable manual extended thinking with forced tool_choice',
        ],
        [
          'Set tool_choice: { type: "any" }',
          'Enable manual extended thinking with tool_choice: "any"',
        ],
        [
          'Set tool_choice: { type: "auto" }',
          'Enable manual extended thinking with tool_choice: "auto"',
        ],
      ],
    },
  },
  {
    lessonId: 'topic-4-2-lesson-3',
    archetype: 'validation_retry',
    steps: {
      3: [
        [
          'Generate structured JSON candidate',
          'Claude reads $700 where the manifest prints $1,200',
          'Send the $500 difference back for 1 repair',
          'Retry 1 reconciles the line sum and total',
        ],
        [
          'Generate structured JSON candidate',
          'Claude leaves out the $500 storage fee stamped waived',
          'Route to a person',
        ],
        [
          'Generate structured JSON candidate',
          'Candidate omits a required field or enum value',
          'Retry 1 still fails schema',
        ],
      ],
    },
  },
  {
    lessonId: 'topic-5-1-lesson-2',
    archetype: 'context_compaction',
    steps: {
      1: [['Append verbose tool outputs']],
      2: [['Append verbose tool outputs', 'Summarize older turns in short free-form prose']],
      3: [
        ['Append verbose tool outputs', 'Summarize older turns in short free-form prose'],
        ['Append verbose tool outputs', 'Overwrite saved database turns with the summary'],
        [
          'Append verbose tool outputs',
          'Add live timestamp to the start of the system prompt',
        ],
        [
          'Append verbose tool outputs',
          'Compact prompt only with structured case facts',
        ],
      ],
    },
  },
];

/** Names of other things on the simulator that a Try it line can point at. */
const SIMULATOR_SCREEN_NAMES = [
  'Before compaction',
  'After compaction',
  'Context window',
  'Exact numbers preserved',
  'Prefix cache hit',
  'Saved history intact',
];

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

test.describe('Ticket #73 — Full 38-Lesson v2 release verification & guest-to-signup E2E', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;
  let allLessons: LoadedLessonBundle[] = [];

  test.beforeAll(async () => {
    const fixture = await createFull38PublicLessonsFixture();
    fixtureCleanup = fixture.cleanup;
    allLessons = fixture.lessons;
    expect(allLessons).toHaveLength(38);

    const releaseId = `${E2E_FULL38_RELEASE_ID}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_FULL38_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-t73',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_FULL38_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-t73',
      databaseUrl: TEST_DB_URL,
    });
    // Reset local test DB IP rate-limit counter so repeated local runs stay deterministic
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

  test('opens all 38 production Lessons and verifies every step renders learner text, 1 widget (0 widget errors), and Tutor opener with zero console/5xx errors and fast p75 load', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const isMobile = testInfo.project.name.includes('mobile');

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    let tutorApiCalls = 0;

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('response', (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/tutor') {
        tutorApiCalls += 1;
      }
    });

    await authenticateLearner(page, `wos_e2e_t73_all38_${testInfo.project.name}_${Date.now()}`);

    // Seed fast in-memory Pinecone chunks covering all listed doc_slugs across all 38 Lessons
    const uniqueDocSlugs = new Set<string>();
    for (const bundle of allLessons) {
      for (const ref of bundle.lesson.core_source_refs) {
        const slug = ref.ref_type === 'section_key' ? ref.ref_value.split('#')[0] : ref.ref_value;
        uniqueDocSlugs.add(slug);
      }
    }
    const seedChunks = [...uniqueDocSlugs].map((slug, idx) => ({
      id: `${slug}#overview#000`,
      chunkText: `Official CCA-F reference passage for ${slug} (#${idx + 1}).`,
      headingPath: `Official Docs > ${slug}`,
      sectionKey: `${slug}#overview`,
      docSlug: slug,
      docTitle: `Docs: ${slug}`,
      citationUrl: `https://docs.anthropic.com/en/docs/${slug}`,
      docVersion: '2026-12-25',
    }));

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
            replies: [],
          }),
        });
        return res.status;
      },
      { namespace: E2E_FULL38_NAMESPACE, chunks: seedChunks }
    );
    expect(adapterStatus).toBe(200);

    // Desktop checks ALL 38 Lessons x all 152 steps exhaustively;
    // mobile checks 1 full 4-step Lesson per Exam Domain (5 Lessons = 20 steps) for responsive layout & sheet opener.
    const lessonsToVerify = isMobile
      ? [
          allLessons.find((b) => b.lesson.lesson_id === 'topic-1-1-lesson-1')!,
          allLessons.find((b) => b.lesson.lesson_id === 'topic-2-1-lesson-1')!,
          allLessons.find((b) => b.lesson.lesson_id === 'topic-3-1-lesson-1')!,
          allLessons.find((b) => b.lesson.lesson_id === 'topic-4-1-lesson-1')!,
          allLessons.find((b) => b.lesson.lesson_id === 'topic-5-1-lesson-1')!,
        ]
      : allLessons;

    const lessonOpenLatenciesMs: number[] = [];
    let totalStepsVerified = 0;

    for (const bundle of lessonsToVerify) {
      const lesson = bundle.lesson;
      const t0 = performance.now();
      await page.goto(`/lessons/${lesson.lesson_id}`, { waitUntil: 'domcontentloaded' });

      // Wait until Step 1 learner text AND widget are visible
      const stepTitle = page.getByTestId('step-title');
      const stepExplain = page.getByTestId('step-explanation');
      const stepSurface = page
        .getByTestId('step-widget-region')
        .locator('[data-testid^="lesson-surface-"]');

      await expect(stepTitle, `${lesson.lesson_id} step 1 title`).toHaveText(
        lesson.teaching_beats[0].learner.title,
        { timeout: 15_000 }
      );
      await expect(stepExplain, `${lesson.lesson_id} step 1 explain`).not.toBeEmpty();
      await expect(stepSurface, `${lesson.lesson_id} step 1 widget`).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(stepSurface.first(), `${lesson.lesson_id} step 1 widget visible`).toBeVisible();

      lessonOpenLatenciesMs.push(Math.round(performance.now() - t0));

      // Verify every step (1..N) of this Lesson
      const totalBeats = lesson.teaching_beats.length;
      for (let stepIdx = 0; stepIdx < totalBeats; stepIdx++) {
        const beat = lesson.teaching_beats[stepIdx];
        if (stepIdx > 0) {
          await page.waitForTimeout(550);
          await page.getByTestId('step-next-button').click();
          await expect(page.getByTestId('step-indicator')).toHaveText(
            `Step ${stepIdx + 1} of ${totalBeats}`,
            { timeout: 10_000 }
          );
        }

        await expect(stepTitle, `${lesson.lesson_id} step ${stepIdx + 1} title`).toHaveText(
          beat.learner.title
        );
        await expect(stepExplain, `${lesson.lesson_id} step ${stepIdx + 1} explain`).not.toBeEmpty();
        await expect(
          page.getByTestId('step-widget-error'),
          `${lesson.lesson_id} step ${stepIdx + 1} widget error`
        ).toHaveCount(0);
        await expect(
          page.getByTestId('surface-error-fallback'),
          `${lesson.lesson_id} step ${stepIdx + 1} error boundary`
        ).toHaveCount(0);
        await expect(stepSurface, `${lesson.lesson_id} step ${stepIdx + 1} exact 1 widget`).toHaveCount(
          1
        );
        await expect(stepSurface.first()).toBeVisible();

        // Check authored Tutor opener (desktop pane always visible; mobile via Tutor sheet)
        if (!isMobile || stepIdx === 0) {
          await openTutorIfMobile(page, isMobile);
          const expectedOpenerSnippet = stripInlineMarkdown(beat.learner.opener).slice(0, 40);
          await expect(
            page.getByTestId('message-assistant').last(),
            `${lesson.lesson_id} step ${stepIdx + 1} opener`
          ).toContainText(expectedOpenerSnippet);
          await closeTutorIfMobile(page, isMobile);
        }

        if (stepIdx === totalBeats - 1) {
          await expect(
            page.getByTestId('take-quiz-button'),
            `${lesson.lesson_id} take quiz button`
          ).toBeVisible();
          await expect(page.getByTestId('finish-lesson-button')).toHaveCount(0);
        }

        totalStepsVerified += 1;
      }
    }

    const p50 = percentile(lessonOpenLatenciesMs, 50);
    const p75 = percentile(lessonOpenLatenciesMs, 75);
    const p95 = percentile(lessonOpenLatenciesMs, 95);
    const max = Math.max(...lessonOpenLatenciesMs);
    console.log(
      `[T73 ${testInfo.project.name}] Verified ${lessonsToVerify.length} Lessons (${totalStepsVerified} steps): ` +
        `open-to-text+widget p50=${p50}ms p75=${p75}ms p95=${p95}ms max=${max}ms | ` +
        `tutorApiCalls=${tutorApiCalls} consoleErrors=${consoleErrors.length} serverErrors=${serverErrors.length}`
    );

    if (!isMobile) {
      expect(lessonsToVerify).toHaveLength(38);
      expect(totalStepsVerified).toBe(152);
    }
    expect(tutorApiCalls).toBe(0);
    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(pageErrors, `Page errors: ${pageErrors.join('; ')}`).toEqual([]);
    expect(serverErrors, `Server 5xx errors: ${serverErrors.join('; ')}`).toEqual([]);
    // Enforce the strict <= 2.5s budget when explicitly benchmarking production builds;
    // keep a generous non-hang guard under `next dev` so CI runner jitter does not flake.
    const maxAllowedP75Ms = process.env.PLAYWRIGHT_STRICT_PERF === '1' ? 2_500 : 10_000;
    expect(p75).toBeLessThanOrEqual(maxAllowedP75Ms);
  });

  test('Issue #105: a walkthrough and a step check mark nothing before the answer, keep their order on reload, and show outcomes after', async ({
    page,
  }, testInfo) => {
    const walkthrough = await readAsset('domain-3/asset_d3_t3_l1_plan_mode_walkthrough.yaml');
    const check = await readAsset('domain-3/asset_d3_t3_l1_plan_mode_check.yaml');
    const firstStage = walkthrough.stages[0];
    const squash = (text: string) => text.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();

    const apiBodies: string[] = [];
    page.on('response', async (res) => {
      if (new URL(res.url()).pathname.startsWith('/api/')) {
        apiBodies.push(await res.text().catch(() => ''));
      }
    });
    /** Every option looks the same apart from its letter and text. */
    const expectNothingMarked = async (options: Locator, count: number) => {
      await expect(options).toHaveCount(count);
      const looks = await options.evaluateAll((els) =>
        els.map((el) => `${el.className}|${el.querySelectorAll('svg').length}`)
      );
      expect(new Set(looks).size, looks.join('\n')).toBe(1);
      await expect(options.locator('input:checked')).toHaveCount(0);
    };
    const orderOf = (options: Locator) =>
      options.evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));

    await authenticateLearner(page, `wos_e2e_i105_${testInfo.project.name}_${Date.now()}`);
    await page.goto('/lessons/topic-3-3-lesson-1');

    // 1. Walkthrough, before a choice
    const widget = page.getByTestId('scenario-walkthrough-widget');
    const choices = widget.locator('label[data-testid^="scenario-choice-"]');
    await expectNothingMarked(choices, firstStage.choices.length);
    await expect(widget.locator('[data-risk-level]')).toHaveCount(0);
    await expect(widget.getByTestId('scenario-latest-outcome')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    const beforeChoice = squash([...apiBodies, await page.content()].join('\n'));
    expect(squash(apiBodies.join('\n'))).toContain(squash(firstStage.choices[0].label).slice(0, 14));
    for (const choice of firstStage.choices) {
      // `summary` is optional
      if (choice.summary) expect(beforeChoice).not.toContain(squash(choice.summary));
      expect(beforeChoice).not.toContain(squash(choice.tradeoff_note));
      expect(beforeChoice).not.toContain(squash(choice.consequence_markdown).slice(0, 40));
    }

    const shownOrder = await orderOf(choices);
    await page.reload();
    await expect(choices).toHaveCount(firstStage.choices.length);
    expect(await orderOf(choices)).toEqual(shownOrder);

    // 2. Walkthrough, after a choice: Learner's outcome shows immediately, other options open under disclosure
    const picked = firstStage.choices[0].choice_id;
    await widget.getByTestId(`scenario-choice-${picked}`).click();
    await widget.getByTestId('scenario-commit-choice').click();
    const latest = widget.getByTestId('scenario-latest-outcome');
    await expect(latest).toBeVisible();
    await latest.getByTestId('scenario-latest-other-options-toggle').click();
    for (const choice of firstStage.choices) {
      const outcome = latest.getByTestId(`scenario-latest-choice-outcome-${choice.choice_id}`);
      await expect(outcome).toBeVisible();
      await expect(outcome).toContainText(squash(choice.consequence_markdown).slice(0, 40));
      await expect(outcome.locator('[data-risk-level]')).toHaveCount(1);
      await expect(outcome.getByText('Your choice')).toHaveCount(
        choice.choice_id === picked ? 1 : 0
      );
    }

    // 3. Step check, before and after the answer
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-button').click();
    const card = page.getByTestId('concept-check-card');
    const options = card.locator('[data-testid^="concept-check-option-"]');
    await expectNothingMarked(options, check.options.length);
    await expect(card.getByTestId('concept-check-feedback')).toBeEmpty();
    await page.waitForLoadState('networkidle');
    const beforeAnswer = squash([...apiBodies, await page.content()].join('\n'));
    const explanation = squash(check.server_only.explanation_summary).slice(0, 40);
    for (const hidden of [
      check.server_only.explanation_summary,
      ...Object.values<string>(check.server_only.per_option_rationales),
    ]) {
      expect(beforeAnswer).not.toContain(squash(hidden).slice(0, 40));
    }

    const checkOrder = await orderOf(options);
    await page.reload();
    await expect(options).toHaveCount(check.options.length);
    expect(await orderOf(options)).toEqual(checkOrder);

    await card
      .getByTestId(`concept-check-option-${check.server_only.correct_option_ids[0]}`)
      .click();
    await card.getByTestId('concept-check-submit').click();
    await expect(card.getByTestId('concept-check-feedback')).toContainText(explanation);

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    ).toBeLessThanOrEqual(1);
  });

  test('Issue #107: an emptied config file fails Check my work and the repaired file passes', async ({
    page,
  }, testInfo) => {
    const asset = await readAsset('domain-3/asset_d3_t1_l1_claude_md_inspector.yaml');
    await authenticateLearner(page, `wos_e2e_i107_${testInfo.project.name}_${Date.now()}`);
    await page.goto('/lessons/topic-3-1-lesson-1');

    // The last step asks for the whole repair.
    for (const step of [2, 3, 4]) {
      await page.waitForTimeout(550);
      await page.getByTestId('step-next-button').click();
      await expect(page.getByTestId('step-indicator')).toHaveText(`Step ${step} of 4`);
    }

    const widget = page.getByTestId('config-inspector-widget');
    const editor = widget.getByTestId('config-inspector-editor');
    const summary = widget.getByTestId('config-validation-summary');
    const check = async (content?: string) => {
      if (content !== undefined) await editor.fill(content);
      const checked = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/a2ui/rpc' &&
          r.request().postDataJSON()?.fn === 'validateConfig'
      );
      await widget.getByTestId('config-inspector-validate-btn').click();
      const body = (await (await checked).json()) as {
        result: { valid: boolean; diagnostics: Array<{ code: string; severity: string }> };
      };
      return body.result;
    };

    // Starting file, then the emptied file: both fail
    expect((await check()).valid).toBe(false);
    const emptied = await check('# Project notes\n');
    expect(emptied.valid).toBe(false);
    expect(emptied.diagnostics.some((d) => d.code.startsWith('CONFIG_RULE_'))).toBe(true);
    await expect(summary).toContainText(/[1-9]\d* things? to fix in this Step/);

    // Repaired file: passes with nothing left to fix
    const repaired = await check(asset.reference_solution.root_claude_md);
    expect(repaired.valid).toBe(true);
    expect(repaired.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    await expect(summary).toHaveText('Step 4 done.');
  });

  test('Issue #108: the Try it lines of Lessons 1.1.2, 2.1.2, 4.2.3 and 5.1.2 can be followed word for word by keyboard', async ({
    page,
  }, testInfo) => {
    test.setTimeout(240_000);
    await authenticateLearner(page, `wos_e2e_i108_${testInfo.project.name}_${Date.now()}`);

    for (const { lessonId, archetype, steps } of TRY_IT_RUNS) {
      const { lesson, assets } = allLessons.find((b) => b.lesson.lesson_id === lessonId)!;
      const simulatorIds = assets
        .filter(({ asset }) => asset.widget_kind === 'simulation_lab')
        .map(({ asset }) => asset.asset_id);
      const simulatorSteps = lesson.teaching_beats.flatMap((beat, i) =>
        beat.asset_ids?.some((id) => simulatorIds.includes(id)) ? [i + 1] : []
      );
      expect(simulatorSteps.length, `${lessonId} has a simulator step`).toBeGreaterThan(0);
      const eventLabels = [
        ...new Set(
          Object.values(SIMULATION_ARCHETYPE_TABLES[archetype].states).flatMap((state) =>
            state.transitions.map((t) => t.label)
          )
        ),
      ];

      for (const stepNumber of simulatorSteps) {
        const where = `${lessonId} step ${stepNumber}`;
        const runs = steps[stepNumber] ?? [];
        expect(runs.length, `${where} has runs to follow`).toBeGreaterThan(0);
        const tryIt = stripInlineMarkdown(
          lesson.teaching_beats[stepNumber - 1].learner.try_it ?? ''
        );
        const pressed = new Set(runs.flat());
        for (const label of eventLabels.filter((l) => tryIt.includes(l))) {
          expect(pressed.has(label), `${where} names "${label}", which no run presses`).toBe(true);
        }

        await page.goto(`/lessons/${lessonId}?step=${stepNumber}`);
        await expect(page.getByTestId('step-indicator')).toHaveText(`Step ${stepNumber} of 4`, {
          timeout: 20_000,
        });
        await expect(page.getByTestId('lesson-teaching-pane')).toContainText(tryIt);
        const sim = page.getByTestId('simulation-lab-widget');
        const stepCount = sim.getByTestId('simulation-step-count');
        const reset = sim.getByTestId('sim-reset-button');
        await expect(stepCount).toBeVisible();
        const seen: string[] = [];

        const tabTo = async (target: Locator) => {
          const focused = () => target.evaluate((el) => el === document.activeElement);
          for (let i = 0; i < 15 && !(await focused()); i += 1) await page.keyboard.press('Tab');
          await expect(target).toBeFocused();
        };

        for (const run of runs) {
          if (await reset.isEnabled()) {
            await reset.focus();
            await page.keyboard.press('Enter');
          }
          await expect(stepCount).toContainText('Steps: 0');

          for (const [index, label] of run.entries()) {
            const choice = sim
              .locator('label[data-testid^="sim-event-"]')
              .filter({ has: page.getByText(label, { exact: true }) });
            await expect(choice, `${where}: "${label}" is on screen`).toHaveCount(1);
            const radio = choice.getByRole('radio');
            const totalChoices = await sim.locator('input[type="radio"]').count();
            const stepBtn = sim.getByTestId('sim-step-button');
            if (totalChoices >= 2) {
              await expect(
                sim.locator('input[type="radio"]:checked'),
                `${where}: nothing pre-selected when ${totalChoices} choices exist`
              ).toHaveCount(0);
              await expect(stepBtn).toBeDisabled();
              await sim.locator('input[type="radio"]').first().focus();
              if (await radio.evaluate((el) => el === document.activeElement)) {
                await page.keyboard.press('Space');
              } else {
                for (let i = 0; i < 8 && !(await radio.isChecked()); i += 1) {
                  await page.keyboard.press('ArrowDown');
                }
              }
            } else {
              await sim.locator('input[type="radio"]:checked').focus();
            }
            await expect(radio, `${where}: "${label}" is picked`).toBeChecked();
            await expect(stepBtn).toBeEnabled();
            await tabTo(stepBtn);
            await page.waitForTimeout(520);
            await page.keyboard.press('Enter');
            await expect(stepCount).toContainText(`Steps: ${index + 1}`);
          }
          seen.push(await sim.innerText());
        }

        for (const name of SIMULATOR_SCREEN_NAMES.filter((n) => tryIt.includes(n))) {
          expect(
            seen.some((text) => text.toLowerCase().includes(name.toLowerCase())),
            `${where} points at "${name}"`
          ).toBe(true);
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
          `${where} fits the screen`
        ).toBeLessThanOrEqual(1);
      }
    }
  });

  test('new guest completes Lesson 1.1.1 quiz on the full 38-Lesson release, signs up, and lands on Lesson 1.1.2 with progress kept', async ({
    page,
  }, testInfo) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
    });

    // 1. Visitor opens landing page and starts Lesson 1.1.1 without an account
    await page.goto('/');
    await Promise.all([
      page.waitForURL('**/lessons/topic-1-1-lesson-1'),
      page.locator('.btn-primary').first().click(),
    ]);

    await expect(page.getByTestId('guest-lesson-header')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'How an agent knows when to stop'
    );

    // 2. Step through all 4 steps and complete the 3-question quiz
    for (let stepIdx = 0; stepIdx < 3; stepIdx++) {
      await page.waitForTimeout(550);
      await page.getByTestId('step-next-button').click();
      await expect(page.getByTestId('step-indicator')).toHaveText(`Step ${stepIdx + 2} of 4`);
    }

    await page.waitForTimeout(550);
    await page.getByTestId('take-quiz-button').click();
    await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible();

    const quizAnswers = ['opt_v3p9k6w4', 'opt_j4v7b6q3', 'opt_w9f3k7m2'] as const;
    for (let q = 0; q < quizAnswers.length; q++) {
      await page.getByTestId(`concept-check-option-${quizAnswers[q]}`).click();
      await page.getByTestId('concept-check-submit').click();
      await expect(page.getByTestId('concept-check-feedback')).toBeVisible();
      await page.waitForTimeout(550);
      if (q < quizAnswers.length - 1) {
        await page.getByTestId('quiz-next-button').click();
      } else {
        await page.getByTestId('quiz-finish-button').click();
      }
    }

    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
    await expect(page.getByTestId('lesson-quiz-score')).toContainText('out of 3');
    const signUpCta = page.getByTestId('lesson-end-next-cta');
    await expect(signUpCta).toHaveAttribute(
      'href',
      '/sign-up?returnTo=%2Flessons%2Ftopic-1-1-lesson-2'
    );

    // 3. Sign up (transfers guest progress via /auth/test-session -> follows returnTo=/lessons/topic-1-1-lesson-2)
    const uid = `wos_e2e_t73_signup_${testInfo.project.name}_${Date.now()}`;
    const transfer = await page.evaluate(async (workosUserId) => {
      const r = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId, email: `${workosUserId}@example.com` }),
      });
      return { status: r.status, body: await r.json() };
    }, uid);
    expect(transfer.status).toBe(200);
    expect(transfer.body.guestTransferOutcome).toBe('transferred');

    // 4. Land on Lesson 1.1.2 directly with zero redirect & real v2 content
    await page.goto('/lessons/topic-1-1-lesson-2');
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-2$/);
    await expect(page.getByTestId('guest-lesson-header')).toHaveCount(0);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(page.getByTestId('step-widget-region').locator('[data-testid^="lesson-surface-"]')).toHaveCount(1);

    // 5. Revisit Lesson 1.1.1 -> completed end screen & score preserved!
    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
    await expect(page.getByTestId('lesson-quiz-score')).toContainText('out of 3');
    await expect(page.getByTestId('lesson-end-next-cta')).toHaveAttribute(
      'href',
      '/lessons/topic-1-1-lesson-2'
    );

    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(pageErrors, `Page errors: ${pageErrors.join('; ')}`).toEqual([]);
    expect(serverErrors, `Server 5xx errors: ${serverErrors.join('; ')}`).toEqual([]);
  });
});
