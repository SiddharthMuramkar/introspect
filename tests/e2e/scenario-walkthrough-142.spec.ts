import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease, type LoadedLessonBundle } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { LOOK_LOCK_VIEWPORTS } from '@/lib/look-lock/manifest';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_142_RELEASE_PREFIX = 'rel-e2e-142-walkthrough-v1';
const E2E_142_NAMESPACE = 'ns-e2e-142-walkthrough-v1';

async function createWalkthrough21Fixture(): Promise<{
  dir: string;
  walkthroughLessons: LoadedLessonBundle[];
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-142-'));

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
      version_label: `${prodManifest.version_label}-e2e-142`,
      pinecone_namespace: E2E_142_NAMESPACE,
      corpus_version: prodManifest.corpus_version ?? '2026-12-25',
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
          approved_by: 'e2e-142@introspect.test',
          approved_at: '2026-12-27T00:00:00Z',
          adjudications: [],
        })),
        ...m1Approvals.approvals.filter((a) => a.target_type !== 'lesson'),
      ],
    }),
    'utf8'
  );

  const walkthroughLessons = loaded.lessons.filter((bundle) =>
    bundle.assets.some((a) => a.asset.widget_kind === 'scenario_walkthrough')
  );

  return {
    dir,
    walkthroughLessons,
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

/**
 * Verifies that the outcome box's heading label AND first line of the outcome card are both
 * visible inside the scrolling lesson pane (`lesson-teaching-pane`) without manual scrolling.
 */
async function expectOutcomeTopVisibleInPane(
  page: Page,
  outcomeBox: Locator,
  label: string
): Promise<void> {
  await expect(outcomeBox, `${label}: outcome box visible`).toBeVisible({ timeout: 10_000 });
  const visibleCheck = await outcomeBox.evaluate((box) => {
    const pane = box.closest('[data-testid="lesson-teaching-pane"]') as HTMLElement | null;
    const paneRect = pane
      ? pane.getBoundingClientRect()
      : { top: 0, bottom: window.innerHeight };
    const heading = box.querySelector('[data-testid="scenario-outcome-label"]') as HTMLElement | null;
    const firstCard = box.querySelector('[data-selected="true"]') as HTMLElement | null;
    const headingRect = heading?.getBoundingClientRect();
    const cardRect = firstCard?.getBoundingClientRect();
    return {
      paneTop: Math.round(paneRect.top),
      paneBottom: Math.round(paneRect.bottom),
      headingTop: headingRect ? Math.round(headingRect.top) : -1,
      headingBottom: headingRect ? Math.round(headingRect.bottom) : -1,
      firstLineBottom: cardRect ? Math.round(cardRect.top + 36) : -1,
    };
  });
  expect(
    visibleCheck.headingTop,
    `${label}: outcome heading clipped above pane (${JSON.stringify(visibleCheck)})`
  ).toBeGreaterThanOrEqual(visibleCheck.paneTop - 2);
  expect(
    visibleCheck.headingBottom,
    `${label}: outcome heading below pane (${JSON.stringify(visibleCheck)})`
  ).toBeLessThanOrEqual(visibleCheck.paneBottom);
  expect(
    visibleCheck.firstLineBottom,
    `${label}: first line of outcome not visible in pane (${JSON.stringify(visibleCheck)})`
  ).toBeLessThanOrEqual(visibleCheck.paneBottom);
}

test.describe('Ticket #142 — Scenario Walkthrough outcome-first layout, Step ownership & interactive UX', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;
  let walkthroughLessons: LoadedLessonBundle[] = [];

  test.beforeAll(async () => {
    const fixture = await createWalkthrough21Fixture();
    fixtureCleanup = fixture.cleanup;
    walkthroughLessons = fixture.walkthroughLessons;
    expect(walkthroughLessons).toHaveLength(21);

    const releaseId = `${E2E_142_RELEASE_PREFIX}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_142_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-142',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_142_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-142',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) {
      await fixtureCleanup();
    }
  });

  test('verifies all 21 Lessons and 23 continued Steps at 1512x850 and 1728x990 for scroll-into-view (right & wrong), direct open decision, closed heights <= 1,140px and outcome+open <= 1,400px', async ({
    page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const isMobile = testInfo.project.name.includes('mobile');
    // Desktop checks ALL 21 Lessons at both 1512x850 and 1728x990 (right choices at 1512x850, wrong choices at 1728x990, plus both right & wrong in-lesson verification).
    // Mobile checks a representative 3-step Lesson (2.3.2) so mobile CI stays fast while verifying responsive scroll-into-view.
    const viewportsToRun = isMobile
      ? [{ id: 'mobile-390', width: 390, height: 844, pickKind: 'low' as const }]
      : [
          { ...LOOK_LOCK_VIEWPORTS[0], pickKind: 'low' as const },
          { ...LOOK_LOCK_VIEWPORTS[1], pickKind: 'wrong' as const },
        ];

    const lessonsForRun = isMobile
      ? [walkthroughLessons.find((b) => b.lesson.lesson_id === 'topic-2-3-lesson-2')!]
      : walkthroughLessons;

    const uniqueDocSlugs = new Set<string>();
    for (const bundle of walkthroughLessons) {
      for (const ref of bundle.lesson.core_source_refs) {
        uniqueDocSlugs.add(
          ref.ref_type === 'section_key' ? ref.ref_value.split('#')[0] : ref.ref_value
        );
      }
    }
    const seedChunks = [...uniqueDocSlugs].map((slug, idx) => ({
      id: `${slug}#overview#000`,
      chunkText: `Reference text for ${slug} (#${idx + 1}).`,
      headingPath: `Docs > ${slug}`,
      sectionKey: `${slug}#overview`,
      docSlug: slug,
      docTitle: `Docs: ${slug}`,
      citationUrl: `https://docs.anthropic.com/en/docs/${slug}`,
      docVersion: '2026-12-25',
    }));

    for (const vp of viewportsToRun) {
      if (!isMobile) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
      }
      await authenticateLearner(page, `wos_e2e_142_${vp.id}_${Date.now()}`);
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
              deterministicShuffle: true,
              replies: [],
            }),
          });
          return res.status;
        },
        { namespace: E2E_142_NAMESPACE, chunks: seedChunks }
      );
      expect(adapterStatus).toBe(200);

      let continuedStepsVerified = 0;

      for (const bundle of lessonsForRun) {
        const lesson = bundle.lesson;
        const swAsset = bundle.assets.find((a) => a.asset.widget_kind === 'scenario_walkthrough')!
          .asset;
        if (swAsset.widget_kind !== 'scenario_walkthrough') continue;

        const beatOrder = lesson.teaching_beats.map((b) => b.beat_id);
        const stageById = new Map(swAsset.stages.map((s) => [s.stage_id, s]));
        let sawFirstWalkthroughStep = false;
        let lastWalkthroughBeatIdx = -1;
        for (let i = 0; i < lesson.teaching_beats.length; i += 1) {
          if (lesson.teaching_beats[i].asset_ids.includes(swAsset.asset_id)) {
            lastWalkthroughBeatIdx = i;
          }
        }
        let lastBottomBarClickAt = 0;

        await page.goto(`/lessons/${lesson.lesson_id}`, { waitUntil: 'domcontentloaded' });

        for (let beatIdx = 0; beatIdx <= lastWalkthroughBeatIdx; beatIdx += 1) {
          const beat = lesson.teaching_beats[beatIdx];
          if (beatIdx > 0) {
            const elapsed = Date.now() - lastBottomBarClickAt;
            if (lastBottomBarClickAt > 0 && elapsed < 560) {
              await page.waitForTimeout(560 - elapsed);
            }
            await page.getByTestId('step-next-button').click();
            lastBottomBarClickAt = Date.now();
            await expect(page.getByTestId('step-indicator')).toHaveText(
              `Step ${beatIdx + 1} of ${lesson.teaching_beats.length}`,
              { timeout: 10_000 }
            );
          }
          if (!beat.asset_ids.includes(swAsset.asset_id)) continue;

          const widget = page.getByTestId('scenario-walkthrough-widget');
          await expect(widget).toBeVisible({ timeout: 15_000 });

          // AC 2: On all 23 continued Steps (Spec 4 replaced 6 of the original 29 with interactive Labs), the open decision comes directly under the progress dots!
          if (sawFirstWalkthroughStep) {
            continuedStepsVerified += 1;
            await expect(
              widget.getByTestId('scenario-latest-outcome'),
              `${vp.id} ${lesson.lesson_id} Step ${beatIdx + 1} should open on new decision, not old outcome`
            ).toHaveCount(0);
            await expect(widget.getByTestId('scenario-active-stage')).toBeVisible();
            await expect(widget.getByTestId('scenario-decision-history')).toBeVisible();
          }
          sawFirstWalkthroughStep = true;

          // AC 3 (desktop): Opening height with everything closed <= 1,140 px
          if (!isMobile) {
            const openHeight = await widget.evaluate((el) =>
              Math.ceil(el.getBoundingClientRect().height)
            );
            expect(
              openHeight,
              `${vp.id} ${lesson.lesson_id} Step ${beatIdx + 1} opening height`
            ).toBeLessThanOrEqual(1140);
          }

          // Commit every stage belonging to this Step
          for (let guard = 0; guard < swAsset.stages.length + 1; guard += 1) {
            const completed = (await widget.getAttribute('data-completed')) === 'true';
            if (completed) break;
            const currentStageId = (await widget.getAttribute('data-current-stage-id')) ?? '';
            const stageDef = stageById.get(currentStageId);
            if (!stageDef) break;
            const stageBeatPos = stageDef.beat_id ? beatOrder.indexOf(stageDef.beat_id) : beatIdx;
            if (stageBeatPos > beatIdx) break;

            // Pick a right (low-risk) choice at 1512x850, and a wrong (high/medium-risk) choice at 1728x990!
            const targetChoice =
              vp.pickKind === 'low'
                ? stageDef.choices.find((c) => c.risk_level === 'low') ?? stageDef.choices[0]
                : stageDef.choices.find((c) => c.risk_level === 'high') ??
                  stageDef.choices.find((c) => c.risk_level === 'medium') ??
                  stageDef.choices[stageDef.choices.length - 1];

            await widget.getByTestId(`scenario-choice-${targetChoice.choice_id}`).click();
            const rpcDone = page.waitForResponse(
              (res) =>
                new URL(res.url()).pathname === '/api/a2ui/rpc' &&
                res.request().method() === 'POST' &&
                res.status() === 200,
              { timeout: 15_000 }
            );
            await widget.getByTestId('scenario-commit-choice').click();
            await rpcDone;

            // AC 1: Outcome heading & first line visible without manual scroll (for both right & wrong, including last decision!)
            const outcomeBox = widget.getByTestId('scenario-latest-outcome');
            await expectOutcomeTopVisibleInPane(
              page,
              outcomeBox,
              `${vp.id} ${lesson.lesson_id} ${currentStageId} (${vp.pickKind})`
            );

            // AC 6: Live region announces outcome and never says "Outcomes for all ... options are now shown"
            const liveText = (await widget.getByTestId('scenario-status-live').textContent()) ?? '';
            expect(liveText).toContain(targetChoice.label);
            expect(liveText).not.toMatch(/Outcomes for all/i);

            // AC 3 (desktop): Closed height after commit <= 1,400 when outcome+open decision shown, <= 1,140 when completed
            if (!isMobile) {
              const nowCompleted = (await widget.getAttribute('data-completed')) === 'true';
              const postHeight = await widget.evaluate((el) =>
                Math.ceil(el.getBoundingClientRect().height)
              );
              const maxAllowed = nowCompleted ? 1140 : 1400;
              expect(
                postHeight,
                `${vp.id} ${lesson.lesson_id} ${currentStageId} post-commit height (completed=${nowCompleted})`
              ).toBeLessThanOrEqual(maxAllowed);
            }
          }
        }
      }

      if (!isMobile) {
        // Spec 4 (#139) replaced 6 continued walkthrough Steps with interactive Labs (29 -> 23).
        expect(continuedStepsVerified).toBe(23);
      }
    }
  });

  test('verifies reload & back-navigation ("Decision outcome"), single-open accordion staying in view, keyboard open/close, Tutor buttons, Start over, and Tutor-built walkthrough without Steps', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const isMobile = testInfo.project.name.includes('mobile');
    if (!isMobile) {
      await page.setViewportSize({ width: 1512, height: 850 });
    }

    await authenticateLearner(page, `wos_e2e_142_ux_${testInfo.project.name}_${Date.now()}`);
    const adapterStatus = await page.evaluate(
      async ({ namespace }) => {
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
                id: 'mcp/spec-server-resources#overview#000',
                chunkText: 'MCP Resources expose read-only URI context.',
                headingPath: 'MCP > Resources',
                sectionKey: 'mcp/spec-server-resources#overview',
                docSlug: 'mcp/spec-server-resources',
                docTitle: 'MCP Resources',
                citationUrl: 'https://modelcontextprotocol.io/docs/concepts/resources',
                docVersion: '2026-12-25',
              },
            ],
            replies: [
              {
                matchUserText: 'architectural trade-offs',
                content: 'Here is how the trade-offs compare across your choices [1].',
                finishReason: 'stop',
              },
              {
                matchUserText: 'architectural trade-offs',
                content: 'Here is a closer look at why that decision trade-off matters [1].',
                finishReason: 'stop',
              },
              {
                matchUserText: 'Show me another way',
                steps: [
                  {
                    toolCalls: [
                      {
                        id: 'call_142_tutor_walk',
                        name: 'open_scenario_walkthrough',
                        args: {
                          surfaceId: 'scn_tutor_nosteps',
                          title: 'Extra Tutor Walkthrough',
                          stages: [
                            {
                              stageId: 'tw_1',
                              title: 'Tutor Decision 1',
                              prompt: 'First Tutor choice?',
                              rightChoiceId: 't1_a',
                              choices: [
                                {
                                  choiceId: 't1_a',
                                  label: 'Expose static schema as a Resource',
                                  consequence: 'Clients read it directly without tool loops.',
                                  riskLevel: 'low',
                                  nextStageId: 'tw_2',
                                },
                                {
                                  choiceId: 't1_b',
                                  label: 'Wrap every doc in a Tool',
                                  consequence: 'Bloats the tool list.',
                                  riskLevel: 'high',
                                  nextStageId: 'tw_2',
                                },
                              ],
                            },
                            {
                              stageId: 'tw_2',
                              title: 'Tutor Decision 2',
                              prompt: 'Second Tutor choice?',
                              rightChoiceId: 't2_a',
                              choices: [
                                {
                                  choiceId: 't2_a',
                                  label: 'Use a URI template for thousands of items',
                                  consequence: 'Keeps discovery lightweight.',
                                  riskLevel: 'low',
                                  nextStageId: null,
                                },
                                {
                                  choiceId: 't2_b',
                                  label: 'List 10,000 static URIs',
                                  consequence: 'Floods context.',
                                  riskLevel: 'high',
                                  nextStageId: null,
                                },
                              ],
                            },
                          ],
                        },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    content: 'Opened an extra walkthrough for practice [1].',
                    finishReason: 'stop',
                  },
                ],
              },
            ],
          }),
        });
        return res.status;
      },
      { namespace: E2E_142_NAMESPACE }
    );
    expect(adapterStatus).toBe(200);

    // Use topic-2-3-lesson-2 (3 decisions across Steps 1, 2, 3)
    await page.goto('/lessons/topic-2-3-lesson-2');
    const widget = page.getByTestId('scenario-walkthrough-widget');
    await expect(widget).toBeVisible({ timeout: 15_000 });

    // Step 1: commit Decision 1
    await widget.locator('label[data-testid^="scenario-choice-"]').first().click();
    await widget.getByTestId('scenario-commit-choice').click();
    await expect(widget.getByTestId('scenario-outcome-label')).toHaveText('Latest decision outcome');
    await expect(widget.getByTestId('scenario-decision-history')).toHaveCount(0);

    // Keyboard open & close of "What the other options lead to"
    const othersToggle = widget.getByTestId('scenario-latest-other-options-toggle');
    await expect(othersToggle).toContainText('What the other options lead to');
    await othersToggle.focus();
    await page.keyboard.press('Enter');
    await expect(widget.getByTestId('scenario-latest-other-options')).toHaveAttribute('open', '');
    await expect(widget.getByTestId('scenario-latest-ask-tutor')).toHaveText(
      'Ask Tutor about this decision'
    );
    await page.keyboard.press('Space');
    await expect(widget.getByTestId('scenario-latest-other-options')).not.toHaveAttribute(
      'open',
      ''
    );

    // Reload Step 1 -> Decision 1 outcome ("Latest decision outcome") stays on top, open Decision 2 stays below!
    await page.reload();
    await expect(widget.getByTestId('scenario-outcome-label')).toHaveText('Latest decision outcome');
    await expect(widget.getByTestId('scenario-active-stage')).toContainText('Decision 2');

    // Step 2: opens directly on Decision 2, Decision 1 closed row below
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await expect(widget.getByTestId('scenario-latest-outcome')).toHaveCount(0);
    await expect(widget.getByTestId('scenario-active-stage')).toContainText('Decision 2');
    await widget.locator('label[data-testid^="scenario-choice-"]').first().click();
    await widget.getByTestId('scenario-commit-choice').click();
    await expect(widget.getByTestId('scenario-outcome-label')).toHaveText('Latest decision outcome');

    // Step 3: opens directly on Decision 3, commit -> completes with Decision 3 outcome on top and rows 1 & 2 closed
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
    await expect(widget.getByTestId('scenario-latest-outcome')).toHaveCount(0);
    await widget.locator('label[data-testid^="scenario-choice-"]').first().click();
    await widget.getByTestId('scenario-commit-choice').click();
    await expect(widget.getByTestId('scenario-completed-banner')).toBeVisible();
    await expect(widget.getByTestId('scenario-outcome-label')).toHaveText('Latest decision outcome');

    // Single-open accordion + keyboard open/close + clicked row stays in view!
    const row0Toggle = widget.getByTestId('scenario-history-toggle-0');
    const row1Toggle = widget.getByTestId('scenario-history-toggle-1');
    await row0Toggle.focus();
    await page.keyboard.press('Enter');
    await expect(widget.getByTestId('scenario-history-details-0')).toHaveAttribute('open', '');
    await expect(widget.getByTestId('scenario-history-details-1')).not.toHaveAttribute('open', '');

    // Click Row 1 while Row 0 is open -> Row 0 closes, Row 1 opens AND stays inside the visible pane!
    await row1Toggle.click();
    await expect(widget.getByTestId('scenario-history-details-0')).not.toHaveAttribute('open', '');
    await expect(widget.getByTestId('scenario-history-details-1')).toHaveAttribute('open', '');
    const row1InView = await widget.getByTestId('scenario-history-entry-1').evaluate((li) => {
      const pane = li.closest('[data-testid="lesson-teaching-pane"]') as HTMLElement | null;
      const bounds = pane ? pane.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
      const r = li.getBoundingClientRect();
      return r.top >= bounds.top - 2 && r.top <= bounds.bottom;
    });
    expect(row1InView).toBe(true);

    // Go back to Step 2 -> Decision 2 outcome at top with label "Decision outcome" (since Decision 3 exists!),
    // complete box below, and timeline rows 1 & 3!
    await page.waitForTimeout(550);
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await expect(widget.getByTestId('scenario-outcome-label')).toHaveText('Decision outcome');
    await expect(widget.getByTestId('scenario-history-entry-0')).toBeVisible();
    await expect(widget.getByTestId('scenario-history-entry-2')).toBeVisible();
    await expect(widget.getByTestId('scenario-history-entry-1')).toHaveCount(0);

    // Test "Discuss trade-offs with Tutor" button keeps its name and works
    const discussBtn = widget.getByTestId('scenario-discuss-tradeoffs');
    await expect(discussBtn).toContainText('Discuss trade-offs with Tutor');
    await discussBtn.click();
    if (isMobile) {
      await expect(page.getByTestId('tutor-sheet')).toBeVisible({ timeout: 10_000 });
    }
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'trade-offs compare across your choices',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('tutor-send-button')).toBeVisible({ timeout: 10_000 });
    if (isMobile) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // Test "Ask Tutor about this decision" inside outcome box's disclosure
    await widget.getByTestId('scenario-latest-other-options-toggle').click();
    await widget.getByTestId('scenario-latest-ask-tutor').click();
    if (isMobile) {
      await expect(page.getByTestId('tutor-sheet')).toBeVisible({ timeout: 10_000 });
    }
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'why that decision trade-off matters',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('tutor-send-button')).toBeVisible({ timeout: 10_000 });
    if (isMobile) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // Test "Start over" resets cleanly
    const resetBtn = widget.getByTestId('scenario-reset-walkthrough');
    await expect(resetBtn).toContainText('Start over');
    await resetBtn.click();
    await expect(widget.getByTestId('scenario-completed-banner')).toHaveCount(0);
    await expect(widget.getByTestId('scenario-latest-outcome')).toHaveCount(0);
    await expect(widget.getByTestId('scenario-decision-history')).toHaveCount(0);
    await expect(widget.getByTestId('scenario-active-stage')).toContainText('Decision 1');

    // Walkthrough without Steps (Tutor-built via Show me another way):
    // opens on open decision, reloads on open decision mid-way, reloads on last outcome when all made!
    if (isMobile) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible({ timeout: 10_000 });
    }
    await page.getByTestId('show-another-way-button').click();
    if (isMobile) {
      await expect(page.getByTestId('message-assistant').last()).toContainText(
        'Opened an extra walkthrough',
        { timeout: 10_000 }
      );
      await page.getByTestId('tutor-sheet-close').click();
    }
    const extraWalkthrough = page
      .getByTestId('extra-widgets-region')
      .getByTestId('scenario-walkthrough-widget');
    await expect(extraWalkthrough).toBeVisible({ timeout: 15_000 });
    await extraWalkthrough.getByTestId('scenario-choice-t1_a').click();
    await extraWalkthrough.getByTestId('scenario-commit-choice').click();
    await expect(extraWalkthrough.getByTestId('scenario-latest-outcome')).toBeVisible();

    // Reload mid-way -> Tutor walkthrough (no Steps) opens on Decision 2, Decision 1 closed below
    await page.reload();
    await expect(extraWalkthrough).toBeVisible({ timeout: 15_000 });
    await expect(extraWalkthrough.getByTestId('scenario-latest-outcome')).toHaveCount(0);
    await expect(extraWalkthrough.getByTestId('scenario-active-stage')).toContainText(
      'Tutor Decision 2'
    );
    await expect(extraWalkthrough.getByTestId('scenario-history-entry-0')).toBeVisible();

    // Finish Decision 2 & reload -> opens on Decision 2 outcome + complete box + Decision 1 closed row
    await extraWalkthrough.getByTestId('scenario-choice-t2_a').click();
    await extraWalkthrough.getByTestId('scenario-commit-choice').click();
    await expect(extraWalkthrough.getByTestId('scenario-completed-banner')).toBeVisible();
    await page.reload();
    await expect(extraWalkthrough.getByTestId('scenario-outcome-label')).toHaveText(
      'Latest decision outcome'
    );
    await expect(extraWalkthrough.getByTestId('scenario-completed-banner')).toBeVisible();
    await expect(extraWalkthrough.getByTestId('scenario-history-entry-0')).toBeVisible();

    // Reset test adapter so subsequent E2E specs start with clean defaults
    await page.evaluate(async () => {
      await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reset: true, deterministicShuffle: false }),
      });
    });
  });
});
