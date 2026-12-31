import { expect, test } from '@playwright/test';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { createMilestone1WithSimulators } from './helpers/milestone1-simulators';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-a2ui-v1';
const E2E_NAMESPACE = 'ns-e2e-a2ui-v1';

const SECRET_RATIONALE_E2E = 'SECRET_E2E_CONCEPT_RATIONALE_DO_NOT_LEAK_4411';

test.describe('A2UI Stage Host, Persistent Tabs, Optimistic Drafts, Widgets & Isolation (Desktop + 390px Mobile)', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createMilestone1WithSimulators({
      beatSimulators: { beat_1_identity_gate: ['agentic_loop'] },
      includeAgenticLoopAsset: true,
    });
    fixtureCleanup = fixture.cleanup;
    await publishRelease({
      dir: fixture.dir,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-a2ui',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-a2ui',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) await fixtureCleanup();
  });

  test('opens the current step authored widget immediately with zero model calls, opens SimulationLab + ArchitectureDiagram + inline ConceptCheck, preserves drafts & scroll across tabs and mobile Tutor|Stage toggles, handles $0 RPCs, Ask Tutor, 409 conflict UI, ErrorBoundary isolation & sign-out draft purge', async ({
    page,
  }, testInfo) => {
    const isMobileProject = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_a2ui_${testInfo.project.name}_${Date.now()}`;

    await page.goto('/');

    // 1. Authenticate test learner
    const authRes = await page.evaluate(async (workosUserId) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workosUserId,
          email: `${workosUserId}@example.com`,
        }),
      });
      return { status: res.status, body: await res.json() };
    }, learnerKey);
    expect(authRes.status).toBe(200);

    // 2. Register deterministic Pinecone + multi-step LithosAI tool scripts
    const adapterRes = await page.evaluate(
      async ({ namespace, secretRationale }) => {
        const res = await fetch('/api/tutor/test-adapter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reset: true,
            namespace,
            chunks: [
              {
                id: 'agent-sdk/hooks#outputs#000',
                chunkText:
                  'PreToolUse hooks return hookSpecificOutput with permissionDecision "deny" to deterministically block over-cap refunds.',
                headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
                sectionKey: 'agent-sdk/hooks#outputs',
                docSlug: 'agent-sdk/hooks',
                docTitle: 'Claude Agent SDK — Hooks',
                citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
                docVersion: '2026-12-23',
              },
            ],
            replies: [
              // Turn 1 (Step 1): Typed request triggers show_another_way -> opens SimulationLab + ArchitectureDiagram (2 extra widgets)
              {
                matchUserText: 'Open my interactive lab',
                steps: [
                  {
                    toolCalls: [
                      {
                        id: 'call_saw_a2ui_1',
                        name: 'show_another_way',
                        args: { learnerGoal: 'Open my interactive lab widgets' },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    toolCalls: [
                      {
                        id: 'call_sim_1',
                        name: 'open_simulation_lab',
                        args: {
                          surfaceId: 'sim_loop_e2e',
                          archetype: 'agentic_loop',
                          title: 'Agentic Loop Lab',
                          scenarioSummary:
                            'Step through Messages API stop_reason transitions.',
                        },
                      },
                      {
                        id: 'call_arch_1',
                        name: 'open_architecture_diagram',
                        args: {
                          surfaceId: 'arch_hooks_e2e',
                          title: 'Refund Hook Architecture',
                          subtitle: 'PreToolUse refund gate',
                          layout: 'dag_lr',
                          nodes: [
                            {
                              id: 'agent',
                              label: 'Support Agent',
                              role: 'agent',
                              detail: 'Invokes tools inside the agentic loop.',
                            },
                            {
                              id: 'pre_hook',
                              label: 'PreToolUse Gate',
                              role: 'hook',
                              detail: 'Blocks refunds above $500.',
                            },
                            {
                              id: 'refund_tool',
                              label: 'process_refund',
                              role: 'tool',
                              detail: 'Executes payout only when allowed.',
                            },
                          ],
                          edges: [
                            {
                              id: 'e1',
                              from: 'agent',
                              to: 'pre_hook',
                              label: 'process_refund($640)',
                              kind: 'data',
                            },
                            {
                              id: 'e2',
                              from: 'pre_hook',
                              to: 'refund_tool',
                              label: 'deny (> $500)',
                              kind: 'deny',
                            },
                          ],
                          activeTraceNodeIds: ['pre_hook'],
                          activeTraceEdgeIds: ['e2'],
                        },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    content:
                      'Opened the Agentic Loop SimulationLab and Refund Hook Architecture below [1].',
                    finishReason: 'stop',
                  },
                ],
              },
              // Turn 2 (Step 2): Pressing "Show me another way" opens an inline ConceptCheck
              {
                matchUserText: 'Show me another way',
                steps: [
                  {
                    toolCalls: [
                      {
                        id: 'call_cc_1',
                        name: 'open_concept_check',
                        args: {
                          surfaceId: 'cc_e2e_1',
                          checkId: 'chk_e2e_1',
                          checkKind: 'single_choice',
                          prompt: 'Which hook prevents process_refund over $500?',
                          examDomain: 'D1',
                          taskStatement: '1.5',
                          options: [
                            { id: 'A', label: 'PreToolUse hook returning permissionDecision: "deny"' },
                            { id: 'B', label: 'PostToolUse hook logging the payout receipt' },
                          ],
                          answerKey: 'A',
                          rationale: secretRationale,
                          perOptionRationales: {
                            A: secretRationale,
                            B: 'PostToolUse runs only after process_refund has already executed.',
                          },
                          citationIndices: [1],
                        },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    content: 'Try this quick check below to confirm which hook blocks the refund [1].',
                    finishReason: 'stop',
                  },
                ],
              },
              // Turn 3: Triggered by ArchitectureDiagram element-scoped "Ask about this" button on PreToolUse Gate
              {
                matchUserText: 'PreToolUse Gate',
                content:
                  'PreToolUse Gate intercepts `process_refund` before execution and returns `permissionDecision: "deny"` [1].',
                finishReason: 'stop',
              },
            ],
          }),
        });
        return { status: res.status };
      },
      { namespace: E2E_NAMESPACE, secretRationale: SECRET_RATIONALE_E2E }
    );
    expect(adapterRes.status).toBe(200);

    // 3. Open Lesson: verify the current step's authored widget opens IMMEDIATELY with zero /api/tutor calls!
    let tutorRequestCountOnLoad = 0;
    const onRequest = (req: { url: () => string }) => {
      if (new URL(req.url()).pathname === '/api/tutor') {
        tutorRequestCountOnLoad += 1;
      }
    };
    page.on('request', onRequest);

    await page.goto('/lessons/topic-1-3-lesson-3');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      "Lab: stop a refund your agent shouldn't make"
    );
    await expect(page.locator('select')).toHaveCount(0);
    await expect(page.getByTestId('stage-tab-list')).toHaveCount(0);
    await expect(page.getByTestId('mobile-pane-switcher')).toHaveCount(0);

    await expect(
      page.getByTestId('lesson-surface-stage_asset_ex1_hook_lifecycle_sim')
    ).toBeVisible();
    expect(tutorRequestCountOnLoad).toBe(0);
    page.off('request', onRequest);

    // 4. Ask Tutor to open SimulationLab & ArchitectureDiagram on Step 1 (open Tutor sheet on mobile)
    if (isMobileProject) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }
    await page.locator('#lesson-tutor-composer').fill('Open my interactive lab widgets');
    await page.getByTestId('tutor-send-button').click();

    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Opened the Agentic Loop SimulationLab',
      { timeout: 10_000 }
    );
    if (isMobileProject) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // 4b. Move to Step 2 and press "Show me another way" to open an inline ConceptCheck, verify secret withholding, then return to Step 1
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    if (isMobileProject) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }
    await page.getByTestId('show-another-way-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Try this quick check below',
      { timeout: 10_000 }
    );
    if (isMobileProject) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // Verify ZERO secrets exist anywhere in the DOM BEFORE submitting the ConceptCheck!
    const domBeforeSubmit = await page.evaluate(() => document.body.innerText);
    expect(domBeforeSubmit).not.toContain(SECRET_RATIONALE_E2E);
    expect(domBeforeSubmit).not.toContain('answerKey');
    expect(domBeforeSubmit).not.toContain('correctOptionId');

    // Verify ConceptCheck rendered inline in the Lesson column under "Another way to see it", then submit!
    const ccCard = page
      .getByTestId('lesson-surface-inline_cc_e2e_1')
      .getByTestId('concept-check-card');
    await expect(ccCard).toBeVisible();
    await expect(ccCard.getByTestId('concept-check-ungraded-badge')).toContainText(
      "Doesn't count towards your score"
    );
    await expect(ccCard.getByTestId('concept-check-submit')).toHaveText('Check answer');
    await ccCard.getByTestId('concept-check-option-A').click();
    await ccCard.getByTestId('concept-check-submit').click();
    await expect(ccCard.getByTestId('concept-check-feedback')).toContainText('Correct.');
    await expect(ccCard.getByTestId('concept-check-feedback')).toContainText(SECRET_RATIONALE_E2E);

    // Return to Step 1 where SimulationLab and ArchitectureDiagram live under "Another way to see it"
    await page.waitForTimeout(550);
    await page.getByTestId('step-back-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');

    // 5. Verify SimulationLab and ArchitectureDiagram are rendered inline without any Stage tab bar!
    const simPanel = page.getByTestId('lesson-surface-stage_sim_loop_e2e');
    const archPanel = page.getByTestId('lesson-surface-stage_arch_hooks_e2e');
    await expect(simPanel).toBeVisible();
    await expect(archPanel).toBeVisible();

    // 6. Verify SimulationLab plain labels (no archetype/version/$0 badges), step, write notes, and scroll!
    await expect(simPanel.getByTestId('deterministic-zero-cost-badge')).toHaveCount(0);
    await expect(simPanel.getByTestId('simulation-archetype-badge')).toHaveCount(0);
    await expect(simPanel.getByTestId('sim-step-button')).toHaveText('Run event');
    await expect(simPanel.getByTestId('simulation-current-state')).toHaveAttribute(
      'data-state-id',
      'idle'
    );

    // Step 1: idle -> awaiting_model (server RPC)
    await simPanel.getByTestId('sim-step-button').click();
    await expect(simPanel.getByTestId('simulation-current-state')).toHaveAttribute(
      'data-state-id',
      'awaiting_model'
    );
    await expect(simPanel.getByTestId('simulation-trace-timeline')).toBeVisible();

    // Type draft notes (autosaved locally & synced via PATCH)
    await simPanel.getByTestId('learner-notes-toggle').click();
    const notesPatchSaved = page.waitForResponse(
      (r) =>
        r.url().includes('/api/a2ui/surfaces/stage_sim_loop_e2e/state') &&
        r.request().method() === 'PATCH' &&
        r.status() === 200
    );
    const notesBox = simPanel.getByTestId('learner-notes');
    await notesBox.fill('Keep stop_reason loop invariant intact across tab switches');

    // Wait for debounced PATCH to finish saving revision, then scroll Lesson column down
    await notesPatchSaved;
    const lessonPane = page.getByTestId('lesson-teaching-pane');
    await lessonPane.evaluate((el) => {
      el.scrollTop = 260;
    });
    const savedScrollBeforeSheet = await lessonPane.evaluate((el) => el.scrollTop);

    // 7. Verify ArchitectureDiagram top-to-bottom flow & mobile Tutor sheet preserves scroll + notes!
    await expect(archPanel.getByTestId('architecture-layout')).toHaveCount(0);
    await expect(archPanel.getByTestId('architecture-flow-view')).toHaveAttribute(
      'data-flow-direction',
      'top-to-bottom'
    );
    await expect(archPanel.getByTestId('arch-node-pre_hook')).toHaveAttribute(
      'data-trace-active',
      'true'
    );

    if (isMobileProject) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // Verify notes draft AND Lesson scrollTop are STILL preserved!
    await expect(simPanel.getByTestId('learner-notes')).toHaveValue(
      'Keep stop_reason loop invariant intact across tab switches'
    );
    if (savedScrollBeforeSheet > 0) {
      const restoredScroll = await lessonPane.evaluate((el) => el.scrollTop);
      expect(restoredScroll).toBeGreaterThanOrEqual(Math.min(100, savedScrollBeforeSheet - 10));
    }

    // 8. Simulate a 409 same-field conflict from another device & verify non-destructive choice UI!
    // Wait until the earlier debounced notes save has committed on the server so revision is stable
    await expect
      .poll(async () => {
        const res = await page.evaluate(async () => {
          const r = await fetch('/api/lesson/session?lessonId=topic-1-3-lesson-3', {
            credentials: 'same-origin',
          });
          return (await r.json()) as {
            surfaces: Array<{ surfaceId: string; state?: { notes?: string } }>;
          };
        });
        return res.surfaces.find((s) => s.surfaceId === 'stage_sim_loop_e2e')?.state?.notes;
      })
      .toBe('Keep stop_reason loop invariant intact across tab switches');

    const sessionData = await page.evaluate(async () => {
      const res = await fetch('/api/lesson/session?lessonId=topic-1-3-lesson-3', {
        credentials: 'same-origin',
      });
      return (await res.json()) as {
        sessionId: string;
        surfaces: Array<{ surfaceId: string; revision: number }>;
      };
    });
    const simSurfaceMeta = sessionData.surfaces.find(
      (s) => s.surfaceId === 'stage_sim_loop_e2e'
    )!;

    // Another device updates the SAME `notes` field on the server, bumping revision behind our back
    const otherDevicePatch = await page.evaluate(
      async ({ sessionId, revision }) => {
        const res = await fetch('/api/a2ui/surfaces/stage_sim_loop_e2e/state', {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            expectedRevision: revision,
            patch: { notes: 'Server edit from laptop device' },
          }),
        });
        return res.status;
      },
      { sessionId: sessionData.sessionId, revision: simSurfaceMeta.revision }
    );
    expect(otherDevicePatch).toBe(200);

    // Local learner now edits the same `notes` field -> debounced PATCH hits 409 -> Conflict banner appears!
    await notesBox.fill('My local unsaved phone note');
    const conflictBanner = simPanel.getByTestId('draft-conflict-banner');
    await expect(conflictBanner).toBeVisible({ timeout: 5_000 });
    await expect(conflictBanner).toContainText(
      'You changed this in another tab or on another computer.'
    );
    await expect(conflictBanner).toContainText(
      "The version you see here isn't saved yet. Choose which one to keep."
    );

    // Learner clicks "Keep this version" -> resolves cleanly at new revision without losing text!
    await conflictBanner.getByTestId('conflict-keep-local').click();
    await expect(conflictBanner).toHaveCount(0);
    await expect(notesBox).toHaveValue('My local unsaved phone note');

    // 9. Per-surface React ErrorBoundary isolation: fault SimulationLab -> ArchitectureDiagram & Lesson stay alive!
    await page.evaluate(() => {
      window.__introspectTriggerSurfaceRenderFault?.('stage_sim_loop_e2e');
    });
    await expect(simPanel.getByTestId('surface-error-fallback')).toBeVisible();
    await expect(simPanel.getByTestId('surface-error-fallback')).toContainText(
      'saved edits and conversation remain intact'
    );

    // ArchitectureDiagram stays 100% healthy and interactive!
    await expect(archPanel.getByTestId('architecture-diagram-widget')).toBeVisible();

    // 10. Select PreToolUse Gate box and press the single "Ask about this" main button!
    await expect(archPanel.locator('[data-testid^="ask-tutor-node-"]')).toHaveCount(0);
    await archPanel.getByTestId('arch-node-pre_hook').click();
    await expect(archPanel.getByTestId('architecture-ask-about-selected')).toHaveText(
      'Ask about this'
    );
    await archPanel.getByTestId('architecture-ask-about-selected').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'PreToolUse Gate intercepts',
      { timeout: 10_000 }
    );
    if (isMobileProject) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // Clear simulated fault & verify zero horizontal overflow
    await page.evaluate(() => {
      window.__introspectClearSurfaceRenderFault?.('stage_sim_loop_e2e');
    });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // 11. Type a fresh local draft (writes real learner/session/surface-scoped introspect:draft:* key),
    // verify it exists under introspect:draft:, then sign out via TopNav -> verify complete purge!
    await simPanel.getByTestId('learner-notes').fill('Unsaved note before sign out');
    const draftKeysBeforeSignOut = await page.evaluate(() => {
      const keys: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith('introspect:draft:')) keys.push(k);
      }
      return keys;
    });
    expect(draftKeysBeforeSignOut.some((k) => k.endsWith(':stage_sim_loop_e2e'))).toBe(true);

    await page.getByRole('button', { name: 'Account' }).click();
    await Promise.all([
      page.waitForURL((url) => url.pathname === '/'),
      page.getByTestId('account-menu').getByRole('button', { name: 'Sign out' }).click(),
    ]);

    const remainingDrafts = await page.evaluate(() => {
      const keys: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && (k.startsWith('introspect:') || k.startsWith('introspect_'))) keys.push(k);
      }
      return keys;
    });
    expect(remainingDrafts).toEqual([]);
  });

  test('opens each step authored widget on step change with zero model calls, withholds Concept Check secrets before grading, and shows explicit error state when a widget fails to build', async ({
    page,
  }, testInfo) => {
    const learnerKey = `wos_e2e_t60_step_${testInfo.project.name}_${Date.now()}`;

    await page.goto('/');
    const authRes = await page.evaluate(async (workosUserId) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workosUserId,
          email: `${workosUserId}@example.com`,
        }),
      });
      return { status: res.status };
    }, learnerKey);
    expect(authRes.status).toBe(200);

    let tutorCalls = 0;
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/tutor') {
        tutorCalls += 1;
      }
    });

    // 1. Open Lesson -> Step 1 SimulationLab opens with zero model calls
    await page.goto('/lessons/topic-1-3-lesson-3');
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');
    await expect(
      page.getByTestId('lesson-surface-stage_asset_ex1_hook_lifecycle_sim')
    ).toBeVisible();
    expect(tutorCalls).toBe(0);

    // 2. Move Step 1 -> Step 2 -> Step 3 -> Step 3's authored Concept Check opens with zero model calls
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
    expect(tutorCalls).toBe(0);

    const authoredCc = page.getByTestId('lesson-surface-inline_asset_ex1_hooks_concept_check');
    await expect(authoredCc).toBeVisible();

    // Answer key / rationale MUST NOT appear in DOM before submitting
    const domBeforeAnswer = await page.evaluate(() => document.body.innerText);
    expect(domBeforeAnswer).not.toContain('Financial and compliance blocks must run in PreToolUse');
    expect(domBeforeAnswer).not.toContain('PostToolUse runs after the tool has already executed');

    // Submit correct answer -> rationale appears ONLY after answering
    await authoredCc.getByTestId('concept-check-option-opt_p4n8v2k6').click();
    await authoredCc.getByTestId('concept-check-submit').click();
    await expect(authoredCc.getByTestId('concept-check-feedback')).toContainText('Correct.');
    await expect(authoredCc.getByTestId('concept-check-feedback')).toContainText(
      'Financial and compliance blocks must run in PreToolUse'
    );
    expect(tutorCalls).toBe(0);

    // 3. Build failure graceful UI: simulate server-returned widgetErrors on real session payload,
    //    verify step text + explicit error state render cleanly, and "Try again" loads the real widget!
    let shouldSimulateWidgetError = true;
    const sessionRouteHandler = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
      if (!shouldSimulateWidgetError) {
        await route.continue();
        return;
      }
      const upstream = await route.fetch();
      const json = (await upstream.json()) as Record<string, unknown>;
      await route.fulfill({
        status: upstream.status(),
        contentType: 'application/json',
        body: JSON.stringify({
          ...json,
          surfaces: [],
          widgetErrors: [
            {
              assetId: 'asset_ex1_hook_lifecycle_sim',
              beatIndex: 2,
              message: "This exercise couldn't load. Try again.",
            },
          ],
        }),
      });
    };

    await page.route('**/api/lesson/session*', sessionRouteHandler);
    try {
      await page.goto('/lessons/topic-1-3-lesson-3');
      // Step text still renders cleanly alongside the explicit widget error state!
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
      await expect(page.getByTestId('step-title')).toBeVisible();
      await expect(page.getByTestId('step-title')).toHaveText(
        'Block over-cap refunds before they run'
      );
      await expect(page.getByTestId('step-widget-error')).toContainText(
        "This exercise couldn't load. Try again."
      );

      // Clear simulated error and click "Try again" -> real server response loads the step widget & clears error!
      shouldSimulateWidgetError = false;
      await page.getByTestId('step-widget-retry').click();
      await expect(page.getByTestId('step-widget-error')).toHaveCount(0);
      await expect(
        page.getByTestId('lesson-surface-inline_asset_ex1_hooks_concept_check')
      ).toBeVisible();
    } finally {
      await page.unroute('**/api/lesson/session*', sessionRouteHandler);
    }
  });
});
