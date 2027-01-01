import crypto from 'node:crypto';
import type { UIMessage } from 'ai';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as tutorStopPost } from '@/app/api/tutor/stop/route';
import {
  compileConceptCheckSurface,
} from '@/lib/a2ui/server-compiler';
import { createSseRedactionState } from '@/lib/a2ui/redaction';
import {
  ALL_SIMULATION_ARCHETYPES,
  createInitialSimulationMachineState,
} from '@/lib/a2ui/simulations';
import {
  buildShowAnotherWayDirective,
  buildSimulationLabToolDescription,
} from '@/lib/ai/another-way';
import {
  loadActiveReleaseSimulatorAssets,
  type SimulatorAsset,
} from '@/lib/ai/another-way-simulators';
import {
  buildCompactedPromptContext,
  buildDebriefCompactedPromptContext,
  buildDebriefImmutableSystemPrompt,
  buildLessonImmutableSystemPrompt,
  detectMixedExamChat,
  stripCitationMarkersForMixedExam,
} from '@/lib/ai/compaction';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { buildRecallSystemPrompt } from '@/lib/ai/prompt/recall-prompt';
import {
  repairTutorToolCall,
  resolveConceptCheckFallbackTaskStatement,
} from '@/lib/ai/tool-call-repair';
import {
  buildSearchDocsToolDescription,
  getStaticToolTokenEstimateCacheKey,
  getStaticToolTokenEstimateCacheKeys,
} from '@/lib/ai/tutor-turn-engine';
import {
  checkNewView,
  checkTutorAnnotationScope,
} from '@/lib/ai/view-checks';
import {
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import {
  getDefaultCcarFContract,
  getExamContract,
} from '@/lib/content/exam-contracts';
import type { ExamCode } from '@/lib/content/exam-registry';
import {
  clearImmutableReleaseCachesForTests,
  getReleaseOutOfScopeRules,
  type PublicLessonDTO,
} from '@/lib/content/projections';
import { storeStepSources } from '@/lib/content/step-sources';
import type {
  CitationRecord,
  CompactionSummary,
  LessonProgressDTO,
  SurfaceProjection,
  TeachingBeatDTO,
} from '@/lib/contracts';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  admitTutorTurn,
  finalizeTutorTurnFenced,
  startRunningTurnTracking,
  type StoredMessageRow,
} from '@/lib/db/tutor-sessions';
import { startOrResumeDebriefSession } from '@/lib/debrief';
import type {
  DebriefPreloadedItemDTO,
  DebriefSummaryDTO,
} from '@/lib/debrief/types';
import { startOrResumeLessonSession } from '@/lib/lesson/session-service';
import { ensureInitialStepOpenerMessage } from '@/lib/lesson/step-openers';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  getOrCreateDailyRecallSession,
  recordLessonFinishedInTx,
} from '@/lib/recall/service';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { InvalidToolInputError, tool } from 'ai';
import { z } from 'zod';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { PROFESSIONAL_EXAM_SPECS } from '../helpers/professional-exam-specs';

const APP_ORIGIN = 'http://127.0.0.1:3212';

const CCARF_CONTRACT = getDefaultCcarFContract();
const DEMOF_CONTRACT = getExamContract('demo-f', '1.0');

const CCARF_GUIDE_URL = CCARF_CONTRACT.guide.url;
const CCARF_HOOKS_URL = 'https://code.claude.com/docs/en/agent-sdk/hooks';
const SHARED_TOOL_USE_URL =
  'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works';
const DEMOF_HANDLE_TOOLS_URL =
  'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls';
const DEMOF_STOP_REASONS_URL =
  'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons';

const REL_CCARF_OLD = 'rel-212-ccarf-old';
const NS_CCARF_OLD = 'ns-212-ccarf-old';
const REL_CCARF_LIVE = 'rel-212-ccarf-live';
const NS_CCARF_LIVE = 'ns-212-ccarf-live';
const REL_DEMOF_OLD = 'rel-212-demof-old';
const NS_DEMOF_OLD = 'ns-212-demof-old';
const REL_DEMOF_LIVE = 'rel-212-demof-live';
const NS_DEMOF_LIVE = 'ns-212-demof-live';
const REL_DEMOF_EMPTY_OOS = 'rel-212-demof-empty-oos';
const NS_DEMOF_EMPTY_OOS = 'ns-212-demof-empty-oos';

const SHARED_LESSON_ID = 'topic-1-1-lesson-1';
const CCARF_ONLY_LESSON_ID = 'topic-1-1-lesson-only-ccarf';
const DEMOF_NATIVE_LESSON_ID = 'demof-topic-1-1-lesson-1';

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function buildSseResponse(chunks: Array<Record<string, unknown>>): Response {
  const sseBody =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(sseBody, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream',
      traceresponse: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    },
  });
}

function makeTextSse(content: string): Response {
  return buildSseResponse([
    {
      id: 'chatcmpl_text',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl_text',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 260,
        completion_tokens: 45,
        total_tokens: 305,
        prompt_tokens_details: { cached_tokens: 128 },
      },
    },
  ]);
}

function makeToolCallSse(
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown>
): Response {
  return buildSseResponse([
    {
      id: 'chatcmpl_tool',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: toolCallId,
                type: 'function',
                function: {
                  name: toolName,
                  arguments: JSON.stringify(args),
                },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl_tool',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: {
        prompt_tokens: 260,
        completion_tokens: 35,
        total_tokens: 295,
        prompt_tokens_details: { cached_tokens: 128 },
      },
    },
  ]);
}

interface ParsedSseEvent {
  type: string;
  [key: string]: unknown;
}

async function readSseEvents(res: Response): Promise<ParsedSseEvent[]> {
  const text = await res.text();
  const events: ParsedSseEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      events.push(JSON.parse(payload) as ParsedSseEvent);
    } catch {
      // ignore non-JSON SSE keepalives
    }
  }
  return events;
}

function extractSseText(events: readonly ParsedSseEvent[]): string {
  return events
    .filter((e) => e.type === 'text-delta' && typeof e.delta === 'string')
    .map((e) => e.delta as string)
    .join('');
}

interface CapturedLithosCall {
  system: string;
  messages: Array<{ role: string; content: unknown }>;
  tools: Array<{
    type: string;
    function: {
      name: string;
      description?: string;
      parameters?: Record<string, unknown>;
    };
  }>;
}

function parseCapturedLithosBody(init?: RequestInit): CapturedLithosCall {
  const raw = JSON.parse(String(init?.body ?? '{}')) as {
    messages?: Array<{ role: string; content: unknown }>;
    tools?: Array<{
      type: string;
      function: {
        name: string;
        description?: string;
        parameters?: Record<string, unknown>;
      };
    }>;
  };
  const msgs = raw.messages ?? [];
  const systemMsg = msgs.find((m) => m.role === 'system');
  const system =
    typeof systemMsg?.content === 'string'
      ? systemMsg.content
      : JSON.stringify(systemMsg?.content ?? '');
  return {
    system,
    messages: msgs.filter((m) => m.role !== 'system'),
    tools: raw.tools ?? [],
  };
}

function makeStoredMessageRow(params: {
  id: string;
  seq: number;
  role: 'user' | 'assistant';
  text: string;
  turnId: string | null;
  turnExamId?: ExamCode | null;
  extraParts?: UIMessage['parts'];
}): StoredMessageRow {
  return {
    id: params.seq,
    sessionId: 'sess_unit_mixed',
    seq: params.seq,
    role: params.role,
    turnId: params.turnId,
    turnExamId: params.turnExamId,
    messageText: params.text,
    createdAt: '2026-12-28T10:00:00.000Z',
    message: {
      id: params.id,
      role: params.role,
      parts: [{ type: 'text', text: params.text }, ...(params.extraParts ?? [])],
    },
  };
}

function makeDemoLessonDto(overrides?: Partial<PublicLessonDTO>): PublicLessonDTO {
  return {
    lessonId: DEMOF_NATIVE_LESSON_ID,
    topicId: 'demof-topic-1-1',
    contentReleaseId: REL_DEMOF_LIVE,
    title: 'Structured Messages API Requests',
    slug: DEMOF_NATIVE_LESSON_ID,
    displayOrder: 1,
    isLab: false,
    blueprint: {
      lesson_id: DEMOF_NATIVE_LESSON_ID,
      title: 'Structured Messages API Requests',
      summary: 'Learn how to build structured Messages API requests.',
      learning_goal: 'Place system instructions cleanly outside user blocks.',
      task_statement_ids: ['demof-ts-1', 'demof-ts-2'],
    },
    contentSha256: 'sha_demo_unit',
    widgetAssets: [],
    sourceRefs: [],
    taskStatementTitles: {
      'demof-ts-1': DEMOF_CONTRACT.taskStatements[0].title,
      'demof-ts-2': DEMOF_CONTRACT.taskStatements[1].title,
    },
    ...overrides,
  };
}

const UNIT_BEATS: TeachingBeatDTO[] = [
  {
    beatIndex: 0,
    beatId: 'beat_1_core',
    title: 'Top-level system instructions',
    targetConcept: 'Separate system instructions from user content blocks.',
    examTraps: ['Mixing untrusted user input directly into system instructions.'],
    checkGoal: 'Place system instructions in the top-level system parameter.',
    assetIds: [],
    learner: {
      title: 'Top-level system instructions',
      explain: 'System instructions sit at the top level of the request.',
      tryIt: 'Inspect the request structure.',
      opener: 'Let us look at top-level system instructions.',
      starters: ['Where do system instructions go?'],
    },
  },
];

const UNIT_PROGRESS: LessonProgressDTO = {
  learnerId: 'learner_unit',
  lessonId: DEMOF_NATIVE_LESSON_ID,
  status: 'in_progress',
  currentBeatIndex: 0,
  totalBeats: 1,
  completedBeats: [],
  completedAt: null,
  updatedAt: '2026-12-28T10:00:00.000Z',
};

function makeDemoDebriefFixtures(options: {
  formKind: 'topic_test' | 'mock_exam';
  withScenarios?: boolean;
  timeLimitMinutes?: number | null;
}): {
  debriefSummary: DebriefSummaryDTO;
  preloadedItems: DebriefPreloadedItemDTO[];
  triageSummaryLines: string[];
} {
  const isMock = options.formKind === 'mock_exam';
  const withScenarios = options.withScenarios ?? false;
  const domainBreakdown = DEMOF_CONTRACT.examDomains.map((d, i) => ({
    domainId: d.domainId,
    code: `D${i + 1}`,
    title: d.title,
    weightPercent: d.weightPercent,
    correct: i === 0 ? 7 : 8,
    total: i < 2 ? 10 : 8,
    accuracyPct: i === 0 ? 70 : 100,
    belowThreshold: i === 0,
  }));

  const preloadedItems: DebriefPreloadedItemDTO[] = [
    {
      itemPosition: 0,
      questionNumber: 1,
      itemId: 'demof_item_1',
      itemRevisionId: 'demof_item_1_rev_1',
      slotId: 'demof_slot_1',
      topicId: isMock ? null : 'demof-topic-1-1',
      primaryTaskStatementId: 'demof-ts-1',
      primaryTaskStatementTitle: DEMOF_CONTRACT.taskStatements[0].title,
      domainId: 'demof-d1',
      stemMarkdown: 'Which field separates system instructions from user messages?',
      selectedOptionId: 'opt_b',
      selectedDisplayLetter: 'B',
      correctOptionId: 'opt_a',
      correctDisplayLetter: 'A',
      isCorrect: false,
      isUnanswered: false,
      flagged: true,
      options: [
        {
          displayLetter: 'A',
          optionId: 'opt_a',
          textMarkdown: 'The top-level system parameter.',
          isCorrect: true,
          isSelected: false,
          rationale: 'System instructions belong in the top-level system parameter.',
        },
        {
          displayLetter: 'B',
          optionId: 'opt_b',
          textMarkdown: 'A user role message prefixed with SYSTEM.',
          isCorrect: false,
          isSelected: true,
          rationale: 'User role messages remain untrusted input.',
        },
      ],
      explanationSummary: 'Always place system instructions in the dedicated system field.',
      sourceRefs: [
        {
          refType: 'doc_slug',
          refValue: 'platform/how-tool-use-works',
          label: 'How to Implement Tool Use',
          docTitle: 'How to Implement Tool Use',
          url: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview',
          scopeConstraint: 'standard',
        },
      ],
      scenarioId: withScenarios ? 'sc_1' : null,
      scenarioNumber: withScenarios ? 1 : null,
      scenarioTitle: withScenarios ? 'Enterprise Routing' : null,
      teachingSteps: [],
    },
  ];

  const debriefSummary: DebriefSummaryDTO = {
    attemptId: 'att_demo_unit_1',
    formId: isMock ? 'demof-mock-1' : 'demof-topic-1-test',
    formKind: options.formKind,
    formTitle: isMock ? 'Demo Foundations Mock Exam 1' : 'Demo Core Requests Topic Test',
    topicId: isMock ? null : 'demof-topic-1-1',
    topicTitle: isMock ? null : 'Demo Core Requests',
    pinnedContentReleaseId: REL_DEMOF_LIVE,
    status: 'submitted',
    isPractice: false,
    submittedAt: '2026-12-28T10:00:00.000Z',
    gradedAt: '2026-12-28T10:00:00.000Z',
    resultsUrl: '/assessments/att_demo_unit_1/results',
    topicUrl: isMock ? null : '/course?exam=demo-f',
    overallScore: {
      accuracyPct: isMock ? 86 : 80,
      correctCount: isMock ? 60 : 4,
      totalItems: isMock ? 70 : 5,
      missedCount: isMock ? 10 : 1,
      unansweredCount: 0,
      flaggedCount: 1,
      elapsedSeconds: 1800,
      isPerfectScore: false,
    },
    taskStatementBreakdown: [
      {
        taskStatementId: 'demof-ts-1',
        title: DEMOF_CONTRACT.taskStatements[0].title,
        topicId: 'demof-topic-1-1',
        domainId: 'demof-d1',
        correct: 7,
        total: 10,
        accuracyPct: 70,
        belowThreshold: true,
      },
    ],
    topicBreakdown: [],
    recommendedLessons: [],
    masteryDelta: {
      appliesToMastery: false,
      topic: null,
      examDomain: null,
    },
    itemChips: [],
    ungradedDrillsNote: 'Extra practice — does not change your progress',
    serverBuiltNotice: 'Built from your submitted attempt.',
    ...(isMock
      ? {
          mockSummary: {
            stableFormId: 'demof-mock-1',
            attemptKind: 'first_attempt',
            isFirstAttempt: true,
            isPractice: false,
            autoSubmittedOnExpiry: true,
            ...(options.timeLimitMinutes !== undefined
              ? { timeLimitMinutes: options.timeLimitMinutes }
              : {}),
            domainBreakdown,
            scenarioBreakdown: withScenarios
              ? [
                  {
                    scenarioId: 'sc_1',
                    scenarioNumber: 1,
                    title: 'Enterprise Routing',
                    archetype: 'A1',
                    correct: 12,
                    total: 15,
                    missed: 3,
                    accuracyPct: 80,
                  },
                ]
              : [],
            reviewSuggestionsRaised: [
              {
                taskStatementId: 'demof-ts-1',
                title: DEMOF_CONTRACT.taskStatements[0].title,
                topicId: 'demof-topic-1-1',
                topicTitle: 'Demo Core Requests',
                topicHref: '/topics/demof-topic-1-1',
                domainId: 'demof-d1',
                correct: 7,
                total: 10,
                accuracyPct: 70,
                action: 'raised',
              },
            ],
            reviewSuggestionsCleared: [],
            topGapCluster: {
              label: DEMOF_CONTRACT.taskStatements[0].title,
              summary: 'Missed 3 questions on top-level system parameters.',
              primaryDomainId: 'demof-d1',
              primaryDomainCode: 'D1',
              primaryDomainTitle: DEMOF_CONTRACT.examDomains[0].title,
              missedInCluster: 3,
              totalInCluster: 10,
              taskStatements: [],
              itemPositions: [0],
            },
            preloadedItemPositions: [0],
            lazyLoadAvailableCount: 69,
          },
        }
      : {}),
  };

  return {
    debriefSummary,
    preloadedItems,
    triageSummaryLines: ['Start with Question 1 (flagged miss).'],
  };
}

