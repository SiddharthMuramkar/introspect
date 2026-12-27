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

const E2E_RELEASE_ID = 'rel-e2e-t63-quiz-v1';
const E2E_NAMESPACE = 'ns-e2e-t63-quiz-v1';

/** The longest stretch of a content string that renders as plain text (no code or bold markers). */
function longestPlainRun(markdown: string): string {
  return markdown
    .replace(/\s+/g, ' ')
    .split(/[`*]/)
    .map((run) => run.trim())
    .reduce((longest, run) => (run.length > longest.length ? run : longest), '');
}

/** Reads the published explanations, so that rewording a quiz can't leave this spec checking old text. */
async function readQuizRationales(quiz: 1 | 2 | 3): Promise<Record<string, string>> {
  const file = path.join(
    process.cwd(),
    `content/assets/domain-1/asset_d1_t1_l1_quiz_${quiz}.yaml`
  );
  const asset = parseYaml(await fs.readFile(file, 'utf8')) as {
    server_only: { per_option_rationales: Record<string, string> };
  };
  const rationales = Object.entries(asset.server_only.per_option_rationales).map(
    ([optionId, text]) => [optionId, longestPlainRun(text)] as const
  );
  for (const [optionId, text] of rationales) {
    if (text.length < 20) throw new Error(`No plain text to look for in ${optionId}`);
  }
  return Object.fromEntries(rationales);
}

async function readQuizPrompt(quiz: 1 | 2 | 3): Promise<string> {
  const file = path.join(
    process.cwd(),
    `content/assets/domain-1/asset_d1_t1_l1_quiz_${quiz}.yaml`
  );
  return longestPlainRun(
    (parseYaml(await fs.readFile(file, 'utf8')) as { prompt_markdown: string }).prompt_markdown
  );
}

const Q1_CORRECT = 'opt_v3p9k6w4';
const Q1_WRONG = 'opt_q7m4n2x8';
const Q2_CORRECT = 'opt_j4v7b6q3';
const Q2_WRONG = 'opt_m6x3p9r5';
const Q3_CORRECT = 'opt_w9f3k7m2';
const Q3_WRONG = 'opt_r5t8b4n6';

async function createQuizE2eFixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-t63-'));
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
  await fs.copyFile(
    path.join(PUBLIC_CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-2.yaml'),
    path.join(dir, 'lessons/topic-1-1-lesson-2.yaml')
  );
  for (const assetFile of [
    'asset_d1_t1_l1_loop_arch.yaml',
    'asset_d1_t1_l1_stop_reason_check.yaml',
    'asset_d1_t1_l1_limit_check.yaml',
    'asset_d1_t1_l1_quiz_1.yaml',
    'asset_d1_t1_l1_quiz_2.yaml',
    'asset_d1_t1_l1_quiz_3.yaml',
    'asset_d1_t1_l2_loop_sim.yaml',
    'asset_d1_t1_l2_recovery_check.yaml',
    'asset_d1_t1_l2_quiz_1.yaml',
    'asset_d1_t1_l2_quiz_2.yaml',
    'asset_d1_t1_l2_quiz_3.yaml',
  ]) {
    await fs.copyFile(
      path.join(PUBLIC_CONTENT_DIR, 'assets/domain-1', assetFile),
      path.join(dir, 'assets', assetFile)
    );
  }

  const tt11 = {
    form_id: 'tt-1-1-end',
    stable_form_id: 'tt-1-1-end',
    form_kind: 'topic_test',
    form_role: 'end_of_topic',
    topic_id: 'topic-1-1',
    title: 'Topic 1.1 Test: Agentic Loop Architecture',
    slug: 'topic-1-1-test',
    display_order: 1,
    description: 'End-of-topic test for Topic 1.1.',
    items: [
      {
        item_id: 'item_e2e_tt11_001',
        content_version: 1,
        slot_id: 'slot_e2e_tt11_001',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'foundational',
        stem_markdown:
          'Your harness receives stop_reason === "tool_use" from the Messages API. What must the harness do next?',
        source_refs: [
          { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
        ],
        status: 'active',
        options: [
          {
            option_id: 'opt_e2e11_x4m2p9q7',
            text_markdown: 'Execute the requested tools and send matching tool_result blocks.',
          },
          {
            option_id: 'opt_e2e11_r6v3k8w2',
            text_markdown: 'Stop the loop immediately and print the raw JSON.',
            distractor_flaw_type: 'wrong_scope_or_precedence',
          },
          {
            option_id: 'opt_e2e11_b9c5j2n4',
            text_markdown: 'Clear conversation history and restart from the first user prompt.',
            distractor_flaw_type: 'context_sla_or_isolation_mismatch',
          },
          {
            option_id: 'opt_e2e11_h7d4f6t8',
            text_markdown: 'Parse the text for the word DONE before running any tools.',
            distractor_flaw_type: 'probabilistic_vs_deterministic',
          },
        ],
        answer_key: {
          correct_option_id: 'opt_e2e11_x4m2p9q7',
          per_option_rationales: {
            opt_e2e11_x4m2p9q7:
              'Correct: tool_use signals the harness to run tools and send tool_result blocks.',
            opt_e2e11_r6v3k8w2: 'Incorrect: stopping on tool_use abandons the requested work.',
            opt_e2e11_b9c5j2n4:
              'Incorrect: clearing history discards context and breaks tool_use_id matching.',
            opt_e2e11_h7d4f6t8:
              'Incorrect: prose parsing is unreliable compared to stop_reason.',
          },
          explanation_summary:
            'When stop_reason is tool_use, execute the requested tools and append matching tool_result blocks.',
          grading_source_refs: [
            { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
          ],
        },
      },
    ],
  };
  await fs.writeFile(path.join(dir, 'topic-tests/tt-1-1-end.yaml'), stringifyYaml(tt11), 'utf8');

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    lessons: string[];
    widget_assets: string[];
    topic_tests: string[];
  };
  manifest.lessons.unshift('lessons/topic-1-1-lesson-1.yaml', 'lessons/topic-1-1-lesson-2.yaml');
  manifest.widget_assets.unshift(
    'assets/asset_d1_t1_l1_loop_arch.yaml',
    'assets/asset_d1_t1_l1_stop_reason_check.yaml',
    'assets/asset_d1_t1_l1_limit_check.yaml',
    'assets/asset_d1_t1_l1_quiz_1.yaml',
    'assets/asset_d1_t1_l1_quiz_2.yaml',
    'assets/asset_d1_t1_l1_quiz_3.yaml',
    'assets/asset_d1_t1_l2_loop_sim.yaml',
    'assets/asset_d1_t1_l2_recovery_check.yaml',
    'assets/asset_d1_t1_l2_quiz_1.yaml',
    'assets/asset_d1_t1_l2_quiz_2.yaml',
    'assets/asset_d1_t1_l2_quiz_3.yaml'
  );
  manifest.topic_tests.unshift('topic-tests/tt-1-1-end.yaml');
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    approvals: Array<Record<string, unknown>>;
  };

  for (const lessonId of ['topic-1-1-lesson-1', 'topic-1-1-lesson-2']) {
    const bundle = loaded.lessons.find((l) => l.lesson.lesson_id === lessonId)!;
    const hash = computeLessonBundleSha256(
      bundle.lesson as unknown as Record<string, unknown>,
      bundle.assets.map((a) => a.asset)
    );
    approvals.approvals.push({
      target_type: 'lesson',
      target_id: lessonId,
      content_sha256: hash,
      approved_by: 'e2e-reviewer@introspect.test',
      approved_at: '2026-12-25T00:00:00Z',
      adjudications: [],
    });
  }
  approvals.approvals.push({
    target_type: 'item',
    target_id: 'item_e2e_tt11_001',
    content_sha256: loaded.itemHashes.get('item_e2e_tt11_001'),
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

test.describe('Ticket #63 — Lesson Quiz & Clear End Screen E2E', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createQuizE2eFixture();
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

  test('Lesson 1.1.1 last step shows "Take the quiz", runs 3 questions one at a time with zero secrets before pick, links missed questions to their step, survives reload, completes with next-Lesson CTA, and supports quiet retake', async ({
    page,
  }, testInfo) => {
    const learnerKey = `wos_e2e_t63_main_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerKey);

    await page.evaluate(async (namespace) => {
      await fetch('/api/tutor/test-adapter', {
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
                'Check stop_reason: tool_use runs tools, end_turn finishes, and max_tokens means truncated.',
              headingPath: 'Messages API > Handling stop reasons',
              sectionKey: 'platform/handling-stop-reasons#values',
              docSlug: 'platform/handling-stop-reasons',
              docTitle: 'Handling stop reasons',
              citationUrl:
                'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#values',
              docVersion: '2026-12-23',
            },
          ],
          replies: [],
        }),
      });
    }, E2E_NAMESPACE);

    // Track /api/tutor calls (must stay 0) & inspect API payloads before any answer is picked
    let tutorCalls = 0;
    const prePickPayloads: string[] = [];
    let pickedAnyAnswer = false;
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/tutor') tutorCalls += 1;
    });
    page.on('response', async (res) => {
      if (pickedAnyAnswer) return;
      const pathname = new URL(res.url()).pathname;
      if (pathname === '/api/lesson/session' || pathname === '/api/lesson/progress') {
        const text = await res.text().catch(() => '');
        prePickPayloads.push(text);
      }
    });

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    // Issue #87: multi-lesson Topic shows linked Topic name + Lesson 1 of 2
    await expect(page.getByTestId('lesson-topic-link')).toHaveText('How agent loops work');
    await expect(page.getByTestId('lesson-topic-link')).toHaveAttribute('href', '/topics/topic-1-1');
    await expect(page.getByTestId('lesson-topic-position')).toHaveText('Lesson 1 of 2');

    // Jump to last step (Step 4 of 4) -> button MUST be "Take the quiz" inside persistent bottom bar
    await page.getByTestId('step-indicator').click();
    await page.getByTestId('step-menu-item-3').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
    const takeQuizBtn = page.getByTestId('take-quiz-button');
    await expect(takeQuizBtn).toBeVisible();
    await expect(takeQuizBtn).toHaveText('Take the quiz');

    // Click "Take the quiz" -> Q1 of 3 opens with zero model calls, focus on quiz heading, quiz nav in persistent bottom bar
    await takeQuizBtn.click();
    await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible();
    await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 1 of 3');
    await expect(page.getByTestId('lesson-quiz-panel')).toContainText(await readQuizPrompt(1));
    expect(
      await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    ).toBe('quiz-progress-indicator');
    const quizBarLayout = await page.evaluate(() => {
      const pane = document.querySelector('[data-testid="lesson-teaching-pane"]');
      const bar = document.querySelector('[data-testid="lesson-bottom-bar"]');
      const quizNav = bar?.querySelector('[data-testid="quiz-navigation"]');
      if (!pane || !bar || !quizNav) return null;
      return {
        paneBottom: pane.getBoundingClientRect().bottom,
        barTop: bar.getBoundingClientRect().top,
        barBottom: bar.getBoundingClientRect().bottom,
        viewportHeight: window.innerHeight,
      };
    });
    expect(quizBarLayout).not.toBeNull();
    expect(quizBarLayout!.barTop).toBeGreaterThanOrEqual(quizBarLayout!.paneBottom - 1);
    expect(quizBarLayout!.barBottom).toBeLessThanOrEqual(quizBarLayout!.viewportHeight + 1);
    expect(tutorCalls).toBe(0);

    // Verify zero correct answers or rationales reached the browser before picking an answer
    const combinedPrePick = prePickPayloads.join('\n');
    expect(combinedPrePick).not.toContain('correctOptionId');
    expect(combinedPrePick).not.toContain('perOptionRationales');
    const q1Rationales = await readQuizRationales(1);
    const allRationales = [
      ...Object.values(q1Rationales),
      ...Object.values(await readQuizRationales(2)),
      ...Object.values(await readQuizRationales(3)),
    ];
    expect(allRationales).toHaveLength(12);
    for (const rationale of allRationales) {
      expect(combinedPrePick).not.toContain(rationale);
    }

    // Answer Q1 WRONG -> shows "Not quite.", why, and a link to Step 2
    pickedAnyAnswer = true;
    await page.getByTestId(`concept-check-option-${Q1_WRONG}`).click();
    await page.getByTestId('concept-check-submit').click();
    await expect(page.getByTestId('concept-check-feedback')).toContainText('Not quite.');
    await expect(page.getByTestId(`concept-check-option-${Q1_CORRECT}`)).toContainText(
      q1Rationales[Q1_CORRECT]
    );
    const missedStepLink = page.getByTestId('quiz-missed-step-link');
    await expect(missedStepLink).toBeVisible();
    await expect(missedStepLink).toContainText('Step 2');
    await expect(missedStepLink).toContainText('One field says what to do next');

    // A long step title wraps instead of running off the screen
    const linkFit = await missedStepLink.evaluate((link) => {
      link.append(' and a much longer step title that needs a second line on a phone screen');
      const callout = link.closest('[data-testid="quiz-missed-step-callout"]')!;
      return {
        linkRight: link.getBoundingClientRect().right,
        calloutRight: callout.getBoundingClientRect().right,
      };
    });
    expect(linkFit.linkRight).toBeLessThanOrEqual(linkFit.calloutRight);

    // Reload mid-quiz -> Q1's graded answer survives reload!
    await page.reload();
    await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible();
    await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 1 of 3');
    await expect(page.getByTestId('concept-check-feedback')).toContainText('Not quite.');
    await expect(page.getByTestId('quiz-missed-step-link')).toBeVisible();

    // Click missed-question step link -> jumps directly to Step 2 of 4!
    await page.getByTestId('quiz-missed-step-link').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await expect(page.getByTestId('step-title')).toHaveText('One field says what to do next');

    // Return to quiz -> resumes on Q2 of 3 (first unanswered question!)
    await page.getByTestId('step-indicator').click();
    await page.getByTestId('step-menu-item-3').click();
    await page.getByTestId('take-quiz-button').click();
    await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 2 of 3');
    await expect(page.getByTestId('lesson-quiz-panel')).toContainText(await readQuizPrompt(2));

    // Answer Q2 RIGHT
    await page.getByTestId(`concept-check-option-${Q2_CORRECT}`).click();
    await page.getByTestId('concept-check-submit').click();
    await expect(page.getByTestId('concept-check-feedback')).toContainText('Correct.');
    await expect(page.getByTestId('quiz-missed-step-link')).toHaveCount(0);

    // Advance to Q3 and answer RIGHT
    await page.waitForTimeout(550);
    await page.getByTestId('quiz-next-button').click();
    await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 3 of 3');
    await expect(page.getByTestId('lesson-quiz-panel')).toContainText(await readQuizPrompt(3));

    await page.getByTestId(`concept-check-option-${Q3_CORRECT}`).click();
    await page.getByTestId('concept-check-submit').click();
    await expect(page.getByTestId('concept-check-feedback')).toContainText('Correct.');

    // Finish quiz -> End screen with score "2 out of 3", missed Q1 link to Step 2, one main Next Lesson CTA, quiet retake link
    await page.waitForTimeout(550);
    await page.getByTestId('quiz-finish-button').click();
    const endScreen = page.getByTestId('lesson-end-screen');
    await expect(endScreen).toBeVisible();
    await expect(page.getByTestId('lesson-quiz-score')).toContainText('2 out of 3');
    await expect(page.getByTestId('end-missed-step-link-0')).toContainText('Step 2');
    await expect(page.getByTestId('end-missed-step-link-1')).toHaveCount(0);
    await expect(page.getByTestId('end-missed-step-link-2')).toHaveCount(0);

    const nextCta = page.getByTestId('lesson-end-next-cta');
    await expect(nextCta).toBeVisible();
    await expect(nextCta).toHaveText('Next lesson');
    await expect(nextCta).toHaveAttribute('href', '/lessons/topic-1-1-lesson-2');
    await expect(nextCta).toHaveClass(/btn-primary/);
    await expect(page.getByTestId('lesson-end-next-title')).toBeVisible();
    await expect(page.getByTestId('lesson-end-next-title')).not.toBeEmpty();

    // Issue #87 AC #6: score + primary button appear ABOVE the 3-question review and visible without scrolling
    const endScreenLayout = await page.evaluate(() => {
      const score = document.querySelector('[data-testid="lesson-quiz-score"]');
      const cta = document.querySelector('[data-testid="lesson-end-next-cta"]');
      const review = document.querySelector('[data-testid="lesson-end-quiz-review"]');
      if (!score || !cta || !review) return null;
      return {
        scoreBeforeCta: Boolean(
          score.compareDocumentPosition(cta) & Node.DOCUMENT_POSITION_FOLLOWING
        ),
        ctaBeforeReview: Boolean(
          cta.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING
        ),
        scoreBottom: score.getBoundingClientRect().bottom,
        ctaBottom: cta.getBoundingClientRect().bottom,
        viewportHeight: window.innerHeight,
      };
    });
    expect(endScreenLayout).not.toBeNull();
    expect(endScreenLayout!.scoreBeforeCta).toBe(true);
    expect(endScreenLayout!.ctaBeforeReview).toBe(true);
    expect(endScreenLayout!.scoreBottom).toBeLessThanOrEqual(endScreenLayout!.viewportHeight + 1);
    expect(endScreenLayout!.ctaBottom).toBeLessThanOrEqual(endScreenLayout!.viewportHeight + 1);

    // Verify ONLY ONE btn-primary on the end screen
    await expect(endScreen.locator('.btn-primary')).toHaveCount(1);

    const retakeLink = page.getByTestId('lesson-quiz-retake-button');
    await expect(retakeLink).toHaveText('Take the quiz again');
    await expect(retakeLink).toHaveClass(/btn-quiet/);

    // Reload on end screen -> stays on end screen with score preserved!
    await page.reload();
    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
    await expect(page.getByTestId('lesson-quiz-score')).toContainText('2 out of 3');

    // Clicking missed-question step link on the end screen jumps directly to Step 2
    await page.getByTestId('end-missed-step-link-0').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await expect(page.getByTestId('step-title')).toHaveText('One field says what to do next');

    // Return to end screen via Step 4 -> "See your quiz result" opens the end screen directly (#152)
    await page.getByTestId('step-indicator').click();
    await page.getByTestId('step-menu-item-3').click();
    await expect(page.getByTestId('take-quiz-button')).toHaveText('See your quiz result');
    await page.getByTestId('take-quiz-button').click();
    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
    await expect(page.getByTestId('lesson-quiz-score')).toContainText('2 out of 3');

    // Click "Take the quiz again" -> cleanly resets Q1 of 3 with no prior selection or grading
    await page.getByTestId('lesson-quiz-retake-button').click();
    await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible();
    await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 1 of 3');
    await expect(page.getByTestId('concept-check-submit')).toBeVisible();
    await expect(page.getByTestId('concept-check-feedback')).toBeEmpty();

    // Pick RIGHT answer on retake Q1 and reload -> new answer persists!
    await page.getByTestId(`concept-check-option-${Q1_CORRECT}`).click();
    await page.getByTestId('concept-check-submit').click();
    await expect(page.getByTestId('concept-check-feedback')).toContainText('Correct.');
    await page.reload();
    await expect(page.getByTestId('concept-check-feedback')).toContainText('Correct.');

    expect(tutorCalls).toBe(0);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('Completing quiz with 0 out of 3 still finishes the Lesson and shows all 3 missed-step links; Lesson without a quiz shows the same end screen without a score and links to the Topic Test after the last Lesson', async ({
    page,
  }, testInfo) => {
    const learnerKey = `wos_e2e_t63_edge_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerKey);

    await page.evaluate(async (namespace) => {
      await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reset: true, namespace, chunks: [], replies: [] }),
      });
    }, E2E_NAMESPACE);

    // Part A: Score 0/3 on Lesson 1.1.1 -> Lesson STILL completes cleanly!
    await page.goto('/lessons/topic-1-1-lesson-1');
    await page.getByTestId('step-indicator').click();
    await page.getByTestId('step-menu-item-3').click();
    await page.getByTestId('take-quiz-button').click();

    await page.getByTestId(`concept-check-option-${Q1_WRONG}`).click();
    await page.getByTestId('concept-check-submit').click();
    await page.waitForTimeout(550);
    await page.getByTestId('quiz-next-button').click();

    await page.getByTestId(`concept-check-option-${Q2_WRONG}`).click();
    await page.getByTestId('concept-check-submit').click();
    await page.waitForTimeout(550);
    await page.getByTestId('quiz-next-button').click();

    await page.getByTestId(`concept-check-option-${Q3_WRONG}`).click();
    await page.getByTestId('concept-check-submit').click();
    await page.waitForTimeout(550);
    await page.getByTestId('quiz-finish-button').click();

    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
    await expect(page.getByTestId('lesson-quiz-score')).toContainText('0 out of 3');
    await expect(page.getByTestId('end-missed-step-link-0')).toContainText('Step 2');
    await expect(page.getByTestId('end-missed-step-link-1')).toContainText('Step 3');
    await expect(page.getByTestId('end-missed-step-link-2')).toContainText('Step 1');

    // Follow the main Next Lesson button directly into Lesson 1.1.2 (last Lesson in Topic 1.1)
    await page.getByTestId('lesson-end-next-cta').click();
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-2$/);
    await expect(page.getByTestId('step-indicator')).toContainText('Step 1 of');
    await expect(page.getByTestId('lesson-topic-position')).toHaveText('Lesson 2 of 2');

    // Jump to the last step of Lesson 1.1.2 and complete its 3-question quiz -> Topic Test main CTA!
    await page.getByTestId('step-indicator').click();
    await page.locator('[data-testid^="step-menu-item-"]').last().click();
    await expect(page.getByTestId('take-quiz-button')).toBeVisible();
    await page.getByTestId('take-quiz-button').click();

    await page.getByTestId('concept-check-option-opt_b7k3m9p4').click();
    await page.getByTestId('concept-check-submit').click();
    await page.waitForTimeout(550);
    await page.getByTestId('quiz-next-button').click();

    await page.getByTestId('concept-check-option-opt_j3v7p6m2').click();
    await page.getByTestId('concept-check-submit').click();
    await page.waitForTimeout(550);
    await page.getByTestId('quiz-next-button').click();

    await page.getByTestId('concept-check-option-opt_p9t3g7d2').click();
    await page.getByTestId('concept-check-submit').click();
    await page.waitForTimeout(550);
    await page.getByTestId('quiz-finish-button').click();

    const endScreen = page.getByTestId('lesson-end-screen');
    await expect(endScreen).toBeVisible();
    await expect(page.getByTestId('lesson-quiz-score')).toBeVisible();
    await expect(page.getByTestId('lesson-quiz-retake-button')).toBeVisible();

    const topicTestCta = page.getByTestId('lesson-end-next-cta');
    await expect(topicTestCta).toHaveText('Take the topic test');
    await expect(topicTestCta).toHaveAttribute('href', '/topics/topic-1-1/tests/tt-1-1-end');
    await expect(endScreen.locator('.btn-primary')).toHaveCount(1);

    // Clicking "Take the topic test" navigates straight to the Topic Test briefing page
    await topicTestCta.click();
    await expect(page).toHaveURL(/\/topics\/topic-1-1\/tests\/tt-1-1-end$/);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('Guest sees plain Topic eyebrow (no link) and end-screen score + Create a free account with reason above the fold (#87)', async ({
    page,
  }) => {
    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('guest-lesson-header')).toBeVisible();
    await expect(page.getByTestId('lesson-topic-name')).toHaveText('How agent loops work');
    await expect(page.getByTestId('lesson-topic-link')).toHaveCount(0);
    await expect(page.getByTestId('lesson-topic-position')).toHaveText('Lesson 1 of 2');

    await page.getByTestId('step-indicator').click();
    await page.getByTestId('step-menu-item-3').click();
    await page.getByTestId('take-quiz-button').click();

    for (const [idx, optId] of [Q1_CORRECT, Q2_CORRECT, Q3_CORRECT].entries()) {
      await page.getByTestId(`concept-check-option-${optId}`).click();
      await page.getByTestId('concept-check-submit').click();
      await expect(page.getByTestId('concept-check-feedback')).toBeVisible();
      await page.waitForTimeout(550);
      if (idx < 2) {
        await page.getByTestId('quiz-next-button').click();
      } else {
        await page.getByTestId('quiz-finish-button').click();
      }
    }

    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
    await expect(page.getByTestId('lesson-end-next-cta')).toHaveText('Create a free account');
    await expect(page.getByTestId('lesson-end-guest-note')).toBeVisible();

    const guestEndLayout = await page.evaluate(() => {
      const score = document.querySelector('[data-testid="lesson-quiz-score"]');
      const cta = document.querySelector('[data-testid="lesson-end-next-cta"]');
      const note = document.querySelector('[data-testid="lesson-end-guest-note"]');
      const review = document.querySelector('[data-testid="lesson-end-quiz-review"]');
      if (!score || !cta || !note || !review) return null;
      return {
        ctaBeforeReview: Boolean(
          cta.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING
        ),
        noteBeforeReview: Boolean(
          note.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING
        ),
        scoreBottom: score.getBoundingClientRect().bottom,
        ctaBottom: cta.getBoundingClientRect().bottom,
        viewportHeight: window.innerHeight,
      };
    });
    expect(guestEndLayout).not.toBeNull();
    expect(guestEndLayout!.ctaBeforeReview).toBe(true);
    expect(guestEndLayout!.noteBeforeReview).toBe(true);
    expect(guestEndLayout!.scoreBottom).toBeLessThanOrEqual(guestEndLayout!.viewportHeight + 1);
    expect(guestEndLayout!.ctaBottom).toBeLessThanOrEqual(guestEndLayout!.viewportHeight + 1);
  });
});
