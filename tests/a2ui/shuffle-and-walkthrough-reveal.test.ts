import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import type { UIMessage, UIMessageChunk } from 'ai';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet, POST as sessionPost } from '@/app/api/lesson/session/route';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { ConceptCheckView } from '@/components/a2ui/widgets/ConceptCheck';
import { ScenarioWalkthroughView } from '@/components/a2ui/widgets/ScenarioWalkthrough';
import {
  createSseRedactionState,
  sanitizeSseChunkForClient,
} from '@/lib/a2ui/redaction';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import { projectPublicScenarioStage, normalizeScenarioStages } from '@/lib/a2ui/scenario-walkthrough';
import {
  compileConceptCheckSurface,
  compileScenarioWalkthroughSurface,
} from '@/lib/a2ui/server-compiler';
import {
  toPublicProductionSurfaceDto,
  upsertProductionSurface,
  type ProductionSurfaceRowInternal,
} from '@/lib/a2ui/surface-store';
import { compileAuthoredWidgetAsset } from '@/lib/lesson/step-widgets';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import {
  buildCompactedPromptContext,
  buildDebriefCompactedPromptContext,
  buildDebriefImmutableSystemPrompt,
  buildLessonImmutableSystemPrompt,
  sanitizeMessageForPersistence,
} from '@/lib/ai/compaction';
import {
  GUEST_SESSION_COOKIE_NAME,
  transferGuestProgressToLearner,
} from '@/lib/auth/guest';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type {
  ConceptCheckGradingResult,
  LessonProgressDTO,
  ScenarioCommitResult,
  SessionStateResponse,
  TeachingBeatDTO,
} from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import type { DebriefSummaryDTO } from '@/lib/debrief/types';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