// ============================================================================
// 1. Unit Tests: Prompts, Mixed-Exam Compaction, Tools, 5-Archetype Sanitizer
// ============================================================================

describe('Exam-aware Tutor prompts, mixed-chat compaction, tools, and 5-archetype sanitization (#212)', () => {
  it('builds non-ccar-f Lesson prompts per Comment 1 with zero CCA-F/§17/Exam objective/stop_reason/CLAUDE.md/1.5 leaks and keeps zero-widget bullet when off-limits is empty', () => {
    const demoLesson = makeDemoLessonDto();
    const emptyOosPrompt = buildLessonImmutableSystemPrompt({
      lesson: demoLesson,
      beats: UNIT_BEATS,
      preloadedCitations: [
        {
          index: 1,
          chunkId: 'chunk_demo_1',
          docTitle: 'How to Implement Tool Use',
          docSlug: 'platform/how-tool-use-works',
          headingPath: 'Tool use > Overview',
          sectionKey: 'platform/how-tool-use-works#overview',
          citationUrl: SHARED_TOOL_USE_URL,
          excerpt: 'Tools are declared with clear input schemas.',
          scopeStatus: 'core',
          corpusVersion: 'v1',
          sourceStage: 'preload',
        },
      ],
      outOfScopeRules: [],
      exam: DEMOF_CONTRACT,
      skillTitlesById: demoLesson.taskStatementTitles,
    });

    expect(emptyOosPrompt).toContain(
      'Exam: Claude Certified Demo – Foundations (DEMO-F v1.0)'
    );
    expect(emptyOosPrompt).toContain('Exam Domains: Demo Foundations Core Requests (14%);');
    expect(emptyOosPrompt).toContain(
      `Exam skills: ${DEMOF_CONTRACT.taskStatements[0].title}; ${DEMOF_CONTRACT.taskStatements[1].title}`
    );
    expect(emptyOosPrompt).toContain('## Preloaded Official DEMO-F Sources');
    // Empty off-limits MUST keep the pure-lookup zero-unsolicited-widgets rule
    // and omit `& §17 Out-of-Scope Boundary Rules`, refusal bullet, and CCAR-F §17 fallback.
    expect(emptyOosPrompt).toContain('## Pure Documentation Lookup');
    expect(emptyOosPrompt).toContain('ZERO unsolicited Interactive Widgets');
    expect(emptyOosPrompt).not.toContain('§17');
    expect(emptyOosPrompt).not.toContain('CCA-F');
    expect(emptyOosPrompt).not.toContain('Exam objective');
    expect(emptyOosPrompt).not.toContain('stop_reason');
    expect(emptyOosPrompt).not.toContain('CLAUDE.md');
    expect(emptyOosPrompt).not.toContain("'1.5'");
    expect(emptyOosPrompt).not.toContain('demof-ts-1');
    expect(emptyOosPrompt).not.toContain('Task Statements:');
    expect(emptyOosPrompt).not.toContain("This chat is shared with another exam's course.");

    // Non-empty off-limits adds active-exam boundary rules without §17 leaks
    const customOosPrompt = buildLessonImmutableSystemPrompt({
      lesson: demoLesson,
      beats: UNIT_BEATS,
      preloadedCitations: [],
      outOfScopeRules: [
        {
          ruleId: 'demof_legacy_soap',
          title: 'Legacy SOAP gateways',
          sectionRef: 'DEMO-F v1.0',
          description: 'SOAP XML gateways are not covered.',
          redirectConcept: 'Structured JSON outputs',
          keywords: ['legacy_soap'],
        },
      ],
      exam: DEMOF_CONTRACT,
      skillTitlesById: demoLesson.taskStatementTitles,
      sharedChatExamName: DEMOF_CONTRACT.fullName,
    });
    expect(customOosPrompt).toContain('Legacy SOAP gateways');
    expect(customOosPrompt).toContain(
      "This chat is shared with another exam's course. When you say that something is or isn't on the exam, name the exam: Claude Certified Demo – Foundations."
    );
    expect(customOosPrompt).not.toContain('§17');
    expect(customOosPrompt).not.toContain('CCA-F');
  });

  it('builds the Developer Foundations Lesson prompt from its real contract (#232)', () => {
    const contract = getExamContract('ccdv-f', '1.1');
    const demoLesson = makeDemoLessonDto();
    const lesson = makeDemoLessonDto({
      blueprint: { ...demoLesson.blueprint, task_statement_ids: ['ccdvf-messages-api-mechanics'] },
      taskStatementTitles: { 'ccdvf-messages-api-mechanics': 'Messages API Mechanics' },
    });
    const build = (sharedChatExamName?: string) =>
      buildLessonImmutableSystemPrompt({
        lesson,
        beats: UNIT_BEATS,
        preloadedCitations: [],
        outOfScopeRules: [],
        exam: contract,
        skillTitlesById: lesson.taskStatementTitles,
        sharedChatExamName,
      });

    const prompt = build();
    expect(prompt).toContain('Exam: Claude Certified Developer – Foundations (CCDV-F v1.1)');
    for (const domain of contract.examDomains) {
      expect(prompt).toContain(`${domain.title} (${domain.weightPercent}%)`);
    }
    expect(prompt).toContain('Exam skills: Messages API Mechanics');
    // Nothing is off limits, and a plain lookup still opens no widget.
    expect(prompt).toContain('ZERO unsolicited Interactive Widgets');
    expect(prompt).not.toMatch(/Out-of-Scope|§17|CCA-F|DEMO-F/);
    expect(prompt).not.toContain('ccdvf-messages-api-mechanics');
    expect(prompt).not.toContain("This chat is shared with another exam's course.");

    expect(build(contract.fullName)).toContain(
      "This chat is shared with another exam's course. When you say that something is or isn't on the exam, name the exam: Claude Certified Developer – Foundations."
    );
  });

  it.each(PROFESSIONAL_EXAM_SPECS)(
    'builds the $shortName Lesson prompt from its real contract (#256, #275)',
    (spec) => {
      const contract = getExamContract(spec.examCode, spec.guideVersion);
      const [skillId, , skillTitle] = spec.skills[0];
      const demoLesson = makeDemoLessonDto();
      const lesson = makeDemoLessonDto({
        blueprint: { ...demoLesson.blueprint, task_statement_ids: [skillId] },
        taskStatementTitles: { [skillId]: skillTitle },
      });
      const prompt = buildLessonImmutableSystemPrompt({
        lesson,
        beats: UNIT_BEATS,
        preloadedCitations: [],
        outOfScopeRules: [],
        exam: contract,
        skillTitlesById: lesson.taskStatementTitles,
      });
      expect(prompt).toContain(
        `Exam: Claude Certified ${spec.shortName} (${spec.aliases[0]} v${spec.guideVersion})`
      );
      for (const [, title, weight] of spec.domains) {
        expect(prompt).toContain(`${title} (${weight}%)`);
      }
      expect(prompt).toContain(`Exam skills: ${skillTitle}`);
      // Nothing is off limits on a Professional exam.
      expect(prompt).not.toMatch(/Out-of-Scope|§17|CCA-F|DEMO-F/);
      expect(prompt).not.toContain(skillId);
    }
  );

  it('builds non-ccar-f Daily Questions prompts with exam headers, pre-answer anti-spoiler, post-answer skill label, and conditional off-limits block', () => {
    const baseRecall = {
      dailySessionId: 'daily_recall_unit',
      contentReleaseId: REL_DEMOF_LIVE,
      surfaceId: 'inline_recall_1',
      questionIndex: 0,
      isCorrect: null,
      twinAssetId: 'twin_1',
      twinPromptMarkdown: 'Where do system instructions go in a Messages API request?',
      lessonId: DEMOF_NATIVE_LESSON_ID,
      lessonTitle: 'Structured Messages API Requests',
      beatId: 'beat_1_core',
      beatIndex: 0,
      stepTitle: 'Top-level system instructions',
      taskStatementId: 'demof-ts-1',
      skillTitle: DEMOF_CONTRACT.taskStatements[0].title,
      answered: false,
      twinTutorNotes: 'Private author note about system blocks.',
      checkedFacts: [],
      sourceRefs: [],
    };

    const preAnswerEmptyOos = buildRecallSystemPrompt({
      recallContext: baseRecall,
      stepSources: [],
      questionOnScreen: null,
      exam: DEMOF_CONTRACT,
      outOfScopeRules: [],
    });
    expect(preAnswerEmptyOos).toContain(
      'Exam: Claude Certified Demo – Foundations (DEMO-F v1.0)'
    );
    expect(preAnswerEmptyOos).toContain('Exam Domains: Demo Foundations Core Requests (14%);');
    expect(preAnswerEmptyOos).toContain(
      'Do not name the Topic, Lesson, Step, Exam Domain, or exam skill this question came from before the Learner answers.'
    );
    expect(preAnswerEmptyOos).not.toContain(baseRecall.lessonTitle);
    expect(preAnswerEmptyOos).not.toContain(baseRecall.stepTitle);
    expect(preAnswerEmptyOos).not.toContain(baseRecall.skillTitle);
    expect(preAnswerEmptyOos).not.toContain('demof-ts-1');
    expect(preAnswerEmptyOos).not.toContain('Out-of-Scope');
    expect(preAnswerEmptyOos).not.toContain('## Preloaded Official');
    expect(preAnswerEmptyOos).not.toContain('CCA-F');
    expect(preAnswerEmptyOos).not.toContain('§17');

    const postAnswerCustomOos = buildRecallSystemPrompt({
      recallContext: { ...baseRecall, answered: true },
      stepSources: [],
      questionOnScreen: null,
      exam: DEMOF_CONTRACT,
      outOfScopeRules: [
        {
          ruleId: 'demof_scope_1',
          title: 'Legacy SOAP gateways',
          sectionRef: 'DEMO-F v1.0',
          description: 'Not tested on Demo Foundations.',
          redirectConcept: 'Messages API',
          keywords: ['legacy_soap'],
        },
      ],
    });
    expect(postAnswerCustomOos).toContain(
      `Lesson "${baseRecall.lessonTitle}", Step "${baseRecall.stepTitle}", covering exam skill "${baseRecall.skillTitle}"`
    );
    expect(postAnswerCustomOos).toContain('Legacy SOAP gateways');
    expect(postAnswerCustomOos).not.toContain('demof-ts-1');
    expect(postAnswerCustomOos).not.toContain('CCA-F');
    expect(postAnswerCustomOos).not.toContain('§17');
    expect(postAnswerCustomOos).not.toContain('Exam objective');
  });

  it('builds non-ccar-f Topic Test and scenario-free Mock Exam Debrief prompts with zero leaks and accurate item/domain/timer/scenario omission', () => {
    const topicFixtures = makeDemoDebriefFixtures({ formKind: 'topic_test' });
    const topicPrompt = buildDebriefImmutableSystemPrompt({
      ...topicFixtures,
      preloadedCitations: [],
      outOfScopeRules: [],
      exam: DEMOF_CONTRACT,
    });
    expect(topicPrompt).toContain(
      'Claude Certified Demo – Foundations (DEMO-F v1.0) AI Tutor'
    );
    expect(topicPrompt).toContain('Exam Domains: Demo Foundations Core Requests (14%);');
    expect(topicPrompt).toContain('## Exam Skill Breakdown');
    expect(topicPrompt).toContain(DEMOF_CONTRACT.taskStatements[0].title);
    expect(topicPrompt).toContain('multi-file DEMO-F configuration practice');
    expect(topicPrompt).toContain('## Preloaded Official DEMO-F Sources');
    expect(topicPrompt).toContain('## Pure Documentation Lookup');
    expect(topicPrompt).toContain('ZERO unsolicited widgets');
    expect(topicPrompt).not.toContain(', Scenario N');
    expect(topicPrompt).not.toContain('CCA-F');
    expect(topicPrompt).not.toContain('§17');
    expect(topicPrompt).not.toContain('Exam objective');
    expect(topicPrompt).not.toContain('stop_reason');
    expect(topicPrompt).not.toContain('CLAUDE.md');
    expect(topicPrompt).not.toContain('TS 1.5');
    expect(topicPrompt).not.toContain('demof-ts-1');

    // Scenario-free Mock Exam Debrief (70 items, 8 domains, 90-minute timer, 0 scenarios)
    const mockFixtures = makeDemoDebriefFixtures({
      formKind: 'mock_exam',
      withScenarios: false,
      timeLimitMinutes: 90,
    });
    const mockPrompt = buildDebriefImmutableSystemPrompt({
      ...mockFixtures,
      preloadedCitations: [],
      outOfScopeRules: [],
      exam: DEMOF_CONTRACT,
      hasScenarios: false,
      timeLimitMinutes: 90,
    });
    expect(mockPrompt).toContain('Auto-submitted on 90-minute timer expiry');
    expect(mockPrompt).toContain('### 8-Exam Domain Breakdown');
    expect(mockPrompt).toContain('70-Item Mock Exam Context Budget');
    expect(mockPrompt).toContain('pass `questionNumber` 1..70');
    expect(mockPrompt).not.toContain('Scenario Breakdown');
    expect(mockPrompt).not.toContain('load_scenario_misses');
    expect(mockPrompt).not.toContain(', Scenario N');
    expect(mockPrompt).not.toContain('CCA-F');
    expect(mockPrompt).not.toContain('§17');
    expect(mockPrompt).not.toContain('Exam objective');
    expect(mockPrompt).not.toContain('stop_reason');
    expect(mockPrompt).not.toContain('CLAUDE.md');

    const mockCompacted = buildDebriefCompactedPromptContext({
      immutableSystemPrompt: mockPrompt,
      committedMessages: [],
      pendingUserMessage: {
        id: 'u_debrief_1',
        role: 'user',
        parts: [{ type: 'text', text: 'Walk me through question 1.' }],
      },
      existingSummary: null,
      debriefSummary: mockFixtures.debriefSummary,
      preloadedItems: mockFixtures.preloadedItems,
      focusedItem: mockFixtures.preloadedItems[0],
      focusedScenario: {
        scenarioId: 'sc_ignored',
        scenarioNumber: 1,
        title: 'Should Be Omitted',
        archetype: 'A1',
        bodyMarkdown: 'Should never appear when hasScenarios is false.',
        artifacts: [],
        displayOrder: 1,
      },
      dynamicCitations: [],
      exam: DEMOF_CONTRACT,
      hasScenarios: false,
    });
    const serializedMockMsgs = JSON.stringify(mockCompacted.promptMessages);
    expect(serializedMockMsgs).not.toContain('focused_scenario');
    expect(serializedMockMsgs).toContain(DEMOF_CONTRACT.taskStatements[0].title);
  });

  it('supports 80-char prefixed IDs in open_concept_check/repairOpenConceptCheck, non-raw titles outside ccar-f, exam-aware search_docs/open_simulation_lab descriptions, and per-exam cache keys', () => {
    const longPrefixedId = `demo-f:${'skill_segment_'.repeat(5)}end`;
    expect(longPrefixedId.length).toBeGreaterThan(32);
    expect(longPrefixedId.length).toBeLessThanOrEqual(80);

    // Fallback '1.5' ONLY for ccar-f; non-ccar-f uses contract / Lesson / focused skill
    expect(resolveConceptCheckFallbackTaskStatement({ examCode: 'ccar-f' })).toBe('1.5');
    expect(
      resolveConceptCheckFallbackTaskStatement({
        examCode: 'demo-f',
        contract: DEMOF_CONTRACT,
      })
    ).toBe('demof-ts-1');

    // repairTutorToolCall preserves 80-char ID and never falls back to '1.5' outside ccar-f
    const conceptTool = tool({
      description: 'Concept check',
      inputSchema: z.object({
        prompt: z.string().min(5).max(600),
        examDomain: z.string().min(2).max(120),
        taskStatement: z.string().min(1).max(80),
        options: z.array(z.object({ id: z.string(), label: z.string() })).min(2),
        answerKey: z.string(),
        rationale: z.string().min(8).max(1000),
      }),
      execute: async () => ({ ok: true }),
    });
    const redactionState = createSseRedactionState();
    const rawOversizedCall = {
      prompt: 'Which parameter holds top-level system instructions?',
      examDomain: 'demof-d1',
      taskStatement: longPrefixedId,
      options: [
        { id: 'a', label: 'system' },
        { id: 'b', label: 'user' },
      ],
      answerKey: 'a',
      rationale: 'R'.repeat(1200), // oversized to trigger InvalidToolInputError repair
    };
    const repairedLong = repairTutorToolCall({
      toolCall: { toolName: 'open_concept_check', input: JSON.stringify(rawOversizedCall) },
      error: new InvalidToolInputError({
        toolName: 'open_concept_check',
        toolInput: JSON.stringify(rawOversizedCall),
        cause: new Error('rationale too long'),
      }),
      tools: { open_concept_check: conceptTool },
      redactionState,
      examCode: 'demo-f',
      contract: DEMOF_CONTRACT,
    });
    expect(repairedLong).not.toBeNull();
    expect(JSON.parse(repairedLong!.input).taskStatement).toBe(longPrefixedId);

    const rawMissingTs = { ...rawOversizedCall, taskStatement: '' };
    const repairedFallback = repairTutorToolCall({
      toolCall: { toolName: 'open_concept_check', input: JSON.stringify(rawMissingTs) },
      error: new InvalidToolInputError({
        toolName: 'open_concept_check',
        toolInput: JSON.stringify(rawMissingTs),
        cause: new Error('empty taskStatement'),
      }),
      tools: { open_concept_check: conceptTool },
      redactionState,
      examCode: 'demo-f',
      contract: DEMOF_CONTRACT,
    });
    expect(repairedFallback).not.toBeNull();
    expect(JSON.parse(repairedFallback!.input).taskStatement).toBe('demof-ts-1');
    expect(JSON.parse(repairedFallback!.input).taskStatement).not.toBe('1.5');

    // compileConceptCheckSurface titles: official skill name for non-ccar-f, plain Quick check if unmapped, raw ID for ccar-f
    const mappedDemoSurface = compileConceptCheckSurface({
      checkId: 'chk_demo_mapped',
      prompt: 'Where do system instructions belong?',
      examDomain: 'demof-d1',
      taskStatement: 'demof-ts-1',
      examCode: 'demo-f',
      contract: DEMOF_CONTRACT,
      options: [
        { id: 'a', label: 'Top-level system field' },
        { id: 'b', label: 'First user message' },
      ],
      answerKey: 'a',
      rationale: 'Top-level system field separates instructions cleanly.',
      citationIndices: [],
    });
    expect(mappedDemoSurface.title).toBe(
      `Quick check (${DEMOF_CONTRACT.taskStatements[0].title})`
    );
    expect(mappedDemoSurface.title).not.toContain('demof-ts-1');

    const unmappedDemoSurface = compileConceptCheckSurface({
      checkId: 'chk_demo_unmapped',
      prompt: 'Where do system instructions belong?',
      examDomain: 'demof-d1',
      taskStatement: longPrefixedId,
      examCode: 'demo-f',
      contract: DEMOF_CONTRACT,
      options: [
        { id: 'a', label: 'Top-level system field' },
        { id: 'b', label: 'First user message' },
      ],
      answerKey: 'a',
      rationale: 'Top-level system field separates instructions cleanly.',
      citationIndices: [],
    });
    expect(unmappedDemoSurface.title).toBe('Quick check');

    const ccarFSurface = compileConceptCheckSurface({
      checkId: 'chk_ccarf',
      prompt: 'Which field terminates the agent loop?',
      examDomain: 'd1',
      taskStatement: '1.1',
      examCode: 'ccar-f',
      options: [
        { id: 'a', label: 'stop_reason' },
        { id: 'b', label: 'max_turns' },
      ],
      answerKey: 'a',
      rationale: 'Inspect stop_reason deterministically.',
      citationIndices: [],
    });
    expect(ccarFSurface.title).toBe('Quick check (1.1)');

    // Tool descriptions & cache keying
    const ccarFSearchDesc = buildSearchDocsToolDescription({ examCode: 'ccar-f' });
    const demoFSearchDesc = buildSearchDocsToolDescription(DEMOF_CONTRACT);
    expect(ccarFSearchDesc).toContain('CCA-F');
    expect(ccarFSearchDesc).toContain('d1 (Agentic Architecture & Orchestration)');
    expect(demoFSearchDesc).toContain(
      'Claude Certified Demo – Foundations (DEMO-F v1.0)'
    );
    expect(demoFSearchDesc).toContain('demof-d1 (Demo Foundations Core Requests)');
    expect(demoFSearchDesc).toContain('demof-ts-1');
    expect(demoFSearchDesc).not.toContain('CCA-F');

    const ccarFSimDesc = buildSimulationLabToolDescription('ccar-f');
    const demoFSimDesc = buildSimulationLabToolDescription('demo-f');
    expect(ccarFSimDesc).toContain('all 5 CCA-F archetypes');
    expect(demoFSimDesc).not.toContain('all 5 CCA-F archetypes');
    expect(demoFSimDesc).not.toContain('CCA-F');
    expect(demoFSimDesc).toContain('agentic_loop');

    expect(getStaticToolTokenEstimateCacheKey('ccar-f', 'search_docs')).toBe(
      'ccar-f:search_docs'
    );
    expect(getStaticToolTokenEstimateCacheKey('demo-f', 'search_docs')).toBe(
      'demo-f:search_docs'
    );
  });

  it('handles mixed-exam compaction in memory without reading/writing compaction_summary_json, keeps step_opener_* excluded, tags other-exam assistant turns, and strips [n] in model input only', () => {
    const stepOpenerRow = makeStoredMessageRow({
      id: 'step_opener_beat_1_core',
      seq: 1,
      role: 'assistant',
      text: 'Welcome! This opener has no turn_id and must NEVER trigger mixed-exam mode.',
      turnId: null,
      turnExamId: null,
    });

    // 1. Only a turnless step_opener_* row -> NEVER triggers mixed-exam mode!
    expect(detectMixedExamChat([stepOpenerRow], DEMOF_CONTRACT)).toBe(false);
    expect(detectMixedExamChat([stepOpenerRow], CCARF_CONTRACT)).toBe(false);

    // 1b. Pre-#208 turn-bearing row with turnExamId: null defaults to 'ccar-f' (triggers mixed-exam on demo-f, NOT on ccar-f)
    const pre208TurnRow = makeStoredMessageRow({
      id: 'a_pre208',
      seq: 2,
      role: 'assistant',
      text: 'Legacy pre-#208 reply [1].',
      turnId: 'turn_pre208',
      turnExamId: null,
    });
    expect(detectMixedExamChat([stepOpenerRow, pre208TurnRow], CCARF_CONTRACT)).toBe(false);
    expect(detectMixedExamChat([stepOpenerRow, pre208TurnRow], DEMOF_CONTRACT)).toBe(true);

    // 2. Single-exam demo-f turns -> NOT mixed-exam, writes compaction_summary_json
    const singleExamRows: StoredMessageRow[] = [
      stepOpenerRow,
      makeStoredMessageRow({
        id: 'u_d1',
        seq: 2,
        role: 'user',
        text: 'First Demo question '.repeat(60),
        turnId: 'turn_d1',
        turnExamId: 'demo-f',
      }),
      makeStoredMessageRow({
        id: 'a_d1',
        seq: 3,
        role: 'assistant',
        text: 'First Demo answer '.repeat(60),
        turnId: 'turn_d1',
        turnExamId: 'demo-f',
      }),
      makeStoredMessageRow({
        id: 'u_d2',
        seq: 4,
        role: 'user',
        text: 'Second Demo question '.repeat(60),
        turnId: 'turn_d2',
        turnExamId: 'demo-f',
      }),
      makeStoredMessageRow({
        id: 'a_d2',
        seq: 5,
        role: 'assistant',
        text: 'Second Demo answer '.repeat(60),
        turnId: 'turn_d2',
        turnExamId: 'demo-f',
      }),
    ];
    expect(detectMixedExamChat(singleExamRows, DEMOF_CONTRACT)).toBe(false);
    const singleCompacted = buildCompactedPromptContext({
      immutableSystemPrompt: 'System prompt.',
      committedMessages: singleExamRows,
      pendingUserMessage: {
        id: 'u_d3',
        role: 'user',
        parts: [{ type: 'text', text: 'Third Demo question' }],
      },
      existingSummary: null,
      beats: UNIT_BEATS,
      progress: UNIT_PROGRESS,
      dynamicCitations: [],
      maxInputTokens: 350,
      exam: DEMOF_CONTRACT,
    });
    expect(singleCompacted.compacted).toBe(true);
    expect(singleCompacted.mixedExam).toBeUndefined();
    expect(singleCompacted.updatedSummary).not.toBeNull();

    // 3. Mixed-exam Turn 1 in Exam B (demo-f) after compacted Exam A (ccar-f) turns
    // Includes pre-#208 row (turnExamId: undefined -> defaults to 'ccar-f') AND explicit ccar-f row
    const existingExamASummary: CompactionSummary = {
      version: 4,
      compactedUpToSeq: 3,
      learnerGoals: ['STORED_EXAM_A_SECRET_GOAL_MUST_NOT_BE_READ'],
      misconceptions: ['STORED_EXAM_A_SECRET_MISCONCEPTION_MUST_NOT_BE_READ'],
      coveredConcepts: ['Exam A stored concept'],
      nextMove: 'Exam A stored next move',
      beatProgress: { currentBeatIndex: 0, totalBeats: 1, completedBeats: [] },
      updatedAt: '2026-12-27T00:00:00.000Z',
    };
    const ccarFAssistantRow = makeStoredMessageRow({
      id: 'a_ccarf_recent',
      seq: 5,
      role: 'assistant',
      text: 'Actually, on Architect Foundations you inspect stop_reason (see [1], [2]) and hooks [3].',
      turnId: 'turn_ccarf_2',
      turnExamId: 'ccar-f',
      extraParts: [
        {
          type: 'tool-search_docs',
          toolCallId: 'tc_ccarf_1',
          state: 'output-available',
          input: { query: 'hooks' },
          output: { ok: true },
        } as unknown as UIMessage['parts'][number],
      ],
    });
    const originalCcarFText = JSON.stringify(ccarFAssistantRow.message);

    const mixedRows: StoredMessageRow[] = [
      stepOpenerRow,
      // Pre-#208 turn-bearing row (turnExamId omitted -> defaults to 'ccar-f')
      makeStoredMessageRow({
        id: 'u_ccarf_old',
        seq: 2,
        role: 'user',
        text: 'LEARNER_OLD_GOAL_KEPT_IN_RECAP '.repeat(60),
        turnId: 'turn_ccarf_1',
      }),
      makeStoredMessageRow({
        id: 'a_ccarf_old',
        seq: 3,
        role: 'assistant',
        text: 'Actually, OTHER_EXAM_DROPPED_MISCONCEPTION_OMITTED [1]. '.repeat(60),
        turnId: 'turn_ccarf_1',
      }),
      makeStoredMessageRow({
        id: 'u_ccarf_recent',
        seq: 4,
        role: 'user',
        text: 'How does this step work?',
        turnId: 'turn_ccarf_2',
        turnExamId: 'ccar-f',
      }),
      ccarFAssistantRow,
    ];

    expect(detectMixedExamChat(mixedRows, DEMOF_CONTRACT)).toBe(true);
    expect(
      stripCitationMarkersForMixedExam('Check stop_reason (see [1], [2]) and hooks [3].')
    ).toBe('Check stop_reason and hooks.');

    const mixedCompacted = buildCompactedPromptContext({
      immutableSystemPrompt: 'Demo Foundations system prompt.',
      committedMessages: mixedRows,
      pendingUserMessage: {
        id: 'u_demof_turn1',
        role: 'user',
        parts: [{ type: 'text', text: 'What does Demo Foundations test here?' }],
      },
      existingSummary: existingExamASummary,
      beats: UNIT_BEATS,
      progress: UNIT_PROGRESS,
      dynamicCitations: [],
      maxInputTokens: 900,
      exam: DEMOF_CONTRACT,
      sanitizeNonHome: true,
    });

    // Must trigger mixed-exam mode, rebuild recap in memory, and NEVER write compaction_summary_json
    expect(mixedCompacted.mixedExam).toBe(true);
    expect(mixedCompacted.compacted).toBe(true);
    expect(mixedCompacted.updatedSummary).toBeNull();

    const promptSerialized = JSON.stringify(mixedCompacted.promptMessages);
    // NEVER read existingSummary from Exam A
    expect(promptSerialized).not.toContain('STORED_EXAM_A_SECRET_GOAL_MUST_NOT_BE_READ');
    expect(promptSerialized).not.toContain(
      'STORED_EXAM_A_SECRET_MISCONCEPTION_MUST_NOT_BE_READ'
    );
    // Rebuilt recap keeps learner turn, drops other-exam Assistant turn, excludes step_opener_*
    expect(promptSerialized).toContain('LEARNER_OLD_GOAL_KEPT_IN_RECAP');
    expect(promptSerialized).not.toContain('OTHER_EXAM_DROPPED_MISCONCEPTION_OMITTED');
    expect(promptSerialized).not.toContain('step_opener_beat_1_core');
    expect(promptSerialized).not.toContain('must NEVER trigger mixed-exam mode');

    // Kept recent other-exam Assistant message is tagged, [n] markers stripped, tool parts stripped
    const taggedAssistant = mixedCompacted.promptMessages.find(
      (m) => m.id === 'a_ccarf_recent'
    );
    expect(taggedAssistant).toBeDefined();
    expect(taggedAssistant?.parts).toHaveLength(1);
    const taggedText = (taggedAssistant?.parts[0] as { text: string }).text;
    expect(taggedText).toMatch(
      /^\[Earlier reply for Claude Certified Architect – Foundations\] /
    );
    expect(taggedText).not.toMatch(/\[\d+\]/);

    // Live context tail includes active_exam line
    expect(promptSerialized).toContain(
      'active_exam: Claude Certified Demo – Foundations (DEMO-F v1.0)'
    );

    // Stored row remains 100% UNMUTATED!
    expect(JSON.stringify(ccarFAssistantRow.message)).toBe(originalCcarFText);
  });

  it('sanitizes all 5 simulation archetypes in <widget_state> outside Home Course without mutating input state_json', () => {
    const projections: SurfaceProjection[] = ALL_SIMULATION_ARCHETYPES.map((archetype, idx) => {
      const baseMachine = createInitialSimulationMachineState(archetype);
      return {
        surfaceId: `stage_sim_${archetype}`,
        widgetKind: 'simulation_lab',
        placement: 'stage',
        revision: idx + 1,
        summary: {
          archetype,
          scenarioSummary: `Exam objective 1.${idx + 1} trap: handle ${archetype} (Exam objective 4.3 & 4.4) — Exam objectives 1.1, 1.5`,
          machine: {
            ...baseMachine,
            summary: `Summary for ${archetype} — Exam objective 2.${idx + 1}`,
            failedChecks: [
              `Exam objective 3.1: failed deterministic check on ${archetype}`,
            ],
            policyViolations: [
              `Policy violation on ${archetype} (Exam objectives 1.2, 5.1)`,
            ],
            trace: [
              {
                step: 1,
                label: 'Step 1',
                detail: `Exam objective 4.3 & 4.4: trace detail for ${archetype} (Exam objective 1.5)`,
              },
            ],
          },
        },
      };
    });

    const originalSnapshot = JSON.stringify(projections);

    const compacted = buildCompactedPromptContext({
      immutableSystemPrompt: 'Demo Foundations system prompt.',
      committedMessages: [],
      pendingUserMessage: {
        id: 'u_sim_san',
        role: 'user',
        parts: [{ type: 'text', text: 'Inspect all five simulations.' }],
      },
      existingSummary: null,
      beats: UNIT_BEATS,
      progress: UNIT_PROGRESS,
      dynamicCitations: [],
      surfaceProjections: projections,
      exam: DEMOF_CONTRACT,
      sanitizeNonHome: true,
    });

    const promptText = JSON.stringify(compacted.promptMessages);
    for (const archetype of ALL_SIMULATION_ARCHETYPES) {
      expect(promptText).toContain(`stage_sim_${archetype}`);
    }
    expect(promptText).not.toMatch(/Exam\s+objectives?/i);

    // Input state objects (simulating persisted surfaces.state_json) MUST stay untouched
    expect(JSON.stringify(projections)).toBe(originalSnapshot);
  });

  it('uses active exam contract rules in Show me another way and simulator tutorAnnotation checks', () => {
    const diagramWithBedrock = {
      kind: 'architecture_diagram' as const,
      input: {
        title: 'Routing requests via Amazon Bedrock',
        layout: 'dag_tb' as const,
        nodes: [
          { id: 'u', label: 'Client app', role: 'user' as const },
          { id: 'a', label: 'Amazon Bedrock gateway', role: 'agent' as const },
          { id: 't', label: 'Tool worker', role: 'tool' as const },
        ],
        edges: [
          { from: 'u', to: 'a', label: 'Request', kind: 'data' as const },
          { from: 'a', to: 't', label: 'Tool call', kind: 'allow' as const },
        ],
      },
    };

    // Architect Foundations contract blocks Amazon Bedrock (§17)
    const ccarFProblems = checkNewView(diagramWithBedrock, {
      contract: CCARF_CONTRACT,
      syllabusRules: [],
    });
    expect(ccarFProblems.some((p) => p.code === 'out_of_scope')).toBe(true);

    // Demo Foundations contract (empty offLimitsPolicy) permits Amazon Bedrock
    const demoFAllowed = checkNewView(diagramWithBedrock, {
      contract: DEMOF_CONTRACT,
      syllabusRules: [],
    });
    expect(demoFAllowed.some((p) => p.code === 'out_of_scope')).toBe(false);

    // Demo Foundations custom syllabus rule blocks legacy_soap in both view & simulator tutorAnnotation
    const demoCustomRules = [
      {
        rule_id: 'demof_soap',
        title: 'Legacy SOAP gateways',
        keywords: ['legacy_soap'],
      },
    ];
    const ccarFTutorAnn = checkTutorAnnotationScope(
      'Deploy through Amazon Bedrock.',
      { contract: CCARF_CONTRACT, syllabusRules: [] },
      'sim_1'
    );
    expect(ccarFTutorAnn.some((p) => p.code === 'out_of_scope')).toBe(true);

    const demoFTutorAnnAllowed = checkTutorAnnotationScope(
      'Deploy through Amazon Bedrock.',
      { contract: DEMOF_CONTRACT, syllabusRules: demoCustomRules },
      'sim_1'
    );
    expect(demoFTutorAnnAllowed).toEqual([]);

    const demoFTutorAnnBlocked = checkTutorAnnotationScope(
      'Route calls to legacy_soap endpoints.',
      { contract: DEMOF_CONTRACT, syllabusRules: demoCustomRules },
      'sim_1'
    );
    expect(demoFTutorAnnBlocked.some((p) => p.code === 'out_of_scope')).toBe(true);

    // buildShowAnotherWayDirective sanitizes borrowed simulator summaries outside Home Course
    const directive = buildShowAnotherWayDirective({
      stepTitle: 'Agentic Loops',
      stepIdea: 'Check loop termination cleanly.',
      authoredWidgetKinds: [],
      existingExtraWidgetKinds: [],
      openableSimulators: [
        {
          archetype: 'agentic_loop',
          title: 'Exam objective 1.1: Loop Trace',
          scenarioSummary: 'Exam objective 1.1 trap: inspect stop_reason.',
        },
      ],
      capReached: false,
      examCode: 'demo-f',
      isHomeCourse: false,
    });
    expect(directive).not.toMatch(/Exam\s+objectives?/i);
  });
});

