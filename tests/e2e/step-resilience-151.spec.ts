import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Page, type Route } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test_151';

const E2E_151_RELEASE_PREFIX = 'rel-e2e-151-step-resilience';
const E2E_151_NAMESPACE = 'ns-e2e-151-step-resilience';

async function createPublicLessonsFixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-151-'));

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
      version_label: `${prodManifest.version_label}-e2e-151`,
      pinecone_namespace: E2E_151_NAMESPACE,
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
          approved_by: 'e2e-151@introspect.test',
          approved_at: '2026-12-27T00:00:00Z',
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

test.describe('Ticket #151 — Step resilience: lost requests, double clicks, conflicts, keyboard & 404/signed-out', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;
  let activeReleaseId = '';

  test.beforeAll(async () => {
    const fixture = await createPublicLessonsFixture();
    fixtureCleanup = fixture.cleanup;
    activeReleaseId = `${E2E_151_RELEASE_PREFIX}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId: activeReleaseId,
      namespace: E2E_151_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-151',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: activeReleaseId,
      namespace: E2E_151_NAMESPACE,
      actor: 'e2e-151',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) await fixtureCleanup();
  });

  test('lost requests and lost replies recover without reload across Choose, Run event, Check my work, and Quick check/Quiz', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await authenticateLearner(page, `wos_151_lost_${testInfo.project.name}_${Date.now()}`);

    // -------------------------------------------------------------------------
    // 1. Walkthrough Choose: drop request, then drop reply
    // -------------------------------------------------------------------------
    await page.goto('/lessons/topic-2-3-lesson-2');
    const walkthrough = page.getByTestId('scenario-walkthrough-widget');
    await expect(walkthrough).toBeVisible({ timeout: 20_000 });

    await walkthrough.locator('input[type="radio"]').first().click();

    // Drop the request before it reaches the server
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

    await walkthrough.getByTestId('scenario-commit-choice').click();
    const swError = walkthrough.locator('[role="alert"]').last();
    await expect(swError).toContainText('No answer from the server. Press the button again.');
    await expect(swError).not.toContainText('Details');
    await expect(swError).not.toContainText(/Failed to fetch|Load failed|NetworkError/i);

    // Next press carries Decision 1 out cleanly (nothing skipped or counted twice)
    await walkthrough.getByTestId('scenario-commit-choice').click();
    await expect(walkthrough.getByTestId('scenario-latest-outcome')).toBeVisible({
      timeout: 10_000,
    });
    await expect(walkthrough.getByTestId('scenario-stage-progress')).toContainText(/Decision 2|Completed/);

    // Move to Step 2 so Decision 2 is active, then drop ONLY the reply
    const nextStepBtn = page.getByTestId('step-next-button');
    if (await nextStepBtn.isVisible()) {
      await page.waitForTimeout(550);
      await nextStepBtn.click();
      await expect(page.getByTestId('step-indicator')).toContainText('Step 2 of', {
        timeout: 10_000,
      });
      await expect(walkthrough.locator('input[type="radio"]').first()).toBeVisible({
        timeout: 10_000,
      });
    }
    await walkthrough.locator('input[type="radio"]').first().click();
    await expect(walkthrough.getByTestId('scenario-commit-choice')).toBeEnabled();
    const rpcCountBeforeDropReply = rpcCount;
    rpcMode = 'drop_reply';
    await walkthrough.getByTestId('scenario-commit-choice').click();
    await expect(walkthrough.locator('[role="alert"]').last()).toContainText(
      'No answer from the server. Press the button again.'
    );
    expect(rpcCount).toBe(rpcCountBeforeDropReply + 1);

    // Next press asks server FIRST and displays the saved Decision 2 result WITHOUT a second POST /api/a2ui/rpc
    await walkthrough.getByTestId('scenario-commit-choice').click();
    await expect(walkthrough.getByTestId('scenario-latest-outcome')).toBeVisible({
      timeout: 10_000,
    });
    expect(rpcCount).toBe(rpcCountBeforeDropReply + 1);
    await page.unroute('**/api/a2ui/rpc', rpcHandler);

    // -------------------------------------------------------------------------
    // 2. Simulator Run event: drop request, then drop reply
    // -------------------------------------------------------------------------
    await page.goto('/lessons/topic-5-1-lesson-2?step=3');
    const sim = page.getByTestId('simulation-lab-widget');
    await expect(sim).toBeVisible({ timeout: 20_000 });
    const stepBtn = sim.getByTestId('sim-step-button');
    const stepCount = sim.getByTestId('simulation-step-count');
    await expect(stepBtn).toBeEnabled();

    rpcCount = 0;
    rpcMode = 'drop_request';
    await page.route('**/api/a2ui/rpc', rpcHandler);

    await stepBtn.click();
    await expect(sim.locator('[role="alert"]').last()).toContainText(
      'No answer from the server. Press the button again.'
    );
    await expect(sim.locator('[role="alert"]').last()).not.toContainText('Details');
    await expect(stepCount).toContainText('Steps: 0');

    // Retry advances once (Steps: 1)
    await page.waitForTimeout(550);
    await stepBtn.click();
    await expect(stepCount).toContainText('Steps: 1', { timeout: 10_000 });

    // Pick next event and drop ONLY the reply
    await sim.locator('input[type="radio"]').first().click();
    await expect(stepBtn).toBeEnabled();
    await page.waitForTimeout(550);
    const simRpcBeforeDropReply = rpcCount;
    rpcMode = 'drop_reply';
    await stepBtn.click();
    await expect(sim.locator('[role="alert"]').last()).toContainText(
      'No answer from the server. Press the button again.'
    );
    expect(rpcCount).toBe(simRpcBeforeDropReply + 1);

    // Next press checks server FIRST -> shows Steps: 2 WITHOUT a second POST /api/a2ui/rpc
    await page.waitForTimeout(550);
    await stepBtn.click();
    await expect(stepCount).toContainText('Steps: 2', { timeout: 10_000 });
    expect(rpcCount).toBe(simRpcBeforeDropReply + 1);
    await page.unroute('**/api/a2ui/rpc', rpcHandler);

    // -------------------------------------------------------------------------
    // 3. Config exercise Check my work: drop request, then drop reply
    // -------------------------------------------------------------------------
    await page.goto('/lessons/topic-2-1-lesson-1');
    const cfg = page.getByTestId('config-inspector-widget');
    await expect(cfg).toBeVisible({ timeout: 20_000 });
    await cfg.getByTestId('config-file-tab-cancel_pickup').click();
    await expect(cfg.getByTestId('config-inspector-editor')).toBeVisible({ timeout: 10_000 });
    const checkWorkBtn = cfg.getByTestId('config-inspector-validate-btn');

    rpcCount = 0;
    rpcMode = 'drop_request';
    await page.route('**/api/a2ui/rpc', rpcHandler);

    await checkWorkBtn.click();
    await expect(cfg.locator('[role="alert"]').last()).toContainText(
      'No answer from the server. Press the button again.'
    );
    await expect(cfg.locator('[role="alert"]').last()).not.toContainText('Details');

    // Retry validates cleanly
    await checkWorkBtn.click();
    await expect(cfg.getByTestId('config-validation-summary')).toBeVisible({ timeout: 10_000 });

    // Edit file slightly, then drop ONLY the reply to Check my work
    const editor = cfg.getByTestId('config-inspector-editor');
    const curVal = await editor.inputValue();
    await editor.fill(`${curVal}\n`);
    await expect(cfg.getByTestId('config-validation-summary')).toHaveText('Check again');

    const cfgRpcBeforeDropReply = rpcCount;
    rpcMode = 'drop_reply';
    await checkWorkBtn.click();
    await expect(cfg.locator('[role="alert"]').last()).toContainText(
      'No answer from the server. Press the button again.'
    );
    expect(rpcCount).toBe(cfgRpcBeforeDropReply + 1);

    // Next press asks server first -> restores saved result WITHOUT firing a second validation RPC
    await checkWorkBtn.click();
    await expect(cfg.getByTestId('config-validation-summary')).not.toHaveText('Check again', {
      timeout: 10_000,
    });
    expect(rpcCount).toBe(cfgRpcBeforeDropReply + 1);
    await page.unroute('**/api/a2ui/rpc', rpcHandler);

    // -------------------------------------------------------------------------
    // 4. Quick check Check answer: drop request (locks -> checking again -> unlocks with "Your answer wasn't checked. Try again."), then drop reply (locks -> checking again -> grades WITH THAT PICK!)
    // -------------------------------------------------------------------------
    await page.goto('/lessons/topic-3-1-lesson-1?step=1');
    const qc = page.getByTestId('concept-check-card').first();
    await expect(qc).toBeVisible({ timeout: 20_000 });
    const qcOptions = qc.locator('[data-testid^="concept-check-option-"]');
    const qcSubmit = qc.getByTestId('concept-check-submit');

    // First: drop request AND fail first session lookup so "checking again" stays visible with pick locked
    let failSessionLookupCount = 1;
    const sessionLookupHandler = async (route: Route) => {
      if (route.request().method() === 'GET' && failSessionLookupCount > 0) {
        failSessionLookupCount -= 1;
        await route.abort('failed');
        return;
      }
      await route.continue();
    };
    await page.route('**/api/lesson/session*', sessionLookupHandler);
    rpcMode = 'drop_request';
    await page.route('**/api/a2ui/rpc', rpcHandler);

    await qcOptions.nth(0).click();
    await qcSubmit.click();

    const checkingAgain = qc.getByTestId('concept-check-checking-again');
    await expect(checkingAgain).toHaveAttribute('role', 'status');
    await expect(checkingAgain).toContainText(
      "We don't know yet if your answer arrived. Checking again."
    );
    await expect(checkingAgain).not.toContainText('Details');
    // Pick MUST stay locked while checking again
    await expect(qcOptions.nth(1)).toBeDisabled();

    // Press "Check answer" -> immediate lookup succeeds and confirms ungraded -> unlocks pick!
    await qcSubmit.click();
    await expect(qc.locator('[role="alert"]').last()).toContainText(
      "Your answer wasn't checked. Try again."
    );
    await expect(qc.locator('[role="alert"]').last()).not.toContainText('Details');
    await expect(qcOptions.nth(1)).toBeEnabled();

    // Now switch to option 1 and drop ONLY the reply (server grades option 1!)
    await qcOptions.nth(1).click();
    failSessionLookupCount = 1;
    rpcMode = 'drop_reply';
    await qcSubmit.click();

    await expect(checkingAgain).toContainText(
      "We don't know yet if your answer arrived. Checking again."
    );
    await expect(qcOptions.nth(0)).toBeDisabled();

    // Press "Check answer" -> server confirms graded WITH option 1 (the pick on screen, NOT option 0!)
    await qcSubmit.click();
    await expect(qc.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 10_000 });
    const option1Result = await qcOptions.nth(1).getAttribute('data-result');
    expect(['right', 'wrong', 'tried']).toContain(option1Result);
    expect(await qcOptions.nth(0).getAttribute('data-result')).toBeNull();

    await page.unroute('**/api/a2ui/rpc', rpcHandler);
    await page.unroute('**/api/lesson/session*', sessionLookupHandler);
  });

  test('double clicks on Next step (60/150/300 ms, fast & slow), Send/Stop, Start over, extra-practice Check answer, and Topic Test Next/Previous/Review & submit do what one click does', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_151_dbl_${testInfo.project.name}_${Date.now()}`);

    // Configure deterministic Tutor adapter for Send/Stop + extra practice ConceptCheck
    await page.evaluate(async (namespace) => {
      await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          replies: [
            {
              matchUserText: 'Double click test question',
              delayMs: 300,
              content: 'Here is a single clean answer.',
              finishReason: 'stop',
            },
            {
              matchUserText: 'Slow stream to stop',
              delayMs: 2500,
              content: 'This slow answer can be stopped cleanly.',
              finishReason: 'stop',
            },
            {
              matchUserText: 'Show me another way',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_cc_extra_151',
                      name: 'open_concept_check',
                      args: {
                        surfaceId: 'extra_cc_151',
                        checkId: 'extra_cc_151',
                        prompt: 'Which option confirms double-click safety?',
                        examDomain: '1.3',
                        taskStatement: '1.3',
                        options: [
                          { id: 'opt_a', label: 'Option A' },
                          { id: 'opt_b', label: 'Option B' },
                        ],
                        correctOptionIds: ['opt_a'],
                        rationale: 'Option A confirms the 500 ms swap guard.',
                        perOptionRationales: {
                          opt_a: 'Option A confirms the 500 ms swap guard prevents accidental double jumps.',
                          opt_b: 'Option B skips the swap guard and allows duplicate step jumps.',
                        },
                        citationIndices: [],
                      },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  content: 'Try this extra practice check below.',
                  finishReason: 'stop',
                },
              ],
            },
          ],
        }),
      });
    }, E2E_151_NAMESPACE);

    // -------------------------------------------------------------------------
    // 1. Next step double clicks at 60, 150, 300 ms (fast server) + only left Step marked done
    // -------------------------------------------------------------------------
    await page.goto('/lessons/topic-1-3-lesson-3');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4', {
      timeout: 20_000,
    });
    const nextBtn = page.getByTestId('step-next-button');

    // 60 ms double click: Step 1 -> Step 2 ONLY
    await nextBtn.click();
    await page.waitForTimeout(60);
    await nextBtn.click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4', { timeout: 10_000 });
    await page.waitForTimeout(550);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');

    // Verify ONLY Step 1 (beatIndex 0) was marked done!
    const progressAfterStep1 = await page.evaluate(async () => {
      const res = await fetch('/api/lesson/progress?lessonId=topic-1-3-lesson-3', {
        credentials: 'same-origin',
      });
      return res.json();
    });
    expect(progressAfterStep1.progress.completedBeats).toEqual([0]);

    // 150 ms double click: Step 2 -> Step 3 ONLY
    await nextBtn.click();
    await page.waitForTimeout(150);
    await nextBtn.click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4', { timeout: 10_000 });
    await page.waitForTimeout(550);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');

    // 300 ms double click with SLOW server (700 ms): not grey at 100 ms, turns grey after 300 ms, moves ONLY 1 Step
    let slowProgress = true;
    const slowProgressRoute = async (route: Route) => {
      if (slowProgress && route.request().method() === 'POST') {
        await new Promise((r) => setTimeout(r, 700));
      }
      await route.continue();
    };
    await page.route('**/api/lesson/progress', slowProgressRoute);

    const clickStart = Date.now();
    await nextBtn.click();
    await page.waitForTimeout(100);
    // Must NOT be grey/disabled before 300 ms!
    await expect(nextBtn).toBeEnabled();
    await page.waitForTimeout(200);
    // Second click at ~300 ms
    await nextBtn.click({ force: true });
    // After 300 ms while request is still in flight (~420 ms elapsed), button turns disabled/grey
    await page.waitForTimeout(120);
    if (Date.now() - clickStart < 680) {
      await expect(nextBtn).toBeDisabled();
    }
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4', { timeout: 10_000 });
    slowProgress = false;
    await page.unroute('**/api/lesson/progress', slowProgressRoute);

    // -------------------------------------------------------------------------
    // 2. Send and Stop double clicks
    // -------------------------------------------------------------------------
    if (isMobile) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible({ timeout: 10_000 });
    }
    const composer = page.locator('#lesson-tutor-composer');
    const sendBtn = page.getByTestId('tutor-send-button');
    await composer.fill('Double click test question');
    const sendBox = await sendBtn.boundingBox();
    expect(sendBox).not.toBeNull();
    // Rapid double click at the exact Send/Stop slot
    await page.mouse.click(sendBox!.x + sendBox!.width / 2, sendBox!.y + sendBox!.height / 2);
    await page.waitForTimeout(100);
    await page.mouse.click(sendBox!.x + sendBox!.width / 2, sendBox!.y + sendBox!.height / 2);

    // Reply MUST finish cleanly (NOT stopped by the second click!)
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Here is a single clean answer.',
      { timeout: 15_000 }
    );
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0);

    // Now test Stop double click: send a slow message, wait >550ms, type next text, double-click Stop -> does NOT re-send
    await page.waitForTimeout(550);
    await composer.fill('Slow stream to stop');
    await sendBtn.click();
    const stopBtn = page.getByTestId('tutor-stop-button');
    await expect(stopBtn).toBeVisible({ timeout: 5_000 });
    await page.waitForTimeout(550);
    const userCountBeforeStop = await page.getByTestId('message-user').count();
    await composer.fill('Should NOT send on Stop double click');
    const stopBox = await stopBtn.boundingBox();
    expect(stopBox).not.toBeNull();
    await page.mouse.click(stopBox!.x + stopBox!.width / 2, stopBox!.y + stopBox!.height / 2);
    await page.waitForTimeout(120);
    await page.mouse.click(stopBox!.x + stopBox!.width / 2, stopBox!.y + stopBox!.height / 2);
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
    await page.waitForTimeout(400);
    // No extra user message was sent!
    expect(await page.getByTestId('message-user').count()).toBe(userCountBeforeStop);

    // -------------------------------------------------------------------------
    // 3. Double click on Check answer in extra practice -> does NOT trigger Discuss with tutor
    // -------------------------------------------------------------------------
    await page.waitForTimeout(550);
    await page.getByTestId('show-another-way-button').click();
    if (isMobile) {
      await expect(page.getByTestId('message-assistant').last()).toContainText(
        'Try this extra practice check below.',
        { timeout: 15_000 }
      );
      await page.getByTestId('tutor-sheet-close').click();
    }
    const extraCc = page.getByTestId('extra-widgets-region').getByTestId('concept-check-card');
    await expect(extraCc).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
    const userMsgsBeforeExtraCheck = await page.getByTestId('message-user').count();
    await extraCc.locator('[data-testid^="concept-check-option-"]').first().click();
    const extraSubmitBtn = extraCc.getByTestId('concept-check-submit');
    const extraBox = await extraSubmitBtn.boundingBox();
    expect(extraBox).not.toBeNull();
    // Double click right on Check answer (which swaps to Discuss with tutor!)
    await page.mouse.click(extraBox!.x + extraBox!.width / 2, extraBox!.y + extraBox!.height / 2);
    await page.waitForTimeout(120);
    await page.mouse.click(extraBox!.x + extraBox!.width / 2, extraBox!.y + extraBox!.height / 2);
    await expect(extraCc.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(400);
    // Must NOT have sent a Tutor message!
    expect(await page.getByTestId('message-user').count()).toBe(userMsgsBeforeExtraCheck);

    // -------------------------------------------------------------------------
    // 4. Double click on Start over in ScenarioWalkthrough
    // -------------------------------------------------------------------------
    await page.goto('/lessons/topic-2-3-lesson-2');
    const walkthrough = page.getByTestId('scenario-walkthrough-widget');
    await expect(walkthrough).toBeVisible({ timeout: 20_000 });
    await walkthrough.locator('input[type="radio"]').first().click();
    await walkthrough.getByTestId('scenario-commit-choice').click();
    await expect(walkthrough.getByTestId('scenario-latest-outcome')).toBeVisible({ timeout: 10_000 });
    const startOverBtn = walkthrough.getByTestId('scenario-reset-walkthrough');
    await expect(startOverBtn).toBeVisible({ timeout: 10_000 });
    await startOverBtn.scrollIntoViewIfNeeded();
    await page.waitForTimeout(550);
    const startOverBox = await startOverBtn.boundingBox();
    expect(startOverBox).not.toBeNull();
    await page.mouse.click(
      startOverBox!.x + startOverBox!.width / 2,
      startOverBox!.y + startOverBox!.height / 2
    );
    await page.waitForTimeout(120);
    await page.mouse.click(
      startOverBox!.x + startOverBox!.width / 2,
      startOverBox!.y + startOverBox!.height / 2
    );
    await expect(walkthrough.getByTestId('scenario-latest-outcome')).toHaveCount(0, {
      timeout: 10_000,
    });
    await expect(walkthrough.locator('input[type="radio"]:checked')).toHaveCount(0);

    // -------------------------------------------------------------------------
    // 5. Topic Test double clicks on Next, Previous, and Review & submit
    // -------------------------------------------------------------------------
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('question-counter')).toContainText('Question 1 of');

    // Double click Next -> lands on Question 2 (NOT 3!)
    const testNext = page.getByTestId('next-question-button');
    await testNext.click();
    await page.waitForTimeout(120);
    await testNext.click();
    await expect(page.getByTestId('question-counter')).toContainText('Question 2 of');

    // Wait 550 ms, double click Previous -> lands on Question 1
    await page.waitForTimeout(550);
    const testPrev = page.getByTestId('prev-question-button');
    await testPrev.click();
    await page.waitForTimeout(120);
    await testPrev.click({ force: true });
    await expect(page.getByTestId('question-counter')).toContainText('Question 1 of');

    // Double click Review & submit -> stays on Review screen (does NOT click jump or submit underneath!)
    const reviewBtn = page.getByTestId('review-submit-button');
    const reviewBox = await reviewBtn.boundingBox();
    expect(reviewBox).not.toBeNull();
    await page.mouse.click(reviewBox!.x + reviewBox!.width / 2, reviewBox!.y + reviewBox!.height / 2);
    await page.waitForTimeout(120);
    await page.mouse.click(reviewBox!.x + reviewBox!.width / 2, reviewBox!.y + reviewBox!.height / 2);
    await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(300);
    await expect(page.getByTestId('review-before-submit')).toBeVisible();
  });

  test('serialized saves under 2s delay + lost reply never self-conflict; real conflict preserves both sides across typing/Check my work/reload; offline edit syncs within 10s', async ({
    browser,
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const learnerUid = `wos_151_sync_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerUid);

    // -------------------------------------------------------------------------
    // 1. Fast typing + quick quiz pick changes under 2s delay + 1 lost reply -> ZERO conflict
    // -------------------------------------------------------------------------
    await page.goto('/lessons/topic-2-1-lesson-1');
    const cfg = page.getByTestId('config-inspector-widget');
    await expect(cfg).toBeVisible({ timeout: 20_000 });
    const learnerTabPatch = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        res.url().includes('/api/a2ui/surfaces/') &&
        res.status() === 200,
      { timeout: 10_000 }
    );
    await cfg.getByTestId('config-file-tab-cancel_pickup').click();
    const editor = cfg.getByTestId('config-inspector-editor');
    await expect(editor).toBeVisible({ timeout: 10_000 });
    await learnerTabPatch;

    let dropOnePatchReply = true;
    const slowPatchHandler = async (route: Route) => {
      if (route.request().method() !== 'PATCH') {
        await route.continue();
        return;
      }
      await new Promise((r) => setTimeout(r, 2000));
      if (dropOnePatchReply) {
        dropOnePatchReply = false;
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.continue();
    };
    await page.route('**/api/a2ui/surfaces/*', slowPatchHandler);

    const baseText = await editor.inputValue();
    // Fast burst edits while 2s PATCH requests + 1 lost reply are occurring
    await editor.fill(`${baseText}\n// burst 1`);
    await page.waitForTimeout(600);
    await editor.fill(`${baseText}\n// burst 2`);
    await page.waitForTimeout(600);
    const finalFastText = `${baseText}\n// burst 3 final`;
    await editor.fill(finalFastText);

    // Wait for serialized saves to settle
    await expect(page.getByTestId('draft-conflict-banner')).toHaveCount(0);
    await page.waitForTimeout(5500);
    await expect(page.getByTestId('draft-conflict-banner')).toHaveCount(0);
    await page.unroute('**/api/a2ui/surfaces/*', slowPatchHandler);

    // Quick quiz pick changes under 2s delay + 1 lost reply -> ZERO conflict
    await page.goto('/lessons/topic-3-1-lesson-1?step=1');
    const qc = page.getByTestId('concept-check-card').first();
    await expect(qc).toBeVisible({ timeout: 20_000 });
    dropOnePatchReply = true;
    await page.route('**/api/a2ui/surfaces/*', slowPatchHandler);
    const opts = qc.locator('[data-testid^="concept-check-option-"]');
    await opts.nth(0).click();
    await page.waitForTimeout(600);
    await opts.nth(1).click();
    await page.waitForTimeout(600);
    await opts.nth(0).click();
    await page.waitForTimeout(5500);
    await expect(page.getByTestId('draft-conflict-banner')).toHaveCount(0);
    await page.unroute('**/api/a2ui/surfaces/*', slowPatchHandler);

    // -------------------------------------------------------------------------
    // 2. Real conflict between 2 browsers + Check my work + reload + both resolution buttons
    // -------------------------------------------------------------------------
    const ctx2 = await browser.newContext({
      viewport: page.viewportSize() ?? { width: 1280, height: 800 },
    });
    const page2 = await ctx2.newPage();
    try {
      await authenticateLearner(page2, learnerUid);

      await page.goto('/lessons/topic-2-1-lesson-1');
      await page2.goto('/lessons/topic-2-1-lesson-1');
      const editor1 = page.getByTestId('config-inspector-editor');
      const editor2 = page2.getByTestId('config-inspector-editor');
      await expect(editor1).toBeVisible({ timeout: 20_000 });
      await expect(editor2).toBeVisible({ timeout: 20_000 });

      const initialContent = await editor1.inputValue();
      const tab2Text = `${initialContent}\n// saved by tab 2`;
      const tab1Text = `${initialContent}\n// local edit in tab 1`;

      // Tab 2 saves first
      const tab2Patch = page2.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          res.url().includes('/api/a2ui/surfaces/') &&
          res.status() === 200,
        { timeout: 10_000 }
      );
      await editor2.fill(tab2Text);
      await tab2Patch;

      // Tab 1 edits -> hits real 409 conflict
      await editor1.fill(tab1Text);
      const conflictBanner = page.getByTestId('draft-conflict-banner');
      await expect(conflictBanner).toBeVisible({ timeout: 10_000 });
      await expect(conflictBanner).toContainText(
        'You changed this in another tab or on another computer.'
      );
      await expect(conflictBanner).toContainText(
        "The version you see here isn't saved yet. Choose which one to keep."
      );
      await expect(conflictBanner).not.toContainText('Draft conflict detected');
      await expect(conflictBanner).not.toContainText('draftFiles');
      await expect(conflictBanner.getByTestId('conflict-keep-local')).toHaveText('Keep this version');
      await expect(conflictBanner.getByTestId('conflict-use-server')).toHaveText(
        'Use the other version'
      );

      // During conflict: typing more, pressing Check my work, and reloading MUST NOT change tab 2's saved file
      const tab1MoreText = `${tab1Text}\n// typed during conflict`;
      await editor1.fill(tab1MoreText);
      await page.waitForTimeout(700);
      await page.getByTestId('config-inspector-validate-btn').click();
      await expect(page.getByTestId('config-validation-summary')).toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(700);

      // Reload page2 -> server file MUST still equal tab2Text!
      await page2.reload();
      await expect(page2.getByTestId('config-inspector-editor')).toHaveValue(tab2Text, {
        timeout: 15_000,
      });

      // Reload page1 -> conflict box AND unsaved local text MUST still be there!
      await page.reload();
      await expect(page.getByTestId('draft-conflict-banner')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('config-inspector-editor')).toHaveValue(tab1MoreText);

      // Click "Use the other version" -> adopts tab2Text
      await page.getByTestId('conflict-use-server').click();
      await expect(page.getByTestId('draft-conflict-banner')).toHaveCount(0, { timeout: 10_000 });
      await expect(page.getByTestId('config-inspector-editor')).toHaveValue(tab2Text);

      // Create a second conflict and click "Keep this version" -> saves tab1's version!
      const tab2Text2 = `${initialContent}\n// tab 2 round 2`;
      const tab1KeepText = `${initialContent}\n// tab 1 kept version`;
      const tab2Patch2 = page2.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          res.url().includes('/api/a2ui/surfaces/') &&
          res.status() === 200,
        { timeout: 10_000 }
      );
      await page2.getByTestId('config-inspector-editor').fill(tab2Text2);
      await tab2Patch2;

      await page.getByTestId('config-inspector-editor').fill(tab1KeepText);
      await expect(page.getByTestId('draft-conflict-banner')).toBeVisible({ timeout: 10_000 });
      const keepPatch = page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          res.url().includes('/api/a2ui/surfaces/') &&
          res.status() === 200,
        { timeout: 10_000 }
      );
      await page.getByTestId('conflict-keep-local').click();
      await keepPatch;
      await expect(page.getByTestId('draft-conflict-banner')).toHaveCount(0, { timeout: 10_000 });
      await page2.reload();
      await expect(page2.getByTestId('config-inspector-editor')).toHaveValue(tab1KeepText, {
        timeout: 15_000,
      });

      // -----------------------------------------------------------------------
      // 3. Offline edit -> go online -> wait <= 10s -> second browser sees edit
      // -----------------------------------------------------------------------
      const offlineText = `${initialContent}\n// edited while offline 151`;
      await page.context().setOffline(true);
      await page.getByTestId('config-inspector-editor').fill(offlineText);
      await page.waitForTimeout(900);
      await page.context().setOffline(false);

      await expect
        .poll(
          async () => {
            await page2.reload();
            return page2.getByTestId('config-inspector-editor').inputValue();
          },
          { timeout: 10_000, intervals: [1500, 2000, 2500] }
        )
        .toBe(offlineText);
    } finally {
      await ctx2.close();
    }
  });

  test('keyboard scrolling immediately on Lesson open & after Skip to main content; exact focus targets without text outlines across Lesson, Quiz, and Topic Test', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await authenticateLearner(page, `wos_151_kbd_${testInfo.project.name}_${Date.now()}`);

    // 1. Immediate PageDown/Space/ArrowDown/End scroll on Lesson open AND first Tab -> Skip to main content
    await page.goto('/lessons/topic-2-1-lesson-1');
    const pane = page.getByTestId('lesson-teaching-pane');
    await expect(pane).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('config-inspector-widget')).toBeVisible({ timeout: 20_000 });

    // First Tab goes to Skip to main content
    await page.keyboard.press('Tab');
    const firstTabbedText = await page.evaluate(() => document.activeElement?.textContent?.trim());
    expect(firstTabbedText).toBe('Skip to main content');

    // Reload fresh and press PageDown/Space/ArrowDown/End WITHOUT clicking
    await page.reload();
    await expect(pane).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('config-inspector-widget')).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="lesson-teaching-pane"]');
      if (el) el.scrollTop = 0;
    });
    await page.keyboard.press('PageDown');
    const afterPageDown = await pane.evaluate((el) => el.scrollTop);
    expect(afterPageDown).toBeGreaterThan(0);

    await page.keyboard.press('ArrowDown');
    const afterArrowDown = await pane.evaluate((el) => el.scrollTop);
    expect(afterArrowDown).toBeGreaterThanOrEqual(afterPageDown);

    await page.keyboard.press('End');
    const afterEnd = await pane.evaluate((el) => el.scrollTop);
    expect(afterEnd).toBeGreaterThanOrEqual(afterArrowDown);

    // Reload fresh, use Skip to main content, then scroll with Space/PageDown with NO focus outline
    await page.reload();
    await expect(pane).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('config-inspector-widget')).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(50);
    const paneOutline = await pane.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(paneOutline).toBe('none');
    await page.keyboard.press('Space');
    const afterSkipSpace = await pane.evaluate((el) => el.scrollTop);
    expect(afterSkipSpace).toBeGreaterThan(0);

    // 2. Config exercise: Check my work & Reset keep focus on Check my work; Ask Tutor keeps focus on button
    await page.getByTestId('config-file-tab-cancel_pickup').click();
    await expect(page.getByTestId('config-inspector-editor')).toBeVisible({ timeout: 10_000 });
    const checkBtn = page.getByTestId('config-inspector-validate-btn');
    await checkBtn.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('config-validation-summary')).toBeVisible({ timeout: 10_000 });
    await expect(checkBtn).toBeFocused();

    // Edit so Reset appears, press Reset with keyboard -> focus moves to Check my work
    const cfgEditor = page.getByTestId('config-inspector-editor');
    await cfgEditor.fill(`${await cfgEditor.inputValue()}\n// temp`);
    const resetFileBtn = page.getByTestId('config-reset-file');
    await expect(resetFileBtn).toBeVisible({ timeout: 5_000 });
    await resetFileBtn.focus();
    await page.keyboard.press('Enter');
    await expect(checkBtn).toBeFocused({ timeout: 10_000 });

    // 3. Walkthrough: Choose focuses outcome (no outline); Start over focuses first choice
    await page.goto('/lessons/topic-2-3-lesson-2');
    const walkthrough = page.getByTestId('scenario-walkthrough-widget');
    await expect(walkthrough).toBeVisible({ timeout: 20_000 });
    await walkthrough.locator('input[type="radio"]').first().click();
    const chooseBtn = walkthrough.getByTestId('scenario-commit-choice');
    await chooseBtn.focus();
    await page.keyboard.press('Enter');
    const outcome = walkthrough.getByTestId('scenario-latest-outcome');
    await expect(outcome).toBeVisible({ timeout: 10_000 });
    await expect(outcome).toBeFocused();
    expect(await outcome.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');

    await page.waitForTimeout(550);
    const startOverBtn = walkthrough.getByTestId('scenario-reset-walkthrough');
    await startOverBtn.focus();
    await page.keyboard.press('Enter');
    await expect(walkthrough.locator('input[type="radio"]').first()).toBeFocused({
      timeout: 10_000,
    });

    // 4. Simulator: Run event focuses button (or first choice if disabled), Reset focuses first choice
    await page.goto('/lessons/topic-5-1-lesson-2?step=3');
    const sim = page.getByTestId('simulation-lab-widget');
    await expect(sim).toBeVisible({ timeout: 20_000 });
    const runBtn = sim.getByTestId('sim-step-button');
    await runBtn.focus();
    await page.keyboard.press('Enter');
    await expect(sim.getByTestId('simulation-step-count')).toContainText('Steps: 1', {
      timeout: 10_000,
    });
    // After step 1 there are >= 2 choices so Run event is disabled -> focus moves to first choice!
    await expect(sim.locator('input[type="radio"]').first()).toBeFocused({ timeout: 5_000 });
    const simResetBtn = sim.getByTestId('sim-reset-button');
    await simResetBtn.focus();
    await page.keyboard.press('Enter');
    await expect(sim.locator('input[type="radio"]').first()).toBeFocused({ timeout: 10_000 });

    // 5. Lesson Quiz: Next question focuses "Question 2 of 3" with pane at top and NO outline
    await page.goto('/lessons/topic-1-3-lesson-3?view=quiz&question=1');
    const quizIndicator = page.getByTestId('quiz-progress-indicator');
    await expect(quizIndicator).toContainText('Question 1 of', { timeout: 20_000 });
    await page.getByTestId('lesson-quiz-panel').locator('[data-testid^="concept-check-option-"]').first().click();
    await page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-submit').click();
    await expect(page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-feedback')).toBeVisible({
      timeout: 10_000,
    });
    await page.waitForTimeout(550);
    const quizNext = page.getByTestId('quiz-next-button');
    await quizNext.focus();
    await page.keyboard.press('Enter');
    await expect(quizIndicator).toContainText('Question 2 of', { timeout: 10_000 });
    await expect(quizIndicator).toBeFocused();
    expect(await quizIndicator.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
    expect(await pane.evaluate((el) => el.scrollTop)).toBe(0);

    // 6. Topic Test: Review & submit focuses review heading; Back to questions focuses "Question X of Y" at top
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    const reviewBtn = page.getByTestId('review-submit-button');
    await reviewBtn.focus();
    await page.keyboard.press('Enter');
    const reviewHeading = page.locator('#review-heading');
    await expect(reviewHeading).toBeVisible({ timeout: 10_000 });
    await expect(reviewHeading).toBeFocused();
    expect(await reviewHeading.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');

    await page.waitForTimeout(550);
    const backBtn = page.getByTestId('review-back-button');
    await backBtn.focus();
    await page.keyboard.press('Enter');
    const qHeading = page.locator('#question-heading');
    await expect(qHeading).toBeVisible({ timeout: 10_000 });
    await expect(qHeading).toBeFocused();
    expect(await qHeading.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('signed out in another tab shows inline Sign in link returning to exact Step or Quiz question with work intact; mistyped Lesson URL returns 404 without release name', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const learnerUid = `wos_151_auth_${testInfo.project.name}_${Date.now()}`;
    await authenticateLearner(page, learnerUid);

    // 1. Mistyped Lesson URL -> HTTP 404, no internal release name, wrong-Topic copy style
    const notFoundRes = await page.goto('/lessons/this-lesson-does-not-exist-151');
    expect(notFoundRes?.status()).toBe(404);
    await expect(page.getByTestId('lesson-not-found')).toBeVisible();
    await expect(page.getByText('Lesson unavailable')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: "We can't find this lesson." })
    ).toBeVisible();
    await expect(
      page.getByText(
        'This lesson is not in the current course. Go back to the course to pick any topic or lesson.'
      )
    ).toBeVisible();
    const recovery = page.getByRole('main', { name: "We can't find this lesson." });
    await expect(recovery).toBeFocused();
    await expect(recovery).toHaveAttribute('id', 'main-content');
    await expect(recovery).toHaveCSS('outline-style', 'none');
    const backToCourse = recovery.getByRole('link', { name: 'Back to course' });
    await expect(backToCourse).toHaveAttribute('href', '/course');
    await page.keyboard.press('Tab');
    await expect(backToCourse).toBeFocused();
    await expect(backToCourse).toHaveCSS('outline-width', '2px');
    await expect(page.locator('body')).not.toContainText(activeReleaseId);

    // 2. Signed out on Step 2 with unsaved config edit -> Next step shows signed-out message + Sign in link -> returns to Step 2 with edit intact
    await page.goto('/lessons/topic-2-1-lesson-1?step=2');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4', { timeout: 20_000 });
    const step2TabPatch = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        res.url().includes('/api/a2ui/surfaces/') &&
        res.status() === 200,
      { timeout: 10_000 }
    );
    await page.getByTestId('config-file-tab-issue_freight_credit').click();
    const editor = page.getByTestId('config-inspector-editor');
    await expect(editor).toBeVisible({ timeout: 20_000 });
    await step2TabPatch;
    const beforeSignOutText = await editor.inputValue();
    const unsavedEdit = `${beforeSignOutText}\n// unsaved before sign-out 151`;

    // Clear cookies to simulate signing out in another tab, then edit & press Next step
    await page.context().clearCookies();
    await editor.fill(unsavedEdit);
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-button').click();

    const navError = page.getByTestId('step-navigation-error');
    await expect(navError).toBeVisible({ timeout: 10_000 });
    await expect(navError).toContainText("You're signed out. Sign in to go on.");
    await expect(navError).not.toContainText('Details');
    const signInLink = navError.getByTestId('signed-out-signin-link');
    await expect(signInLink).toHaveText('Sign in');
    await expect(signInLink).toHaveClass(/text-accent/);
    await expect(signInLink).toHaveClass(/underline/);
    const href = await signInLink.getAttribute('href');
    expect(href).toContain('/sign-in?returnTo=');
    expect(decodeURIComponent(href!)).toContain('/lessons/topic-2-1-lesson-1?');

    // Click Sign in, re-authenticate, and follow returnTo back to Step 2 with work intact!
    await signInLink.click();
    await expect(page).toHaveURL(/\/sign-in\?returnTo=/, { timeout: 10_000 });
    const returnTo = new URL(page.url()).searchParams.get('returnTo');
    expect(returnTo).toBeTruthy();

    await page.evaluate(async (uid) => {
      await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId: uid, email: `${uid}@example.com` }),
      });
    }, learnerUid);

    await page.goto(returnTo!);
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4', { timeout: 20_000 });
    await expect(page.getByTestId('config-inspector-editor')).toHaveValue(unsavedEdit, {
      timeout: 15_000,
    });

    // 3. Signed out on Quiz Question 2 -> Check answer shows signed-out message -> Sign in returns to Question 2!
    await page.goto('/lessons/topic-1-3-lesson-3?view=quiz&question=2');
    await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 2 of', {
      timeout: 20_000,
    });
    const quizCard = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
    await quizCard.locator('[data-testid^="concept-check-option-"]').first().click();

    await page.context().clearCookies();
    await quizCard.getByTestId('concept-check-submit').click();
    const quizError = quizCard.locator('[role="alert"]').last();
    await expect(quizError).toContainText("You're signed out. Sign in to go on.");
    const quizSignInHref = await quizError.getByTestId('signed-out-signin-link').getAttribute('href');
    expect(decodeURIComponent(quizSignInHref!)).toContain('view=quiz');
    expect(decodeURIComponent(quizSignInHref!)).toContain('question=2');

    await quizError.getByTestId('signed-out-signin-link').click();
    await expect(page).toHaveURL(/\/sign-in\?returnTo=/, { timeout: 10_000 });
    const quizReturnTo = new URL(page.url()).searchParams.get('returnTo');
    await page.evaluate(async (uid) => {
      await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId: uid, email: `${uid}@example.com` }),
      });
    }, learnerUid);

    await page.goto(quizReturnTo!);
    await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 2 of', {
      timeout: 20_000,
    });
  });
});