async function buildLesson111FixtureDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t105-'));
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

  const lesson111Raw = parseYaml(
    await fs.readFile(
      path.join(PUBLIC_CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-1.yaml'),
      'utf8'
    )
  ) as Record<string, unknown>;
  // Subset fixture omits topic-1-1-lesson-2 (which owns the agentic_loop simulator).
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
  const assetsToCopy = [
    'asset_d1_t1_l1_loop_arch.yaml',
    'asset_d1_t1_l1_stop_reason_check.yaml',
    'asset_d1_t1_l1_limit_check.yaml',
    'asset_d1_t1_l1_quiz_1.yaml',
    'asset_d1_t1_l1_quiz_2.yaml',
    'asset_d1_t1_l1_quiz_3.yaml',
  ];
  for (const file of assetsToCopy) {
    await fs.copyFile(
      path.join(PUBLIC_CONTENT_DIR, 'assets/domain-1', file),
      path.join(dir, 'assets', file)
    );
  }

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    lessons: string[];
    widget_assets: string[];
  };
  manifest.lessons.unshift('lessons/topic-1-1-lesson-1.yaml');
  manifest.widget_assets.unshift(...assetsToCopy.map((f) => `assets/${f}`));
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    approvals: Array<Record<string, unknown>>;
  };
  const bundle = loaded.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1')!;
  approvals.approvals.push({
    target_type: 'lesson',
    target_id: 'topic-1-1-lesson-1',
    content_sha256: computeLessonBundleSha256(
      bundle.lesson as unknown as Record<string, unknown>,
      bundle.assets.map((a) => a.asset)
    ),
    approved_by: 'test-reviewer@introspect.test',
    approved_at: '2026-12-25T00:00:00Z',
    adjudications: [],
  });
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return dir;
}

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function renderWidgetHtml(
  surfaceId: string,
  createSurfaceMessage: Record<string, unknown>,
  View: React.ComponentType<{ context: ComponentContext }>
): string {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(surfaceId);
    expect(model).toBeDefined();
    const ctx = new ComponentContext(model!, 'root');
    return renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: () => {},
            onSubmitConceptCheck: () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
          },
        },
        React.createElement(View, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

function makeInternalSurface(params: {
  surfaceId: string;
  widgetKind: 'concept_check' | 'scenario_walkthrough';
  title: string;
  createSurfaceMessage: Record<string, unknown>;
  state: Record<string, unknown>;
  serverSecrets: Record<string, unknown> | null;
}): ProductionSurfaceRowInternal {
  return {
    sessionId: 'sess_unit',
    surfaceId: params.surfaceId,
    placement: params.widgetKind === 'concept_check' ? 'inline' : 'stage',
    widgetKind: params.widgetKind,
    title: params.title,
    publicSnapshot: params.createSurfaceMessage,
    state: params.state,
    revision: 1,
    isActiveStageTab: params.widgetKind === 'scenario_walkthrough',
    displayOrder: 0,
    serverSecrets: params.serverSecrets,
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt: '2026-12-26T00:00:00.000Z',
  };
}

describe('Issue #105: ConceptCheck & ScenarioWalkthrough server shuffle, option_id grading, Tutor on-screen letters & walkthrough reveal', () => {
  it('shuffles ConceptCheck options across fresh openings, renders positional A-D badges even for short Tutor IDs, and grades strictly by option_id (single_choice & multi_select)', () => {
    const baseOptions = [
      { id: 'A', label: 'Enforce the limit inside a PreToolUse hook' },
      { id: 'B', label: 'Repeat the rule in the system prompt' },
      { id: 'C', label: 'Log a warning after execution' },
      { id: 'D', label: 'Ask the model to confirm twice' },
    ];

    const seenOrders = new Set<string>();
    let nonIdentityCompiled: ReturnType<typeof compileConceptCheckSurface> | null = null;

    for (let i = 0; i < 40; i++) {
      const compiled = compileConceptCheckSurface({
        surfaceId: `cc_shuf_${i}`,
        useInlinePrefix: true,
        checkId: `chk_shuf_${i}`,
        checkKind: 'single_choice',
        prompt: 'Which mechanism enforces the cap before execution?',
        examDomain: 'D1',
        taskStatement: '1.4',
        options: baseOptions,
        answerKey: 'A',
        rationale: 'PreToolUse hooks inspect arguments and block execution before side effects occur.',
        citationIndices: [1],
      });
      const order = (compiled.state.options as Array<{ id: string }>).map((o) => o.id).join(',');
      seenOrders.add(order);
      if (order !== 'A,B,C,D' && !nonIdentityCompiled) {
        nonIdentityCompiled = compiled;
      }
    }

    // Two fresh openings can show different orders
    expect(seenOrders.size).toBeGreaterThan(1);
    expect(nonIdentityCompiled).not.toBeNull();

    // UI renders strictly positional A, B, C, D letters regardless of underlying short IDs!
    const html = renderWidgetHtml(
      nonIdentityCompiled!.surfaceId,
      nonIdentityCompiled!.createSurfaceMessage,
      ConceptCheckView
    );
    const renderedLetters = [...html.matchAll(/data-display-letter="([A-Z])"/g)].map((m) => m[1]);
    expect(renderedLetters).toEqual(['A', 'B', 'C', 'D']);
    // Screen reader option letter prefix present
    expect(html).toContain('Option A: ');
    expect(html).toContain('Option B: ');

    // Grading strictly by option_id succeeds even when 'A' is no longer at index 0
    const gradedRight = executeDeterministicRpcHandler({
      fn: 'checkConceptAnswer',
      submissionId: 'sub_right_single',
      surface: makeInternalSurface({
        surfaceId: nonIdentityCompiled!.surfaceId,
        widgetKind: 'concept_check',
        title: nonIdentityCompiled!.title,
        createSurfaceMessage: nonIdentityCompiled!.createSurfaceMessage,
        state: nonIdentityCompiled!.state,
        serverSecrets: nonIdentityCompiled!.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: { selectedOptionId: 'A' },
    });
    expect((gradedRight.result as ConceptCheckGradingResult).isCorrect).toBe(true);

    // Multi-select grading strictly by option_id set (order-independent)
    const multiCompiled = compileConceptCheckSurface({
      surfaceId: 'cc_multi_shuf',
      useInlinePrefix: true,
      checkId: 'chk_multi_shuf',
      checkKind: 'multi_select',
      prompt: 'Select all deterministic safeguards.',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'opt_alpha_1', label: 'PreToolUse deny decision' },
        { id: 'opt_beta_22', label: 'JSON Schema validation gate' },
        { id: 'opt_gamma_3', label: 'Uppercase reminder in prose' },
        { id: 'opt_delta_4', label: 'Hope the model follows rules' },
      ],
      correctOptionIds: ['opt_alpha_1', 'opt_beta_22'],
      rationale: 'Both hooks and schema validation run deterministically in code.',
      citationIndices: [1],
    });

    const multiRight = executeDeterministicRpcHandler({
      fn: 'checkConceptAnswer',
      submissionId: 'sub_multi_right',
      surface: makeInternalSurface({
        surfaceId: multiCompiled.surfaceId,
        widgetKind: 'concept_check',
        title: multiCompiled.title,
        createSurfaceMessage: multiCompiled.createSurfaceMessage,
        state: multiCompiled.state,
        serverSecrets: multiCompiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      // Submitted in reverse order -> still grades strictly by option_id set!
      args: { selectedOptionIds: ['opt_beta_22', 'opt_alpha_1'] },
    });
    expect((multiRight.result as ConceptCheckGradingResult).isCorrect).toBe(true);

    const multiWrong = executeDeterministicRpcHandler({
      fn: 'checkConceptAnswer',
      submissionId: 'sub_multi_wrong',
      surface: makeInternalSurface({
        surfaceId: multiCompiled.surfaceId,
        widgetKind: 'concept_check',
        title: multiCompiled.title,
        createSurfaceMessage: multiCompiled.createSurfaceMessage,
        state: multiCompiled.state,
        serverSecrets: multiCompiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: { selectedOptionIds: ['opt_alpha_1'] },
    });
    expect((multiWrong.result as ConceptCheckGradingResult).isCorrect).toBe(false);
  });

  it('shuffles walkthrough choices across openings, hides summary/riskLevel/consequence/tradeoffNote before commit (including Tutor tool streams), and reveals ALL options after commit with Learner pick marked by more than colour', () => {
    const stages = [
      {
        stageId: 'stage_1',
        title: 'Decision 1: Upstream Timeout',
        prompt: 'The inventory API timed out. How should the tool respond?',
        choices: [
          {
            choiceId: 'structured_error',
            label: 'Return isError: true with retryable metadata',
            summary: 'HIDDEN_SUMMARY_STRUCTURED_105',
            consequence: 'HIDDEN_CONSEQUENCE_STRUCTURED_105',
            tradeoffNote: 'HIDDEN_TRADEOFF_STRUCTURED_105',
            riskLevel: 'low' as const,
            nextStageId: 'stage_2',
          },
          {
            choiceId: 'zero_stock_fallback',
            label: 'Return count: 0 with HTTP 200',
            summary: 'HIDDEN_SUMMARY_ZERO_STOCK_105',
            consequence: 'HIDDEN_CONSEQUENCE_ZERO_STOCK_105',
            tradeoffNote: 'HIDDEN_TRADEOFF_ZERO_STOCK_105',
            riskLevel: 'high' as const,
            nextStageId: 'stage_2',
          },
          {
            choiceId: 'silent_retry_loop',
            label: 'Retry indefinitely inside the tool handler',
            summary: 'HIDDEN_SUMMARY_RETRY_LOOP_105',
            consequence: 'HIDDEN_CONSEQUENCE_RETRY_LOOP_105',
            tradeoffNote: 'HIDDEN_TRADEOFF_RETRY_LOOP_105',
            riskLevel: 'medium' as const,
            nextStageId: 'stage_2',
          },
        ],
      },
      {
        stageId: 'stage_2',
        title: 'Decision 2: Escalation',
        prompt: 'Retries exhausted. What next?',
        choices: [
          {
            choiceId: 'escalate_structured',
            label: 'Escalate with structured context packet',
            summary: 'HIDDEN_SUMMARY_STAGE2_A',
            consequence: 'HIDDEN_CONSEQUENCE_STAGE2_A',
            tradeoffNote: 'HIDDEN_TRADEOFF_STAGE2_A',
            riskLevel: 'low' as const,
            nextStageId: null,
          },
          {
            choiceId: 'drop_silently',
            label: 'Close ticket silently',
            summary: 'HIDDEN_SUMMARY_STAGE2_B',
            consequence: 'HIDDEN_CONSEQUENCE_STAGE2_B',
            tradeoffNote: 'HIDDEN_TRADEOFF_STAGE2_B',
            riskLevel: 'high' as const,
            nextStageId: null,
          },
        ],
      },
    ];

    const seenStage1Orders = new Set<string>();
    let compiled = compileScenarioWalkthroughSurface({
      surfaceId: 'scn_reveal_test',
      title: 'Timeout Handling Walkthrough',
      stages,
    });
    for (let i = 0; i < 30; i++) {
      const c = compileScenarioWalkthroughSurface({
        surfaceId: `scn_reveal_${i}`,
        title: 'Timeout Handling Walkthrough',
        stages,
      });
      const current = c.state.currentStage as { choices: Array<{ choiceId: string }> };
      seenStage1Orders.add(current.choices.map((x) => x.choiceId).join(','));
      if (i === 0) compiled = c;
    }
    expect(seenStage1Orders.size).toBeGreaterThan(1);

    // 1. Before commit: NEITHER server payload NOR rendered HTML contains summary, riskLevel, consequence, tradeoffNote
    const preCommitJson = JSON.stringify({
      state: compiled.state,
      msg: compiled.createSurfaceMessage,
    });
    expect(preCommitJson).not.toContain('HIDDEN_SUMMARY_');
    expect(preCommitJson).not.toContain('HIDDEN_CONSEQUENCE_');
    expect(preCommitJson).not.toContain('HIDDEN_TRADEOFF_');
    expect(preCommitJson).not.toContain('"summary"');
    expect(preCommitJson).not.toContain('"riskLevel"');
    expect(preCommitJson).not.toContain('"consequence"');
    expect(preCommitJson).not.toContain('"tradeoffNote"');
    expect(preCommitJson).not.toContain('stage_2');

    // Direct projectPublicScenarioStage also strips summary
    const projectedStage1 = projectPublicScenarioStage(normalizeScenarioStages(stages)[0]);
    for (const ch of projectedStage1.choices) {
      expect('summary' in ch).toBe(false);
      expect('riskLevel' in ch).toBe(false);
      expect('consequence' in ch).toBe(false);
      expect('tradeoffNote' in ch).toBe(false);
    }

    const preCommitHtml = renderWidgetHtml(
      compiled.surfaceId,
      compiled.createSurfaceMessage,
      ScenarioWalkthroughView
    );
    expect(preCommitHtml).not.toContain('HIDDEN_SUMMARY_');
    expect(preCommitHtml).not.toContain('HIDDEN_CONSEQUENCE_');
    expect(preCommitHtml).not.toContain('HIDDEN_TRADEOFF_');
    expect(preCommitHtml).not.toContain('Low risk');
    expect(preCommitHtml).not.toContain('High risk');

    // Tutor-built open_scenario_walkthrough SSE & persisted messages ALSO strip summary/risk/consequence/tradeoffNote
    const toolInput = { title: 'Tutor Walkthrough', stages };
    const sseChunk = JSON.stringify(
      sanitizeSseChunkForClient(
        {
          type: 'tool-input-available',
          toolCallId: 'tc_scn_105',
          toolName: 'open_scenario_walkthrough',
          input: toolInput,
        } as unknown as UIMessageChunk,
        createSseRedactionState()
      )
    );
    const persistedMsg = JSON.stringify(
      sanitizeMessageForPersistence({
        id: 'm_scn_105',
        role: 'assistant',
        parts: [
          {
            type: 'tool-open_scenario_walkthrough',
            toolCallId: 'tc_scn_105',
            state: 'output-available',
            input: toolInput,
            output: { ok: true },
          },
        ],
      } as unknown as UIMessage)
    );
    for (const serialized of [sseChunk, persistedMsg]) {
      expect(serialized).not.toContain('HIDDEN_SUMMARY_');
      expect(serialized).not.toContain('HIDDEN_CONSEQUENCE_');
      expect(serialized).not.toContain('HIDDEN_TRADEOFF_');
      expect(serialized).not.toContain('"riskLevel"');
      expect(serialized).not.toContain('stage_2');
    }

    // 2. Commit Stage 1 (Learner picks 'zero_stock_fallback')
    const stage1ShownOrder = (
      compiled.state.currentStage as { choices: Array<{ choiceId: string }> }
    ).choices.map((c) => c.choiceId);

    const commit1 = executeDeterministicRpcHandler({
      fn: 'commitScenarioStage',
      submissionId: 'sub_scn_reveal_1',
      surface: makeInternalSurface({
        surfaceId: compiled.surfaceId,
        widgetKind: 'scenario_walkthrough',
        title: compiled.title,
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: { stageId: 'stage_1', choiceId: 'zero_stock_fallback' },
    });

    const commit1Result = commit1.result as ScenarioCommitResult;
    expect(commit1Result.choiceOutcomes).toHaveLength(3);
    // Outcomes preserve the exact on-screen shuffled order
    expect(commit1Result.choiceOutcomes!.map((o) => o.choiceId)).toEqual(stage1ShownOrder);
    expect(commit1Result.choiceOutcomes!.map((o) => o.displayLetter)).toEqual(['A', 'B', 'C']);
    expect(commit1Result.choiceOutcomes!.filter((o) => o.isSelected).map((o) => o.choiceId)).toEqual([
      'zero_stock_fallback',
    ]);
    // Stage 2 secrets MUST still stay hidden after committing Stage 1!
    const afterStage1Json = JSON.stringify(commit1.nextState);
    expect(afterStage1Json).not.toContain('HIDDEN_SUMMARY_STAGE2_');
    expect(afterStage1Json).not.toContain('HIDDEN_CONSEQUENCE_STAGE2_');
    expect(afterStage1Json).not.toContain('HIDDEN_TRADEOFF_STAGE2_');

    // Rendered HTML reveals ALL 3 Stage 1 outcomes, marking Learner's choice with explicit text + icon + data-selected
    const postCommit1Html = renderWidgetHtml(
      compiled.surfaceId,
      commit1.nextCreateSurfaceMessage,
      ScenarioWalkthroughView
    );
    expect(postCommit1Html).toContain('HIDDEN_CONSEQUENCE_STRUCTURED_105');
    expect(postCommit1Html).toContain('HIDDEN_CONSEQUENCE_ZERO_STOCK_105');
    expect(postCommit1Html).toContain('HIDDEN_CONSEQUENCE_RETRY_LOOP_105');
    expect(postCommit1Html).toContain('HIDDEN_SUMMARY_STRUCTURED_105');
    expect(postCommit1Html).toContain('HIDDEN_TRADEOFF_STRUCTURED_105');
    expect(postCommit1Html).toContain('Your choice');
    expect(postCommit1Html).toContain(
      'data-testid="scenario-outcome-0-zero_stock_fallback" data-selected="true"'
    );
    expect(postCommit1Html).toContain(
      'data-testid="scenario-outcome-0-structured_error" data-selected="false"'
    );

    // 3. Reset keeps the widget's persisted choice order for the life of the widget
    const resetOut = executeDeterministicRpcHandler({
      fn: 'commitScenarioStage',
      submissionId: 'sub_scn_reset_1',
      surface: makeInternalSurface({
        surfaceId: compiled.surfaceId,
        widgetKind: 'scenario_walkthrough',
        title: compiled.title,
        createSurfaceMessage: commit1.nextCreateSurfaceMessage,
        state: commit1.nextState,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: { action: 'reset' },
    });
    const resetStageOrder = (
      resetOut.nextState.currentStage as { choices: Array<{ choiceId: string }> }
    ).choices.map((c) => c.choiceId);
    expect(resetStageOrder).toEqual(stage1ShownOrder);
    expect(JSON.stringify(resetOut.nextState)).not.toContain('HIDDEN_SUMMARY_');
  });

  it('keeps pre-existing saved widgets backwards-compatible (legacy ConceptCheck & legacy ScenarioWalkthrough with summary/stages/history without choiceOutcomes)', () => {
    // Legacy ConceptCheck saved before #105
    const legacyCcState = {
      checkId: 'legacy_chk',
      checkKind: 'single_choice',
      options: [
        { id: 'opt_legacy_1', label: 'First saved option' },
        { id: 'opt_legacy_2', label: 'Second saved option' },
      ],
      selectedOptionId: null,
      selectedOptionIds: [],
      grading: null,
    };
    const legacyCcMsg = {
      version: '1.0',
      createSurface: {
        surfaceId: 'inline_legacy_chk',
        catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
        components: [
          {
            id: 'root',
            component: 'ConceptCheck',
            checkId: 'legacy_chk',
            checkKind: 'single_choice',
            prompt: 'Legacy check prompt',
            examDomain: 'D1',
            taskStatement: '1.1',
            excludedFromMastery: true,
            statePath: '/conceptCheck',
          },
        ],
        dataModel: { conceptCheck: legacyCcState },
      },
    };
    const legacyCcHtml = renderWidgetHtml('inline_legacy_chk', legacyCcMsg, ConceptCheckView);
    expect(legacyCcHtml).toContain('First saved option');
    const legacyCcGraded = executeDeterministicRpcHandler({
      fn: 'checkConceptAnswer',
      submissionId: 'sub_legacy_cc',
      surface: makeInternalSurface({
        surfaceId: 'inline_legacy_chk',
        widgetKind: 'concept_check',
        title: 'Legacy check',
        createSurfaceMessage: legacyCcMsg,
        state: legacyCcState,
        serverSecrets: {
          checkKind: 'single_choice',
          correctOptionId: 'opt_legacy_2',
          correctOptionIds: ['opt_legacy_2'],
          rationale: 'Option 2 is correct.',
          perOptionRationales: {},
          citationIndices: [],
        },
      }),
      args: { selectedOptionId: 'opt_legacy_2' },
    });
    expect((legacyCcGraded.result as ConceptCheckGradingResult).isCorrect).toBe(true);

    // Legacy ScenarioWalkthrough saved before #105 (had summary on currentStage, legacy stages in state, and history without choiceOutcomes)
    const legacyScnState = {
      scenarioId: 'legacy_scn',
      title: 'Legacy Walkthrough',
      currentStageId: 'st_2',
      currentStage: {
        stageId: 'st_2',
        title: 'Decision 2',
        prompt: 'Pick one.',
        choices: [
          { choiceId: 'c1', label: 'Legacy choice 1', summary: 'LEGACY_SAVED_SUMMARY_HIDE_ME' },
          { choiceId: 'c2', label: 'Legacy choice 2', summary: 'LEGACY_SAVED_SUMMARY_HIDE_ME_2' },
        ],
      },
      stages: [
        {
          stageId: 'st_1',
          title: 'Decision 1',
          prompt: 'Old decision',
          choices: [
            { choiceId: 'old_a', label: 'Old A', consequence: 'Old consequence A', nextStageId: 'st_2' },
            { choiceId: 'old_b', label: 'Old B', consequence: 'Old consequence B', nextStageId: 'st_2' },
          ],
        },
        {
          stageId: 'st_2',
          title: 'Decision 2',
          prompt: 'Pick one.',
          choices: [
            { choiceId: 'c1', label: 'Legacy choice 1', consequence: 'Consequence 1', riskLevel: 'low', nextStageId: null },
            { choiceId: 'c2', label: 'Legacy choice 2', consequence: 'Consequence 2', riskLevel: 'high', nextStageId: null },
          ],
        },
      ],
      history: [
        {
          stageId: 'st_1',
          stageTitle: 'Decision 1',
          choiceId: 'old_a',
          choiceLabel: 'Old A',
          consequence: 'Old consequence A',
          consequenceMarkdown: 'Old consequence A',
          riskLevel: 'low',
          nextStageId: 'st_2',
          committedAt: '2026-12-20T00:00:00.000Z',
          submissionId: 'sub_old_1',
        },
      ],
      committedHistory: [
        {
          stageId: 'st_1',
          stageTitle: 'Decision 1',
          choiceId: 'old_a',
          choiceLabel: 'Old A',
          consequence: 'Old consequence A',
          consequenceMarkdown: 'Old consequence A',
          riskLevel: 'low',
          nextStageId: 'st_2',
          committedAt: '2026-12-20T00:00:00.000Z',
          submissionId: 'sub_old_1',
        },
      ],
      completed: false,
    };
    const legacyScnMsg = {
      version: '1.0',
      createSurface: {
        surfaceId: 'stage_legacy_scn',
        catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
        components: [
          {
            id: 'root',
            component: 'ScenarioWalkthrough',
            title: 'Legacy Walkthrough',
            scenarioId: 'legacy_scn',
            statePath: '/scenarioWalkthrough',
          },
        ],
        dataModel: { scenarioWalkthrough: legacyScnState },
      },
    };
    const legacyScnHtml = renderWidgetHtml('stage_legacy_scn', legacyScnMsg, ScenarioWalkthroughView);
    expect(legacyScnHtml).toContain('Legacy choice 1');
    expect(legacyScnHtml).toContain('Old consequence A');
    // Even for pre-existing saved widgets, UI hides pre-commit summary!
    expect(legacyScnHtml).not.toContain('LEGACY_SAVED_SUMMARY_HIDE_ME');

    // Committing stage 2 on legacy row (serverSecrets === null) still succeeds and reveals all outcomes!
    const legacyCommit = executeDeterministicRpcHandler({
      fn: 'commitScenarioStage',
      submissionId: 'sub_legacy_scn_2',
      surface: makeInternalSurface({
        surfaceId: 'stage_legacy_scn',
        widgetKind: 'scenario_walkthrough',
        title: 'Legacy Walkthrough',
        createSurfaceMessage: legacyScnMsg,
        state: legacyScnState,
        serverSecrets: null,
      }),
      args: { stageId: 'st_2', choiceId: 'c1' },
    });
    const legacyCommitRes = legacyCommit.result as ScenarioCommitResult;
    expect(legacyCommitRes.completed).toBe(true);
    expect(legacyCommitRes.choiceOutcomes).toHaveLength(2);
  });

  it('passes exact on-screen letter order into Tutor prompt context (Lesson, Quiz view with >6 surfaces, and Debrief)', () => {
    const beats: TeachingBeatDTO[] = [
      {
        beatIndex: 0,
        beatId: 'beat_1',
        title: 'Hooks',
        targetConcept: 'PreToolUse hooks',
        examTraps: [],
        checkGoal: 'Pick the right guardrail.',
        assetIds: [],
      },
    ];
    const progress: LessonProgressDTO = {
      learnerId: 'l1',
      lessonId: 'topic-1-1-lesson-1',
      status: 'in_progress',
      currentBeatIndex: 0,
      totalBeats: 1,
      completedBeats: [],
      completedAt: null,
      updatedAt: '2026-12-26T00:00:00.000Z',
    };
    const immutableSystemPrompt = buildLessonImmutableSystemPrompt({
      lesson: {
        contentReleaseId: 'rel_1',
        lessonId: 'topic-1-1-lesson-1',
        topicId: 'topic-1-1',
        title: 'Hooks',
        slug: 'hooks',
        displayOrder: 1,
        isLab: false,
        contentSha256: 'abc',
        blueprint: {},
        sourceRefs: [],
        widgetAssets: [],
      },
      beats,
      preloadedCitations: [],
      outOfScopeRules: [],
    });

    // Learner sees shuffled order: A = opt_x2, B = opt_y9, C = opt_z4
    const compacted = buildCompactedPromptContext({
      immutableSystemPrompt,
      committedMessages: [],
      pendingUserMessage: {
        id: 'u_why_b',
        role: 'user',
        parts: [{ type: 'text', text: 'Why not B?' }],
      },
      existingSummary: null,
      beats,
      progress,
      lessonView: 'quiz',
      quizQuestionIndex: 2,
      dynamicCitations: [],
      surfaceProjections: [
        // 6 filler surfaces before the quiz question to verify quiz prioritization & >6 limit
        ...Array.from({ length: 6 }, (_, i) => ({
          surfaceId: `stage_filler_${i}`,
          widgetKind: 'architecture_diagram' as const,
          placement: 'stage' as const,
          revision: 1,
          summary: { title: `Diagram ${i}` },
        })),
        {
          surfaceId: 'inline_quiz_q3',
          widgetKind: 'concept_check',
          placement: 'inline',
          revision: 2,
          summary: {
            checkId: 'q3',
            options: [
              { id: 'opt_x2', label: 'Wait for PostToolUse' },
              { id: 'opt_y9', label: 'Block in PreToolUse before execution' },
              { id: 'opt_z4', label: 'Repeat the policy in prose' },
            ],
            selectedOptionId: 'opt_y9',
            selectedOptionIds: ['opt_y9'],
            grading: null,
          },
        },
        {
          surfaceId: 'stage_walkthrough_1',
          widgetKind: 'scenario_walkthrough',
          placement: 'stage',
          revision: 1,
          summary: {
            currentStageId: 's1',
            currentStage: {
              stageId: 's1',
              title: 'Decision 1',
              prompt: 'Pick one',
              choices: [
                { choiceId: 'ch_second', label: 'Retry blindly' },
                { choiceId: 'ch_first', label: 'Return structured isError' },
              ],
            },
            // Legacy stages must NOT leak unrevealed consequences to prompt
            stages: [
              {
                stageId: 's1',
                choices: [
                  {
                    choiceId: 'ch_second',
                    label: 'Retry blindly',
                    consequence: 'LEGACY_SECRET_CONSEQUENCE_DO_NOT_LEAK',
                  },
                ],
              },
            ],
            selectedChoiceId: 'ch_first',
          },
        },
      ],
    });

    const tailText = compacted.promptMessages
      .at(-1)!
      .parts.filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('');

    expect(tailText).toContain('"onScreenOptions":[{"letter":"A","id":"opt_x2","label":"Wait for PostToolUse"},{"letter":"B","id":"opt_y9","label":"Block in PreToolUse before execution"},{"letter":"C","id":"opt_z4","label":"Repeat the policy in prose"}]');
    expect(tailText).toContain('"selectedLetters":["B"]');
    expect(tailText).toContain('"onScreenChoices":[{"letter":"A","choiceId":"ch_second","label":"Retry blindly"},{"letter":"B","choiceId":"ch_first","label":"Return structured isError"}]');
    expect(tailText).toContain('"selectedLetter":"B"');
    expect(tailText).not.toContain('LEGACY_SECRET_CONSEQUENCE_DO_NOT_LEAK');

    // Debrief remedial ConceptCheck drill ALSO exposes onScreenOptions without 400-char truncation!
    const debriefSummary: DebriefSummaryDTO = {
      attemptId: 'att_1',
      formId: 'form_1',
      formKind: 'topic_test',
      formTitle: 'Topic Test 1',
      topicId: 'topic-1-1',
      topicTitle: 'Topic 1.1',
      pinnedContentReleaseId: 'rel_1',
      status: 'submitted',
      submittedAt: '2026-12-26T00:00:00.000Z',
      gradedAt: '2026-12-26T00:00:00.000Z',
      overallScore: {
        correctCount: 3,
        totalItems: 4,
        accuracyPct: 75,
        missedCount: 1,
        unansweredCount: 0,
        flaggedCount: 0,
        elapsedSeconds: 120,
        isPerfectScore: false,
      },
      masteryDelta: { appliesToMastery: true, topic: null, examDomain: null },
      topicBreakdown: [],
      taskStatementBreakdown: [],
      itemChips: [],
      recommendedLessons: [],
      resultsUrl: '/assessments/att_1',
      topicUrl: '/topics/topic-1-1',
      ungradedDrillsNote: 'Practice only.',
      serverBuiltNotice: 'Server built.',
    };
    const debriefCompacted = buildDebriefCompactedPromptContext({
      immutableSystemPrompt: buildDebriefImmutableSystemPrompt({
        debriefSummary,
        preloadedItems: [],
        triageSummaryLines: [],
        preloadedCitations: [],
        outOfScopeRules: [],
      }),
      committedMessages: [],
      pendingUserMessage: {
        id: 'u_debrief_b',
        role: 'user',
        parts: [{ type: 'text', text: 'Why not B?' }],
      },
      existingSummary: null,
      debriefSummary,
      preloadedItems: [],
      focusedItem: null,
      dynamicCitations: [],
      surfaceProjections: [
        {
          surfaceId: 'inline_drill_1',
          widgetKind: 'concept_check',
          placement: 'inline',
          revision: 1,
          summary: {
            options: [
              { id: 'd1', label: 'A long option text that would exceed 400 chars in old debrief slice '.repeat(2) },
              { id: 'd2', label: 'Debrief Option B label' },
            ],
            selectedOptionId: 'd2',
          },
        },
      ],
    });
    const debriefTail = debriefCompacted.promptMessages
      .at(-1)!
      .parts.filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('');
    expect(debriefTail).toContain('"letter":"B","id":"d2","label":"Debrief Option B label"');
    expect(debriefTail).toContain('"selectedLetters":["B"]');
  });
});

describe('Issue #105 follow-up: Tutor sees every walkthrough letter, and saved widgets hide outcomes', () => {
  const beats: TeachingBeatDTO[] = [
    {
      beatIndex: 0,
      beatId: 'beat_1',
      title: 'Step',
      targetConcept: 'Concept',
      examTraps: [],
      checkGoal: 'Goal',
      assetIds: [],
    },
  ];
  const progress: LessonProgressDTO = {
    learnerId: 'l1',
    lessonId: 'topic-1-1-lesson-1',
    status: 'in_progress',
    currentBeatIndex: 0,
    totalBeats: 1,
    completedBeats: [],
    completedAt: null,
    updatedAt: '2026-12-26T00:00:00.000Z',
  };
  const debriefSummary: DebriefSummaryDTO = {
    attemptId: 'att_1',
    formId: 'form_1',
    formKind: 'topic_test',
    formTitle: 'Topic Test 1',
    topicId: 'topic-1-1',
    topicTitle: 'Topic 1.1',
    pinnedContentReleaseId: 'rel_1',
    status: 'submitted',
    submittedAt: '2026-12-26T00:00:00.000Z',
    gradedAt: '2026-12-26T00:00:00.000Z',
    overallScore: {
      correctCount: 3,
      totalItems: 4,
      accuracyPct: 75,
      missedCount: 1,
      unansweredCount: 0,
      flaggedCount: 0,
      elapsedSeconds: 120,
      isPerfectScore: false,
    },
    masteryDelta: { appliesToMastery: true, topic: null, examDomain: null },
    topicBreakdown: [],
    taskStatementBreakdown: [],
    itemChips: [],
    recommendedLessons: [],
    resultsUrl: '/assessments/att_1',
    topicUrl: '/topics/topic-1-1',
    ungradedDrillsNote: 'Practice only.',
    serverBuiltNotice: 'Server built.',
  };

  type ProjectionInput = {
    widgetKind: 'concept_check' | 'scenario_walkthrough';
    summary: Record<string, unknown>;
  };

  /** The `<widget_state>` JSON the Tutor receives; throws when the text was cut off mid-JSON. */
  function promptStates(projection: ProjectionInput): Array<Record<string, unknown>> {
    const common = {
      immutableSystemPrompt: 'system',
      committedMessages: [],
      pendingUserMessage: {
        id: 'u1',
        role: 'user' as const,
        parts: [{ type: 'text' as const, text: 'Why not B?' }],
      },
      existingSummary: null,
      dynamicCitations: [],
      surfaceProjections: [
        { surfaceId: 'surface_1', placement: 'stage' as const, revision: 1, ...projection },
      ],
    };
    const prompts = [
      buildCompactedPromptContext({ ...common, beats, progress }),
      buildDebriefCompactedPromptContext({
        ...common,
        debriefSummary,
        preloadedItems: [],
        focusedItem: null,
      }),
    ];
    return prompts.map((prompt) => {
      const text = prompt.promptMessages
        .at(-1)!
        .parts.map((p) => (p.type === 'text' ? p.text : ''))
        .join('');
      const json = /<widget_state [^>]*>([\s\S]*?)<\/widget_state>/.exec(text)?.[1];
      return JSON.parse(json ?? '') as Record<string, unknown>;
    });
  }

  it('keeps every outcome letter of every committed decision for all authored walkthroughs, in Lessons and Debriefs', async () => {
    const assetsDir = path.join(PUBLIC_CONTENT_DIR, 'assets');
    const files = (await fs.readdir(assetsDir, { recursive: true })).filter((f) =>
      f.endsWith('.yaml')
    );
    let walkthroughs = 0;
    for (const file of files) {
      const asset = WidgetAssetSchema.parse(
        parseYaml(await fs.readFile(path.join(assetsDir, file), 'utf8'))
      );
      if (asset.widget_kind !== 'scenario_walkthrough') continue;
      walkthroughs += 1;
      const compiled = compileScenarioWalkthroughSurface({
        surfaceId: 'walk',
        title: asset.title,
        stages: asset.stages as Parameters<typeof compileScenarioWalkthroughSurface>[0]['stages'],
      });
      let message = compiled.createSurfaceMessage;
      let state = compiled.state;

      for (let step = 0; step < 8 && state.completed !== true; step++) {
        const stage = state.currentStage as {
          stageId: string;
          choices: Array<{ choiceId: string }>;
        };
        const out = executeDeterministicRpcHandler({
          fn: 'commitScenarioStage',
          submissionId: `sub_${step}`,
          surface: makeInternalSurface({
            surfaceId: compiled.surfaceId,
            widgetKind: 'scenario_walkthrough',
            title: asset.title,
            createSurfaceMessage: message,
            state,
            serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
          }),
          args: { stageId: stage.stageId, choiceId: stage.choices[0].choiceId },
        });
        message = out.nextCreateSurfaceMessage;
        state = out.nextState;

        const history = state.history as Array<{
          stageTitle: string;
          choiceOutcomes: Array<{ displayLetter: string; isSelected: boolean }>;
        }>;
        for (const seen of promptStates({ widgetKind: 'scenario_walkthrough', summary: state })) {
          expect(seen.decisions, file).toMatchObject(
            history.map((h) => ({
              stage: h.stageTitle,
              chosenLetter: h.choiceOutcomes.find((o) => o.isSelected)!.displayLetter,
            }))
          );
          expect(
            (seen.decisions as Array<{ outcomes: Record<string, string> }>).map((d) =>
              Object.keys(d.outcomes)
            ),
            file
          ).toEqual(history.map((h) => h.choiceOutcomes.map((o) => o.displayLetter)));
          for (const d of seen.decisions as Array<{ outcomes: Record<string, string> }>) {
            expect(Object.values(d.outcomes).every((text) => text.length >= 20), file).toBe(true);
          }
          expect(seen).not.toHaveProperty('history');
          expect(seen).not.toHaveProperty('committedHistory');
          expect('onScreenChoices' in seen, file).toBe(state.completed !== true);
        }
      }
      expect(state.completed, file).toBe(true);
    }
    expect(walkthroughs).toBeGreaterThanOrEqual(15);
  });

  it('shows no on-screen choices once a saved walkthrough is completed', () => {
    const stage = {
      stageId: 's1',
      title: 'Decision 1',
      prompt: 'Pick one',
      choices: [
        { choiceId: 'a', label: 'First', consequence: 'Result one' },
        { choiceId: 'b', label: 'Second', consequence: 'Result two' },
      ],
    };
    for (const currentStage of [null, stage]) {
      for (const seen of promptStates({
        widgetKind: 'scenario_walkthrough',
        summary: {
          stages: [stage],
          currentStage,
          currentStageId: 's1',
          selectedChoiceId: 'a',
          completed: true,
          history: [
            { stageId: 's1', stageTitle: 'Decision 1', choiceId: 'a', choiceLabel: 'First', consequence: 'Result one' },
          ],
        },
      })) {
        expect(seen).not.toHaveProperty('onScreenChoices');
        expect(seen).not.toHaveProperty('selectedLetter');
        expect(seen.completed).toBe(true);
        expect(seen.decisions).toEqual([
          { stage: 'Decision 1', chosen: 'First', led_to: 'Result one' },
        ]);
      }
    }
  });

  it('falls back to the single id when an id list is empty, and gives correct letters only after grading', () => {
    const summary = {
      options: [
        { id: 'x', label: 'Option one' },
        { id: 'y', label: 'Option two' },
      ],
      selectedOptionId: 'y',
      selectedOptionIds: [],
      grading: null as Record<string, unknown> | null,
    };
    for (const seen of promptStates({ widgetKind: 'concept_check', summary })) {
      expect(seen.selectedLetters).toEqual(['B']);
      expect(seen).not.toHaveProperty('correctLetters');
    }
    for (const seen of promptStates({
      widgetKind: 'concept_check',
      summary: {
        ...summary,
        grading: { isCorrect: false, correctOptionId: 'x', correctOptionIds: [] },
      },
    })) {
      expect(seen.correctLetters).toEqual(['A']);
    }
  });

  it('tells the Debrief Tutor to use the on-screen letter order', () => {
    expect(
      buildDebriefImmutableSystemPrompt({
        debriefSummary,
        preloadedItems: [],
        triageSummaryLines: [],
        preloadedCitations: [],
        outOfScopeRules: [],
      })
    ).toContain('use the on-screen letter order in `onScreenOptions` or `onScreenChoices`');
  });

  it('drops unrevealed outcomes of older saved walkthroughs from the public response and keeps committed ones', () => {
    const choices = [
      {
        choiceId: 'c1',
        label: 'Choice 1',
        summary: 'UNREVEALED summary',
        consequence: 'UNREVEALED consequence',
        riskLevel: 'high',
        nextStageId: null,
      },
      { choiceId: 'c2', label: 'Choice 2', summary: 'UNREVEALED too', nextStageId: null },
    ];
    const stage = { stageId: 'st_2', title: 'Decision 2', prompt: 'Pick', choices };
    const state = {
      currentStageId: 'st_2',
      currentStage: stage,
      stages: [stage],
      history: [
        {
          stageId: 'st_1',
          stageTitle: 'Decision 1',
          choiceId: 'a',
          choiceLabel: 'A',
          summary: 'Shown summary',
          consequence: 'Shown consequence',
        },
      ],
      completed: false,
    };
    const row = makeInternalSurface({
      surfaceId: 'stage_old',
      widgetKind: 'scenario_walkthrough',
      title: 'Old',
      createSurfaceMessage: {
        version: '1.0',
        createSurface: { surfaceId: 'stage_old', dataModel: { scenarioWalkthrough: state } },
      },
      state,
      serverSecrets: null,
    });
    const dto = toPublicProductionSurfaceDto(row);
    const json = JSON.stringify(dto);
    expect(json).not.toContain('UNREVEALED');
    expect(json).not.toContain('"riskLevel":"high"');
    expect(json).toContain('Shown summary');
    expect(json).toContain('Shown consequence');
    expect((dto.state!.currentStage as typeof stage).choices).toEqual([
      { choiceId: 'c1', label: 'Choice 1', nextStageId: null },
      { choiceId: 'c2', label: 'Choice 2', nextStageId: null },
    ]);
    // The stored row still has what grading needs.
    expect(JSON.stringify(row.state)).toContain('UNREVEALED consequence');
  });

  it('gives every labelled region of a half-finished and completed walkthrough its own name', () => {
    const compiled = compileScenarioWalkthroughSurface({
      surfaceId: 'labels',
      title: 'Labels',
      stages: ['s1', 's2'].map((stageId, i) => ({
        stageId,
        title: `Decision ${i + 1}`,
        prompt: 'Pick one option',
        choices: ['a', 'b'].map((choiceId) => ({
          choiceId,
          label: `Choice ${choiceId}`,
          consequence: `Outcome ${choiceId}`,
          nextStageId: i === 0 ? 's2' : null,
        })),
      })),
    });
    const out1 = executeDeterministicRpcHandler({
      fn: 'commitScenarioStage',
      submissionId: 'sub_labels_1',
      surface: makeInternalSurface({
        surfaceId: compiled.surfaceId,
        widgetKind: 'scenario_walkthrough',
        title: 'Labels',
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: { stageId: 's1', choiceId: 'a' },
    });
    const html1 = renderWidgetHtml(
      compiled.surfaceId,
      out1.nextCreateSurfaceMessage,
      ScenarioWalkthroughView
    );
    const labels1 = [...html1.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
    expect(labels1).toContain('Timeline decision 1: all option outcomes for Decision 1');
    expect(labels1).toHaveLength(new Set(labels1).size);

    const out2 = executeDeterministicRpcHandler({
      fn: 'commitScenarioStage',
      submissionId: 'sub_labels_2',
      surface: makeInternalSurface({
        surfaceId: compiled.surfaceId,
        widgetKind: 'scenario_walkthrough',
        title: 'Labels',
        createSurfaceMessage: out1.nextCreateSurfaceMessage,
        state: out1.nextState,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: { stageId: 's2', choiceId: 'a' },
    });
    const html2 = renderWidgetHtml(
      compiled.surfaceId,
      out2.nextCreateSurfaceMessage,
      ScenarioWalkthroughView
    );
    const labels2 = [...html2.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
    expect(labels2).toContain('Other option outcomes for Decision 2');
    expect(labels2).toContain('Timeline decision 1: all option outcomes for Decision 1');
    expect(labels2).toHaveLength(new Set(labels2).size);
  });
});

describe('Issue #105 Postgres integration: persisted order across reload, 2nd tab & guest signup, and fresh order on Lesson Quiz retake', () => {
  let db: IsolatedTestDatabase;
  let fixtureDir = '';
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  const chunks: RetrievedChunk[] = [
    {
      id: 'agent-sdk/agent-loop#000',
      score: null,
      chunkText: 'Check stop_reason === "tool_use" to decide whether to continue the agent loop.',
      headingPath: 'Agent Loop',
      sectionKey: 'agent-sdk/agent-loop#overview',
      docSlug: 'agent-sdk/agent-loop',
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
      scopeStatus: 'in_scope',
      symbols: ['stop_reason'],
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
      docTitle: 'Agent Loop',
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    },
  ];

  beforeAll(async () => {
    fixtureDir = await buildLesson111FixtureDir();
    db = await createIsolatedTestDatabase('t105_shuffle');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: fixtureDir,
      releaseId: 'rel-t105-v1',
      namespace: 'ns-t105-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t105-v1',
      namespace: 'ns-t105-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  }, 60_000);

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
    if (fixtureDir) {
      await fs.rm(fixtureDir, { recursive: true, force: true });
    }
  });

  it('keeps the exact shuffled option order across reload, second tab, and guest signup, and draws a fresh order on Lesson Quiz retake', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(chunks, { namespace: 'ns-t105-v1' }));

    // 1. Open Lesson 1.1.1 as a Guest (POST mints guest session -> advance to quiz & step check)
    const guestOpenRes = await sessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '203.0.113.105' },
      })
    );
    expect(guestOpenRes.status).toBe(200);
    const setCookie = guestOpenRes.headers.get('set-cookie') ?? '';
    const guestCookieMatch = setCookie.match(new RegExp(`${GUEST_SESSION_COOKIE_NAME}=[^;]+`));
    expect(guestCookieMatch).not.toBeNull();
    const guestCookie = guestCookieMatch![0];
    const guestBody = (await guestOpenRes.json()) as SessionStateResponse;
    expect(guestBody.isGuest).toBe(true);

    // Advance through steps so any step concept check opens, then start the Lesson Quiz
    for (let beatIdx = 1; beatIdx < (guestBody.beats?.length ?? 4); beatIdx++) {
      const stepRes = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: guestCookie,
          },
          body: JSON.stringify({
            sessionId: guestBody.sessionId,
            action: 'go_to_beat',
            beatIndex: beatIdx,
          }),
        })
      );
      expect(stepRes.status).toBe(200);
    }

    const startQuizRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: guestCookie,
        },
        body: JSON.stringify({
          sessionId: guestBody.sessionId,
          action: 'start_quiz',
        }),
      })
    );
    expect(startQuizRes.status).toBe(200);

    // Fetch session (Tab 1 / reload) and Tab 2 concurrently
    const [reloadRes, tab2Res] = await Promise.all([
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
          headers: { Cookie: guestCookie },
        })
      ),
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
          headers: { Cookie: guestCookie },
        })
      ),
    ]);
    expect(reloadRes.status).toBe(200);
    expect(tab2Res.status).toBe(200);
    const reloadBody = (await reloadRes.json()) as SessionStateResponse;
    const tab2Body = (await tab2Res.json()) as SessionStateResponse;

    const extractOptionOrders = (surfaces: SessionStateResponse['surfaces']) =>
      Object.fromEntries(
        surfaces
          .filter((s) => s.widgetKind === 'concept_check')
          .map((s) => [
            s.surfaceId,
            ((s.state?.options as Array<{ id: string }>) ?? []).map((o) => o.id),
          ])
      );

    const guestOrders = extractOptionOrders(reloadBody.surfaces);
    const tab2Orders = extractOptionOrders(tab2Body.surfaces);
    expect(Object.keys(guestOrders).length).toBeGreaterThanOrEqual(3);
    expect(tab2Orders).toEqual(guestOrders);

    // 2. Guest signs up -> claims guest progress into authenticated learner -> exact same order!
    const authToken = mintTestSessionToken({
      workosUserId: 'wos_t105_signed_up',
      email: 'signedup-105@example.com',
    });
    // Create the authenticated learner row via a harmless session check or direct insert
    const targetLearnerRes = await dbQuery<{ id: string }>(
      `INSERT INTO learners (workos_user_id, email, is_guest)
       VALUES ('wos_t105_signed_up', 'signedup-105@example.com', FALSE)
       RETURNING id`
    );
    const claimRes = await transferGuestProgressToLearner({
      guestLearnerId: guestBody.learnerId,
      targetLearnerId: targetLearnerRes.rows[0].id,
    });
    expect(claimRes.outcome).toBe('transferred');

    const signedUpSessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        headers: { Cookie: cookieHeader(authToken) },
      })
    );
    expect(signedUpSessRes.status).toBe(200);
    const signedUpBody = (await signedUpSessRes.json()) as SessionStateResponse;
    expect(signedUpBody.sessionId).toBe(guestBody.sessionId);
    expect(extractOptionOrders(signedUpBody.surfaces)).toEqual(guestOrders);

    // 3. Submit all 3 quiz questions by option_id, then retake quiz -> fresh different order!
    const quizMeta = signedUpBody.quizQuestions ?? [];
    expect(quizMeta).toHaveLength(3);
    const quizBeforeOrders: Record<string, string[]> = {};
    for (const q of quizMeta) {
      const surface = signedUpBody.surfaces.find((s) => s.surfaceId === q.surfaceId)!;
      const opts = (surface.state?.options as Array<{ id: string }>) ?? [];
      quizBeforeOrders[q.surfaceId] = opts.map((o) => o.id);

      const gradeRes = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(authToken),
          },
          body: JSON.stringify({
            sessionId: signedUpBody.sessionId,
            surfaceId: q.surfaceId,
            submissionId: `sub_t105_${q.questionIndex}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: opts[0].id },
          }),
        })
      );
      expect(gradeRes.status).toBe(200);
    }

    const retakeRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(authToken),
        },
        body: JSON.stringify({
          sessionId: signedUpBody.sessionId,
          action: 'retake_quiz',
        }),
      })
    );
    expect(retakeRes.status).toBe(200);

    const afterRetakeRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        headers: { Cookie: cookieHeader(authToken) },
      })
    );
    expect(afterRetakeRes.status).toBe(200);
    const afterRetakeBody = (await afterRetakeRes.json()) as SessionStateResponse;

    for (const q of quizMeta) {
      const surface = afterRetakeBody.surfaces.find((s) => s.surfaceId === q.surfaceId)!;
      const afterOrder = ((surface.state?.options as Array<{ id: string }>) ?? []).map((o) => o.id);
      expect(afterOrder).not.toEqual(quizBeforeOrders[q.surfaceId]);
      expect([...afterOrder].sort()).toEqual([...quizBeforeOrders[q.surfaceId]].sort());
    }
  }, 30_000);

  it('persists ScenarioWalkthrough choice order on reload and never leaks summary/riskLevel/consequence before commit on a real authored walkthrough asset', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(chunks, { namespace: 'ns-t105-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t105_walkthrough',
      email: 'walkthrough-105@example.com',
    });

    const rawYaml = parseYaml(
      await fs.readFile(
        path.join(
          PUBLIC_CONTENT_DIR,
          'assets/domain-5/asset_d5_t2_l1_escalation_walkthrough.yaml'
        ),
        'utf8'
      )
    );
    const parsedAsset = WidgetAssetSchema.parse(rawYaml);
    expect(parsedAsset.widget_kind).toBe('scenario_walkthrough');
    if (parsedAsset.widget_kind !== 'scenario_walkthrough') return;

    const sessRes1 = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes1.status).toBe(200);
    const sess1 = (await sessRes1.json()) as SessionStateResponse;

    const compiled = compileAuthoredWidgetAsset({
      asset: parsedAsset,
      sessionId: sess1.sessionId,
      citationIndices: [1],
    });
    await upsertProductionSurface({
      sessionId: sess1.sessionId,
      surfaceId: compiled.surfaceId,
      placement: compiled.placement,
      widgetKind: compiled.widgetKind,
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
      serverSecrets: compiled.serverSecrets,
      activateStageTab: true,
    });

    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(openRes.status).toBe(200);
    const openText = await openRes.text();
    const openBody = JSON.parse(openText) as SessionStateResponse;
    const scnSurface = openBody.surfaces.find((s) => s.surfaceId === compiled.surfaceId)!;
    expect(scnSurface).toBeDefined();

    // Pre-commit HTTP response MUST NOT contain any choice summary or consequence
    const stage1Raw = parsedAsset.stages[0];
    for (const c of stage1Raw.choices) {
      if (c.summary && c.summary.trim().length > 10) {
        expect(openText).not.toContain(c.summary.trim());
      }
      if (c.consequence_markdown && c.consequence_markdown.trim().length > 10) {
        expect(openText).not.toContain(c.consequence_markdown.trim());
      }
    }

    const order1 = (
      (scnSurface.state?.currentStage as { choices: Array<{ choiceId: string }> })?.choices ?? []
    ).map((c) => c.choiceId);
    expect(order1.length).toBe(stage1Raw.choices.length);

    // Reload -> exact same choice order!
    const reloadRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const reloadBody = (await reloadRes.json()) as SessionStateResponse;
    const scnReloaded = reloadBody.surfaces.find((s) => s.surfaceId === scnSurface.surfaceId)!;
    const orderReload = (
      (scnReloaded.state?.currentStage as { choices: Array<{ choiceId: string }> })?.choices ?? []
    ).map((c) => c.choiceId);
    expect(orderReload).toEqual(order1);

    // Commit first displayed choice -> response reveals outcomes for ALL choices in Stage 1!
    const commitRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: openBody.sessionId,
          surfaceId: scnSurface.surfaceId,
          submissionId: 'sub_t105_scn_1',
          fn: 'commitScenarioStage',
          args: { stageId: stage1Raw.stage_id, choiceId: order1[0] },
        }),
      })
    );
    expect(commitRes.status).toBe(200);
    const commitBody = (await commitRes.json()) as { result: ScenarioCommitResult };
    expect(commitBody.result.choiceOutcomes).toHaveLength(stage1Raw.choices.length);
    expect(commitBody.result.choiceOutcomes!.map((o) => o.choiceId)).toEqual(order1);
    expect(commitBody.result.choiceOutcomes![0].isSelected).toBe(true);
    expect(commitBody.result.choiceOutcomes!.slice(1).every((o) => !o.isSelected)).toBe(true);
  }, 30_000);
});
