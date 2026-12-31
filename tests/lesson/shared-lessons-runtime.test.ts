import crypto from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/attempts/att_shared/results',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

import {
  basicCatalog,
  ComponentContext,
  MessageProcessor,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { ConceptCheckView } from '@/components/a2ui/widgets/ConceptCheck';
import { buildConfigAskTutorPrompt } from '@/components/a2ui/widgets/ConfigInspector';
import { LessonSourcesStrip } from '@/components/lesson/LessonSourcesStrip';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import {
  buildAddressExamCitationPolicy,
  CONFIG_INSPECTOR_CCAF_RULE_PHRASE,
  CONFIG_INSPECTOR_GENERIC_RULE_PHRASE,
  isCitationAllowedForAddressExam,
  projectRpcResponseForSharedLesson,
  projectSurfaceForSharedLesson,
  projectSurfaceSummaryTextForSharedLesson,
  replaceConfigInspectorHomeExamCopy,
  stripExamObjectiveText,
} from '@/lib/a2ui/shared-lesson-projection';
import {
  ALL_SIMULATION_ARCHETYPES,
  executeDeclarativeSimulationStep,
  createInitialSimulationMachineState,
  DEFAULT_SIMULATION_CONFIG,
  SIMULATION_ARCHETYPE_TABLES,
} from '@/lib/a2ui/simulations';
import {
  compileConceptCheckSurface,
  compileSimulationLabSurface,
} from '@/lib/a2ui/server-compiler';
import { lessonIdentitySection } from '@/lib/ai/prompt/lesson-outline';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import {
  selectMostMissedTeachingStep,
  selectTopicTestPrimaryStepCta,
} from '@/lib/assessments/teaching-steps';
import type {
  AttemptResultsDTO,
  ResultsItemDTO,
  ResultsTeachingStepDTO,
} from '@/lib/assessments/types';
import { getDefaultCcarFContract, getExamContract } from '@/lib/content/exam-contracts';
import { openExams, requireExam, type ExamContext } from '@/lib/content/exam-visibility';
import {
  clearImmutableReleaseCachesForTests,
  getPublicLesson,
  type PublicLessonDTO,
} from '@/lib/content/projections';
import { storeStepSources } from '@/lib/content/step-sources';
import type {
  CitationRecord,
  PersistedSurfaceDTO,
  RpcResponse,
  SimulationConfigDraft,
} from '@/lib/contracts';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { getLessonProgress } from '@/lib/db/tutor-sessions';
import {
  resolveSharedLessonContentRelease,
  type SharedLessonExamSlice,
} from '@/lib/lesson/release-resolution';
import {
  buildProductionSessionStateResponse,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import { DEMO_F_EXAM_GUIDE_PDF_URL } from '@/lib/lesson/official-urls';
import { partitionStepSources } from '@/lib/lesson/step-sources';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  getOrCreateDailyRecallSession,
  getRecallQuestionContextForTutor,
  materializeDueFinishedLessons,
} from '@/lib/recall/service';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { GET as lessonSessionGet } from '@/app/api/lesson/session/route';
import { POST as lessonProgressPost } from '@/app/api/lesson/progress/route';
import { POST as a2uiRpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as a2uiSurfaceStatePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3207';

const SHARED_LESSON_ID = 'topic-1-1-lesson-1';
const HOME_V1_RELEASE_ID = 'rel-shared-home-v1';
const HOME_V1_NAMESPACE = 'ns-shared-home-v1';
const HOME_V2_RELEASE_ID = 'rel-shared-home-v2';
const HOME_V2_NAMESPACE = 'ns-shared-home-v2';
const DEMO_RELEASE_ID = 'rel-shared-demo-v1';
const DEMO_NAMESPACE = 'ns-shared-demo-v1';

// Second shared lesson owned by `demo-f` (for testing Home-hidden unfinished-only fallback!)
const DEMO_OWN_LESSON_ID = 'demof-topic-1-1-lesson-1';

const HOME_GUIDE_URL = getDefaultCcarFContract().guide.url;
const TOOL_USE_URL = 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview';
const STRUCTURED_OUTPUTS_URL =
  'https://platform.claude.com/docs/en/build-with-claude/structured-outputs';
const HOOKS_URL = 'https://code.claude.com/docs/en/agent-sdk/hooks';

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeBlueprint(params: {
  lessonId: string;
  title: string;
  summary: string;
  taskStatements: string[];
  beat1Explain: string;
  beat2Explain?: string;
  includeBeat2?: boolean;
  includeUnchangedWidget?: boolean;
  changedWidgetAssetId?: string;
  unchangedWidgetAssetId?: string;
  quizAssetId?: string;
  checkedFacts?: Array<{
    id: string;
    wrong_belief: string;
    fact: string;
    sources: string[];
    official_url?: string;
    steps: string[];
  }>;
}): Record<string, unknown> {
  const beat1Assets = [
    ...(params.unchangedWidgetAssetId ? [params.unchangedWidgetAssetId] : []),
    ...(params.changedWidgetAssetId ? [params.changedWidgetAssetId] : []),
  ];
  const beats: Array<Record<string, unknown>> = [
    {
      beat_id: 'beat_1_loop',
      title: 'Step 1: Agentic Loop',
      target_concept: 'On the exam, drive termination from stop_reason rather than text heuristics.',
      check_goal: 'Check that the exam expects stop_reason inspection.',
      exam_traps: [
        'On the exam, parsing "I am done" is a trap.',
        'Keep arbitrary loop caps only as a safety bound.',
      ],
      asset_ids: beat1Assets,
      learner: {
        title: 'Control the loop with stop_reason',
        explain: params.beat1Explain,
        try_it: 'Step through the simulator and observe each stop_reason transition.',
        opener: 'Let us walk through how the loop ends.',
        starters: [
          'What does the exam test about stop_reason?',
          'Why is parsing natural language unsafe?',
          'When should max_tokens trigger a retry?',
        ],
      },
    },
  ];
  if (params.includeBeat2 !== false) {
    beats.push({
      beat_id: 'beat_2_check',
      title: 'Step 2: Quick Check',
      target_concept: 'Verify tool execution contracts.',
      check_goal: 'Confirm structured tool-call validation.',
      exam_traps: ['Never ignore malformed inputs.'],
      asset_ids: params.quizAssetId ? [] : [],
      learner: {
        title: 'Verify tool boundaries',
        explain:
          params.beat2Explain ??
          'Tool schemas describe arguments cleanly without mentioning any specific exam.',
        try_it: 'Review how schemas constrain tool inputs.',
        opener: 'Now let us check tool boundaries.',
        starters: [
          'How do schemas help tool calls?',
          'What goes in a tool description?',
          'How should tool errors be returned?',
        ],
      },
    });
  }

  return {
    lesson_id: params.lessonId,
    title: params.title,
    summary: params.summary,
    learning_goal: 'Drive autonomous loops reliably using stop_reason and tool schemas.',
    task_statement_ids: params.taskStatements,
    teaching_beats: beats,
    ...(params.quizAssetId ? { quiz_asset_ids: [params.quizAssetId] } : {}),
    ...(params.checkedFacts ? { checked_facts: params.checkedFacts } : {}),
  };
}

function makeConceptCheckAsset(params: {
  assetId: string;
  taskStatementId: string;
  prompt: string;
  coversBeatId: string;
  twinOfAssetId?: string;
  sourceRefs?: Array<{
    ref_type: 'doc_slug' | 'section_key';
    ref_value: string;
    scope_constraint: 'standard' | 'conceptual_only';
  }>;
}): Record<string, unknown> {
  const refs = params.sourceRefs ?? [
    { ref_type: 'doc_slug' as const, ref_value: 'exam-guide/ccar-f-v1.2', scope_constraint: 'standard' as const },
    {
      ref_type: 'doc_slug' as const,
      ref_value: 'platform/how-tool-use-works',
      scope_constraint: 'standard' as const,
    },
  ];
  return {
    asset_id: params.assetId,
    lesson_id: SHARED_LESSON_ID,
    widget_kind: 'concept_check',
    title: 'Loop Termination Check',
    check_id: `chk_${params.assetId}`,
    check_kind: 'single_choice',
    task_statement_ids: [params.taskStatementId],
    covers_beat_id: params.coversBeatId,
    ...(params.twinOfAssetId ? { twin_of_asset_id: params.twinOfAssetId } : {}),
    prompt_markdown: params.prompt,
    options: [
      { option_id: 'opt_k7m2p9x4', label: 'Inspect response.stop_reason === "tool_use"' },
      { option_id: 'opt_r4n8v2q6', label: 'Search assistant text for "I am done"' },
    ],
    source_refs: refs,
    server_only: {
      correct_option_ids: ['opt_k7m2p9x4'],
      explanation_summary: 'Always branch on response.stop_reason rather than free-text heuristics.',
      per_option_rationales: {
        opt_k7m2p9x4: 'Correct — response.stop_reason is authoritative.',
        opt_r4n8v2q6: 'Incorrect — assistant text can explain a tool call before emitting it.',
      },
      grading_source_refs: refs,
    },
  };
}

function makeSimulationLabAsset(params: {
  assetId: string;
  archetype: (typeof ALL_SIMULATION_ARCHETYPES)[number];
  scenarioSummary: string;
}): Record<string, unknown> {
  return {
    asset_id: params.assetId,
    lesson_id: SHARED_LESSON_ID,
    widget_kind: 'simulation_lab',
    title: `Sim ${params.archetype}`,
    task_statement_ids: ['1.1'],
    archetype: params.archetype,
    scenario_summary: params.scenarioSummary,
    initial_state: {},
    source_refs: [
      { ref_type: 'doc_slug', ref_value: 'exam-guide/ccar-f-v1.2', scope_constraint: 'standard' },
      {
        ref_type: 'doc_slug',
        ref_value: 'platform/how-tool-use-works',
        scope_constraint: 'standard',
      },
    ],
  };
}

function renderConceptCheckSurfaceToHtml(
  surface: PersistedSurfaceDTO,
  callbacksOverride: Partial<React.ComponentProps<typeof WidgetCallbacksContext.Provider>['value']> = {}
): string {
  const catalog = getCcafReactCatalog();
  const processor = new MessageProcessor([basicCatalog, catalog]);
  processor.processMessages([surface.createSurfaceMessage as unknown as ProcessableMessage]);
  const model = processor.model.getSurface(surface.surfaceId);
  if (!model) {
    throw new Error(`Failed to hydrate A2UI surface "${surface.surfaceId}"`);
  }
  const rootComp = model.componentsModel.get('root');
  if (!rootComp) {
    throw new Error(`Missing root component for surface "${surface.surfaceId}"`);
  }
  const ctx = new ComponentContext(model, rootComp.id);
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
          ...callbacksOverride,
        },
      },
      React.createElement(ConceptCheckView, { context: ctx })
    )
  );
}

// ============================================================================
// 1. Pure Unit Tests: Version Resolution, Sentences, Projection, Citations, Ordering
// ============================================================================