// ============================================================================
// 2. Real Postgres End-to-End Integration Tests
// ============================================================================

async function setActiveReleaseRow(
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
     ON CONFLICT (exam_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           live_since = EXCLUDED.live_since,
           activated_at = NOW()`,
    [params.singletonId, params.releaseId, params.namespace, params.examId, params.liveSince]
  );
}

function makeSimulatorAssetJson(params: {
  assetId: string;
  lessonId: string;
  archetype: SimulatorAsset['archetype'];
  title: string;
  scenarioSummary: string;
  taskStatementId?: string;
}): SimulatorAsset {
  return {
    asset_id: params.assetId,
    lesson_id: params.lessonId,
    widget_kind: 'simulation_lab',
    archetype: params.archetype,
    title: params.title,
    scenario_summary: params.scenarioSummary,
    task_statement_ids: [params.taskStatementId ?? 'demof-ts-1'],
    source_refs: [
      {
        ref_type: 'doc_slug',
        ref_value: 'platform/how-tool-use-works',
        scope_constraint: 'standard',
      },
    ],
    initial_state: {
      hookMatcher: 'PreToolUse',
      enforcePolicy: true,
      maxRetries: 2,
    },
  } as unknown as SimulatorAsset;
}

describe('Exam-aware Tutor end-to-end integration (real Postgres, routes, compaction, citations, simulators, Debrief, Recall) (#212)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  const MOCK_CHUNKS: RetrievedChunk[] = [
    {
      id: 'exam-guide/ccar-f-v1.2#1-1#000',
      score: 0.99,
      chunkText: 'CCA-F Exam Guide Task Statement 1.1 governs agentic loops.',
      headingPath: 'Domain 1 > Task Statement 1.1',
      sectionKey: 'exam-guide/ccar-f-v1.2#1-1',
      docSlug: 'exam-guide/ccar-f-v1.2',
      sourcePortal: 'exam_guide_pdf',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
      scopeStatus: 'core',
      symbols: ['stop_reason'],
      docTitle: 'CCA-F Exam Guide v1.2',
      citationUrl: CCARF_GUIDE_URL,
      docVersion: 'v1',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'agent-sdk/hooks#pre#000',
      score: 0.96,
      chunkText: 'PreToolUse hooks block disallowed tool calls deterministically.',
      headingPath: 'Agent SDK > Hooks > PreToolUse',
      sectionKey: 'agent-sdk/hooks#pre',
      docSlug: 'agent-sdk/hooks',
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.5'],
      productArea: 'agent-sdk',
      scopeStatus: 'core',
      symbols: ['PreToolUse'],
      docTitle: 'Agent SDK Hooks',
      citationUrl: CCARF_HOOKS_URL,
      docVersion: 'v1',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'platform/how-tool-use-works#loop#000',
      score: 0.95,
      chunkText: 'Tool use requests pass clear tool definitions and handle tool_use replies.',
      headingPath: 'Tool Use > How tool use works',
      sectionKey: 'platform/how-tool-use-works#loop',
      docSlug: 'platform/how-tool-use-works',
      sourcePortal: 'platform_docs',
      examDomains: ['d1', 'demof-d2'],
      taskStatements: ['1.1', 'demof-ts-2'],
      productArea: 'anthropic-api',
      scopeStatus: 'core',
      symbols: ['tool_use'],
      docTitle: 'How to Implement Tool Use',
      citationUrl: SHARED_TOOL_USE_URL,
      docVersion: 'v1',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'platform/handle-tool-calls#errors#000',
      score: 0.97,
      chunkText: 'Return structured tool errors with is_error set to true so Claude can recover cleanly.',
      headingPath: 'Tool Use > Handle Tool Calls and Errors',
      sectionKey: 'platform/handle-tool-calls#errors',
      docSlug: 'platform/handle-tool-calls',
      sourcePortal: 'platform_docs',
      examDomains: ['demof-d1', 'demof-d3'],
      taskStatements: ['demof-ts-1', 'demof-ts-3'],
      productArea: 'anthropic-api',
      scopeStatus: 'core',
      symbols: ['is_error'],
      docTitle: 'Handle Tool Calls and Errors',
      citationUrl: DEMOF_HANDLE_TOOLS_URL,
      docVersion: 'v1',
      chunkIndex: 0,
      chunkCount: 1,
    },
  ];

  async function seedLessonFixtures(p: Pool) {
    // Releases & release_pairs
    await p.query(
      `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES
         ($1, 'ccar-f', 'h_c_old', 'v0', 'published', '{}'::jsonb, 'test'),
         ($2, 'ccar-f', 'h_c_live', 'v1', 'published', '{}'::jsonb, 'test'),
         ($3, 'demo-f', 'h_d_old', 'v0', 'published', '{}'::jsonb, 'test'),
         ($4, 'demo-f', 'h_d_live', 'v1', 'published', '{}'::jsonb, 'test'),
         ($5, 'demo-f', 'h_d_empty', 'v2', 'published', '{}'::jsonb, 'test')`,
      [REL_CCARF_OLD, REL_CCARF_LIVE, REL_DEMOF_OLD, REL_DEMOF_LIVE, REL_DEMOF_EMPTY_OOS]
    );
    await p.query(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES
         ($1, $6, 'cv_c_old'),
         ($2, $7, 'cv_c_live'),
         ($3, $8, 'cv_d_old'),
         ($4, $9, 'cv_d_live'),
         ($5, $10, 'cv_d_empty')`,
      [
        REL_CCARF_OLD,
        REL_CCARF_LIVE,
        REL_DEMOF_OLD,
        REL_DEMOF_LIVE,
        REL_DEMOF_EMPTY_OOS,
        NS_CCARF_OLD,
        NS_CCARF_LIVE,
        NS_DEMOF_OLD,
        NS_DEMOF_LIVE,
        NS_DEMOF_EMPTY_OOS,
      ]
    );

    // Courses (ccar-f with §17, demo-f live with custom rule, demo-f empty with [])
    await p.query(
      `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary, out_of_scope_rules_json, metadata_json)
       VALUES
         ($1, 'course-ccar-f-old', 'Architect Foundations', 'CCAR-F', '1.2', 'Old', '[]'::jsonb, '{}'::jsonb),
         ($2, 'course-ccar-f', 'Architect Foundations', 'CCAR-F', '1.2', 'Live', $6::jsonb, '{}'::jsonb),
         ($3, 'course-demo-f-old', 'Demo Foundations', 'DEMO-F', '1.0', 'Old', '[]'::jsonb, '{}'::jsonb),
         ($4, 'course-demo-f', 'Demo Foundations', 'DEMO-F', '1.0', 'Live', $7::jsonb, '{}'::jsonb),
         ($5, 'course-demo-f-empty', 'Demo Foundations', 'DEMO-F', '1.0', 'Empty', '[]'::jsonb, '{}'::jsonb)`,
      [
        REL_CCARF_OLD,
        REL_CCARF_LIVE,
        REL_DEMOF_OLD,
        REL_DEMOF_LIVE,
        REL_DEMOF_EMPTY_OOS,
        JSON.stringify([
          {
            rule_id: 'af_s17_1',
            title: 'Fine-tuning',
            section_ref: 'CCAR-F v1.2 §17',
            description: 'Model fine-tuning is out of scope.',
            redirect_concept: 'Prompt design',
            keywords: ['fine-tuning'],
          },
        ]),
        JSON.stringify([
          {
            rule_id: 'demof_custom_soap',
            title: 'Legacy SOAP gateways',
            section_ref: 'DEMO-F v1.0',
            description: 'Legacy SOAP gateways are out of scope.',
            redirect_concept: 'Structured tool calls',
            keywords: ['legacy_soap'],
          },
        ]),
      ]
    );

    // Domains & Task Statements for ccar-f live (all 5 domains) and demo-f live (all 8 domains)
    for (const d of CCARF_CONTRACT.examDomains) {
      await p.query(
        `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
         VALUES ($1, $2, 'course-ccar-f', $3, $4, $5)`,
        [REL_CCARF_LIVE, d.domainId, d.title, d.weightPercent, d.displayOrder]
      );
    }
    for (const ts of CCARF_CONTRACT.taskStatements.slice(0, 5)) {
      await p.query(
        `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order)
         VALUES ($1, $2, $3, $4, $4, '1.2', $5)`,
        [REL_CCARF_LIVE, ts.taskStatementId, ts.domainId, ts.title, ts.displayOrder]
      );
    }
    await p.query(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ($1, 'd1', 'course-ccar-f-old', 'Agentic Architecture', 100, 1)`,
      [REL_CCARF_OLD]
    );

    for (const d of DEMOF_CONTRACT.examDomains) {
      await p.query(
        `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
         VALUES ($1, $2, 'course-demo-f', $3, $4, $5)`,
        [REL_DEMOF_LIVE, d.domainId, d.title, d.weightPercent, d.displayOrder]
      );
    }
    for (const ts of DEMOF_CONTRACT.taskStatements) {
      await p.query(
        `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order)
         VALUES ($1, $2, $3, $4, $4, '1.0', $5)`,
        [REL_DEMOF_LIVE, ts.taskStatementId, ts.domainId, ts.title, ts.displayOrder]
      );
    }
    await p.query(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ($1, 'demof-d1', 'course-demo-f-old', 'Old Demo Domain', 100, 1)`,
      [REL_DEMOF_OLD]
    );

    // Topics
    await p.query(
      `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
       VALUES
         ($1, 'topic-1-1', 'd1', 'Agentic Loops', 'Loops', 1),
         ($2, 'topic-1-1', 'd1', 'Agentic Loops', 'Loops', 1),
         ($3, 'demof-topic-1-1', 'demof-d1', 'Demo Core Requests', 'Demo requests', 1),
         ($4, 'demof-topic-1-1', 'demof-d1', 'Demo Core Requests', 'Demo requests', 1)`,
      [REL_CCARF_OLD, REL_CCARF_LIVE, REL_DEMOF_OLD, REL_DEMOF_LIVE]
    );

    // Shared Lesson blueprint (allows agentic_loop simulator on Step 1)
    const sharedBlueprint = {
      lesson_id: SHARED_LESSON_ID,
      title: 'Agentic Loops & Tool Calls',
      summary: 'Home summary about Agentic Loops.',
      learning_goal: 'Drive tool execution loops reliably.',
      task_statement_ids: ['1.1'],
      estimated_minutes: 5,
      quiz_asset_ids: [],
      teaching_beats: [
        {
          beat_id: 'beat_1_loop',
          title: 'Inspecting Tool Loops',
          target_concept: 'Handle tool calls cleanly in a loop.',
          check_goal: 'Verify loop handling.',
          exam_traps: [],
          asset_ids: [],
          another_way_simulators: ['agentic_loop'],
          learner: {
            title: 'Inspecting Tool Loops',
            explain: 'Inspect tool responses before continuing.',
            try_it: 'Trace a tool call.',
            opener: 'Welcome to Agentic Loops.',
            starters: ['How does the loop stop?'],
          },
        },
      ],
    };

    const ccarFOnlyBlueprint = {
      ...sharedBlueprint,
      lesson_id: CCARF_ONLY_LESSON_ID,
      title: 'Architect-Only Hooks Deep Dive',
      teaching_beats: [
        {
          ...sharedBlueprint.teaching_beats[0],
          beat_id: 'beat_1_hooks',
          title: 'PreToolUse Hooks',
          another_way_simulators: [],
        },
      ],
    };

    const demoNativeBlueprint = {
      lesson_id: DEMOF_NATIVE_LESSON_ID,
      title: 'Demo Core Messages API',
      summary: 'Learn top-level system instructions in Demo Foundations.',
      learning_goal: 'Separate system instructions from user messages.',
      task_statement_ids: ['demof-ts-1'],
      estimated_minutes: 5,
      quiz_asset_ids: ['quiz_demof_native_1'],
      teaching_beats: [
        {
          beat_id: 'beat_demof_1',
          title: 'System Instructions Block',
          target_concept: 'Top-level system parameter.',
          check_goal: 'Place instructions cleanly.',
          exam_traps: [],
          asset_ids: [],
          another_way_simulators: ['agentic_loop'],
          learner: {
            title: 'System Instructions Block',
            explain: 'Use the top-level system field for instructions.',
            try_it: 'Review the request.',
            opener: 'Welcome to Demo Core Messages API.',
            starters: ['Where do system instructions go?'],
          },
        },
      ],
    };

    // Insert lessons across releases
    await p.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab,
         blueprint_json, content_sha256, home_exam_id, course_fit_json
       )
       VALUES
         ($1, $5, 'topic-1-1', 'Agentic Loops Old', 'shared-old', 1, false, $8::jsonb, 'sha_s_old', NULL, NULL),
         ($2, $5, 'topic-1-1', 'Agentic Loops & Tool Calls', 'shared-live', 1, false, $8::jsonb, 'sha_s_live', NULL, NULL),
         ($2, $6, 'topic-1-1', 'Architect-Only Hooks Deep Dive', 'ccarf-only', 2, false, $9::jsonb, 'sha_c_only', NULL, NULL),
         ($3, $7, 'demof-topic-1-1', 'Demo Old Lesson', 'demo-old', 1, false, $10::jsonb, 'sha_d_old', NULL, NULL),
         ($4, $7, 'demof-topic-1-1', 'Demo Core Messages API', 'demo-native', 1, false, $10::jsonb, 'sha_d_native', NULL, NULL),
         ($4, $5, 'demof-topic-1-1', 'Agentic Loops & Tool Calls', 'shared-in-demo', 2, false, $8::jsonb, 'sha_s_in_demo', 'ccar-f', $11::jsonb)`,
      [
        REL_CCARF_OLD,
        REL_CCARF_LIVE,
        REL_DEMOF_OLD,
        REL_DEMOF_LIVE,
        SHARED_LESSON_ID,
        CCARF_ONLY_LESSON_ID,
        DEMOF_NATIVE_LESSON_ID,
        JSON.stringify(sharedBlueprint),
        JSON.stringify(ccarFOnlyBlueprint),
        JSON.stringify(demoNativeBlueprint),
        JSON.stringify({
          skills: ['demof-ts-3'],
          sentences: [],
        }),
      ]
    );

    // Source refs for preload tests
    await p.query(
      `INSERT INTO source_refs (content_release_id, owner_type, owner_id, ref_type, ref_value, scope_constraint, display_order)
       VALUES
         ($1, 'lesson', $3, 'doc_slug', 'platform/how-tool-use-works', 'standard', 1),
         ($1, 'lesson', $4, 'doc_slug', 'agent-sdk/hooks', 'standard', 1),
         ($2, 'lesson', $5, 'doc_slug', 'platform/handle-tool-calls', 'standard', 1),
         ($2, 'lesson', $3, 'doc_slug', 'platform/how-tool-use-works', 'standard', 1)`,
      [
        REL_CCARF_LIVE,
        REL_DEMOF_LIVE,
        SHARED_LESSON_ID,
        CCARF_ONLY_LESSON_ID,
        DEMOF_NATIVE_LESSON_ID,
      ]
    );

    // Simulator assets:
    // - Inactive old demo-f release has a DECOY hook_lifecycle simulator (must NEVER be borrowed!)
    // - Live demo-f release has a LIVE agentic_loop simulator (with Home Exam objective string to verify non-home sanitization!)
    // - Live ccar-f release has a LIVE agentic_loop simulator
    await p.query(
      `INSERT INTO lesson_assets (content_release_id, asset_id, lesson_id, widget_kind, title, asset_json, content_sha256, display_order)
       VALUES
         ($1, 'sim_ccarf_old', $5, 'simulation_lab', 'Old CCAR-F Sim', $8::jsonb, 'sha_sim_co', 1),
         ($2, 'sim_ccarf_live', $6, 'simulation_lab', 'Live CCAR-F Sim', $9::jsonb, 'sha_sim_cl', 1),
         ($3, 'sim_demof_old_decoy', $7, 'simulation_lab', 'Inactive Demo-F Decoy Sim', $10::jsonb, 'sha_sim_do', 1),
         ($4, 'sim_demof_live', $7, 'simulation_lab', 'Exam objective 1.1: Live Demo-F Loop Sim', $11::jsonb, 'sha_sim_dl', 1)`,
      [
        REL_CCARF_OLD,
        REL_CCARF_LIVE,
        REL_DEMOF_OLD,
        REL_DEMOF_LIVE,
        SHARED_LESSON_ID,
        CCARF_ONLY_LESSON_ID,
        DEMOF_NATIVE_LESSON_ID,
        JSON.stringify(
          makeSimulatorAssetJson({
            assetId: 'sim_ccarf_old',
            lessonId: SHARED_LESSON_ID,
            archetype: 'hook_lifecycle',
            title: 'Old CCAR-F Sim',
            scenarioSummary: 'Superseded release simulator.',
          })
        ),
        JSON.stringify(
          makeSimulatorAssetJson({
            assetId: 'sim_ccarf_live',
            lessonId: CCARF_ONLY_LESSON_ID,
            archetype: 'agentic_loop',
            title: 'Live CCAR-F Sim',
            scenarioSummary: 'Live CCAR-F loop simulator.',
          })
        ),
        JSON.stringify(
          makeSimulatorAssetJson({
            assetId: 'sim_demof_old_decoy',
            lessonId: DEMOF_NATIVE_LESSON_ID,
            archetype: 'hook_lifecycle',
            title: 'Inactive Demo-F Decoy Sim',
            scenarioSummary: 'Must never be borrowed from inactive release.',
          })
        ),
        JSON.stringify(
          makeSimulatorAssetJson({
            assetId: 'sim_demof_live',
            lessonId: DEMOF_NATIVE_LESSON_ID,
            archetype: 'agentic_loop',
            title: 'Exam objective 1.1: Live Demo-F Loop Sim',
            scenarioSummary: 'Exam objective 1.1 trap: inspect tool calls cleanly.',
          })
        ),
      ]
    );

    // Recall quiz + twin assets on demo-f native lesson
    const demoQuizAsset = {
      asset_id: 'quiz_demof_native_1',
      lesson_id: DEMOF_NATIVE_LESSON_ID,
      widget_kind: 'concept_check',
      title: 'Demo Native Quiz',
      check_id: 'chk_demof_q1',
      check_kind: 'single_choice',
      covers_beat_id: 'beat_demof_1',
      task_statement_ids: ['demof-ts-1'],
      source_refs: [
        { ref_type: 'doc_slug', ref_value: 'platform/handle-tool-calls', scope_constraint: 'standard' },
      ],
      tutor_notes: 'Explain top-level system field cleanly.',
      prompt_markdown: 'Where do system instructions go in Messages API?',
      options: [
        { option_id: 'opt_k7m2p9x4', label: 'Top-level system field', detail: 'Right' },
        { option_id: 'opt_r4t8w2n6', label: 'User message prefix', detail: 'Wrong' },
      ],
      server_only: {
        correct_option_ids: ['opt_k7m2p9x4'],
        per_option_rationales: {
          opt_k7m2p9x4: 'Top-level system field is the dedicated parameter.',
          opt_r4t8w2n6: 'User messages are untrusted input.',
        },
        explanation_summary: 'Use the top-level system parameter.',
        grading_source_refs: [
          { ref_type: 'doc_slug', ref_value: 'platform/handle-tool-calls', scope_constraint: 'standard' },
        ],
      },
    };
    const demoTwinAsset = {
      ...demoQuizAsset,
      asset_id: 'twin_demof_native_1',
      check_id: 'chk_demof_twin_1',
      title: 'Demo Native Recall Twin',
      twin_of_asset_id: 'quiz_demof_native_1',
      prompt_markdown: 'Recall check: which parameter separates system instructions?',
    };
    await p.query(
      `INSERT INTO lesson_assets (content_release_id, asset_id, lesson_id, widget_kind, title, asset_json, content_sha256, display_order)
       VALUES
         ($1, 'quiz_demof_native_1', $2, 'concept_check', 'Demo Native Quiz', $3::jsonb, 'sha_dq1', 2),
         ($1, 'twin_demof_native_1', $2, 'concept_check', 'Demo Native Recall Twin', $4::jsonb, 'sha_dt1', 3)`,
      [
        REL_DEMOF_LIVE,
        DEMOF_NATIVE_LESSON_ID,
        JSON.stringify(demoQuizAsset),
        JSON.stringify(demoTwinAsset),
      ]
    );

    // Step sources for demo-f on Shared Lesson beat_1_loop and native lesson beat_demof_1
    await storeStepSources(
      p,
      { contentReleaseId: REL_DEMOF_LIVE, pineconeNamespace: NS_DEMOF_LIVE },
      [
        {
          lessonId: SHARED_LESSON_ID,
          beatId: 'beat_1_loop',
          sources: [
            {
              rank: 1,
              origin: 'docs',
              sectionKey: 'platform/how-tool-use-works#loop',
              docSlug: 'platform/how-tool-use-works',
              docTitle: 'How to Implement Tool Use',
              headingPath: 'Tool Use > How tool use works',
              citationUrl: SHARED_TOOL_USE_URL,
              scopeStatus: 'core',
              corpusVersion: 'cv_d_live',
              closestChunkId: 'platform/how-tool-use-works#loop#000',
              parts: [
                {
                  chunkId: 'platform/how-tool-use-works#loop#000',
                  chunkIndex: 0,
                  contentSha256: sha256('shared_tool_use_1'),
                  citationUrl: SHARED_TOOL_USE_URL,
                  text: 'Tool use requests pass clear tool definitions and handle tool_use replies.',
                },
              ],
            },
          ],
        },
        {
          lessonId: DEMOF_NATIVE_LESSON_ID,
          beatId: 'beat_demof_1',
          sources: [
            {
              rank: 1,
              origin: 'docs',
              sectionKey: 'platform/handling-stop-reasons#end',
              docSlug: 'platform/handling-stop-reasons',
              docTitle: 'Handling Stop Reasons',
              headingPath: 'Messages > Stop Reasons',
              citationUrl: DEMOF_STOP_REASONS_URL,
              scopeStatus: 'core',
              corpusVersion: 'cv_d_live',
              closestChunkId: 'demof_stop_chunk_1',
              parts: [
                {
                  chunkId: 'demof_stop_chunk_1',
                  chunkIndex: 0,
                  contentSha256: sha256('demof_stop_1'),
                  citationUrl: DEMOF_STOP_REASONS_URL,
                  text: 'System instructions sit at the top level and govern assistant replies.',
                },
              ],
            },
          ],
        },
      ]
    );

    // Seed Scenario-free Mock Exam form on demo-f (0 scenarios, 8 domains, 8 items, 90-minute timer)
    await p.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, form_kind, stable_form_id, topic_id,
         title, slug, time_limit_seconds, display_order, form_role, description
       ) VALUES ($1, 'demof-mock-flat-1', 'mock_exam', 'demof-mock-flat-1', NULL,
                 'Demo Foundations Flat Mock 1', 'demof-mock-flat-1', 5400, 1, 'mock', 'Flat scenario-free mock.')`,
      [REL_DEMOF_LIVE]
    );
    for (let i = 1; i <= 8; i += 1) {
      const ts = DEMOF_CONTRACT.taskStatements[i - 1];
      const itemId = `demof_flat_item_${i}`;
      const optA = `opt_df_${i}_a`;
      const optB = `opt_df_${i}_b`;
      await p.query(
        `INSERT INTO items (
           content_release_id, item_id, content_version, content_sha256,
           item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
           difficulty, stem_markdown, source_refs_json, status
         ) VALUES ($1, $2, 1, $3, 'mock_exam', NULL, $4, '{}', 'applied', $5, $6::jsonb, 'active')`,
        [
          REL_DEMOF_LIVE,
          itemId,
          sha256(itemId),
          ts.taskStatementId,
          `Demo flat mock question ${i} testing ${ts.title}`,
          JSON.stringify([
            {
              ref_type: 'doc_slug',
              ref_value: 'platform/handle-tool-calls',
              scope_constraint: 'standard',
            },
          ]),
        ]
      );
      await p.query(
        `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
         VALUES ($1, 'demof-mock-flat-1', NULL, $2, $3)`,
        [REL_DEMOF_LIVE, itemId, i]
      );
      await p.query(
        `INSERT INTO item_options (
           content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
         ) VALUES
           ($1, $2, $3, 'Correct flat mock option.', NULL, 1),
           ($1, $2, $4, 'Incorrect flat mock distractor.', 'wrong_scope_or_precedence', 2)`,
        [REL_DEMOF_LIVE, itemId, optA, optB]
      );
      await p.query(
        `INSERT INTO item_keys (
           content_release_id, item_id, correct_option_id,
           per_option_rationales_json, explanation_summary, grading_source_refs_json
         ) VALUES ($1, $2, $3, $4::jsonb, 'Official Demo Foundations explanation.', $5::jsonb)`,
        [
          REL_DEMOF_LIVE,
          itemId,
          optA,
          JSON.stringify({
            [optA]: 'Matches Demo Foundations guidance.',
            [optB]: 'Misses Demo Foundations guidance.',
          }),
          JSON.stringify([
            {
              ref_type: 'doc_slug',
              ref_value: 'platform/handle-tool-calls',
              scope_constraint: 'standard',
            },
          ]),
        ]
      );
    }

    // Seed Scenario-based Mock Exam form on ccar-f (4 scenarios, 4 items, 120-minute timer)
    await p.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, form_kind, stable_form_id, topic_id,
         title, slug, time_limit_seconds, display_order, form_role, description
       ) VALUES ($1, 'ccarf-mock-sc-1', 'mock_exam', 'ccarf-mock-sc-1', NULL,
                 'Architect Foundations Mock 1', 'ccarf-mock-sc-1', 7200, 1, 'mock', '4-scenario mock.')`,
      [REL_CCARF_LIVE]
    );
    for (let s = 1; s <= 4; s += 1) {
      const scId = `ccarf_sc_${s}`;
      await p.query(
        `INSERT INTO scenarios (
           content_release_id, scenario_id, form_id, archetype, title, body_markdown, artifacts_json, display_order
         ) VALUES ($1, $2, 'ccarf-mock-sc-1', $3, $4, 'Scenario brief text.', '[]'::jsonb, $5)`,
        [REL_CCARF_LIVE, scId, `A${s}`, `Scenario ${s} Brief`, s]
      );
      const itemId = `ccarf_sc_item_${s}`;
      const optA = `opt_cs_${s}_a`;
      const optB = `opt_cs_${s}_b`;
      await p.query(
        `INSERT INTO items (
           content_release_id, item_id, content_version, content_sha256,
           item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
           difficulty, stem_markdown, source_refs_json, status
         ) VALUES ($1, $2, 1, $3, 'mock_exam', NULL, '1.1', '{}', 'applied', $4, '[]'::jsonb, 'active')`,
        [REL_CCARF_LIVE, itemId, sha256(itemId), `AF Scenario ${s} question`]
      );
      await p.query(
        `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
         VALUES ($1, 'ccarf-mock-sc-1', $2, $3, $4)`,
        [REL_CCARF_LIVE, scId, itemId, s]
      );
      await p.query(
        `INSERT INTO item_options (
           content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
         ) VALUES
           ($1, $2, $3, 'Correct AF option.', NULL, 1),
           ($1, $2, $4, 'Wrong AF distractor.', 'probabilistic_vs_deterministic', 2)`,
        [REL_CCARF_LIVE, itemId, optA, optB]
      );
      await p.query(
        `INSERT INTO item_keys (
           content_release_id, item_id, correct_option_id,
           per_option_rationales_json, explanation_summary, grading_source_refs_json
         ) VALUES ($1, $2, $3, $4::jsonb, 'AF explanation.', '[]'::jsonb)`,
        [
          REL_CCARF_LIVE,
          itemId,
          optA,
          JSON.stringify({ [optA]: 'Correct AF rationale.', [optB]: 'Wrong AF rationale.' }),
        ]
      );
    }

    // Activate BOTH ccar-f and demo-f as live open courses
    await setActiveReleaseRow(p, {
      singletonId: 1,
      examId: 'ccar-f',
      releaseId: REL_CCARF_LIVE,
      namespace: NS_CCARF_LIVE,
      liveSince: new Date('2026-12-01T00:00:00.000Z'),
    });
    await setActiveReleaseRow(p, {
      singletonId: 90,
      examId: 'demo-f',
      releaseId: REL_DEMOF_LIVE,
      namespace: NS_DEMOF_LIVE,
      liveSince: new Date('2026-12-01T00:00:00.000Z'),
    });
  }

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t212_exam_aware_e2e');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await closeDbPools();
    await runMigrations({ connectionString: db.connectionString });
    pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);
    await seedLessonFixtures(pool);
  }, 60_000);

  afterEach(async () => {
    resetAllTestAdapters();
    // Restore both courses open after any hidden-course test
    await setActiveReleaseRow(pool, {
      singletonId: 1,
      examId: 'ccar-f',
      releaseId: REL_CCARF_LIVE,
      namespace: NS_CCARF_LIVE,
      liveSince: new Date('2026-12-01T00:00:00.000Z'),
    });
    await setActiveReleaseRow(pool, {
      singletonId: 90,
      examId: 'demo-f',
      releaseId: REL_DEMOF_LIVE,
      namespace: NS_DEMOF_LIVE,
      liveSince: new Date('2026-12-01T00:00:00.000Z'),
    });
    clearImmutableReleaseCachesForTests(pool);
  });

  afterAll(async () => {
    resetAllTestAdapters();
    clearImmutableReleaseCachesForTests(pool);
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  }, 30_000);

  it('filters getReleaseOutOfScopeRules via content_releases.exam_id with (releaseId, examId) cache isolation and passes examCode on Lesson-start preload', async () => {
    clearImmutableReleaseCachesForTests(pool);

    const ccarRules = await getReleaseOutOfScopeRules(pool, REL_CCARF_LIVE, 'ccar-f');
    expect(ccarRules.map((r) => r.ruleId)).toEqual(['af_s17_1']);

    // Same releaseId with wrong examId must NOT hit ccar-f cache and must return []
    const wrongExamRules = await getReleaseOutOfScopeRules(pool, REL_CCARF_LIVE, 'demo-f');
    expect(wrongExamRules).toEqual([]);

    const demoCustomRules = await getReleaseOutOfScopeRules(pool, REL_DEMOF_LIVE, 'demo-f');
    expect(demoCustomRules.map((r) => r.ruleId)).toEqual(['demof_custom_soap']);

    const demoEmptyRules = await getReleaseOutOfScopeRules(pool, REL_DEMOF_EMPTY_OOS, 'demo-f');
    expect(demoEmptyRules).toEqual([]);

    // Verify Lesson-start preload forwards examCode into Pinecone fetchCoreLessonSources
    const observedExamCodes: Array<string | undefined> = [];
    const baseAdapter = createInMemoryPineconeAdapter(MOCK_CHUNKS, { namespace: NS_DEMOF_LIVE });
    setPineconeAdapter({
      async fetchCoreLessonSources(refs, opts) {
        observedExamCodes.push(
          (opts as { examCode?: string } | undefined)?.examCode
        );
        return baseAdapter.fetchCoreLessonSources(refs, opts);
      },
      searchDocs: baseAdapter.searchDocs,
    });

    const learner = await upsertLearnerByWorkOsUserId('wos_212_preload', 'preload@example.com');
    const startedDemo = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: DEMOF_NATIVE_LESSON_ID,
      addressExam: {
        examCode: 'demo-f',
        rowNumber: 2,
        releaseId: REL_DEMOF_LIVE,
        namespace: NS_DEMOF_LIVE,
        contract: DEMOF_CONTRACT,
        visibility: 'live',
      },
    });
    expect(startedDemo.ok).toBe(true);
    expect(observedExamCodes).toContain('demo-f');
  });

  it('writes turns.exam_id on POST /api/tutor for Lesson, Debrief, and Daily Questions, enforces 404 with zero mutations on hidden-course recall (/api/tutor and /api/tutor/stop), and separates STATIC_TOOL_TOKEN_ESTIMATE_CACHE by exam', async () => {
    setServerClock(createFixedClock('2026-12-28T12:00:00.000Z'));
    setPineconeAdapter(createInMemoryPineconeAdapter(MOCK_CHUNKS, { namespace: NS_DEMOF_LIVE }));

    const capturedCalls: CapturedLithosCall[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      fetch: async (_input, init) => {
        capturedCalls.push(parseCapturedLithosBody(init));
        return makeTextSse('Concise exam-aware explanation.');
      },
    });

    const workosUserId = 'wos_212_routes_turns';
    const learner = await upsertLearnerByWorkOsUserId(workosUserId, 'routes@example.com');
    const token = mintTestSessionToken({ workosUserId, email: 'routes@example.com' });
    const headers = {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      Cookie: cookieHeader(token),
    };

    // 1. Lesson turn under ccar-f (single-course ccar-f-only lesson -> NO shared-chat exam-naming sentence!)
    const startedCcarF = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: CCARF_ONLY_LESSON_ID,
      addressExam: {
        examCode: 'ccar-f',
        rowNumber: 1,
        releaseId: REL_CCARF_LIVE,
        namespace: NS_CCARF_LIVE,
        contract: CCARF_CONTRACT,
        visibility: 'live',
      },
    });
    expect(startedCcarF.ok).toBe(true);
    if (!startedCcarF.ok) return;

    const ccarFRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: startedCcarF.context.session.id,
          exam: 'ccar-f',
          logicalTurnId: 'lt_routes_ccarf_lesson',
          messages: [
            { id: 'u_c1', role: 'user', parts: [{ type: 'text', text: 'How do hooks run?' }] },
          ],
        }),
      })
    );
    expect(ccarFRes.status).toBe(200);
    await readSseEvents(ccarFRes);

    const ccarFTurn = await dbQuery<{ exam_id: string }>(
      `SELECT exam_id FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_routes_ccarf_lesson'`,
      [startedCcarF.context.session.id]
    );
    expect(ccarFTurn.rows[0]?.exam_id).toBe('ccar-f');
    // Single-course Architect Foundations Lesson MUST omit the shared-chat exam-naming sentence!
    expect(capturedCalls[0].system).not.toContain(
      "This chat is shared with another exam's course."
    );

    // 2. Lesson turn under demo-f (native demo-f lesson)
    const startedDemo = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: DEMOF_NATIVE_LESSON_ID,
      addressExam: {
        examCode: 'demo-f',
        rowNumber: 2,
        releaseId: REL_DEMOF_LIVE,
        namespace: NS_DEMOF_LIVE,
        contract: DEMOF_CONTRACT,
        visibility: 'live',
      },
    });
    expect(startedDemo.ok).toBe(true);
    if (!startedDemo.ok) return;

    const demoLessonRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: startedDemo.context.session.id,
          exam: 'demo-f',
          logicalTurnId: 'lt_routes_demof_lesson',
          messages: [
            {
              id: 'u_d1',
              role: 'user',
              parts: [{ type: 'text', text: 'Where do system instructions go?' }],
            },
          ],
        }),
      })
    );
    expect(demoLessonRes.status).toBe(200);
    await readSseEvents(demoLessonRes);

    const demoLessonTurn = await dbQuery<{ exam_id: string }>(
      `SELECT exam_id FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_routes_demof_lesson'`,
      [startedDemo.context.session.id]
    );
    expect(demoLessonTurn.rows[0]?.exam_id).toBe('demo-f');
    expect(capturedCalls[1].system).toContain(
      'Exam: Claude Certified Demo – Foundations (DEMO-F v1.0)'
    );
    const demoSearchTool = capturedCalls[1].tools.find((t) => t.function.name === 'search_docs');
    expect(demoSearchTool?.function.description).toContain(
      'Claude Certified Demo – Foundations (DEMO-F v1.0)'
    );
    expect(demoSearchTool?.function.description).toContain('demof-ts-1');

    // STATIC_TOOL_TOKEN_ESTIMATE_CACHE separates ccar-f and demo-f
    const cacheKeys = getStaticToolTokenEstimateCacheKeys();
    expect(cacheKeys).toContain('ccar-f:search_docs');
    expect(cacheKeys).toContain('demo-f:search_docs');
    expect(cacheKeys).toContain('ccar-f:open_simulation_lab');
    expect(cacheKeys).toContain('demo-f:open_simulation_lab');

    // 3. Daily Questions (recall) turn under demo-f (open) -> writes turns.exam_id = 'demo-f'
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await recordLessonFinishedInTx(client, {
        learnerId: learner.id,
        lessonId: DEMOF_NATIVE_LESSON_ID,
        now: new Date('2026-12-20T00:00:00.000Z'),
      });
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const daily = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'demo-f',
      now: new Date('2026-12-28T12:00:00.000Z'),
      examContext: {
        examCode: 'demo-f',
        releaseId: REL_DEMOF_LIVE,
        namespace: NS_DEMOF_LIVE,
      },
    });
    expect(daily).not.toBeNull();
    if (!daily) return;

    const recallRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: daily.sessionId,
          exam: 'demo-f',
          quizQuestionIndex: 0,
          logicalTurnId: 'lt_routes_demof_recall',
          messages: [
            { id: 'u_r1', role: 'user', parts: [{ type: 'text', text: 'Give me a hint.' }] },
          ],
        }),
      })
    );
    expect(recallRes.status).toBe(200);
    await readSseEvents(recallRes);

    const recallTurn = await dbQuery<{ exam_id: string }>(
      `SELECT exam_id FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_routes_demof_recall'`,
      [daily.sessionId]
    );
    expect(recallTurn.rows[0]?.exam_id).toBe('demo-f');
    const recallCall = capturedCalls[capturedCalls.length - 1];
    expect(recallCall.system).toContain(
      'Exam: Claude Certified Demo – Foundations (DEMO-F v1.0)'
    );
    expect(recallCall.system).toContain('Legacy SOAP gateways');
    expect(recallCall.system).not.toContain(DEMOF_CONTRACT.taskStatements[0].title); // pre-answer anti-spoiler!

    // 4. Close demo-f (live_since = NULL) -> BOTH POST /api/tutor and POST /api/tutor/stop return 404 with ZERO DB mutations!
    await setActiveReleaseRow(pool, {
      singletonId: 90,
      examId: 'demo-f',
      releaseId: REL_DEMOF_LIVE,
      namespace: NS_DEMOF_LIVE,
      liveSince: null,
    });
    clearImmutableReleaseCachesForTests(pool);

    const beforeCounts = await dbQuery<{
      turns_count: string;
      messages_count: string;
      session_updated: string;
    }>(
      `SELECT
         (SELECT COUNT(*)::text FROM turns WHERE session_id = $1) AS turns_count,
         (SELECT COUNT(*)::text FROM messages WHERE session_id = $1) AS messages_count,
         (SELECT updated_at::text FROM tutor_sessions WHERE id = $1) AS session_updated`,
      [daily.sessionId]
    );

    const closedTutorRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: daily.sessionId,
          exam: 'demo-f',
          logicalTurnId: 'lt_closed_recall_blocked',
          messages: [
            { id: 'u_r2', role: 'user', parts: [{ type: 'text', text: 'Should be 404.' }] },
          ],
        }),
      })
    );
    expect(closedTutorRes.status).toBe(404);

    const closedStopRes = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: daily.sessionId,
          exam: 'demo-f',
        }),
      })
    );
    expect(closedStopRes.status).toBe(404);

    const afterCounts = await dbQuery<{
      turns_count: string;
      messages_count: string;
      session_updated: string;
    }>(
      `SELECT
         (SELECT COUNT(*)::text FROM turns WHERE session_id = $1) AS turns_count,
         (SELECT COUNT(*)::text FROM messages WHERE session_id = $1) AS messages_count,
         (SELECT updated_at::text FROM tutor_sessions WHERE id = $1) AS session_updated`,
      [daily.sessionId]
    );
    expect(afterCounts.rows[0]).toEqual(beforeCounts.rows[0]);
  });

  it('appends the exact shared-chat exam-naming sentence iff 2+ open Courses share the Lesson, isolates mixed-exam shared chat & compaction, and enforces Part 2 citation filtering across resolveTurnSources, search_docs, source-mark-filter, and all 6 widget tools', async () => {
    setServerClock(createFixedClock('2026-12-28T13:00:00.000Z'));
    setPineconeAdapter(createInMemoryPineconeAdapter(MOCK_CHUNKS, { namespace: NS_DEMOF_LIVE }));

    const workosUserId = 'wos_212_mixed_shared';
    const learner = await upsertLearnerByWorkOsUserId(workosUserId, 'mixed@example.com');
    const token = mintTestSessionToken({ workosUserId, email: 'mixed@example.com' });
    const headers = {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      Cookie: cookieHeader(token),
    };

    // Start Shared Lesson under Home Course (ccar-f)
    const started = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: SHARED_LESSON_ID,
      addressExam: {
        examCode: 'ccar-f',
        rowNumber: 1,
        releaseId: REL_CCARF_LIVE,
        namespace: NS_CCARF_LIVE,
        contract: CCARF_CONTRACT,
        visibility: 'live',
      },
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const sessionId = started.context.session.id;

    // Seed a turnless step_opener_* row + Home Course citations [1] (CCAR-F exam guide, disallowed in demo-f),
    // [2] (agent-sdk/hooks, disallowed in demo-f), and [3] (platform/how-tool-use-works, allowed in demo-f)
    await ensureInitialStepOpenerMessage({
      sessionId,
      beat: started.context.beats[0],
      existingMessages: started.context.messages,
    });
    await dbQuery(`DELETE FROM citations WHERE session_id = $1`, [sessionId]);
    await dbQuery(
      `INSERT INTO citations (
         session_id, citation_index, chunk_id, content_sha256, doc_title, doc_slug, heading_path,
         section_key, citation_url, excerpt, corpus_version, source_stage
       ) VALUES
         ($1, 1, 'exam-guide/ccar-f-v1.2#1-1#000', $5, 'CCA-F Exam Guide v1.2', 'exam-guide/ccar-f-v1.2',
          'Domain 1 > Task Statement 1.1', 'exam-guide/ccar-f-v1.2#1-1', $2,
          'CCA-F Exam Guide Task Statement 1.1 governs agentic loops.', 'cv_c_live', 'preload'),
         ($1, 2, 'agent-sdk/hooks#pre#000', $6, 'Agent SDK Hooks', 'agent-sdk/hooks',
          'Agent SDK > Hooks > PreToolUse', 'agent-sdk/hooks#pre', $3,
          'PreToolUse hooks block disallowed tool calls deterministically.', 'cv_c_live', 'search_docs'),
         ($1, 3, 'platform/how-tool-use-works#loop#000', $7, 'How to Implement Tool Use', 'platform/how-tool-use-works',
          'Tool Use > How tool use works', 'platform/how-tool-use-works#loop', $4,
          'Tool use requests pass clear tool definitions and handle tool_use replies.', 'cv_c_live', 'preload')`,
      [
        sessionId,
        CCARF_GUIDE_URL,
        CCARF_HOOKS_URL,
        SHARED_TOOL_USE_URL,
        sha256('cit_1'),
        sha256('cit_2'),
        sha256('cit_3'),
      ]
    );

    // Seed an existing ccar-f turn + existing stored compaction_summary_json in Neon
    const examATurn = await admitTutorTurn({
      sessionId,
      learnerId: learner.id,
      logicalTurnId: 'lt_mixed_ccarf_1',
      resolvedNamespace: NS_CCARF_LIVE,
      examId: 'ccar-f',
      beatIndex: 0,
      beatId: 'beat_1_loop',
      lessonView: 'step',
    });
    expect(examATurn.admitted).toBe(true);
    if (!examATurn.admitted) return;

    const uExamA = JSON.stringify({
      id: 'usr_ccarf_mixed_1',
      role: 'user',
      parts: [{ type: 'text', text: 'Explain PreToolUse hooks for Architect Foundations.' }],
    });
    const aExamA = JSON.stringify({
      id: 'asst_ccarf_mixed_1',
      role: 'assistant',
      parts: [
        {
          type: 'text',
          text: 'On Architect Foundations, PreToolUse hooks block calls deterministically [1] [2].',
        },
      ],
    });
    const storedSummary: CompactionSummary = {
      version: 3,
      compactedUpToSeq: 2,
      learnerGoals: ['STORED_CCARF_COMPACTION_MUST_NOT_LEAK'],
      misconceptions: ['STORED_CCARF_MISCONCEPTION_MUST_NOT_LEAK'],
      coveredConcepts: ['PreToolUse hooks'],
      nextMove: 'Continue AF',
      beatProgress: { currentBeatIndex: 0, totalBeats: 1, completedBeats: [] },
      updatedAt: '2026-12-27T00:00:00.000Z',
    };
    await startRunningTurnTracking({
      sessionId,
      learnerId: learner.id,
      turnId: examATurn.turn.id,
      expectedGeneration: examATurn.turn.generation,
      userMessageJson: uExamA,
    });
    await finalizeTutorTurnFenced({
      sessionId,
      learnerId: learner.id,
      turnId: examATurn.turn.id,
      logicalTurnId: 'lt_mixed_ccarf_1',
      expectedGeneration: examATurn.turn.generation,
      status: 'completed',
      finishReason: 'stop',
      inputTokens: 120,
      completionTokens: 40,
      cachedTokens: 0,
      userMessageText: uExamA,
      assistantMessageText: aExamA,
      compactionSummary: storedSummary,
    });

    // Turn 1 in Exam B (demo-f) on this shared chat:
    // Step 1: Model calls search_docs (returning demo-f allowed handle-tool-calls -> citation [4])
    // Step 2: Model replies citing BOTH disallowed [1], [2] AND allowed [4]
    const mixedCaptured: CapturedLithosCall[] = [];
    let mixedCallIdx = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      fetch: async (_input, init) => {
        mixedCaptured.push(parseCapturedLithosBody(init));
        mixedCallIdx += 1;
        if (mixedCallIdx === 1) {
          return makeToolCallSse('call_s_demo_1', 'search_docs', {
            query: 'structured tool errors is_error recover cleanly',
          });
        }
        return makeTextSse(
          'On Demo Foundations, return structured tool errors with is_error set to true [4]. Ignore old hooks [1] [2].'
        );
      },
    });

    const mixedRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          exam: 'demo-f',
          logicalTurnId: 'lt_mixed_demof_1',
          messages: [
            {
              id: 'u_demof_mixed_1',
              role: 'user',
              parts: [{ type: 'text', text: 'How should tool errors be returned on Demo Foundations?' }],
            },
          ],
        }),
      })
    );
    expect(mixedRes.status).toBe(200);
    const mixedEvents = await readSseEvents(mixedRes);
    const mixedProse = extractSseText(mixedEvents);

    // 1. Shared-chat exam-naming sentence present because BOTH ccar-f and demo-f are open and share the Lesson!
    expect(mixedCaptured[0].system).toContain(
      "This chat is shared with another exam's course. When you say that something is or isn't on the exam, name the exam: Claude Certified Demo – Foundations."
    );
    expect(mixedCaptured[0].system).toContain(
      'Exam: Claude Certified Demo – Foundations (DEMO-F v1.0)'
    );

    // 2. Mixed-exam model input: stored Exam A compaction summary NEVER read; prior Exam A assistant tagged + [n] stripped; active_exam line present; step_opener_* excluded!
    const step1MessagesJson = JSON.stringify(mixedCaptured[0].messages);
    expect(step1MessagesJson).not.toContain('STORED_CCARF_COMPACTION_MUST_NOT_LEAK');
    expect(step1MessagesJson).not.toContain('STORED_CCARF_MISCONCEPTION_MUST_NOT_LEAK');
    // step_opener_* assistant message row MUST be excluded from modelHistoryRows (roles: user, tagged-assistant, user)
    expect(mixedCaptured[0].messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(step1MessagesJson).toContain(
      '[Earlier reply for Claude Certified Architect – Foundations] On Architect Foundations, PreToolUse hooks block calls deterministically.'
    );
    expect(step1MessagesJson).toContain(
      'active_exam: Claude Certified Demo – Foundations (DEMO-F v1.0)'
    );
    // Disallowed Home citations [1] and [2] MUST NOT enter active turn sources!
    expect(mixedCaptured[0].system).not.toContain('CCA-F Exam Guide v1.2');
    expect(step1MessagesJson).not.toContain('Agent SDK Hooks');

    // 3. Part 2 citation filtering on search_docs: data-citation NEVER re-introduces disallowed [1] or [2]!
    const citationEvents = mixedEvents.filter((e) => e.type === 'data-citation');
    expect(citationEvents.length).toBeGreaterThan(0);
    for (const ev of citationEvents) {
      const citations = ((ev.data as { citations?: CitationRecord[] })?.citations ?? []);
      const slugs = citations.map((c) => c.docSlug);
      expect(slugs).not.toContain('exam-guide/ccar-f-v1.2');
      expect(slugs).not.toContain('agent-sdk/hooks');
    }
    const allEmittedCitationIndices = citationEvents.flatMap((ev) =>
      ((ev.data as { citations?: CitationRecord[] })?.citations ?? []).map((c) => c.index)
    );
    expect(allEmittedCitationIndices).toContain(4);

    // 4. Streaming source-mark-filter strips disallowed [1] & [2] while preserving allowed [4]!
    expect(mixedProse).toContain('[4]');
    expect(mixedProse).not.toContain('[1]');
    expect(mixedProse).not.toContain('[2]');

    // 5. Neon DB integrity: compaction_summary_json UNCHANGED, citations [1] & [2] UNTOUCHED, prior messages UNTOUCHED, turns.exam_id = 'demo-f'!
    const sessionAfter = await dbQuery<{
      compaction_summary_json: string | null;
      compaction_version: number;
    }>(
      `SELECT compaction_summary_json, compaction_version FROM tutor_sessions WHERE id = $1`,
      [sessionId]
    );
    expect(sessionAfter.rows[0]?.compaction_version).toBe(3);
    expect(JSON.parse(sessionAfter.rows[0]?.compaction_summary_json ?? 'null')).toEqual(
      storedSummary
    );

    const neonCitations = await dbQuery<{ citation_index: number; doc_slug: string }>(
      `SELECT citation_index, doc_slug FROM citations WHERE session_id = $1 ORDER BY citation_index ASC`,
      [sessionId]
    );
    expect(neonCitations.rows.map((r) => r.doc_slug)).toContain('exam-guide/ccar-f-v1.2');
    expect(neonCitations.rows.map((r) => r.doc_slug)).toContain('agent-sdk/hooks');
    expect(neonCitations.rows.map((r) => r.doc_slug)).toContain('platform/handle-tool-calls');

    const origMsgInDb = await dbQuery<{ message_text: string }>(
      `SELECT message_text FROM messages WHERE session_id = $1 AND role = 'assistant' AND turn_id IS NOT NULL ORDER BY seq ASC LIMIT 1`,
      [sessionId]
    );
    expect(origMsgInDb.rows[0]?.message_text).toContain('[1] [2]');
    expect(origMsgInDb.rows[0]?.message_text).not.toContain('[Earlier reply for');

    const demoTurnInDb = await dbQuery<{ exam_id: string }>(
      `SELECT exam_id FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_mixed_demof_1'`,
      [sessionId]
    );
    expect(demoTurnInDb.rows[0]?.exam_id).toBe('demo-f');

    // 6. Test ALL 6 widget citation checks under mixed-exam demo-f turn (passing disallowed [1, 2] + allowed [3, 4]):
    // Every widget tool MUST strip [1] & [2] and retain ONLY allowed [3]/[4]!
    let widgetTurnClockOffsetSec = 65;
    const runWidgetTurn = async (params: {
      logicalTurnId: string;
      showAnotherWay?: boolean;
      toolName: string;
      args: Record<string, unknown>;
    }) => {
      widgetTurnClockOffsetSec += 65;
      setServerClock(
        createFixedClock(
          new Date(Date.parse('2026-12-28T13:00:00.000Z') + widgetTurnClockOffsetSec * 1000).toISOString()
        )
      );
      let step = 0;
      setLithosAdapter({
        apiKey: 'test-key',
        fetch: async () => {
          step += 1;
          if (step === 1) {
            return makeToolCallSse(`tc_${params.logicalTurnId}`, params.toolName, params.args);
          }
          return makeTextSse('Try exploring this view.');
        },
      });
      const res = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            sessionId,
            exam: 'demo-f',
            showAnotherWay: params.showAnotherWay ?? false,
            logicalTurnId: params.logicalTurnId,
            messages: [
              {
                id: `u_${params.logicalTurnId}`,
                role: 'user',
                parts: [{ type: 'text', text: 'Show me another way.' }],
              },
            ],
          }),
        })
      );
      expect(res.status).toBe(200);
      return readSseEvents(res);
    };

    const getA2uiSurfaceState = async (surfaceId: string) => {
      const r = await dbQuery<{
        state_json: string;
        public_snapshot_json: string;
        server_secrets_json: string | null;
      }>(
        `SELECT state_json, public_snapshot_json, server_secrets_json FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
        [sessionId, surfaceId]
      );
      expect(r.rows).toHaveLength(1);
      return {
        state: JSON.parse(r.rows[0].state_json) as Record<string, unknown>,
        snapshot: JSON.parse(r.rows[0].public_snapshot_json) as Record<string, unknown>,
        serverSecrets: r.rows[0].server_secrets_json
          ? (JSON.parse(r.rows[0].server_secrets_json) as Record<string, unknown>)
          : null,
      };
    };

    // (a) open_config_inspector
    const cfgEvents = await runWidgetTurn({
      logicalTurnId: 'lt_w_cfg',
      showAnotherWay: true,
      toolName: 'open_config_inspector',
      args: {
        title: 'Tool Error Schema Config',
        configFormat: 'tool_schema_json',
        tabs: [
          {
            id: 'schema',
            label: 'tool-schema.json',
            fileKind: 'tool_schema_json',
            content: JSON.stringify(
              {
                name: 'lookup_order',
                description:
                  'Look up a customer order by order_id and return current fulfillment status and shipping details.',
                input_schema: {
                  type: 'object',
                  properties: {
                    order_id: {
                      type: 'string',
                      description: 'Unique customer order identifier.',
                    },
                  },
                  required: ['order_id'],
                },
              },
              null,
              2
            ),
          },
        ],
        citations: [1, 2, 3, 4],
      },
    });
    const cfgA2ui = cfgEvents.find((e) => e.type === 'data-a2ui')?.data as { surfaceId: string };
    expect(cfgA2ui?.surfaceId).toBeTruthy();
    const cfgRow = await getA2uiSurfaceState(cfgA2ui.surfaceId);
    expect(cfgRow.state.citations).toEqual([3, 4]);

    // (b) patch_widget targeting the config inspector surface with disallowed [1, 2] + allowed [4]
    await runWidgetTurn({
      logicalTurnId: 'lt_w_patch',
      showAnotherWay: false,
      toolName: 'patch_widget',
      args: {
        surfaceId: cfgA2ui.surfaceId,
        tutorAnnotation: 'Check structured tool error handling.',
        citations: [1, 2, 4],
      },
    });
    const patchedCfgRow = await getA2uiSurfaceState(cfgA2ui.surfaceId);
    expect(patchedCfgRow.state.citations).toEqual([4]);

    // Clear extra surfaces on step 1 between widget tests so step cap (2) doesn't block testing all 6 tools
    await dbQuery(`DELETE FROM surfaces WHERE session_id = $1 AND asset_id IS NULL`, [sessionId]);

    // (c) open_architecture_diagram
    const diagEvents = await runWidgetTurn({
      logicalTurnId: 'lt_w_diag',
      showAnotherWay: true,
      toolName: 'open_architecture_diagram',
      args: {
        title: 'Tool Error Return Flow',
        layout: 'dag_tb',
        nodes: [
          { id: 'c', label: 'Client app', role: 'user' },
          { id: 'a', label: 'Claude model', role: 'agent' },
          { id: 't', label: 'Order tool', role: 'tool' },
        ],
        edges: [
          { from: 'c', to: 'a', label: 'User request', kind: 'data' },
          { from: 'a', to: 't', label: 'Invoke tool', kind: 'allow' },
        ],
        citations: [1, 2, 3],
      },
    });
    const diagA2ui = diagEvents.find((e) => e.type === 'data-a2ui')?.data as { surfaceId: string };
    expect(diagA2ui?.surfaceId).toBeTruthy();
    const diagRow = await getA2uiSurfaceState(diagA2ui.surfaceId);
    expect(diagRow.state.citations).toEqual([3]);

    // (d) open_simulation_lab (borrows strictly from active live demo-f release & strips disallowed citations [1, 2])
    const simEvents = await runWidgetTurn({
      logicalTurnId: 'lt_w_sim',
      showAnotherWay: true,
      toolName: 'open_simulation_lab',
      args: {
        archetype: 'agentic_loop',
        citations: [1, 2, 4],
      },
    });
    const simA2ui = simEvents.find((e) => e.type === 'data-a2ui')?.data as {
      surfaceId: string;
      title: string;
    };
    expect(simA2ui?.surfaceId).toBeTruthy();
    expect(simA2ui.title).not.toMatch(/Exam\s+objectives?/i);
    const simRow = await getA2uiSurfaceState(simA2ui.surfaceId);
    expect(simRow.state.citations).toEqual([4]);

    await dbQuery(`DELETE FROM surfaces WHERE session_id = $1 AND asset_id IS NULL`, [sessionId]);

    // (e) open_scenario_walkthrough (strips disallowed [1, 2] from BOTH top-level & per-choice citations)
    const walkEvents = await runWidgetTurn({
      logicalTurnId: 'lt_w_walk',
      showAnotherWay: true,
      toolName: 'open_scenario_walkthrough',
      args: {
        title: 'Tool Error Handling Decision',
        stages: [
          {
            stageId: 'st_1',
            title: 'Malformed order ID',
            promptMarkdown: 'The order lookup tool receives an invalid ID. How should the tool respond?',
            rightChoiceId: 'return_structured_error',
            choices: [
              {
                choiceId: 'return_structured_error',
                label: 'Return is_error true with a clear reason',
                consequenceMarkdown: 'Claude sees the structured error and asks the caller cleanly.',
                riskLevel: 'low',
                citations: [1, 4],
                nextStageId: null,
              },
              {
                choiceId: 'swallow_exception',
                label: 'Return an empty success string',
                consequenceMarkdown: 'Claude assumes the lookup succeeded and invents missing details.',
                riskLevel: 'high',
                citations: [2, 3],
                nextStageId: null,
              },
            ],
          },
        ],
        citations: [1, 2, 3],
      },
    });
    const walkA2ui = walkEvents.find((e) => e.type === 'data-a2ui')?.data as { surfaceId: string };
    expect(walkA2ui?.surfaceId).toBeTruthy();
    const walkRow = await getA2uiSurfaceState(walkA2ui.surfaceId);
    expect(walkRow.state.citations).toEqual([3]);
    const walkStages = walkRow.serverSecrets?.stages as Array<{
      choices: Array<{ choiceId: string; citations?: unknown[] }>;
    }>;
    const rightChoice = walkStages[0].choices.find(
      (c) => c.choiceId === 'return_structured_error'
    );
    const wrongChoice = walkStages[0].choices.find((c) => c.choiceId === 'swallow_exception');
    expect(rightChoice?.citations).toEqual([4]);
    expect(wrongChoice?.citations).toEqual([3]);

    // (f) open_concept_check (strips disallowed [1, 2], uses official Demo Foundations skill title)
    const chkEvents = await runWidgetTurn({
      logicalTurnId: 'lt_w_chk',
      showAnotherWay: true,
      toolName: 'open_concept_check',
      args: {
        prompt: 'Which flag signals a recoverable tool failure to the model?',
        examDomain: 'demof-d3',
        taskStatement: 'demof-ts-3',
        options: [
          { id: 'opt_err', label: 'Set is_error to true with a clear error message' },
          { id: 'opt_ok', label: 'Return an empty string with status ok' },
        ],
        answerKey: 'opt_err',
        rationale: 'Setting is_error to true lets Claude inspect the error and recover cleanly.',
        perOptionRationales: {
          opt_err: 'Explicit structured errors prevent silent hallucination.',
          opt_ok: 'Returning empty success hides the failure from the model.',
        },
        citationIndices: [1, 2, 4],
      },
    });
    const chkA2ui = chkEvents.find((e) => e.type === 'data-a2ui')?.data as {
      surfaceId: string;
      title: string;
    };
    expect(chkA2ui?.surfaceId).toBeTruthy();
    expect(chkA2ui.title).toBe(`Quick check (${DEMOF_CONTRACT.taskStatements[2].title})`);
    expect(chkA2ui.title).not.toContain('demof-ts-3');
    const chkRow = await getA2uiSurfaceState(chkA2ui.surfaceId);
    expect(chkRow.state.citations).toEqual([4]);
    expect(chkRow.serverSecrets?.citationIndices).toEqual([4]);

    // 7. Verify loadActiveReleaseSimulatorAssets borrows strictly from live release (never inactive decoy or other exam)
    const liveDemoSims = await loadActiveReleaseSimulatorAssets(pool, {
      releaseId: REL_DEMOF_LIVE,
      examCode: 'demo-f',
      sanitizeNonHome: true,
    });
    expect(liveDemoSims.map((s) => s.asset_id)).toEqual(['sim_demof_live']);
    expect(liveDemoSims[0].title).not.toMatch(/Exam\s+objectives?/i);
    expect(liveDemoSims[0].scenario_summary).not.toMatch(/Exam\s+objectives?/i);

    const inactiveDemoSims = await loadActiveReleaseSimulatorAssets(pool, {
      releaseId: REL_DEMOF_OLD,
      examCode: 'demo-f',
    });
    expect(inactiveDemoSims).toEqual([]);

    // 8. Close demo-f so ONLY ccar-f is open -> shared-chat exam-naming sentence MUST disappear on ccar-f!
    await setActiveReleaseRow(pool, {
      singletonId: 90,
      examId: 'demo-f',
      releaseId: REL_DEMOF_LIVE,
      namespace: NS_DEMOF_LIVE,
      liveSince: null,
    });
    clearImmutableReleaseCachesForTests(pool);

    const singleOpenCalls: CapturedLithosCall[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      fetch: async (_input, init) => {
        singleOpenCalls.push(parseCapturedLithosBody(init));
        return makeTextSse('Single open course reply.');
      },
    });
    const singleOpenRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          exam: 'ccar-f',
          logicalTurnId: 'lt_single_open_ccarf',
          messages: [
            {
              id: 'u_single_open',
              role: 'user',
              parts: [{ type: 'text', text: 'Summarize this step.' }],
            },
          ],
        }),
      })
    );
    expect(singleOpenRes.status).toBe(200);
    await readSseEvents(singleOpenRes);
    expect(singleOpenCalls[0].system).not.toContain(
      "This chat is shared with another exam's course."
    );
  });

  it('runs scenario-free Mock Exam Debriefs end-to-end on demo-f (omitting Scenario sections, , Scenario N, and load_scenario_misses) while keeping load_scenario_misses on Architect Foundations', async () => {
    setServerClock(createFixedClock('2026-12-28T14:00:00.000Z'));
    setPineconeAdapter(createInMemoryPineconeAdapter(MOCK_CHUNKS, { namespace: NS_DEMOF_LIVE }));

    const workosUserId = 'wos_212_debrief_e2e';
    const learner = await upsertLearnerByWorkOsUserId(workosUserId, 'debrief212@example.com');
    const token = mintTestSessionToken({ workosUserId, email: 'debrief212@example.com' });
    const headers = {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      Cookie: cookieHeader(token),
    };

    const submitFormWithMisses = async (params: {
      formId: string;
      releaseId: string;
      examContext: {
        examCode: 'ccar-f' | 'demo-f';
        releaseId: string;
        namespace: string;
        contract: typeof CCARF_CONTRACT | typeof DEMOF_CONTRACT;
      };
    }) => {
      const started = await startAssessmentAttempt({
        learnerId: learner.id,
        formId: params.formId,
        examContext: params.examContext,
      });
      expect(started.ok).toBe(true);
      if (!started.ok) throw new Error('start failed');

      const rows = await dbQuery<{
        item_position: number;
        correct_option_id: string;
        wrong_option_id: string;
      }>(
        `SELECT ai.item_position,
                ik.correct_option_id,
                (SELECT ao.option_id FROM attempt_options ao
                  WHERE ao.attempt_id = ai.attempt_id
                    AND ao.item_position = ai.item_position
                    AND ao.option_id <> ik.correct_option_id
                  LIMIT 1) AS wrong_option_id
           FROM attempt_items ai
           JOIN item_keys ik
             ON ik.content_release_id = $2
            AND ik.item_id = ai.item_id
          WHERE ai.attempt_id = $1
          ORDER BY ai.item_position ASC`,
        [started.attemptId, params.releaseId]
      );

      // Miss the first 2 questions so debrief has clear misses + preloaded items
      for (let i = 0; i < rows.rows.length; i += 1) {
        const r = rows.rows[i];
        await saveAttemptResponse({
          learnerId: learner.id,
          attemptId: started.attemptId,
          itemPosition: Number(r.item_position),
          selectedOptionId: i < 2 ? r.wrong_option_id : r.correct_option_id,
          flagged: i === 0,
          sequenceRev: 1,
        });
      }
      const sub = await submitAttempt({ learnerId: learner.id, attemptId: started.attemptId });
      expect(sub.ok).toBe(true);
      return started.attemptId;
    };

    // 1. Demo Foundations scenario-free Mock Exam Debrief (8 items, 8 domains, 90-minute timer, 0 scenarios)
    const demoAttemptId = await submitFormWithMisses({
      formId: 'demof-mock-flat-1',
      releaseId: REL_DEMOF_LIVE,
      examContext: {
        examCode: 'demo-f',
        releaseId: REL_DEMOF_LIVE,
        namespace: NS_DEMOF_LIVE,
        contract: DEMOF_CONTRACT,
      },
    });
    const demoDebrief = await startOrResumeDebriefSession({
      learnerId: learner.id,
      attemptId: demoAttemptId,
      examCode: 'demo-f',
    });
    expect(demoDebrief.ok).toBe(true);
    if (!demoDebrief.ok) return;

    // Seed a disallowed ccar-f citation [1] in Neon to verify Debrief hydration Part 2 filter too!
    await dbQuery(
      `INSERT INTO citations (
         session_id, citation_index, chunk_id, content_sha256, doc_title, doc_slug, heading_path,
         section_key, citation_url, excerpt, corpus_version, source_stage
       ) VALUES ($1, 1, 'agent-sdk/hooks#pre#000', $3, 'Agent SDK Hooks', 'agent-sdk/hooks',
                 'Hooks', 'agent-sdk/hooks#pre', $2, 'Disallowed hooks excerpt.', 'cv_c_live', 'preload')
       ON CONFLICT (session_id, citation_index) DO NOTHING`,
      [demoDebrief.context.session.id, CCARF_HOOKS_URL, sha256('debrief_cit_1')]
    );

    const demoDebriefCalls: CapturedLithosCall[] = [];
    let demoDebriefStep = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      fetch: async (_input, init) => {
        demoDebriefCalls.push(parseCapturedLithosBody(init));
        demoDebriefStep += 1;
        if (demoDebriefStep === 1) {
          return makeToolCallSse('tc_load_item_8', 'load_attempt_item', {
            questionNumber: 8,
          });
        }
        return makeTextSse('Let us inspect question 1 first — what made you pick option B?');
      },
    });

    const demoDebriefRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: demoDebrief.context.session.id,
          logicalTurnId: 'lt_debrief_demof_flat',
          messages: [
            {
              id: 'u_debrief_df_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Check question 8 and walk me through my misses.' }],
            },
          ],
        }),
      })
    );
    expect(demoDebriefRes.status).toBe(200);
    const demoDebriefEvents = await readSseEvents(demoDebriefRes);

    const firstDemoDebriefCall = demoDebriefCalls[0];
    const demoToolNames = firstDemoDebriefCall.tools.map((t) => t.function.name);
    expect(demoToolNames).toContain('load_attempt_item');
    expect(demoToolNames).not.toContain('load_scenario_misses');

    expect(firstDemoDebriefCall.system).toContain(
      'Claude Certified Demo – Foundations (DEMO-F v1.0) AI Tutor'
    );
    expect(firstDemoDebriefCall.system).toContain('### 8-Exam Domain Breakdown');
    expect(firstDemoDebriefCall.system).toContain('8-Item Mock Exam Context Budget');
    expect(firstDemoDebriefCall.system).toContain('pass `questionNumber` 1..8');
    expect(firstDemoDebriefCall.system).not.toContain('Scenario Breakdown');
    expect(firstDemoDebriefCall.system).not.toContain('load_scenario_misses');
    expect(firstDemoDebriefCall.system).not.toContain(', Scenario N');
    expect(firstDemoDebriefCall.system).not.toContain('CCA-F');
    expect(firstDemoDebriefCall.system).not.toContain('§17');
    expect(firstDemoDebriefCall.system).not.toContain('Exam objective');
    expect(JSON.stringify(firstDemoDebriefCall.messages)).not.toContain('focused_scenario');

    // Debrief hydration via load_attempt_item filtered out disallowed hooks citation [1]
    for (const ev of demoDebriefEvents.filter((e) => e.type === 'data-citation')) {
      const citations = ((ev.data as { citations?: CitationRecord[] })?.citations ?? []);
      expect(citations.map((c) => c.docSlug)).not.toContain('agent-sdk/hooks');
    }

    const demoDebriefTurn = await dbQuery<{ exam_id: string }>(
      `SELECT exam_id FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_debrief_demof_flat'`,
      [demoDebrief.context.session.id]
    );
    expect(demoDebriefTurn.rows[0]?.exam_id).toBe('demo-f');

    // 2. Architect Foundations 4-Scenario Mock Exam Debrief keeps load_scenario_misses and writes turns.exam_id = 'ccar-f'
    const ccarFAttemptId = await submitFormWithMisses({
      formId: 'ccarf-mock-sc-1',
      releaseId: REL_CCARF_LIVE,
      examContext: {
        examCode: 'ccar-f',
        releaseId: REL_CCARF_LIVE,
        namespace: NS_CCARF_LIVE,
        contract: CCARF_CONTRACT,
      },
    });
    const ccarFDebrief = await startOrResumeDebriefSession({
      learnerId: learner.id,
      attemptId: ccarFAttemptId,
      examCode: 'ccar-f',
    });
    expect(ccarFDebrief.ok).toBe(true);
    if (!ccarFDebrief.ok) return;

    const ccarFDebriefCalls: CapturedLithosCall[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      fetch: async (_input, init) => {
        ccarFDebriefCalls.push(parseCapturedLithosBody(init));
        return makeTextSse('Let us review question 1 — what made you pick option B?');
      },
    });

    const ccarFDebriefRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: ccarFDebrief.context.session.id,
          logicalTurnId: 'lt_debrief_ccarf_sc',
          messages: [
            {
              id: 'u_debrief_cf_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Walk me through what I missed.' }],
            },
          ],
        }),
      })
    );
    expect(ccarFDebriefRes.status).toBe(200);
    await readSseEvents(ccarFDebriefRes);

    const ccarFToolNames = ccarFDebriefCalls[0].tools.map((t) => t.function.name);
    expect(ccarFToolNames).toContain('load_attempt_item');
    expect(ccarFToolNames).toContain('load_scenario_misses');
    expect(ccarFDebriefCalls[0].system).toContain('### 4-Scenario Breakdown');
    expect(ccarFDebriefCalls[0].system).toContain(', Scenario N');

    const ccarFDebriefTurn = await dbQuery<{ exam_id: string }>(
      `SELECT exam_id FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_debrief_ccarf_sc'`,
      [ccarFDebrief.context.session.id]
    );
    expect(ccarFDebriefTurn.rows[0]?.exam_id).toBe('ccar-f');
  });
});