describe('Shared Lessons runtime unit invariants (#207)', () => {
  describe('resolveSharedLessonContentRelease (3-release matrix)', () => {
    const ccarfV1: SharedLessonExamSlice = {
      examCode: 'ccar-f',
      releaseId: 'rel-ccarf-v1',
      namespace: 'ns-ccarf-v1',
    };
    const ccarfV2: SharedLessonExamSlice = {
      examCode: 'ccar-f',
      releaseId: 'rel-ccarf-v2',
      namespace: 'ns-ccarf-v2',
    };
    const demoExam: SharedLessonExamSlice = {
      examCode: 'demo-f',
      releaseId: 'rel-demo-v1',
      namespace: 'ns-demo-v1',
    };
    const ccdvExam: SharedLessonExamSlice = {
      examCode: 'ccdv-f',
      releaseId: 'rel-ccdv-v1',
      namespace: 'ns-ccdv-v1',
    };
    const ccarPExam: SharedLessonExamSlice = {
      examCode: 'ccar-p',
      releaseId: 'rel-ccarp-v1',
      namespace: 'ns-ccarp-v1',
    };

    it('follows Home open release for new & unfinished Shared Lessons across Courses without bouncing', async () => {
      const hasLesson = (releaseId: string) =>
        ['rel-ccarf-v1', 'rel-ccarf-v2', 'rel-demo-v1', 'rel-ccdv-v1'].includes(releaseId);

      // New Shared Lesson opened in demo-f -> resolves to Home (ccar-f v1)
      const fresh = await resolveSharedLessonContentRelease({
        lessonId: SHARED_LESSON_ID,
        addressExam: demoExam,
        openExams: [ccarfV1, demoExam, ccdvExam],
        existingSession: null,
        progressStatus: null,
        releaseHasLesson: hasLesson,
      });
      expect(fresh).toEqual({
        homeExamId: 'ccar-f',
        addressExamId: 'demo-f',
        isCopy: true,
        contentReleaseId: 'rel-ccarf-v1',
        corpusNamespace: 'ns-ccarf-v1',
        shouldMigrate: false,
        reason: 'home_open_release',
      });

      // Unfinished Shared Lesson pinned to Home v1 opened in ccdv-f while Home is still v1 -> stays on Home v1, no bounce
      const crossCourseSameHome = await resolveSharedLessonContentRelease({
        lessonId: SHARED_LESSON_ID,
        addressExam: ccdvExam,
        openExams: [ccarfV1, demoExam, ccdvExam],
        existingSession: {
          pinnedContentReleaseId: 'rel-ccarf-v1',
          pinnedCorpusNamespace: 'ns-ccarf-v1',
        },
        progressStatus: 'in_progress',
        releaseHasLesson: hasLesson,
      });
      expect(crossCourseSameHome.contentReleaseId).toBe('rel-ccarf-v1');
      expect(crossCourseSameHome.shouldMigrate).toBe(false);
      expect(crossCourseSameHome.reason).toBe('home_open_release');

      // Home publishes v2 -> unfinished Shared Lesson migrates to Home v2
      const homeUpgraded = await resolveSharedLessonContentRelease({
        lessonId: SHARED_LESSON_ID,
        addressExam: demoExam,
        openExams: [ccarfV2, demoExam, ccdvExam],
        existingSession: {
          pinnedContentReleaseId: 'rel-ccarf-v1',
          pinnedCorpusNamespace: 'ns-ccarf-v1',
        },
        progressStatus: 'in_progress',
        releaseHasLesson: hasLesson,
      });
      expect(homeUpgraded.contentReleaseId).toBe('rel-ccarf-v2');
      expect(homeUpgraded.corpusNamespace).toBe('ns-ccarf-v2');
      expect(homeUpgraded.shouldMigrate).toBe(true);
      expect(homeUpgraded.reason).toBe('home_open_release');
    });

    it('uses unfinished-only fallback when Home is absent from openExams or lacks lessonId', async () => {
      // Home is `demo-f` (hidden from regular viewer -> absent from openExams).
      // Both `ccdv-f` and `ccar-p` are open and hold `demof-topic-1-1-lesson-1`.
      const openWithoutHome = [ccdvExam, ccarPExam];
      const hasLesson = (releaseId: string, lid: string) =>
        lid === DEMO_OWN_LESSON_ID &&
        (releaseId === 'rel-ccdv-v1' || releaseId === 'rel-ccarp-v1');

      // Unfinished session pinned to rel-ccdv-v1 opened under ccar-p keeps rel-ccdv-v1 (no bounce!)
      const fallbackKeep = await resolveSharedLessonContentRelease({
        lessonId: DEMO_OWN_LESSON_ID,
        addressExam: ccarPExam,
        openExams: openWithoutHome,
        existingSession: {
          pinnedContentReleaseId: 'rel-ccdv-v1',
          pinnedCorpusNamespace: 'ns-ccdv-v1',
        },
        progressStatus: 'in_progress',
        releaseHasLesson: hasLesson,
      });
      expect(fallbackKeep.contentReleaseId).toBe('rel-ccdv-v1');
      expect(fallbackKeep.shouldMigrate).toBe(false);
      expect(fallbackKeep.reason).toBe('unfinished_pinned_open_fallback');

      // Once rel-ccdv-v1 is no longer active in openExams, unfinished session moves to addressExam
      const fallbackMove = await resolveSharedLessonContentRelease({
        lessonId: DEMO_OWN_LESSON_ID,
        addressExam: ccarPExam,
        openExams: [
          { examCode: 'ccdv-f', releaseId: 'rel-ccdv-v2', namespace: 'ns-ccdv-v2' },
          ccarPExam,
        ],
        existingSession: {
          pinnedContentReleaseId: 'rel-ccdv-v1',
          pinnedCorpusNamespace: 'ns-ccdv-v1',
        },
        progressStatus: 'in_progress',
        releaseHasLesson: (relId) => relId === 'rel-ccarp-v1' || relId === 'rel-ccdv-v2',
      });
      expect(fallbackMove.contentReleaseId).toBe('rel-ccarp-v1');
      expect(fallbackMove.shouldMigrate).toBe(true);
      expect(fallbackMove.reason).toBe('address_exam_release');
    });

    it('always keeps finished Lessons WITH tutor_sessions pinned and resolves finished WITHOUT session like a new Lesson', async () => {
      const hasLesson = (relId: string) =>
        ['rel-ccarf-v2', 'rel-demo-v1'].includes(relId);

      // Finished WITH session stays pinned to rel-ccarf-v1 even when Home is on v2
      const finishedPinned = await resolveSharedLessonContentRelease({
        lessonId: SHARED_LESSON_ID,
        addressExam: demoExam,
        openExams: [ccarfV2, demoExam],
        existingSession: {
          pinnedContentReleaseId: 'rel-ccarf-v1',
          pinnedCorpusNamespace: 'ns-ccarf-v1',
        },
        progressStatus: 'completed',
        releaseHasLesson: hasLesson,
      });
      expect(finishedPinned.contentReleaseId).toBe('rel-ccarf-v1');
      expect(finishedPinned.corpusNamespace).toBe('ns-ccarf-v1');
      expect(finishedPinned.shouldMigrate).toBe(false);
      expect(finishedPinned.reason).toBe('finished_pinned');

      // Finished WITHOUT session resolves to Home's open release when Home has lessonId
      const finishedNoSessionHome = await resolveSharedLessonContentRelease({
        lessonId: SHARED_LESSON_ID,
        addressExam: demoExam,
        openExams: [ccarfV2, demoExam],
        existingSession: null,
        progressStatus: 'completed',
        releaseHasLesson: hasLesson,
      });
      expect(finishedNoSessionHome.contentReleaseId).toBe('rel-ccarf-v2');
      expect(finishedNoSessionHome.shouldMigrate).toBe(false);
      expect(finishedNoSessionHome.reason).toBe('home_open_release');

      // Finished WITHOUT session falls back to address exam when Home lacks lessonId or is closed
      const finishedNoSessionFallback = await resolveSharedLessonContentRelease({
        lessonId: DEMO_OWN_LESSON_ID,
        addressExam: ccarPExam,
        openExams: [ccdvExam, ccarPExam],
        existingSession: null,
        progressStatus: 'completed',
        releaseHasLesson: (relId) => relId === 'rel-ccarp-v1',
      });
      expect(finishedNoSessionFallback.contentReleaseId).toBe('rel-ccarp-v1');
      expect(finishedNoSessionFallback.shouldMigrate).toBe(false);
      expect(finishedNoSessionFallback.reason).toBe('address_exam_release');
    });
  });

  describe('Projection-time non-mutating widget stripping across ALL 5 SimulationLab archetypes, ConceptCheck & ConfigInspector', () => {
    it('strips singular, plural, and compound "Exam objective(s) ..." across all 5 SimulationLab archetypes without mutating persisted state', () => {
      const demoPolicy = buildAddressExamCitationPolicy({
        addressExamCode: 'demo-f',
        homeExamCode: 'ccar-f',
        addressContract: getExamContract('demo-f', '1.0'),
      });
      const sessionCitations: CitationRecord[] = [
        {
          index: 1,
          chunkId: 'exam-guide/ccar-f-v1.2#1',
          docSlug: 'exam-guide/ccar-f-v1.2',
          sectionKey: 'exam-guide/ccar-f-v1.2#task-1-1',
          docTitle: 'CCA-F Exam Guide v1.2',
          headingPath: 'Task Statement 1.1',
          citationUrl: HOME_GUIDE_URL,
          scopeStatus: 'in_scope',
          excerpt: 'Home guide text',
          sourceStage: 'preload',
        },
        {
          index: 2,
          chunkId: 'platform/how-tool-use-works#1',
          docSlug: 'platform/how-tool-use-works',
          sectionKey: 'platform/how-tool-use-works#loop',
          docTitle: 'How tool use works',
          headingPath: 'Tool use > Loop',
          citationUrl: TOOL_USE_URL,
          scopeStatus: 'in_scope',
          excerpt: 'Tool use loop text',
          sourceStage: 'preload',
        },
      ];

      // 1. Test ALL 5 archetypes' default scenarioSummary & all state transitions
      for (const archetype of ALL_SIMULATION_ARCHETYPES) {
        const table = SIMULATION_ARCHETYPE_TABLES[archetype];
        const compiled = compileSimulationLabSurface({
          surfaceId: `sim_${archetype}`,
          useStagePrefix: true,
          archetype,
          title: table.defaultTitle,
          scenarioSummary: table.defaultSummary,
          citations: [1, 2],
        });

        // Exercise transitions for every archetype to collect realistic trace entries
        const initialMachine = createInitialSimulationMachineState(archetype);
        const traceEntries = [];
        for (const [stateId, stateDef] of Object.entries(table.states)) {
          for (const trans of stateDef.transitions) {
            traceEntries.push({
              stepIndex: traceEntries.length + 1,
              fromState: stateId,
              event: trans.event,
              toState: trans.toState,
              outcome: trans.outcome,
              summary: trans.summary,
              detail: trans.detail,
              passed: trans.passed,
              timestamp: '2026-12-30T00:00:00.000Z',
            });
          }
        }

        // For hook_lifecycle, also execute BOTH passing and failing config runs
        let lastRunFailing = null;
        let lastRunPassing = null;
        if (archetype === 'hook_lifecycle') {
          const badCfg: SimulationConfigDraft = {
            ...DEFAULT_SIMULATION_CONFIG,
            requireIdentityGate: false,
            refundThresholdUsd: 250,
            preToolUseAction: 'prompt_only',
            postToolUseNormalize: false,
            handoffFields: {
              customerId: false,
              rootCause: false,
              refundAmount: false,
              recommendedAction: false,
            },
          };
          lastRunFailing = executeDeclarativeSimulationStep({
            archetype: 'hook_lifecycle',
            currentMachine: initialMachine,
            currentConfig: badCfg,
            initialConfig: badCfg,
            initialVariables: null,
            currentLastRun: null,
            args: { action: 'run_config', config: badCfg },
            submissionId: 'sub_fail',
            nowIso: '2026-12-30T00:00:00.000Z',
          }).lastRun;

          const goodCfg: SimulationConfigDraft = {
            requireIdentityGate: true,
            refundThresholdUsd: 100,
            preToolUseAction: 'deny_and_escalate',
            postToolUseNormalize: true,
            handoffFields: {
              customerId: true,
              rootCause: true,
              refundAmount: true,
              recommendedAction: true,
            },
            learnerNotes: '',
          };
          lastRunPassing = executeDeclarativeSimulationStep({
            archetype: 'hook_lifecycle',
            currentMachine: initialMachine,
            currentConfig: goodCfg,
            initialConfig: goodCfg,
            initialVariables: null,
            currentLastRun: null,
            args: { action: 'run_config', config: goodCfg },
            submissionId: 'sub_pass',
            nowIso: '2026-12-30T00:00:00.000Z',
          }).lastRun;
        }

        const machineWithAllTraces = { ...initialMachine, trace: traceEntries };
        const persistedSurface: PersistedSurfaceDTO = {
          surfaceId: compiled.surfaceId,
          placement: 'stage',
          widgetKind: 'simulation_lab',
          catalogId: 'ccaf-v1',
          title: compiled.title,
          revision: 3,
          state: {
            ...compiled.state,
            machine: machineWithAllTraces,
            machinesByBeat: {
              beat_1: machineWithAllTraces,
              beat_2: machineWithAllTraces,
            },
            ...(lastRunFailing ? { lastRun: lastRunFailing } : {}),
          },
          createSurfaceMessage: {
            ...compiled.createSurfaceMessage,
            createSurface: {
              ...(compiled.createSurfaceMessage.createSurface as Record<string, unknown>),
              dataModel: {
                simulation: {
                  ...compiled.state,
                  machine: machineWithAllTraces,
                  machinesByBeat: { beat_1: machineWithAllTraces },
                  ...(lastRunPassing ? { lastRun: lastRunPassing } : {}),
                },
              },
            },
          },
        };

        const beforeSnapshot = JSON.stringify(persistedSurface);
        const projected = projectSurfaceForSharedLesson(persistedSurface, {
          policy: demoPolicy,
          sessionCitations,
        });

        // Persisted input MUST NEVER be mutated
        expect(JSON.stringify(persistedSurface)).toBe(beforeSnapshot);

        // Projected output MUST contain ZERO "Exam objective" strings anywhere
        const serializedProjected = JSON.stringify(projected);
        expect(serializedProjected).not.toMatch(/Exam\s+objectives?/i);

        // Citations filtered to allowed docs only (index 2 kept, Home guide index 1 dropped)
        expect((projected.state as Record<string, unknown>).citations).toEqual([2]);

        // Also test RpcResponse projection (including `a2uiMessages`)
        const rawRpc: RpcResponse & { a2uiMessages: Array<Record<string, unknown>> } = {
          ok: true,
          idempotentReplay: false,
          rpcMs: 4,
          revision: 4,
          surfaceId: persistedSurface.surfaceId,
          fn: 'stepSimulation',
          result: {
            ...machineWithAllTraces,
            ...(lastRunFailing ? { lastRun: lastRunFailing } : {}),
          },
          surface: persistedSurface,
          a2uiMessages: [persistedSurface.createSurfaceMessage],
        };
        const projectedRpc = projectRpcResponseForSharedLesson(rawRpc, {
          policy: demoPolicy,
          sessionCitations,
        });
        expect(JSON.stringify(projectedRpc)).not.toMatch(/Exam\s+objectives?/i);

        // Verify Home (isNonHomeCopy: false) returns input verbatim
        const homeSurface = projectSurfaceForSharedLesson(persistedSurface, {
          isNonHomeCopy: false,
        });
        expect(homeSurface).toBe(persistedSurface);
      }

      // Specific clean re-capitalization & punctuation checks
      expect(
        stripExamObjectiveText(
          'Exam objective 1.1 trap: parsing natural language ("I am done") breaks.'
        )
      ).toBe('Parsing natural language ("I am done") breaks.');
      expect(
        stripExamObjectiveText(
          'Exam objective 4.3 & 4.4: JSON Schema enforces structure and types.'
        )
      ).toBe('JSON Schema enforces structure and types.');
      expect(
        stripExamObjectiveText(
          'Programmatic identity gate disabled (get_customer must verify cust_1 — Exam objective 1.4).'
        )
      ).toBe('Programmatic identity gate disabled (get_customer must verify cust_1).');
      expect(
        stripExamObjectiveText(
          'Policy violation (Exam objective 1.5): threshold=$50 is below limit.'
        )
      ).toBe('Policy violation: threshold=$50 is below limit.');
      expect(
        stripExamObjectiveText(
          'PostToolUse hook intercepted lookup_order (Exam objective 1.5).'
        )
      ).toBe('PostToolUse hook intercepted lookup_order.');
      expect(
        stripExamObjectiveText(
          'Explore tool_choice modes (Exam objectives 2.1 & 2.3).'
        )
      ).toBe('Explore tool_choice modes.');
      expect(
        stripExamObjectiveText(
          'Step through compaction (Exam objectives 5.1, 5.4): keep prefix identical.'
        )
      ).toBe('Step through compaction: keep prefix identical.');
    });

    it('hides ConceptCheck "Exam objective N.N" footer and filters disallowed citationIndices while keeping hideInlineSources intact', () => {
      const demoPolicy = buildAddressExamCitationPolicy({
        addressExamCode: 'demo-f',
        homeExamCode: 'ccar-f',
        addressContract: getExamContract('demo-f', '1.0'),
      });
      const sessionCitations: CitationRecord[] = [
        {
          index: 1,
          chunkId: 'exam-guide/ccar-f-v1.2#1',
          docSlug: 'exam-guide/ccar-f-v1.2',
          sectionKey: 'exam-guide/ccar-f-v1.2#1-1',
          docTitle: 'CCA-F Exam Guide v1.2',
          headingPath: 'Task Statement 1.1',
          citationUrl: HOME_GUIDE_URL,
          scopeStatus: 'in_scope',
          excerpt: 'Home guide excerpt',
          sourceStage: 'preload',
        },
        {
          index: 2,
          chunkId: 'platform/how-tool-use-works#1',
          docSlug: 'platform/how-tool-use-works',
          sectionKey: 'platform/how-tool-use-works#loop',
          docTitle: 'How tool use works',
          headingPath: 'Loop',
          citationUrl: TOOL_USE_URL,
          scopeStatus: 'in_scope',
          excerpt: 'Tool use excerpt',
          sourceStage: 'preload',
        },
        {
          index: 3,
          chunkId: 'agent-sdk/hooks#1',
          docSlug: 'agent-sdk/hooks',
          sectionKey: 'agent-sdk/hooks#pre',
          docTitle: 'Agent SDK Hooks',
          headingPath: 'Hooks',
          citationUrl: HOOKS_URL,
          scopeStatus: 'in_scope',
          excerpt: 'Not in demo-f allowedDocSlugs',
          sourceStage: 'preload',
        },
      ];

      const compiled = compileConceptCheckSurface({
        surfaceId: 'chk_1',
        useInlinePrefix: true,
        checkId: 'chk_1',
        checkKind: 'single_choice',
        prompt: 'Which field controls termination?',
        examDomain: 'D1',
        taskStatement: '1.1',
        options: [
          { id: 'a', label: 'stop_reason' },
          { id: 'b', label: 'free text' },
        ],
        correctOptionIds: ['a'],
        rationale: 'Branch on stop_reason.',
        citationIndices: [1, 2, 3],
      });

      const gradedState = {
        ...compiled.state,
        citations: [1, 2, 3],
        grading: {
          submissionId: 'sub_1',
          selectedOptionId: 'a',
          selectedOptionIds: ['a'],
          isCorrect: true,
          correctOptionId: 'a',
          correctOptionIds: ['a'],
          rationale: 'Branch on stop_reason.',
          citationIndices: [1, 2, 3],
          scoredAt: '2026-12-30T00:00:00.000Z',
        },
      };
      const persistedSurface: PersistedSurfaceDTO = {
        surfaceId: compiled.surfaceId,
        placement: 'inline',
        widgetKind: 'concept_check',
        catalogId: 'ccaf-v1',
        title: compiled.title,
        revision: 2,
        state: gradedState,
        createSurfaceMessage: {
          ...compiled.createSurfaceMessage,
          createSurface: {
            ...(compiled.createSurfaceMessage.createSurface as Record<string, unknown>),
            dataModel: { conceptCheck: gradedState },
          },
        },
      };

      const rawSnapshot = JSON.stringify(persistedSurface);
      const projected = projectSurfaceForSharedLesson(persistedSurface, {
        policy: demoPolicy,
        sessionCitations,
      });

      // Persisted surface untouched
      expect(JSON.stringify(persistedSurface)).toBe(rawSnapshot);

      // Projected grading & state citations retain ONLY allowed index 2 (Home guide 1 and disallowed 3 dropped)
      const projState = projected.state as Record<string, unknown>;
      expect(projState.citations).toEqual([2]);
      expect((projState.grading as Record<string, unknown>).citationIndices).toEqual([2]);

      // Home rendering still shows "Exam objective 1.1"
      const homeHtml = renderConceptCheckSurfaceToHtml(persistedSurface, {
        citations: sessionCitations,
        hideInlineSources: true,
      });
      expect(homeHtml).toContain('Exam objective 1.1');

      // Non-home projected rendering hides "Exam objective 1.1" (both with hideInlineSources true & false)
      const nonHomeHiddenSourcesHtml = renderConceptCheckSurfaceToHtml(projected, {
        citations: sessionCitations,
        hideInlineSources: true,
        isNonHomeSharedLesson: true,
      });
      expect(nonHomeHiddenSourcesHtml).not.toContain('Exam objective');
      expect(nonHomeHiddenSourcesHtml).not.toContain('CCA-F Exam Guide');

      const nonHomeShownSourcesHtml = renderConceptCheckSurfaceToHtml(projected, {
        citations: sessionCitations,
        hideInlineSources: false,
        isNonHomeSharedLesson: true,
      });
      expect(nonHomeShownSourcesHtml).not.toContain('Exam objective');
      expect(nonHomeShownSourcesHtml).not.toContain('CCA-F Exam Guide');
      expect(nonHomeShownSourcesHtml).toContain('data-citation-index="2"');
      expect(nonHomeShownSourcesHtml).toContain('How tool use works');
      expect(nonHomeShownSourcesHtml).not.toContain('data-citation-index="1"');
      expect(nonHomeShownSourcesHtml).not.toContain('data-citation-index="3"');
    });

    it('swaps ConfigInspector "Explain the CCA-F rule" prompt only on non-home copies while keeping ccar-f verbatim', () => {
      const baseParams = {
        title: 'Hooks Config',
        hideHeader: true,
        targetFile: '.claude/settings.json',
        formatLabel: 'Settings',
        diagnosticCount: 1,
        diag: {
          severity: 'error',
          code: 'INVALID_HOOK',
          filePath: '.claude/settings.json',
          line: 4,
          message: 'Missing matcher',
        },
      };

      const homePrompt = buildConfigAskTutorPrompt(baseParams);
      expect(homePrompt).toContain(CONFIG_INSPECTOR_CCAF_RULE_PHRASE);

      const nonHomePrompt = buildConfigAskTutorPrompt({
        ...baseParams,
        isNonHomeSharedLesson: true,
      });
      expect(nonHomePrompt).toContain(CONFIG_INSPECTOR_GENERIC_RULE_PHRASE);
      expect(nonHomePrompt).not.toContain('CCA-F');

      expect(replaceConfigInspectorHomeExamCopy(homePrompt)).toBe(nonHomePrompt);
      expect(
        projectSurfaceSummaryTextForSharedLesson(
          `Exam objective 1.5: ${CONFIG_INSPECTOR_CCAF_RULE_PHRASE}`
        )
      ).toBe(CONFIG_INSPECTOR_GENERIC_RULE_PHRASE);
    });
  });

  describe('Decoupled partitionStepSources & LessonSourcesStrip', () => {
    it('resolves Home integer widget indices via citations to (docSlug, docTitle) against stepSources with zero numeric collisions and zero Home-only leaks', () => {
      const homeCitations: CitationRecord[] = [
        {
          index: 1,
          chunkId: 'home-guide-1',
          docSlug: 'exam-guide/ccar-f-v1.2',
          sectionKey: 'exam-guide/ccar-f-v1.2#1-1',
          docTitle: 'CCA-F Exam Guide v1.2',
          headingPath: 'Task Statement 1.1',
          citationUrl: HOME_GUIDE_URL,
          scopeStatus: 'in_scope',
          excerpt: 'Home exam guide',
          sourceStage: 'preload',
        },
        {
          index: 2,
          chunkId: 'tool-use-home',
          docSlug: 'platform/how-tool-use-works',
          sectionKey: 'platform/how-tool-use-works#loop',
          docTitle: 'How tool use works',
          headingPath: 'Loop',
          citationUrl: TOOL_USE_URL,
          scopeStatus: 'in_scope',
          excerpt: 'Home preload excerpt',
          sourceStage: 'preload',
        },
      ];

      // Notice numeric index 1 in stepSources is Structured Outputs, NOT CCA-F Exam Guide!
      // And index 2 in homeCitations (how-tool-use-works) is at index 7 in stepSources!
      const addressStepSources: CitationRecord[] = [
        {
          index: 1,
          chunkId: 'structured-demo-1',
          docSlug: 'platform/structured-outputs',
          sectionKey: 'platform/structured-outputs#json',
          docTitle: 'Structured outputs',
          headingPath: 'JSON Schema',
          citationUrl: STRUCTURED_OUTPUTS_URL,
          scopeStatus: 'in_scope',
          excerpt: 'Demo-F step source excerpt 1',
          sourceStage: 'step_source',
        },
        {
          index: 7,
          chunkId: 'tool-use-demo-7',
          docSlug: 'platform/how-tool-use-works',
          sectionKey: 'platform/how-tool-use-works#loop',
          docTitle: 'How tool use works',
          headingPath: 'Tool use loop',
          citationUrl: TOOL_USE_URL,
          scopeStatus: 'in_scope',
          excerpt: 'Demo-F step source excerpt 7',
          sourceStage: 'step_source',
        },
      ];

      // Surface citing ONLY Home index 1 (Home-only guide) -> MUST NOT collide with stepSources[index=1]!
      const surfaceCitingHomeGuideOnly: PersistedSurfaceDTO = {
        surfaceId: 'stage_sim_1',
        placement: 'stage',
        widgetKind: 'simulation_lab',
        catalogId: 'ccaf-v1',
        title: 'Sim',
        revision: 1,
        state: { citations: [1] },
        createSurfaceMessage: {},
      };
      const noCollision = partitionStepSources(
        homeCitations,
        [surfaceCitingHomeGuideOnly],
        addressStepSources
      );
      expect(noCollision.visibleSources.map((s) => s.docSlug)).toEqual([
        'platform/structured-outputs',
        'platform/how-tool-use-works',
      ]);
      expect(noCollision.foldedSources).toEqual([]);
      expect(
        [...noCollision.visibleSources, ...noCollision.foldedSources].some(
          (s) => s.docSlug === 'exam-guide/ccar-f-v1.2'
        )
      ).toBe(false);

      // Surface citing Home indices [1, 2] -> matches how-tool-use-works (from stepSources index 7!) and folds structured-outputs
      const surfaceCitingBoth: PersistedSurfaceDTO = {
        ...surfaceCitingHomeGuideOnly,
        state: { citations: [1, 2] },
      };
      const matched = partitionStepSources(
        homeCitations,
        [surfaceCitingBoth],
        addressStepSources
      );
      expect(matched.visibleSources).toHaveLength(1);
      expect(matched.visibleSources[0].docSlug).toBe('platform/how-tool-use-works');
      expect(matched.visibleSources[0].excerpt).toBe('Demo-F step source excerpt 7');
      expect(matched.foldedSources).toHaveLength(1);
      expect(matched.foldedSources[0].docSlug).toBe('platform/structured-outputs');

      // Omitting stepSources preserves ccar-f behavior identically
      const homeDefault = partitionStepSources(homeCitations, [surfaceCitingHomeGuideOnly]);
      expect(homeDefault.visibleSources.map((s) => s.docSlug)).toEqual([
        'exam-guide/ccar-f-v1.2',
      ]);
      expect(homeDefault.foldedSources.map((s) => s.docSlug)).toEqual([
        'platform/how-tool-use-works',
      ]);

      // LessonSourcesStrip renders decoupled sources cleanly with onOpenSource prop
      const stripHtml = renderToStaticMarkup(
        React.createElement(LessonSourcesStrip, {
          stepKey: 'beat_1',
          visibleSources: matched.visibleSources,
          foldedSources: matched.foldedSources,
          onOpenCitation: () => {},
          onOpenSource: () => {},
        })
      );
      expect(stripHtml).toContain('How tool use works');
      expect(stripHtml).toContain('1 more from this lesson');
      expect(stripHtml).not.toContain('CCA-F Exam Guide');
    });
  });

  describe('lessonIdentitySection & Topic Test primary-Step ordering', () => {
    it('overrides task_statement_ids with course_fit_json.skills and omits lesson.summary on copies while leaving ccar-f identical', () => {
      const baseLesson: PublicLessonDTO = {
        contentReleaseId: HOME_V1_RELEASE_ID,
        lessonId: SHARED_LESSON_ID,
        topicId: 'topic-1-1',
        title: 'Agentic Loops',
        slug: 'agentic-loops',
        displayOrder: 1,
        isLab: false,
        contentSha256: 'sha_base',
        blueprint: {
          summary: 'Covers Task Statement 1.1 from exam guide v1.2.',
          learning_goal: 'Use stop_reason properly.',
          task_statement_ids: ['1.1'],
        },
        sourceRefs: [],
        widgetAssets: [],
      };

      const homeIdentity = lessonIdentitySection(baseLesson);
      expect(homeIdentity).toContain('Task Statements: 1.1');
      expect(homeIdentity).toContain('Lesson Summary: Covers Task Statement 1.1 from exam guide v1.2.');

      const copiedLesson: PublicLessonDTO = {
        ...baseLesson,
        homeExamId: 'ccar-f',
        courseFitJson: {
          skills: ['demof-ts-1', 'demof-ts-5'],
          sentences: [],
        },
      };
      const copyIdentity = lessonIdentitySection(copiedLesson);
      expect(copyIdentity).toContain('Task Statements: demof-ts-1, demof-ts-5');
      expect(copyIdentity).not.toContain('Task Statements: 1.1');
      expect(copyIdentity).not.toContain('Lesson Summary:');
      expect(copyIdentity).not.toContain('exam guide v1.2');
    });

    it('widens selectTopicTestPrimaryStepCta / selectMostMissedTeachingStep to Record & Map and checks step.lessonDisplayOrder before parseLessonSortTuple', () => {
      const stepLateTupleEarlyOrder: ResultsTeachingStepDTO = {
        lessonId: 'topic-4-1-lesson-2',
        lessonTitle: 'Shared Later-ID Lesson Placed First',
        beatId: 'beat_1',
        beatIndex: 0,
        stepNumber: 1,
        stepTitle: 'Earlier by release order',
        href: '/lessons/topic-4-1-lesson-2?beat=beat_1',
        lessonDisplayOrder: 10101,
      };
      const stepEarlyTupleLateOrder: ResultsTeachingStepDTO = {
        lessonId: 'topic-1-1-lesson-1',
        lessonTitle: 'Earlier-ID Lesson Placed Second',
        beatId: 'beat_1',
        beatIndex: 0,
        stepNumber: 1,
        stepTitle: 'Later by release order',
        href: '/lessons/topic-1-1-lesson-1?beat=beat_1',
        lessonDisplayOrder: 10102,
      };

      const tiedItems = [
        { itemPosition: 0, isCorrect: false, teachingSteps: [stepEarlyTupleLateOrder] },
        { itemPosition: 1, isCorrect: false, teachingSteps: [stepLateTupleEarlyOrder] },
      ];

      // 1. Without lessonOrderById, step.lessonDisplayOrder MUST beat parseLessonSortTuple!
      expect(selectMostMissedTeachingStep(tiedItems)?.lessonId).toBe('topic-4-1-lesson-2');

      // 2. With plain Record<string, number> lessonOrderById overriding order
      const recordOrder: Record<string, number> = {
        'topic-1-1-lesson-1': 50,
        'topic-4-1-lesson-2': 90,
      };
      expect(
        selectTopicTestPrimaryStepCta(
          { accuracyPct: 50, items: tiedItems as unknown as ResultsItemDTO[] },
          recordOrder
        )?.lessonId
      ).toBe('topic-1-1-lesson-1');

      // 3. With ReadonlyMap<string, number> lessonOrderById
      const mapOrder = new Map<string, number>([
        ['topic-4-1-lesson-2', 10],
        ['topic-1-1-lesson-1', 20],
      ]);
      expect(
        selectTopicTestPrimaryStepCta(
          { accuracyPct: 50, items: tiedItems as unknown as ResultsItemDTO[] },
          mapOrder
        )?.lessonId
      ).toBe('topic-4-1-lesson-2');

      // 4. TopicTestResultsView passes results.lessonOrderById into selectTopicTestPrimaryStepCta
      const stepNoInlineOrderA: ResultsTeachingStepDTO = {
        lessonId: 'topic-4-1-lesson-2',
        lessonTitle: 'Shared Placed First',
        beatId: 'beat_1',
        beatIndex: 0,
        stepNumber: 1,
        stepTitle: 'Placed first in Demo',
        href: '/lessons/topic-4-1-lesson-2?beat=beat_1',
      };
      const stepNoInlineOrderB: ResultsTeachingStepDTO = {
        lessonId: 'topic-1-1-lesson-1',
        lessonTitle: 'Placed Second',
        beatId: 'beat_1',
        beatIndex: 0,
        stepNumber: 1,
        stepTitle: 'Placed second in Demo',
        href: '/lessons/topic-1-1-lesson-1?beat=beat_1',
      };
      const mockResults: AttemptResultsDTO = {
        attemptId: 'att_order_view',
        learnerId: 'lrn_1',
        formId: 'demof-tt-1',
        formKind: 'topic_test',
        topicId: 'demof-topic-1-1',
        topicTitle: 'Demo Topic',
        title: 'Demo Topic Test',
        pinnedContentReleaseId: DEMO_RELEASE_ID,
        status: 'submitted',
        startedAt: '2026-12-30T00:00:00.000Z',
        submittedAt: '2026-12-30T00:05:00.000Z',
        gradedAt: '2026-12-30T00:05:00.000Z',
        totalItems: 2,
        answeredCount: 2,
        correctCount: 0,
        missedCount: 2,
        unansweredCount: 0,
        flaggedCount: 0,
        accuracyPct: 0,
        elapsedSeconds: 300,
        defaultFilter: 'missed',
        deterministicCostLabel: 'Instant score',
        returnUrl: '/topics/demof-topic-1-1/tests/demof-tt-1',
        topicUrl: '/topics/demof-topic-1-1',
        debriefUrl: '/attempts/att_order_view/debrief',
        lessonOrderById: {
          'topic-4-1-lesson-2': 10101,
          'topic-1-1-lesson-1': 10102,
        },
        topicBreakdown: [],
        taskStatementBreakdown: [],
        masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
        items: [
          {
            itemPosition: 0,
            itemId: 'i1',
            itemRevisionId: 'r1',
            slotId: null,
            domainId: 'demof-d1',
            topicId: 'demof-topic-1-1',
            primaryTaskStatementId: 'demof-ts-1',
            selectedOptionId: 'b',
            selectedDisplayLetter: 'B',
            correctOptionId: 'a',
            correctDisplayLetter: 'A',
            isCorrect: false,
            isUnanswered: false,
            flagged: false,
            stemMarkdown: 'Q1',
            options: [],
            explanationSummary: 'Exp 1',
            sourceRefs: [],
            teachingSteps: [stepNoInlineOrderB],
          },
          {
            itemPosition: 1,
            itemId: 'i2',
            itemRevisionId: 'r2',
            slotId: null,
            domainId: 'demof-d1',
            topicId: 'demof-topic-1-1',
            primaryTaskStatementId: 'demof-ts-1',
            selectedOptionId: 'b',
            selectedDisplayLetter: 'B',
            correctOptionId: 'a',
            correctDisplayLetter: 'A',
            isCorrect: false,
            isUnanswered: false,
            flagged: false,
            stemMarkdown: 'Q2',
            options: [],
            explanationSummary: 'Exp 2',
            sourceRefs: [],
            teachingSteps: [stepNoInlineOrderA],
          },
        ],
      };

      const viewHtml = renderToStaticMarkup(
        React.createElement(TopicTestResultsView, {
          results: mockResults,
          learnerEmail: 'learner@example.com',
          hasExistingDebrief: false,
        })
      );
      expect(viewHtml).toContain('Review this: Placed first in Demo');
    });

    it('isCitationAllowedForAddressExam blocks Home exam guide and disallowed docs while permitting address docs and guide', () => {
      const demoPolicy = buildAddressExamCitationPolicy({
        addressExamCode: 'demo-f',
        homeExamCode: 'ccar-f',
        addressContract: getExamContract('demo-f', '1.0'),
      });
      expect(
        isCitationAllowedForAddressExam(
          {
            docSlug: 'exam-guide/ccar-f-v1.2',
            sectionKey: 'exam-guide/ccar-f-v1.2#1-1',
            citationUrl: HOME_GUIDE_URL,
          },
          demoPolicy
        )
      ).toBe(false);
      expect(
        isCitationAllowedForAddressExam(
          {
            docSlug: 'agent-sdk/hooks',
            sectionKey: 'agent-sdk/hooks#pre',
            citationUrl: HOOKS_URL,
          },
          demoPolicy
        )
      ).toBe(false);
      expect(
        isCitationAllowedForAddressExam(
          {
            docSlug: 'platform/how-tool-use-works',
            sectionKey: 'platform/how-tool-use-works#loop',
            citationUrl: TOOL_USE_URL,
          },
          demoPolicy
        )
      ).toBe(true);
      expect(
        isCitationAllowedForAddressExam(
          {
            docSlug: 'exam-guide/demo-f-v1.0',
            sectionKey: 'exam-guide/demo-f-v1.0#sec-1',
            citationUrl: DEMO_F_EXAM_GUIDE_PDF_URL,
          },
          demoPolicy
        )
      ).toBe(true);
    });
  });
});

// ============================================================================
// 2. Real Postgres Integration Tests (3 Releases, HTTP Routes, Recall, Grading)
// ============================================================================

async function seedFullRelease(
  pool: Pool,
  params: {
    releaseId: string;
    namespace: string;
    examId: string;
    guideVersion: string;
    courseId: string;
    outOfScopeRules: Array<Record<string, unknown>>;
    domains: Array<{ domainId: string; title: string; weightPercent: number; displayOrder: number }>;
    topics: Array<{ topicId: string; domainId: string; title: string; displayOrder: number }>;
    lessons: Array<{
      lessonId: string;
      topicId: string;
      title: string;
      displayOrder: number;
      blueprint: Record<string, unknown>;
      contentSha256: string;
      homeExamId?: string | null;
      courseFitJson?: Record<string, unknown> | null;
      sourceRefs?: Array<{ refType: 'doc_slug' | 'section_key'; refValue: string }>;
      assets?: Array<{
        assetId: string;
        widgetKind: string;
        title: string;
        assetJson: Record<string, unknown>;
        contentSha256: string;
        displayOrder: number;
      }>;
    }>;
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
     VALUES ($1, $2, $3, '{}'::jsonb, $4)`,
    [params.releaseId, `hash_${params.releaseId}`, params.releaseId, params.examId]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, $3)`,
    [params.releaseId, params.namespace, `cv_${params.releaseId}`]
  );
  await pool.query(
    `INSERT INTO courses (
       content_release_id, course_id, title, exam_code, exam_guide_version, out_of_scope_rules_json
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      params.releaseId,
      params.courseId,
      `Course ${params.examId}`,
      params.examId.toUpperCase(),
      params.guideVersion,
      JSON.stringify(params.outOfScopeRules),
    ]
  );

  for (const d of params.domains) {
    await pool.query(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [params.releaseId, d.domainId, params.courseId, d.title, d.weightPercent, d.displayOrder]
    );
  }

  for (const t of params.topics) {
    await pool.query(
      `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
       VALUES ($1, $2, $3, $4, $5)`,
      [params.releaseId, t.topicId, t.domainId, t.title, t.displayOrder]
    );
  }

  for (const l of params.lessons) {
    await pool.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug,
         display_order, is_lab, blueprint_json, content_sha256,
         home_exam_id, course_fit_json
       )
       VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7::jsonb, $8, $9, $10::jsonb)`,
      [
        params.releaseId,
        l.lessonId,
        l.topicId,
        l.title,
        `slug-${l.lessonId}`,
        l.displayOrder,
        JSON.stringify(l.blueprint),
        l.contentSha256,
        l.homeExamId ?? null,
        l.courseFitJson ? JSON.stringify(l.courseFitJson) : null,
      ]
    );

    if (l.sourceRefs) {
      for (let i = 0; i < l.sourceRefs.length; i += 1) {
        const sr = l.sourceRefs[i];
        await pool.query(
          `INSERT INTO source_refs (
             content_release_id, owner_type, owner_id, ref_type, ref_value, scope_constraint, display_order
           )
           VALUES ($1, 'lesson', $2, $3, $4, 'standard', $5)`,
          [params.releaseId, l.lessonId, sr.refType, sr.refValue, i + 1]
        );
      }
    }

    if (l.assets) {
      for (const a of l.assets) {
        await pool.query(
          `INSERT INTO lesson_assets (
             content_release_id, asset_id, lesson_id, widget_kind, title,
             asset_json, content_sha256, display_order
           )
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
          [
            params.releaseId,
            a.assetId,
            l.lessonId,
            a.widgetKind,
            a.title,
            JSON.stringify(a.assetJson),
            a.contentSha256,
            a.displayOrder,
          ]
        );
      }
    }
  }
}

async function setActiveRow(
  pool: Pool,
  params: {
    singletonId: number;
    examId: string;
    releaseId: string;
    namespace: string;
    liveSince: Date | null;
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO active_release (
       singleton_id, content_release_id, pinecone_namespace, exam_id, live_since
     )
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (singleton_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           exam_id = EXCLUDED.exam_id,
           live_since = EXCLUDED.live_since`,
    [params.singletonId, params.releaseId, params.namespace, params.examId, params.liveSince]
  );
}

describe('Shared Lessons runtime Postgres integration (#207)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  const CHUNKS: RetrievedChunk[] = [
    {
      id: 'exam-guide/ccar-f-v1.2#1-1#000',
      score: 0.99,
      chunkText: 'CCA-F Exam Guide Task Statement 1.1 requires checking stop_reason.',
      headingPath: 'Domain 1 > Task Statement 1.1',
      sectionKey: 'exam-guide/ccar-f-v1.2#1-1',
      docSlug: 'exam-guide/ccar-f-v1.2',
      sourcePortal: 'exam_guide_pdf',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
      scopeStatus: 'in_scope',
      symbols: ['stop_reason'],
      citationUrl: HOME_GUIDE_URL,
      docTitle: 'CCA-F Exam Guide v1.2',
      docVersion: '1.2',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'platform/how-tool-use-works#loop#000',
      score: 0.95,
      chunkText: 'Branch the agentic loop on stop_reason tool_use versus end_turn.',
      headingPath: 'Tool use > Loop',
      sectionKey: 'platform/how-tool-use-works#loop',
      docSlug: 'platform/how-tool-use-works',
      sourcePortal: 'platform_docs',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'messages-api',
      scopeStatus: 'in_scope',
      symbols: ['stop_reason', 'tool_use'],
      citationUrl: TOOL_USE_URL,
      docTitle: 'How tool use works',
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'platform/structured-outputs#schema#000',
      score: 0.91,
      chunkText: 'Use JSON Schema with Structured Outputs for predictable schemas.',
      headingPath: 'Structured outputs > JSON Schema',
      sectionKey: 'platform/structured-outputs#schema',
      docSlug: 'platform/structured-outputs',
      sourcePortal: 'platform_docs',
      examDomains: ['d4'],
      taskStatements: ['4.3'],
      productArea: 'messages-api',
      scopeStatus: 'in_scope',
      symbols: ['json_schema'],
      citationUrl: STRUCTURED_OUTPUTS_URL,
      docTitle: 'Structured outputs',
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    },
  ];

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('shared_lessons_rt');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    pool = await getDbPool();

    const sharedCourseFit = {
      skills: ['demof-ts-1', 'demof-ts-5'],
      sentences: [
        {
          step: 'beat_1_loop',
          home_says: 'the exam tests',
          this_exam_says: 'Demo Foundations checks',
        },
        {
          step: 'beat_1_loop',
          field: 'starters',
          home_says: 'the exam test',
          this_exam_says: 'Demo Foundations check',
        },
        {
          step: 'beat_1_loop',
          field: 'target_concept',
          home_says: 'On the exam,',
          this_exam_says: 'In Demo Foundations,',
        },
        {
          step: 'beat_1_loop',
          field: 'check_goal',
          home_says: 'the exam expects',
          this_exam_says: 'Demo Foundations expects',
        },
        {
          step: 'beat_1_loop',
          field: 'exam_traps',
          home_says: 'On the exam, parsing "I am done" is a trap.',
          leave_out: true,
        },
        {
          fact: 'fact_loop_stop',
          this_exam_says: 'In Demo Foundations, inspect stop_reason before every tool call.',
        },
        {
          fact: 'fact_home_only',
          leave_out: true,
        },
      ],
    };

    const homeFacts = [
      {
        id: 'fact_loop_stop',
        wrong_belief: 'Parsing text is enough for the exam.',
        fact: 'On the exam, inspect stop_reason.',
        sources: ['exam-guide/ccar-f-v1.2#1-1'],
        official_url: HOME_GUIDE_URL,
        steps: ['beat_1_loop'],
      },
      {
        id: 'fact_home_only',
        wrong_belief: 'Only Architect cares about this.',
        fact: 'Only CCA-F tests this specific fact.',
        sources: ['exam-guide/ccar-f-v1.2#1-1'],
        official_url: HOME_GUIDE_URL,
        steps: ['beat_1_loop'],
      },
    ];

    const unchangedSimAsset = makeSimulationLabAsset({
      assetId: 'asset_shared_sim_1',
      archetype: 'agentic_loop',
      scenarioSummary:
        'Step through the Claude Messages API agentic loop (Exam objective 1.1): drive termination strictly from response.stop_reason.',
    });
    const checkV1Asset = makeConceptCheckAsset({
      assetId: 'asset_shared_chk_1',
      taskStatementId: '1.1',
      prompt: 'V1 check prompt: Which signal ends the loop?',
      coversBeatId: 'beat_1_loop',
    });
    const checkV2Asset = makeConceptCheckAsset({
      assetId: 'asset_shared_chk_1',
      taskStatementId: '1.1',
      prompt: 'V2 UPDATED check prompt: Which signal ends the loop?',
      coversBeatId: 'beat_1_loop',
    });
    const quizAsset = makeConceptCheckAsset({
      assetId: 'asset_shared_quiz_1',
      taskStatementId: '1.1',
      prompt: 'Quiz Q1: How do you terminate an agent loop?',
      coversBeatId: 'beat_1_loop',
    });
    const twinBeat1 = makeConceptCheckAsset({
      assetId: 'asset_shared_quiz_1_twin',
      taskStatementId: '1.1',
      prompt: 'Twin Q1 on Beat 1',
      coversBeatId: 'beat_1_loop',
      twinOfAssetId: 'asset_shared_quiz_1',
    });
    const quiz2Asset = makeConceptCheckAsset({
      assetId: 'asset_shared_quiz_2',
      taskStatementId: '1.1',
      prompt: 'Quiz Q2 on Beat 2',
      coversBeatId: 'beat_2_check',
    });
    const twinBeat2 = makeConceptCheckAsset({
      assetId: 'asset_shared_quiz_2_twin',
      taskStatementId: '1.1',
      prompt: 'Twin Q2 on Beat 2',
      coversBeatId: 'beat_2_check',
      twinOfAssetId: 'asset_shared_quiz_2',
    });

    // Release 1: Home (`ccar-f`) v1
    await seedFullRelease(pool, {
      releaseId: HOME_V1_RELEASE_ID,
      namespace: HOME_V1_NAMESPACE,
      examId: 'ccar-f',
      guideVersion: '1.2',
      courseId: 'ccar-f-course',
      outOfScopeRules: [
        {
          rule_id: 'sec17_home_rule',
          title: 'Home §17 rule',
          section_ref: 'CCAR-F v1.2 §17',
          description: 'Architect-only exclusion.',
          redirect_concept: 'Agentic loop',
          keywords: ['bedrock'],
        },
      ],
      domains: [{ domainId: 'd1', title: 'Agentic Architecture', weightPercent: 27, displayOrder: 1 }],
      topics: [{ topicId: 'topic-1-1', domainId: 'd1', title: 'Architect Loops Topic', displayOrder: 1 }],
      lessons: [
        {
          lessonId: SHARED_LESSON_ID,
          topicId: 'topic-1-1',
          title: 'Agentic Loops',
          displayOrder: 1,
          blueprint: makeBlueprint({
            lessonId: SHARED_LESSON_ID,
            title: 'Agentic Loops',
            summary: 'Home CCA-F summary referencing Task Statement 1.1 and exam guide v1.2.',
            taskStatements: ['1.1'],
            beat1Explain: 'In V1, the exam tests stop_reason loops thoroughly.',
            unchangedWidgetAssetId: 'asset_shared_sim_1',
            changedWidgetAssetId: 'asset_shared_chk_1',
            quizAssetId: 'asset_shared_quiz_1',
            checkedFacts: homeFacts,
          }),
          contentSha256: 'sha_home_v1',
          sourceRefs: [
            { refType: 'doc_slug', refValue: 'exam-guide/ccar-f-v1.2' },
            { refType: 'doc_slug', refValue: 'platform/how-tool-use-works' },
          ],
          assets: [
            {
              assetId: 'asset_shared_sim_1',
              widgetKind: 'simulation_lab',
              title: 'Sim agentic_loop',
              assetJson: unchangedSimAsset,
              contentSha256: 'sha_sim_same',
              displayOrder: 1,
            },
            {
              assetId: 'asset_shared_chk_1',
              widgetKind: 'concept_check',
              title: 'Loop Check',
              assetJson: checkV1Asset,
              contentSha256: 'sha_chk_v1',
              displayOrder: 2,
            },
            {
              assetId: 'asset_shared_quiz_1',
              widgetKind: 'concept_check',
              title: 'Quiz 1',
              assetJson: quizAsset,
              contentSha256: 'sha_quiz_1',
              displayOrder: 3,
            },
            {
              assetId: 'asset_shared_quiz_1_twin',
              widgetKind: 'concept_check',
              title: 'Twin 1',
              assetJson: twinBeat1,
              contentSha256: 'sha_twin_1',
              displayOrder: 4,
            },
          ],
        },
        {
          lessonId: 'topic-1-1-lesson-2',
          topicId: 'topic-1-1',
          title: 'Home Second Lesson',
          displayOrder: 2,
          blueprint: makeBlueprint({
            lessonId: 'topic-1-1-lesson-2',
            title: 'Home Second Lesson',
            summary: 'Home second lesson.',
            taskStatements: ['1.1'],
            beat1Explain: 'Second lesson in Home.',
          }),
          contentSha256: 'sha_home_l2_v1',
        },
      ],
    });

    // Release 2: Home (`ccar-f`) v2 — updated beat 1 text (still matching `the exam tests`),
    // UNCHANGED sim hash (`sha_sim_same`), CHANGED concept check hash (`sha_chk_v2`),
    // AND Beat 2 has a twin with higher activeGradedItemCount for recall catalog distinction!
    await seedFullRelease(pool, {
      releaseId: HOME_V2_RELEASE_ID,
      namespace: HOME_V2_NAMESPACE,
      examId: 'ccar-f',
      guideVersion: '1.2',
      courseId: 'ccar-f-course',
      outOfScopeRules: [
        {
          rule_id: 'sec17_home_rule',
          title: 'Home §17 rule',
          section_ref: 'CCAR-F v1.2 §17',
          description: 'Architect-only exclusion.',
          redirect_concept: 'Agentic loop',
          keywords: ['bedrock'],
        },
      ],
      domains: [{ domainId: 'd1', title: 'Agentic Architecture', weightPercent: 27, displayOrder: 1 }],
      topics: [{ topicId: 'topic-1-1', domainId: 'd1', title: 'Architect Loops Topic', displayOrder: 1 }],
      lessons: [
        {
          lessonId: SHARED_LESSON_ID,
          topicId: 'topic-1-1',
          title: 'Agentic Loops',
          displayOrder: 1,
          blueprint: makeBlueprint({
            lessonId: SHARED_LESSON_ID,
            title: 'Agentic Loops',
            summary: 'Home V2 summary referencing Task Statement 1.1.',
            taskStatements: ['1.1'],
            beat1Explain: 'In V2 UPDATED, the exam tests stop_reason loops thoroughly.',
            unchangedWidgetAssetId: 'asset_shared_sim_1',
            changedWidgetAssetId: 'asset_shared_chk_1',
            quizAssetId: 'asset_shared_quiz_1',
            checkedFacts: homeFacts,
          }),
          contentSha256: 'sha_home_v2',
          sourceRefs: [
            { refType: 'doc_slug', refValue: 'exam-guide/ccar-f-v1.2' },
            { refType: 'doc_slug', refValue: 'platform/how-tool-use-works' },
          ],
          assets: [
            {
              assetId: 'asset_shared_sim_1',
              widgetKind: 'simulation_lab',
              title: 'Sim agentic_loop',
              assetJson: unchangedSimAsset,
              contentSha256: 'sha_sim_same',
              displayOrder: 1,
            },
            {
              assetId: 'asset_shared_chk_1',
              widgetKind: 'concept_check',
              title: 'Loop Check',
              assetJson: checkV2Asset,
              contentSha256: 'sha_chk_v2',
              displayOrder: 2,
            },
            {
              assetId: 'asset_shared_quiz_1',
              widgetKind: 'concept_check',
              title: 'Quiz 1',
              assetJson: quizAsset,
              contentSha256: 'sha_quiz_1',
              displayOrder: 3,
            },
            {
              assetId: 'asset_shared_quiz_1_twin',
              widgetKind: 'concept_check',
              title: 'Twin 1',
              assetJson: twinBeat1,
              contentSha256: 'sha_twin_1',
              displayOrder: 4,
            },
            {
              assetId: 'asset_shared_quiz_2',
              widgetKind: 'concept_check',
              title: 'Quiz 2',
              assetJson: quiz2Asset,
              contentSha256: 'sha_quiz_2',
              displayOrder: 5,
            },
            {
              assetId: 'asset_shared_quiz_2_twin',
              widgetKind: 'concept_check',
              title: 'Twin 2',
              assetJson: twinBeat2,
              contentSha256: 'sha_twin_2',
              displayOrder: 6,
            },
          ],
        },
      ],
    });

    // Seed active graded items on Home v2 pointing to beat_2_check (2 items > 0 on beat_1_loop)
    // so materializeDueFinishedLessons picks beat_2_check from Home v2 vs beat_1_loop from Home v1!
    await pool.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order
       )
       VALUES ($1, '1.1', 'd1', 'Loops', 'Loops desc', '1.2', 1)`,
      [HOME_V2_RELEASE_ID]
    );
    for (let i = 1; i <= 2; i += 1) {
      await pool.query(
        `INSERT INTO items (
           content_release_id, item_id, item_kind, slot_id, primary_task_statement_id,
           difficulty, stem_markdown, status, content_sha256, teaching_steps_json
         )
         VALUES ($1, $2, 'topic_test', $3, '1.1', 'foundational', 'Stem', 'active', $4, $5::jsonb)`,
        [
          HOME_V2_RELEASE_ID,
          `item_v2_beat2_${i}`,
          `slot_v2_beat2_${i}`,
          `sha_item_v2_${i}`,
          JSON.stringify([{ lesson_id: SHARED_LESSON_ID, beat_id: 'beat_2_check' }]),
        ]
      );
    }

    // Release 3: `demo-f` release containing a Shared Lesson COPY of `topic-1-1-lesson-1`
    // placed in `demof-topic-1-1` at position 2 of 2 (after `demof-topic-1-1-lesson-1`),
    // plus its own `nextStep` (a 3rd lesson `demof-topic-1-1-lesson-3`), `out_of_scope_rules`,
    // and decoupled `lesson_step_sources`!
    await seedFullRelease(pool, {
      releaseId: DEMO_RELEASE_ID,
      namespace: DEMO_NAMESPACE,
      examId: 'demo-f',
      guideVersion: '1.0',
      courseId: 'demo-f-course',
      outOfScopeRules: [
        {
          rule_id: 'demof_scope_only',
          title: 'Demo Foundations Scope Rule',
          section_ref: 'DEMO-F v1.0',
          description: 'Demo-specific out of scope rule.',
          redirect_concept: 'Structured requests',
          keywords: ['legacy_soap'],
        },
      ],
      domains: [
        { domainId: 'demof-d1', title: 'Demo Core Requests', weightPercent: 100, displayOrder: 1 },
      ],
      topics: [
        { topicId: 'demof-topic-1-1', domainId: 'demof-d1', title: 'Demo Loops & Requests', displayOrder: 1 },
      ],
      lessons: [
        {
          lessonId: DEMO_OWN_LESSON_ID,
          topicId: 'demof-topic-1-1',
          title: 'Demo First Lesson',
          displayOrder: 1,
          blueprint: makeBlueprint({
            lessonId: DEMO_OWN_LESSON_ID,
            title: 'Demo First Lesson',
            summary: 'Demo own lesson 1.',
            taskStatements: ['demof-ts-1'],
            beat1Explain: 'Own Demo Foundations lesson text.',
          }),
          contentSha256: 'sha_demo_own_1',
        },
        {
          lessonId: SHARED_LESSON_ID,
          topicId: 'demof-topic-1-1',
          title: 'Agentic Loops',
          displayOrder: 2,
          blueprint: makeBlueprint({
            lessonId: SHARED_LESSON_ID,
            title: 'Agentic Loops',
            summary: 'Home CCA-F summary referencing Task Statement 1.1 and exam guide v1.2.',
            taskStatements: ['1.1'],
            beat1Explain: 'In COPY SNAPSHOT, the exam tests stop_reason loops thoroughly.',
            unchangedWidgetAssetId: 'asset_shared_sim_1',
            changedWidgetAssetId: 'asset_shared_chk_1',
            quizAssetId: 'asset_shared_quiz_1',
            checkedFacts: homeFacts,
          }),
          contentSha256: 'sha_home_v1',
          homeExamId: 'ccar-f',
          courseFitJson: sharedCourseFit,
          sourceRefs: [{ refType: 'doc_slug', refValue: 'platform/how-tool-use-works' }],
          assets: [
            {
              assetId: 'asset_shared_sim_1',
              widgetKind: 'simulation_lab',
              title: 'Sim agentic_loop',
              assetJson: unchangedSimAsset,
              contentSha256: 'sha_sim_same',
              displayOrder: 1,
            },
            {
              assetId: 'asset_shared_chk_1',
              widgetKind: 'concept_check',
              title: 'Loop Check',
              assetJson: checkV1Asset,
              contentSha256: 'sha_chk_v1',
              displayOrder: 2,
            },
            {
              assetId: 'asset_shared_quiz_1',
              widgetKind: 'concept_check',
              title: 'Quiz 1',
              assetJson: quizAsset,
              contentSha256: 'sha_quiz_1',
              displayOrder: 3,
            },
            {
              assetId: 'asset_shared_quiz_1_twin',
              widgetKind: 'concept_check',
              title: 'Twin 1',
              assetJson: twinBeat1,
              contentSha256: 'sha_twin_1',
              displayOrder: 4,
            },
          ],
        },
        {
          lessonId: 'demof-topic-1-1-lesson-3',
          topicId: 'demof-topic-1-1',
          title: 'Demo Next Lesson After Shared',
          displayOrder: 3,
          blueprint: makeBlueprint({
            lessonId: 'demof-topic-1-1-lesson-3',
            title: 'Demo Next Lesson After Shared',
            summary: 'Third lesson in Demo topic.',
            taskStatements: ['demof-ts-1'],
            beat1Explain: 'Third lesson text.',
          }),
          contentSha256: 'sha_demo_own_3',
        },
      ],
    });

    // Store decoupled address-exam `lesson_step_sources` for demo-f on beat_1_loop and beat_2_check
    await storeStepSources(
      pool,
      { contentReleaseId: DEMO_RELEASE_ID, pineconeNamespace: DEMO_NAMESPACE },
      [
        {
          lessonId: SHARED_LESSON_ID,
          beatId: 'beat_1_loop',
          sources: [
            {
              rank: 1,
              origin: 'docs',
              sectionKey: 'platform/handle-tool-calls#errors',
              docSlug: 'platform/handle-tool-calls',
              docTitle: 'Handle Tool Calls and Errors',
              headingPath: 'Tool use > Handle tool calls',
              citationUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
              scopeStatus: 'in_scope',
              corpusVersion: 'cv_demo',
              closestChunkId: 'demo_chunk_tool_calls_1',
              parts: [
                {
                  chunkId: 'demo_chunk_tool_calls_1',
                  chunkIndex: 0,
                  contentSha256: 'sha_tool_calls_1',
                  citationUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
                  text: 'Demo-F step 1 handle tool calls passage.',
                },
              ],
            },
            {
              rank: 2,
              origin: 'docs',
              sectionKey: 'platform/how-tool-use-works#loop',
              docSlug: 'platform/how-tool-use-works',
              docTitle: 'How tool use works',
              headingPath: 'Tool use > Loop',
              citationUrl: TOOL_USE_URL,
              scopeStatus: 'in_scope',
              corpusVersion: 'cv_demo',
              closestChunkId: 'demo_chunk_loop_2',
              parts: [
                {
                  chunkId: 'demo_chunk_loop_2',
                  chunkIndex: 0,
                  contentSha256: 'sha_loop_2',
                  citationUrl: TOOL_USE_URL,
                  text: 'Demo-F step 1 loop passage.',
                },
              ],
            },
          ],
        },
        {
          lessonId: SHARED_LESSON_ID,
          beatId: 'beat_2_check',
          sources: [
            {
              rank: 1,
              origin: 'docs',
              sectionKey: 'platform/how-tool-use-works#loop',
              docSlug: 'platform/how-tool-use-works',
              docTitle: 'How tool use works',
              headingPath: 'Tool use > Boundaries',
              citationUrl: TOOL_USE_URL,
              scopeStatus: 'in_scope',
              corpusVersion: 'cv_demo',
              closestChunkId: 'demo_chunk_b2_1',
              parts: [
                {
                  chunkId: 'demo_chunk_b2_1',
                  chunkIndex: 0,
                  contentSha256: 'sha_b2_1',
                  citationUrl: TOOL_USE_URL,
                  text: 'Demo-F step 2 tool boundaries passage.',
                },
              ],
            },
          ],
        },
      ]
    );

    // Activate Home v1 (`ccar-f`, live) and Demo (`demo-f`, live)
    await setActiveRow(pool, {
      singletonId: 1,
      examId: 'ccar-f',
      releaseId: HOME_V1_RELEASE_ID,
      namespace: HOME_V1_NAMESPACE,
      liveSince: new Date('2026-12-01T00:00:00.000Z'),
    });
    await setActiveRow(pool, {
      singletonId: 90,
      examId: 'demo-f',
      releaseId: DEMO_RELEASE_ID,
      namespace: DEMO_NAMESPACE,
      liveSince: new Date('2026-12-01T00:00:00.000Z'),
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
    // Restore Home v1 active between tests
    await setActiveRow(pool, {
      singletonId: 1,
      examId: 'ccar-f',
      releaseId: HOME_V1_RELEASE_ID,
      namespace: HOME_V1_NAMESPACE,
      liveSince: new Date('2026-12-01T00:00:00.000Z'),
    });
    clearImmutableReleaseCachesForTests(pool);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('loads unfinished Shared Lesson from Home open release with address-exam surroundings, sentences, skills, decoupled stepSources, and non-mutating widget/RPC projection', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS));

    const learner = await upsertLearnerByWorkOsUserId(
      'wos_shared_rt_1',
      'shared-rt-1@example.com'
    );
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email ?? 'shared-rt-1@example.com',
    });

    // 1. Open Shared Lesson via HTTP GET /api/lesson/session?lessonId=topic-1-1-lesson-1&exam=demo-f
    const demoRes = await lessonSessionGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`,
        {
          method: 'GET',
          headers: { cookie: cookieHeader(token) },
        }
      )
    );
    expect(demoRes.status).toBe(200);
    const demoPayload = await demoRes.json();

    // Content pinned to Home's open release (`rel-shared-home-v1`), activeReleasePair is Demo's live release
    expect(demoPayload.pinnedContentReleaseId).toBe(HOME_V1_RELEASE_ID);
    expect(demoPayload.pinnedCorpusNamespace).toBe(HOME_V1_NAMESPACE);
    expect(demoPayload.activeContentReleaseId).toBe(DEMO_RELEASE_ID);
    expect(demoPayload.activeCorpusNamespace).toBe(DEMO_NAMESPACE);

    // Surroundings come from Demo's live release (position 2 of 3, Demo topic, Demo next lesson!)
    expect(demoPayload.topicId).toBe('demof-topic-1-1');
    expect(demoPayload.topicTitle).toBe('Demo Loops & Requests');
    expect(demoPayload.lessonPositionInTopic).toBe(2);
    expect(demoPayload.topicLessonCount).toBe(3);
    expect(demoPayload.nextStep?.kind).toBe('next_lesson');
    expect(demoPayload.nextStep?.lessonId).toBe('demof-topic-1-1-lesson-3');

    // Copy overrides taskStatementIds with course_fit_json.skills and omits lesson.summary
    expect(demoPayload.taskStatementIds).toEqual(['demof-ts-1', 'demof-ts-5']);
    expect(demoPayload.lessonSummary).toBe('');

    // `sentences` applied to Step text, starters, targetConcept, checkGoal, and examTraps!
    const beat1 = demoPayload.beats[0];
    expect(beat1.learner.explain).toBe(
      'In V1, Demo Foundations checks stop_reason loops thoroughly.'
    );
    expect(beat1.learner.starters[0]).toBe(
      'What does Demo Foundations check about stop_reason?'
    );
    expect(beat1.targetConcept).toBe(
      'In Demo Foundations, drive termination from stop_reason rather than text heuristics.'
    );
    expect(beat1.checkGoal).toBe(
      'Check that Demo Foundations expects stop_reason inspection.'
    );
    expect(beat1.examTraps).toEqual(['Keep arbitrary loop caps only as a safety bound.']);

    // Decoupled `stepSources` populated from Demo's `lesson_step_sources`, while `citations` keeps Home preload untouched
    expect(Array.isArray(demoPayload.stepSources)).toBe(true);
    expect(demoPayload.stepSources.map((s: CitationRecord) => s.docSlug)).toEqual([
      'platform/handle-tool-calls',
      'platform/how-tool-use-works',
    ]);
    expect(
      demoPayload.citations.some((c: CitationRecord) => c.docSlug === 'exam-guide/ccar-f-v1.2')
    ).toBe(true);

    // Projected surfaces strip "Exam objective 1.1" from SimulationLab and ConceptCheck without mutating DB!
    const simSurface = demoPayload.surfaces.find(
      (s: PersistedSurfaceDTO) => s.widgetKind === 'simulation_lab'
    );
    const chkSurface = demoPayload.surfaces.find(
      (s: PersistedSurfaceDTO) => s.widgetKind === 'concept_check'
    );
    expect(simSurface).toBeTruthy();
    expect(chkSurface).toBeTruthy();
    expect(JSON.stringify(simSurface)).not.toMatch(/Exam\s+objectives?/i);
    expect(
      (chkSurface.createSurfaceMessage.createSurface.components[0] as Record<string, unknown>)
        .taskStatement
    ).toBe('');

    // Verify DB surfaces remain UNMUTATED (still contain Home's "Exam objective 1.1" and taskStatement "1.1")
    const rawDbSurfaces = await pool.query<{
      surface_id: string;
      public_snapshot_json: string;
    }>(
      `SELECT surface_id, public_snapshot_json FROM surfaces WHERE session_id = $1`,
      [demoPayload.sessionId]
    );
    const rawSim = rawDbSurfaces.rows.find((r) => r.surface_id === simSurface.surfaceId);
    const rawChk = rawDbSurfaces.rows.find((r) => r.surface_id === chkSurface.surfaceId);
    expect(rawSim?.public_snapshot_json).toContain('Exam objective 1.1');
    expect(rawChk?.public_snapshot_json).toContain('"taskStatement":"1.1"');

    // 2. Execute A2UI RPCs under `?exam=demo-f` (ConceptCheck grading + SimulationLab step)
    const chkRpcRes = await a2uiRpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          cookie: cookieHeader(token),
          origin: APP_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: demoPayload.sessionId,
          surfaceId: chkSurface.surfaceId,
          submissionId: 'sub_demo_chk_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_k7m2p9x4' },
          exam: 'demo-f',
        }),
      })
    );
    expect(chkRpcRes.status).toBe(200);
    const chkRpcBody = await chkRpcRes.json();
    expect(chkRpcBody.result.isCorrect).toBe(true);
    // Home guide citation index filtered out of projected ConceptCheck grading result
    const homeGuideIndex = demoPayload.citations.find(
      (c: CitationRecord) => c.docSlug === 'exam-guide/ccar-f-v1.2'
    )?.index;
    const toolUseIndex = demoPayload.citations.find(
      (c: CitationRecord) => c.docSlug === 'platform/how-tool-use-works'
    )?.index;
    expect(homeGuideIndex).toBeTruthy();
    expect(toolUseIndex).toBeTruthy();
    expect(chkRpcBody.result.citationIndices).not.toContain(homeGuideIndex);
    expect(chkRpcBody.result.citationIndices).toContain(toolUseIndex);
    expect(chkRpcBody.surface.state.grading.citationIndices).not.toContain(homeGuideIndex);

    // Step SimulationLab (`send_user_request` -> `inject_parse_text_antipattern`)
    // to trigger an "Exam objective 1.1 trap:" transition in persisted trace/lastRun!
    const simStep1 = await a2uiRpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          cookie: cookieHeader(token),
          origin: APP_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: demoPayload.sessionId,
          surfaceId: simSurface.surfaceId,
          submissionId: 'sub_demo_sim_1',
          fn: 'stepSimulation',
          args: { action: 'step', event: 'send_user_request' },
          exam: 'demo-f',
        }),
      })
    );
    expect(simStep1.status).toBe(200);
    const simStep2 = await a2uiRpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          cookie: cookieHeader(token),
          origin: APP_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: demoPayload.sessionId,
          surfaceId: simSurface.surfaceId,
          submissionId: 'sub_demo_sim_2',
          fn: 'stepSimulation',
          args: { action: 'step', event: 'inject_parse_text_antipattern' },
          exam: 'demo-f',
        }),
      })
    );
    expect(simStep2.status).toBe(200);
    const simStep2Body = await simStep2.json();
    expect(JSON.stringify(simStep2Body)).not.toMatch(/Exam\s+objectives?/i);
    // Confirm idempotent replay ALSO projects cleanly!
    const simReplay = await a2uiRpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          cookie: cookieHeader(token),
          origin: APP_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: demoPayload.sessionId,
          surfaceId: simSurface.surfaceId,
          submissionId: 'sub_demo_sim_2',
          fn: 'stepSimulation',
          args: { action: 'step', event: 'inject_parse_text_antipattern' },
          exam: 'demo-f',
        }),
      })
    );
    expect(simReplay.status).toBe(200);
    const simReplayBody = await simReplay.json();
    expect(simReplayBody.idempotentReplay).toBe(true);
    expect(JSON.stringify(simReplayBody)).not.toMatch(/Exam\s+objectives?/i);

    // 3. Opening the SAME session from Home (`ccar-f`) sees verbatim Home text, NO `stepSources`,
    //    AND preserved DB trace with "Exam objective 1.1"!
    const homeRes = await lessonSessionGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=ccar-f`,
        {
          method: 'GET',
          headers: { cookie: cookieHeader(token) },
        }
      )
    );
    expect(homeRes.status).toBe(200);
    const homePayload = await homeRes.json();
    expect('stepSources' in homePayload).toBe(false);
    expect(homePayload.pinnedContentReleaseId).toBe(HOME_V1_RELEASE_ID); // ZERO bounce!
    expect(homePayload.topicId).toBe('topic-1-1');
    expect(homePayload.lessonSummary).toContain('Task Statement 1.1');
    expect(homePayload.taskStatementIds).toEqual(['1.1']);
    const homeSimSurface = homePayload.surfaces.find(
      (s: PersistedSurfaceDTO) => s.widgetKind === 'simulation_lab'
    );
    expect(JSON.stringify(homeSimSurface)).toContain('Exam objective 1.1');

    // 4. Advance Step under `exam=demo-f` -> returns updated `stepSources` for beat_2_check!
    const advRes = await lessonProgressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          cookie: cookieHeader(token),
          origin: APP_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: demoPayload.sessionId,
          action: 'advance_beat',
          exam: 'demo-f',
        }),
      })
    );
    expect(advRes.status).toBe(200);
    const advBody = await advRes.json();
    expect(advBody.progress.currentBeatIndex).toBe(1);
    expect(Array.isArray(advBody.stepSources)).toBe(true);
    expect(advBody.stepSources.map((s: CitationRecord) => s.docSlug)).toEqual([
      'platform/how-tool-use-works',
    ]);
    expect(JSON.stringify(advBody.surfaces)).not.toMatch(/Exam\s+objectives?/i);

    // 5. Add a chat message, upgrade Home from v1 -> v2, and reopen under `exam=demo-f`:
    //    - Migrates unfinished session to Home v2
    //    - Keeps same beatId (`beat_2_check` -> index 1), keeps chat, keeps unchanged sim surface
    //      with its trace (`sha_sim_same`), resets changed ConceptCheck (`sha_chk_v1` -> `sha_chk_v2`)!
    await pool.query(
      `INSERT INTO messages (session_id, seq, role, message_text)
       VALUES ($1, (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE session_id = $1), 'user', $2)`,
      [
        demoPayload.sessionId,
        JSON.stringify({
          id: 'usr_keep_across_mig',
          role: 'user',
          parts: [{ type: 'text', text: 'Keep this chat across Home v2 migration!' }],
        }),
      ]
    );
    await setActiveRow(pool, {
      singletonId: 1,
      examId: 'ccar-f',
      releaseId: HOME_V2_RELEASE_ID,
      namespace: HOME_V2_NAMESPACE,
      liveSince: new Date('2026-12-02T00:00:00.000Z'),
    });
    clearImmutableReleaseCachesForTests(pool);

    const afterV2Res = await lessonSessionGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`,
        {
          method: 'GET',
          headers: { cookie: cookieHeader(token) },
        }
      )
    );
    expect(afterV2Res.status).toBe(200);
    const afterV2 = await afterV2Res.json();
    expect(afterV2.pinnedContentReleaseId).toBe(HOME_V2_RELEASE_ID);
    expect(afterV2.pinnedCorpusNamespace).toBe(HOME_V2_NAMESPACE);
    expect(afterV2.progress.currentBeatIndex).toBe(1); // stayed on beat_2_check!
    expect(afterV2.beats[0].learner.explain).toBe(
      'In V2 UPDATED, Demo Foundations checks stop_reason loops thoroughly.'
    );
    // Chat preserved
    expect(
      afterV2.messages.some((m: { id: string }) => m.id === 'usr_keep_across_mig')
    ).toBe(true);
    // Unchanged SimulationLab kept its prior trace (still projected cleanly)!
    const keptSim = afterV2.surfaces.find(
      (s: PersistedSurfaceDTO) => s.widgetKind === 'simulation_lab'
    );
    expect(keptSim.state.machine.trace.length).toBeGreaterThan(0);
    expect(JSON.stringify(keptSim)).not.toMatch(/Exam\s+objectives?/i);
    // Changed ConceptCheck was reset (no longer graded, updated prompt!)
    const resetChk = afterV2.surfaces.find(
      (s: PersistedSurfaceDTO) => s.widgetKind === 'concept_check'
    );
    expect(resetChk.state.grading).toBeNull();
    expect(
      (resetChk.createSurfaceMessage.createSurface.components[0] as Record<string, unknown>).prompt
    ).toContain('V2 UPDATED');
  });

  it('keeps finished Shared Lessons pinned on Home v1 and emits fallback warning when a pinned release lacks a sentences match', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS));

    const learner = await upsertLearnerByWorkOsUserId(
      'wos_shared_rt_finished',
      'shared-rt-finished@example.com'
    );

    const examsV1 = await openExams(
      { id: learner.id, isGuest: false, canOpenHiddenCourses: false },
      pool
    );
    const demoExam = await requireExam(
      { id: learner.id, isGuest: false, canOpenHiddenCourses: false },
      { lessonId: SHARED_LESSON_ID, exam: 'demo-f' },
      pool
    );
    expect(demoExam).toBeTruthy();

    // Start on Home v1 and mark finished
    const started = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: SHARED_LESSON_ID,
      addressExam: demoExam!,
      openExams: examsV1,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.context.session.pinnedContentReleaseId).toBe(HOME_V1_RELEASE_ID);

    await pool.query(
      `UPDATE lesson_progress
          SET status = 'completed', current_beat_index = 1, completed_at = NOW()
        WHERE learner_id = $1 AND lesson_id = $2`,
      [learner.id, SHARED_LESSON_ID]
    );
    await pool.query(
      `UPDATE tutor_sessions
          SET lesson_view = 'complete', current_beat_index = 1
        WHERE id = $1`,
      [started.context.session.id]
    );

    // Upgrade Home to v2 AND add a sentence referencing a phrase absent from pinned Home v1
    await setActiveRow(pool, {
      singletonId: 1,
      examId: 'ccar-f',
      releaseId: HOME_V2_RELEASE_ID,
      namespace: HOME_V2_NAMESPACE,
      liveSince: new Date('2026-12-02T00:00:00.000Z'),
    });
    await pool.query(
      `UPDATE lessons
          SET course_fit_json = jsonb_set(
                course_fit_json,
                '{sentences}',
                (course_fit_json->'sentences') || $1::jsonb
              )
        WHERE content_release_id = $2
          AND lesson_id = $3`,
      [
        JSON.stringify([
          {
            step: 'beat_1_loop',
            home_says: 'ONLY_PRESENT_IN_NEWER_HOME_V2_PHRASE',
            this_exam_says: 'Replaced newer phrase',
          },
        ]),
        DEMO_RELEASE_ID,
        SHARED_LESSON_ID,
      ]
    );
    clearImmutableReleaseCachesForTests(pool);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const examsV2 = await openExams(
      { id: learner.id, isGuest: false, canOpenHiddenCourses: false },
      pool
    );
    const resumed = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: SHARED_LESSON_ID,
      addressExam: demoExam!,
      openExams: examsV2,
    });
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;

    // Finished Lesson MUST stay pinned to Home v1 (keeping lesson_view & current_beat_index!)
    expect(resumed.context.session.pinnedContentReleaseId).toBe(HOME_V1_RELEASE_ID);
    expect(resumed.context.session.lessonView).toBe('complete');
    expect(resumed.context.session.currentBeatIndex).toBe(1);
    expect(resumed.context.outOfScopeRules[0]?.ruleId).toBe('demof_scope_only');

    // Warning emitted for unmatched sentence on pinned release, while matched sentences still apply
    expect(warnSpy).toHaveBeenCalled();
    expect(
      warnSpy.mock.calls.some((args) =>
        args.join(' ').includes('ONLY_PRESENT_IN_NEWER_HOME_V2_PHRASE')
      )
    ).toBe(true);
    expect(resumed.context.beats[0].learner?.explain).toContain('In V1, Demo Foundations checks');

    // Clean up mutated course_fit_json in DEMO_RELEASE_ID so later tests stay clean
    await pool.query(
      `UPDATE lessons
          SET course_fit_json = jsonb_set(
                course_fit_json,
                '{sentences}',
                (
                  SELECT jsonb_agg(elem)
                    FROM jsonb_array_elements(course_fit_json->'sentences') AS elem
                   WHERE elem->>'home_says' IS DISTINCT FROM 'ONLY_PRESENT_IN_NEWER_HOME_V2_PHRASE'
                )
              )
        WHERE content_release_id = $1
          AND lesson_id = $2`,
      [DEMO_RELEASE_ID, SHARED_LESSON_ID]
    );
  });

  it('materializeDueFinishedLessons resolves per-Lesson catalogs via shared helper (finished+session pinned vs finished-without-session Home open) and getRecallQuestionContextForTutor applies copy facts & sentences', async () => {
    // Activate Home v2 (which has 2 graded items on beat_2_check, whereas Home v1 only has twin on beat_1_loop!)
    await setActiveRow(pool, {
      singletonId: 1,
      examId: 'ccar-f',
      releaseId: HOME_V2_RELEASE_ID,
      namespace: HOME_V2_NAMESPACE,
      liveSince: new Date('2026-12-02T00:00:00.000Z'),
    });
    clearImmutableReleaseCachesForTests(pool);

    const learnerPinned = await upsertLearnerByWorkOsUserId(
      'wos_recall_pinned',
      'recall-pinned@example.com'
    );
    const learnerNoSession = await upsertLearnerByWorkOsUserId(
      'wos_recall_nosess',
      'recall-nosess@example.com'
    );

    const openExamsList = await openExams(
      { id: learnerPinned.id, isGuest: false, canOpenHiddenCourses: false },
      pool
    );
    const demoExam = openExamsList.find((e) => e.examCode === 'demo-f')!;
    expect(demoExam).toBeTruthy();

    // Learner 1: finished `topic-1-1-lesson-1` WITH a tutor_sessions row pinned to HOME_V1_RELEASE_ID
    await pool.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id,
         pinned_content_release_id, pinned_corpus_namespace, current_beat_index
       )
       VALUES ($1, $2, 'lesson', $3, $4, $5, 0)`,
      [
        `ts_pinned_${crypto.randomUUID().slice(0, 8)}`,
        learnerPinned.id,
        SHARED_LESSON_ID,
        HOME_V1_RELEASE_ID,
        HOME_V1_NAMESPACE,
      ]
    );
    await pool.query(
      `INSERT INTO recall_finished_lessons (
         learner_id, lesson_id, completed_local_date, eligible_local_date
       )
       VALUES ($1, $2, '2026-12-20', '2026-12-27')`,
      [learnerPinned.id, SHARED_LESSON_ID]
    );

    // Learner 2: finished `topic-1-1-lesson-1` WITHOUT a tutor_sessions row -> must resolve to Home's open release (HOME_V2_RELEASE_ID -> picks beat_2_check!)
    await pool.query(
      `INSERT INTO recall_finished_lessons (
         learner_id, lesson_id, completed_local_date, eligible_local_date
       )
       VALUES ($1, $2, '2026-12-20', '2026-12-27')`,
      [learnerNoSession.id, SHARED_LESSON_ID]
    );

    const countPinned = await materializeDueFinishedLessons({
      learnerId: learnerPinned.id,
      todayLocalDate: '2026-12-30',
      contentReleaseId: DEMO_RELEASE_ID,
      addressExam: demoExam,
      openExams: openExamsList,
      db: pool,
    });
    expect(countPinned).toBe(1);
    const pinnedItemRes = await pool.query<{ beat_id: string; preferred_quiz_asset_id: string }>(
      `SELECT beat_id, preferred_quiz_asset_id FROM recall_items WHERE learner_id = $1`,
      [learnerPinned.id]
    );
    // Pinned Home v1 catalog only has beat_1_loop twin!
    expect(pinnedItemRes.rows[0]).toEqual({
      beat_id: 'beat_1_loop',
      preferred_quiz_asset_id: 'asset_shared_quiz_1',
    });

    const countNoSession = await materializeDueFinishedLessons({
      learnerId: learnerNoSession.id,
      todayLocalDate: '2026-12-30',
      contentReleaseId: DEMO_RELEASE_ID,
      addressExam: demoExam,
      openExams: openExamsList,
      db: pool,
    });
    expect(countNoSession).toBe(1);
    const noSessItemRes = await pool.query<{ beat_id: string; preferred_quiz_asset_id: string }>(
      `SELECT beat_id, preferred_quiz_asset_id FROM recall_items WHERE learner_id = $1`,
      [learnerNoSession.id]
    );
    // Home v2 catalog has 2 active graded items on beat_2_check -> picks beat_2_check!
    expect(noSessItemRes.rows[0]).toEqual({
      beat_id: 'beat_2_check',
      preferred_quiz_asset_id: 'asset_shared_quiz_2',
    });

    // Now create a daily recall session on Demo release (`DEMO_RELEASE_ID`) for learnerPinned
    // and verify `getRecallQuestionContextForTutor` strips Home-guide facts/refs and applies `sentences`!
    const dailySession = await getOrCreateDailyRecallSession({
      learnerId: learnerPinned.id,
      examId: 'demo-f',
      examContext: demoExam,
      openExams: openExamsList,
      viewer: { id: learnerPinned.id, isGuest: false, canOpenHiddenCourses: false },
      now: new Date('2026-12-30T12:00:00.000Z'),
    });
    expect(dailySession).toBeTruthy();
    const tutorCtx = await getRecallQuestionContextForTutor({
      sessionId: dailySession!.sessionId,
      learnerId: learnerPinned.id,
      examId: 'demo-f',
      db: pool,
    });
    expect(tutorCtx).toBeTruthy();
    // `fact_home_only` was left out; `fact_loop_stop` had Home guide stripped (passage-less valid!) & `this_exam_says` applied!
    expect(tutorCtx!.checkedFacts).toHaveLength(1);
    const retainedFact = tutorCtx!.checkedFacts[0] as Record<string, unknown>;
    expect(retainedFact.id).toBe('fact_loop_stop');
    expect(retainedFact.fact).toBe(
      'In Demo Foundations, inspect stop_reason before every tool call.'
    );
    expect(retainedFact.sources).toEqual([]);
    expect(retainedFact.official_url).toBeUndefined();
    // Home-guide ref stripped from sourceRefs
    expect(
      tutorCtx!.sourceRefs.some((r) => r.refValue.startsWith('exam-guide/ccar-f-v1.2'))
    ).toBe(false);
    // Step Tutor notes had sentences applied
    expect(tutorCtx!.stepNotes?.targetConcept).toContain('In Demo Foundations,');
    expect(tutorCtx!.stepNotes?.checkGoal).toContain('Demo Foundations expects');
    expect(tutorCtx!.stepNotes?.examTraps).toEqual([
      'Keep arbitrary loop caps only as a safety bound.',
    ]);
  });

  it('populates AttemptResultsDTO.lessonOrderById from getAttemptResultsForLearner so Topic Test primary CTA follows release displayOrder', async () => {
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_shared_results_order',
      'shared-results-order@example.com'
    );

    // Seed a Demo Topic Test + attempt + outcome with two missed items tied at 1 miss each:
    // - Item 0 maps to `topic-1-1-lesson-1` (displayOrder 2 in DEMO_RELEASE_ID -> curriculum_order 10102)
    // - Item 1 maps to `demof-topic-1-1-lesson-1` (displayOrder 1 in DEMO_RELEASE_ID -> curriculum_order 10101)
    // Notice `parseLessonSortTuple('topic-1-1-lesson-1')` is `[1, 1, 1]` while
    // `parseLessonSortTuple('demof-topic-1-1-lesson-1')` is `[MAX, MAX, MAX]`, so WITHOUT
    // `lessonOrderById`, `topic-1-1-lesson-1` would WRONGLY win! WITH `lessonOrderById`,
    // `demof-topic-1-1-lesson-1` (displayOrder 1) MUST win!
    await pool.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order
       )
       VALUES ($1, 'demof-ts-1', 'demof-d1', 'Core', 'Core desc', '1.0', 1)
       ON CONFLICT DO NOTHING`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, form_role,
         topic_id, title, slug, display_order, description
       )
       VALUES ($1, 'demof-tt-order', 'demof-tt-order', 'topic_test', 'end_of_topic',
               'demof-topic-1-1', 'Demo Order Test', 'demo-order-test', 1, 'Desc')`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO items (
         content_release_id, item_id, item_kind, slot_id, primary_task_statement_id,
         difficulty, stem_markdown, status, content_sha256, teaching_steps_json
       )
       VALUES
         ($1, 'demof-item-o1', 'topic_test', 'demof-slot-o1', 'demof-ts-1', 'foundational', 'Q1', 'active', 'sha_o1', $2::jsonb),
         ($1, 'demof-item-o2', 'topic_test', 'demof-slot-o2', 'demof-ts-1', 'foundational', 'Q2', 'active', 'sha_o2', $3::jsonb)`,
      [
        DEMO_RELEASE_ID,
        JSON.stringify([{ lesson_id: SHARED_LESSON_ID, beat_id: 'beat_1_loop' }]),
        JSON.stringify([{ lesson_id: DEMO_OWN_LESSON_ID, beat_id: 'beat_1_loop' }]),
      ]
    );

    const attemptId = `att_order_${crypto.randomUUID().slice(0, 8)}`;
    await pool.query(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status, is_practice,
         started_at, submitted_at
       )
       VALUES ($1, $2, 'demof-tt-order', 'topic_test', 'demof-topic-1-1',
               $3, $4, 'submitted', FALSE, NOW() - INTERVAL '5 minutes', NOW())`,
      [attemptId, learner.id, DEMO_RELEASE_ID, DEMO_NAMESPACE]
    );
    await pool.query(
      `INSERT INTO attempt_outcomes (
         attempt_id, learner_id, form_id, form_kind, topic_id, pinned_content_release_id,
         total_items, correct_count, unanswered_count,
         accuracy_pct, elapsed_seconds, topic_breakdown_json,
         task_statement_breakdown_json, mastery_delta_json, graded_at
       )
       VALUES ($1, $2, 'demof-tt-order', 'topic_test', 'demof-topic-1-1', $3,
               2, 0, 0, 0, 120, '[]'::jsonb, '[]'::jsonb,
               '{"appliesToMastery":false,"topic":null,"examDomain":null}'::jsonb, NOW())`,
      [attemptId, learner.id, DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO attempt_outcome_items (
         attempt_id, learner_id, item_position, item_id, item_revision_id,
         form_kind, domain_id, topic_id, primary_task_statement_id,
         selected_option_id, selected_display_letter,
         correct_option_id, correct_display_letter,
         is_correct, flagged, pinned_stem_markdown, pinned_options_json,
         pinned_explanation_summary, pinned_grading_source_refs_json
       )
       VALUES
         ($1, $2, 0, 'demof-item-o1', 'rev_1', 'topic_test', 'demof-d1', 'demof-topic-1-1', 'demof-ts-1',
          'b', 'B', 'a', 'A', FALSE, FALSE, 'Q1', '[]'::jsonb, 'Exp1', '[]'::jsonb),
         ($1, $2, 1, 'demof-item-o2', 'rev_2', 'topic_test', 'demof-d1', 'demof-topic-1-1', 'demof-ts-1',
          'b', 'B', 'a', 'A', FALSE, FALSE, 'Q2', '[]'::jsonb, 'Exp2', '[]'::jsonb)`,
      [attemptId, learner.id]
    );

    const outcome = await getAttemptResultsForLearner(learner.id, attemptId, pool, {
      activeReleaseId: DEMO_RELEASE_ID,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.results.lessonOrderById).toBeDefined();
    expect(outcome.results.lessonOrderById![DEMO_OWN_LESSON_ID]).toBeLessThan(
      outcome.results.lessonOrderById![SHARED_LESSON_ID]
    );

    const primaryStep = selectTopicTestPrimaryStepCta(
      outcome.results,
      outcome.results.lessonOrderById
    );
    expect(primaryStep?.lessonId).toBe(DEMO_OWN_LESSON_ID);
  });

  it('projects PATCH /api/a2ui/surfaces/[surfaceId]/state responses on non-home Shared Lessons for both 200 and 409 without mutating persisted DB state', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS));

    const learner = await upsertLearnerByWorkOsUserId(
      'wos_shared_patch_proj',
      'shared-patch-proj@example.com'
    );
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email ?? 'shared-patch-proj@example.com',
    });

    const sessionRes = await lessonSessionGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`,
        {
          method: 'GET',
          headers: { cookie: cookieHeader(token) },
        }
      )
    );
    expect(sessionRes.status).toBe(200);
    const sessionPayload = await sessionRes.json();

    const simSurface = sessionPayload.surfaces.find(
      (s: PersistedSurfaceDTO) => s.widgetKind === 'simulation_lab'
    ) as PersistedSurfaceDTO;
    const chkSurface = sessionPayload.surfaces.find(
      (s: PersistedSurfaceDTO) => s.widgetKind === 'concept_check'
    ) as PersistedSurfaceDTO;
    expect(simSurface).toBeTruthy();
    expect(chkSurface).toBeTruthy();

    const homeGuideIndex = sessionPayload.citations.find(
      (c: CitationRecord) => c.docSlug === 'exam-guide/ccar-f-v1.2'
    )?.index;
    const toolUseIndex = sessionPayload.citations.find(
      (c: CitationRecord) => c.docSlug === 'platform/how-tool-use-works'
    )?.index;
    expect(homeGuideIndex).toBeTruthy();
    expect(toolUseIndex).toBeTruthy();

    // 1. ConceptCheck draft PATCH (200) under `exam: 'demo-f'` strips taskStatement & Home-only citations
    const chkPatch200Res = await a2uiSurfaceStatePatch(
      new Request(
        `${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(chkSurface.surfaceId)}/state`,
        {
          method: 'PATCH',
          headers: {
            cookie: cookieHeader(token),
            origin: APP_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionPayload.sessionId,
            expectedRevision: chkSurface.revision,
            patch: { selectedOptionId: 'opt_k7m2p9x4' },
            exam: 'demo-f',
          }),
        }
      ),
      { params: Promise.resolve({ surfaceId: chkSurface.surfaceId }) }
    );
    expect(chkPatch200Res.status).toBe(200);
    const chkPatch200 = await chkPatch200Res.json();
    expect(chkPatch200.ok).toBe(true);
    expect(chkPatch200.state).toEqual(chkPatch200.surface.state);
    expect(
      (chkPatch200.surface.createSurfaceMessage.createSurface.components[0] as Record<
        string,
        unknown
      >).taskStatement
    ).toBe('');
    expect(chkPatch200.state.citations).not.toContain(homeGuideIndex);
    expect(chkPatch200.state.citations).toContain(toolUseIndex);
    expect(chkPatch200.surface.state.citations).not.toContain(homeGuideIndex);
    expect(chkPatch200.surface.state.citations).toContain(toolUseIndex);
    expect(JSON.stringify(chkPatch200)).not.toMatch(/Exam\s+objectives?/i);

    // Grade ConceptCheck via RPC (bumps revision & writes Home-guide citation index into persisted grading.citationIndices)
    const chkRpcRes = await a2uiRpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          cookie: cookieHeader(token),
          origin: APP_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sessionPayload.sessionId,
          surfaceId: chkSurface.surfaceId,
          submissionId: 'sub_patch_proj_chk',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_k7m2p9x4' },
          exam: 'demo-f',
        }),
      })
    );
    expect(chkRpcRes.status).toBe(200);

    // 2. ConceptCheck stale-revision PATCH (409) under `exam: 'demo-f'` returns projected surface & currentState (including grading.citationIndices)
    const chkPatch409Res = await a2uiSurfaceStatePatch(
      new Request(
        `${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(chkSurface.surfaceId)}/state`,
        {
          method: 'PATCH',
          headers: {
            cookie: cookieHeader(token),
            origin: APP_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionPayload.sessionId,
            expectedRevision: 1,
            patch: { selectedOptionId: 'opt_r4n8v2q6' },
            exam: 'demo-f',
          }),
        }
      ),
      { params: Promise.resolve({ surfaceId: chkSurface.surfaceId }) }
    );
    expect(chkPatch409Res.status).toBe(409);
    const chkPatch409 = await chkPatch409Res.json();
    expect(chkPatch409.ok).toBe(false);
    expect(chkPatch409.conflict).toBe(true);
    expect(chkPatch409.currentState).toEqual(chkPatch409.surface.state);
    expect(
      (chkPatch409.surface.createSurfaceMessage.createSurface.components[0] as Record<
        string,
        unknown
      >).taskStatement
    ).toBe('');
    expect(chkPatch409.currentState.citations).not.toContain(homeGuideIndex);
    expect(chkPatch409.currentState.citations).toContain(toolUseIndex);
    expect(chkPatch409.currentState.grading.citationIndices).not.toContain(homeGuideIndex);
    expect(chkPatch409.currentState.grading.citationIndices).toContain(toolUseIndex);
    expect(chkPatch409.surface.state.grading.citationIndices).not.toContain(homeGuideIndex);
    expect(chkPatch409.surface.state.grading.citationIndices).toContain(toolUseIndex);

    // 3. Step SimulationLab to populate persisted "Exam objective 1.1 trap:" traces, then PATCH (200 & 409)
    const simStep1Res = await a2uiRpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          cookie: cookieHeader(token),
          origin: APP_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sessionPayload.sessionId,
          surfaceId: simSurface.surfaceId,
          submissionId: 'sub_patch_proj_sim_1',
          fn: 'stepSimulation',
          args: { action: 'step', event: 'send_user_request' },
          exam: 'demo-f',
        }),
      })
    );
    expect(simStep1Res.status).toBe(200);
    const simStep2Res = await a2uiRpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          cookie: cookieHeader(token),
          origin: APP_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sessionPayload.sessionId,
          surfaceId: simSurface.surfaceId,
          submissionId: 'sub_patch_proj_sim_2',
          fn: 'stepSimulation',
          args: { action: 'step', event: 'inject_parse_text_antipattern' },
          exam: 'demo-f',
        }),
      })
    );
    expect(simStep2Res.status).toBe(200);
    const simStep2Body = await simStep2Res.json();

    // SimulationLab PATCH (200) under `exam: 'demo-f'` strips all "Exam objective(s) ..." & Home citations
    const simPatch200Res = await a2uiSurfaceStatePatch(
      new Request(
        `${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(simSurface.surfaceId)}/state`,
        {
          method: 'PATCH',
          headers: {
            cookie: cookieHeader(token),
            origin: APP_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionPayload.sessionId,
            expectedRevision: simStep2Body.revision,
            patch: {
              config: {
                requireIdentityGate: false,
                learnerNotes: 'Testing stop_reason draft sync',
              },
            },
            exam: 'demo-f',
          }),
        }
      ),
      { params: Promise.resolve({ surfaceId: simSurface.surfaceId }) }
    );
    expect(simPatch200Res.status).toBe(200);
    const simPatch200 = await simPatch200Res.json();
    expect(simPatch200.ok).toBe(true);
    expect(simPatch200.state).toEqual(simPatch200.surface.state);
    expect(simPatch200.state.notes).toBe('Testing stop_reason draft sync');
    expect(simPatch200.state.machine.trace.length).toBeGreaterThan(0);
    expect(JSON.stringify(simPatch200)).not.toMatch(/Exam\s+objectives?/i);
    expect(simPatch200.state.citations).not.toContain(homeGuideIndex);
    expect(simPatch200.state.citations).toContain(toolUseIndex);
    expect(simPatch200.surface.state.citations).not.toContain(homeGuideIndex);
    expect(simPatch200.surface.state.citations).toContain(toolUseIndex);

    // SimulationLab stale-revision PATCH (409) under `exam: 'demo-f'` returns projected surface & currentState
    const simPatch409Res = await a2uiSurfaceStatePatch(
      new Request(
        `${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(simSurface.surfaceId)}/state`,
        {
          method: 'PATCH',
          headers: {
            cookie: cookieHeader(token),
            origin: APP_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionPayload.sessionId,
            expectedRevision: 1,
            patch: { notes: 'Stale draft update' },
            exam: 'demo-f',
          }),
        }
      ),
      { params: Promise.resolve({ surfaceId: simSurface.surfaceId }) }
    );
    expect(simPatch409Res.status).toBe(409);
    const simPatch409 = await simPatch409Res.json();
    expect(simPatch409.ok).toBe(false);
    expect(simPatch409.conflict).toBe(true);
    expect(simPatch409.currentState).toEqual(simPatch409.surface.state);
    expect(simPatch409.currentState.machine.trace.length).toBeGreaterThan(0);
    expect(JSON.stringify(simPatch409)).not.toMatch(/Exam\s+objectives?/i);
    expect(simPatch409.currentState.citations).not.toContain(homeGuideIndex);
    expect(simPatch409.currentState.citations).toContain(toolUseIndex);
    expect(simPatch409.surface.state.citations).not.toContain(homeGuideIndex);
    expect(simPatch409.surface.state.citations).toContain(toolUseIndex);

    // 4. Persisted DB rows MUST remain unmutated (preserving Home copy & citations for Architect Foundations)
    const rawDbSurfaces = await pool.query<{
      surface_id: string;
      public_snapshot_json: string;
      state_json: string;
    }>(
      `SELECT surface_id, public_snapshot_json, state_json
         FROM surfaces
        WHERE session_id = $1`,
      [sessionPayload.sessionId]
    );
    const rawSim = rawDbSurfaces.rows.find((r) => r.surface_id === simSurface.surfaceId);
    const rawChk = rawDbSurfaces.rows.find((r) => r.surface_id === chkSurface.surfaceId);
    expect(rawSim?.public_snapshot_json).toContain('Exam objective 1.1');
    expect(rawSim?.state_json).toContain('Exam objective 1.1 trap:');
    expect(rawChk?.public_snapshot_json).toContain('"taskStatement":"1.1"');
    expect(JSON.parse(rawChk!.state_json).grading.citationIndices).toContain(homeGuideIndex);

    // 5. Home exam (`exam: 'ccar-f'`) PATCH keeps verbatim Home text & Home-guide citations untouched
    const homePatch409Res = await a2uiSurfaceStatePatch(
      new Request(
        `${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(simSurface.surfaceId)}/state`,
        {
          method: 'PATCH',
          headers: {
            cookie: cookieHeader(token),
            origin: APP_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionPayload.sessionId,
            expectedRevision: 1,
            patch: { notes: 'Home stale check' },
            exam: 'ccar-f',
          }),
        }
      ),
      { params: Promise.resolve({ surfaceId: simSurface.surfaceId }) }
    );
    expect(homePatch409Res.status).toBe(409);
    const homePatch409 = await homePatch409Res.json();
    expect(JSON.stringify(homePatch409.surface)).toContain('Exam objective 1.1');
    expect(homePatch409.currentState.citations).toContain(homeGuideIndex);
  });

  it('falls back to address-exam-allowed session preload citations when lesson_step_sources is empty for a copy', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS));

    // Delete step sources for beat_1_loop on DEMO_RELEASE_ID inside this test, then restore
    await pool.query(
      `DELETE FROM lesson_step_sources
        WHERE content_release_id = $1 AND lesson_id = $2 AND beat_id = 'beat_1_loop'`,
      [DEMO_RELEASE_ID, SHARED_LESSON_ID]
    );

    const learner = await upsertLearnerByWorkOsUserId(
      'wos_shared_fallback_src',
      'shared-fallback-src@example.com'
    );
    const openExamsList = await openExams(
      { id: learner.id, isGuest: false, canOpenHiddenCourses: false },
      pool
    );
    const demoExam = openExamsList.find((e) => e.examCode === 'demo-f')!;
    const loaded = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: SHARED_LESSON_ID,
      addressExam: demoExam,
      openExams: openExamsList,
    });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const response = buildProductionSessionStateResponse(loaded.context, {
      learnerId: learner.id,
      userId: learner.workosUserId,
      workosUserId: learner.workosUserId,
      email: learner.email,
      authMethod: 'test_cookie',
      sessionId: 'sess_fallback_test',
      isGuest: false,
      canOpenHiddenCourses: false,
    });

    // Falls back to allowed session preload citations (`platform/how-tool-use-works`), NEVER Home guide!
    expect(response.stepSources).toBeDefined();
    expect(response.stepSources!.map((s) => s.docSlug)).toEqual([
      'platform/how-tool-use-works',
    ]);
    expect(
      response.stepSources!.some((s) => s.docSlug === 'exam-guide/ccar-f-v1.2')
    ).toBe(false);
    // Session `citations` keeps Home preload untouched for chat `[n]`
    expect(
      response.citations.some((c) => c.docSlug === 'exam-guide/ccar-f-v1.2')
    ).toBe(true);
  });
});
