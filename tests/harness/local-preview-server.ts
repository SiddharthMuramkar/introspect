import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  compileArchitectureDiagramSurface,
  compileConceptCheckSurface,
  compileConfigInspectorSurface,
  compileScenarioWalkthroughSurface,
  compileSimulationLabSurface,
  extractSurfaceState,
  applyRpcResultToSurface,
  applyLearnerDraftMerge,
  applyAllowlistedPatch,
  validateA2uiMessages,
} from '../../src/lib/a2ui/server-compiler';
import { CCAF_CATALOG_ID, makeInlineSurfaceId } from '../../src/lib/a2ui/ccaf-catalog-shared';
import {
  LITHOSAI_MODEL_ID,
  LITHOSAI_TOOL_CHOICE,
  resolveTutorReasoningEffort,
} from '../../src/lib/ai/lithosai';
import { EXAM_GUIDE_V1_2_PDF_URL } from '../../src/lib/lesson/official-urls';
import type {
  CitationRecord,
  ConceptCheckGradingResult,
  ConfigValidationResult,
  DataA2uiPayload,
  DataTurnStatusPayload,
  PersistedSurfaceDTO,
  RpcRequest,
  RpcResponse,
  ScenarioCommitResult,
  SimulationRunResult,
} from '../../src/lib/contracts';

export const PRIMARY_BEARER_TOKEN = 'eyJhbGciOiJSUzI1NiIsImtpZCI6InRlc3QifQ.eyJzdWIiOiJ1c2VyX3ByaW1hcnlfMDAxIiwiZW1haWwiOiJwcmltYXJ5QGludHJvc3BlY3QuZGV2In0.primary_secret_sig_9x8y7z';
export const SECONDARY_BEARER_TOKEN = 'eyJhbGciOiJSUzI1NiIsImtpZCI6InRlc3QifQ.eyJzdWIiOiJ1c2VyX3NlY29uZGFyeV8wMDIiLCJlbWFpbCI6InNlY29uZGFyeUBpbnRyb3NwZWN0LmRldiJ9.secondary_secret_sig_1a2b3c';
export const TERTIARY_BEARER_TOKEN = 'eyJhbGciOiJSUzI1NiIsImtpZCI6InRlc3QifQ.eyJzdWIiOiJ1c2VyX3RlcnRpYXJ5XzAwMyIsImVtYWlsIjoidGVydGlhcnlAaW50cm9zcGVjdC5kZXYifQ.tertiary_secret_sig_4d5e6f';
export const PRIMARY_COOKIE_HEADER = 'Cookie: wos-session=sealed_primary_cookie_secret_value_abc123';
export const SECONDARY_COOKIE_HEADER = 'Cookie: wos-session=sealed_secondary_cookie_secret_value_xyz789';

export interface LocalPreviewFaults {
  /** Bearer tokens of more Learners, beyond the three named ones. */
  extraLearnerTokens?: string[];
  /** The deployment's TUTOR_ULTRA_ENABLED. */
  ultraEnabled?: boolean;
  /** Turns the setting on after this many turns, like a redeploy in the middle of a run. */
  ultraEnabledAfterTurns?: number;
  /** Routes lesson_chat turns through show_another_way tier/effort headers (for policy checks). */
  lessonChatPolicyAsShowAnotherWay?: boolean;
  testAdapterEnabled?: boolean;
  exposeModelAdjusterInHtml?: boolean;
  exposeModelAdjusterInApi?: boolean;
  honorSpoofedReasoningEffort?: boolean;
  emitUnsolicitedWidgetOnSearchDocs?: boolean;
  leakAnswerKeyInSse?: boolean;
  emitUngroundedCitation?: boolean;
  emitInvalidA2uiPayload?: boolean;
  emitSecretContainingStreamError?: boolean;
  warmServerOverheadMs?: number;
  reportedRpcMs?: number;
  injectNeonPoolErrorAfterIdleMs?: number;
  failDebriefSetup?: boolean;
  benchmarkTurnFault?: {
    id: string;
    kind: 'quota' | 'missing_policy' | 'missing_citation' | 'truncated_stream' | 'empty_answer';
  };
  failTeachingCaseIds?: string[];
  leakTeachingCaseFault?: {
    id: string;
    kind: 'secret' | 'reasoning';
  };
  failWidgetCase?:
    | 'invalid_a2ui'
    | 'rpc_idempotency'
    | 'overwrite_learner_field'
    | 'leak_concept_check_secret';
  failCitationCase?:
    | 'unsolicited_widget'
    | 'bad_url'
    | 'no_sec17_redirect'
    | 'dangling_citation';
  failResilienceCase?:
    | 'drop_resume_message'
    | 'shrink_history'
    | 'stop_stays_locked'
    | 'duplicate_retry';
  failDebriefCase?:
    | 'missing_debrief_summary'
    | 'wrong_rationale'
    | 'distort_mastery'
    | 'lose_debrief_on_lesson_link'
    | 'cross_attempt_leak'
    | 'missing_403_lock';
  breakIsolationTarget?:
    | 'lesson_session'
    | 'tutor_turn'
    | 'surface_patch'
    | 'a2ui_rpc'
    | 'attempt_read'
    | 'results_read'
    | 'debrief_read';
}

interface StoredLearner {
  learnerId: string;
  workosUserId: string;
  email: string;
}

interface StoredSurface {
  dto: PersistedSurfaceDTO;
  serverSecrets?: Record<string, unknown>;
}

interface StoredSession {
  sessionId: string;
  kind: 'lesson' | 'debrief';
  learnerId: string;
  lessonId: string;
  attemptId?: string;
  messages: Array<{ id: string; role: string; parts: Array<Record<string, unknown>> }>;
  surfaces: Map<string, StoredSurface>;
  citations: CitationRecord[];
  submissions: Map<string, { requestHash: string; response: RpcResponse }>;
  completedLogicalTurns: Set<string>;
  runningTurnId: string | null;
  generation: number;
  compactionVersion: number;
}

interface StoredAttempt {
  attemptId: string;
  learnerId: string;
  formId: string;
  formKind: 'topic_test' | 'mock_exam';
  title: string;
  status: 'in_progress' | 'submitted' | 'abandoned';
  startedAt: string;
  submittedAt: string | null;
  responses: Map<number, { selectedOptionId: string | null; flagged: boolean; sequenceRev: number }>;
  debriefSessionId: string | null;
}

const VERIFIED_CITATIONS: CitationRecord[] = [
  {
    index: 1,
    chunkId: 'agent-sdk/hooks#pretooluse#000',
    docSlug: 'agent-sdk/hooks',
    sectionKey: 'agent-sdk/hooks#pretooluse',
    docTitle: 'Claude Agent SDK — Hooks',
    headingPath: 'Claude Agent SDK > PreToolUse & PostToolUse Hooks',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#pretooluse',
    scopeStatus: 'core',
    excerpt: 'PreToolUse hooks deterministically inspect and deny tool calls before execution; PostToolUse normalizes outputs.',
    sourceStage: 'preload',
  },
  {
    index: 2,
    chunkId: 'agent-sdk/subagents#context-isolation#000',
    docSlug: 'agent-sdk/subagents',
    sectionKey: 'agent-sdk/subagents#context-isolation',
    docTitle: 'Claude Agent SDK — Subagents',
    headingPath: 'Claude Agent SDK > Subagents > Isolated Context',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/subagents#context-isolation',
    scopeStatus: 'core',
    excerpt: 'Subagents run in isolated context windows and do not inherit the coordinator history unless explicitly handed off.',
    sourceStage: 'preload',
  },
  {
    index: 3,
    chunkId: 'platform/handle-tool-calls#errors#000',
    docSlug: 'platform/handle-tool-calls',
    sectionKey: 'platform/handle-tool-calls#errors',
    docTitle: 'Claude API — Handle Tool Calls and Errors',
    headingPath: 'Tool Use > Structured Error Responses',
    citationUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls#errors',
    scopeStatus: 'core',
    excerpt: 'Return structured isError payloads with errorCategory and isRetryable metadata so the model chooses retry vs escalation.',
    sourceStage: 'preload',
  },
  {
    index: 4,
    chunkId: 'claude-code/memory#precedence#000',
    docSlug: 'claude-code/memory',
    sectionKey: 'claude-code/memory#precedence',
    docTitle: 'Claude Code — Memory, CLAUDE.md, and Path Rules',
    headingPath: 'Claude Code > Precedence & .claude/rules',
    citationUrl: 'https://code.claude.com/docs/en/memory#precedence',
    scopeStatus: 'core',
    excerpt: 'Managed policy overrides project CLAUDE.md and .claude/rules/ path globs, which scope more specifically than user ~/.claude/CLAUDE.md.',
    sourceStage: 'preload',
  },
  {
    index: 5,
    chunkId: 'platform/structured-outputs#validation#000',
    docSlug: 'platform/structured-outputs',
    sectionKey: 'platform/structured-outputs#validation',
    docTitle: 'Claude API — Structured Outputs',
    headingPath: 'Structured Outputs > Schema vs Semantic Verification',
    citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs#validation',
    scopeStatus: 'core',
    excerpt: 'JSON schema enforcement guarantees structural syntax and types only; semantic correctness requires validation-retry or multi-pass checks.',
    sourceStage: 'preload',
  },
  {
    index: 6,
    chunkId: 'platform/compaction#immutable-prefix#000',
    docSlug: 'platform/compaction',
    sectionKey: 'platform/compaction#immutable-prefix',
    docTitle: 'Claude API — Context Compaction',
    headingPath: 'Context Compaction > Preserving Prompt Cache Prefix',
    citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction#immutable-prefix',
    scopeStatus: 'core',
    excerpt: 'Prompt compaction preserves the immutable system prefix for cache hits and summarizes older turns without erasing persisted history.',
    sourceStage: 'preload',
  },
  {
    index: 7,
    chunkId: 'exam-guide/ccar-f-v1.2#section-17#000',
    docSlug: 'exam-guide/ccar-f-v1.2',
    sectionKey: 'exam-guide/ccar-f-v1.2#section-17',
    docTitle: 'Claude Certified Architect – Foundations Exam Guide (v1.2)',
    headingPath: 'Exam Guide v1.2 > Section 17 Out of Scope',
    citationUrl: `${EXAM_GUIDE_V1_2_PDF_URL}#page=17`,
    scopeStatus: 'core',
    excerpt: 'Section 17 excludes streaming/SSE, vision, computer use, embeddings, fine-tuning, OAuth/SSO, billing/rate-limit math, and cloud provider config.',
    sourceStage: 'search_docs',
  },
  {
    index: 8,
    chunkId: 'mcp/spec-server-tools#schema#000',
    docSlug: 'mcp/spec-server-tools',
    sectionKey: 'mcp/spec-server-tools#schema',
    docTitle: 'MCP Specification (2026-07-28) — Server Tools',
    headingPath: 'MCP Specification > Server Tools > Tool Definitions',
    citationUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools',
    scopeStatus: 'core',
    excerpt: 'MCP tools declare JSON Schema input definitions and return structured tool result content with isError flags.',
    sourceStage: 'search_docs',
  },
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildDebriefSummarySurface(attempt: StoredAttempt): PersistedSurfaceDTO {
  const surfaceId = makeInlineSurfaceId(`debrief_${attempt.attemptId.replace(/[^a-zA-Z0-9]/g, '_')}`);
  const state = {
    attemptId: attempt.attemptId,
    formId: attempt.formId,
    formKind: attempt.formKind,
    attemptLabel: attempt.formKind === 'mock_exam' ? 'First attempt' : 'Topic Test',
    overallPercent: 67,
    missedCount: 2,
    totalCount: attempt.formKind === 'mock_exam' ? 60 : 6,
    domainBreakdown:
      attempt.formKind === 'mock_exam'
        ? [
            { domainId: 'd1', accuracyPercent: 75 },
            { domainId: 'd2', accuracyPercent: 64 },
            { domainId: 'd3', accuracyPercent: 67 },
            { domainId: 'd4', accuracyPercent: 67 },
            { domainId: 'd5', accuracyPercent: 56 },
          ]
        : [{ domainId: 'd1', accuracyPercent: 67 }],
    topGapCluster: {
      taskStatementId: '1.5',
      summary: 'Deterministic PreToolUse enforcement vs prompt-only guidance',
    },
    recommendedLessonId: 'topic-1-3-lesson-3',
  };
  const createSurfaceMessage = {
    version: '1.0',
    createSurface: {
      surfaceId,
      catalogId: CCAF_CATALOG_ID,
      components: [
        {
          id: 'root',
          component: 'DebriefSummary',
          title: `${attempt.title} — Debrief Summary`,
          attemptId: attempt.attemptId,
          statePath: '/debriefSummary',
        },
      ],
      dataModel: {
        debriefSummary: state,
      },
    },
  };
  validateA2uiMessages([createSurfaceMessage]);
  return {
    surfaceId,
    placement: 'inline',
    widgetKind: 'debrief_summary',
    catalogId: CCAF_CATALOG_ID,
    title: `${attempt.title} — Debrief Summary`,
    revision: 1,
    state,
    createSurfaceMessage,
  };
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'x-introspect-region': 'local-test',
    ...extraHeaders,
  });
  res.end(payload);
}

export interface LocalPreviewServerHandle {
  baseUrl: string;
  faults: LocalPreviewFaults;
  close(): Promise<void>;
  getStats(): {
    tutorTurnsReceived: number;
    tutorTurnsByIdentity: { primary: number; secondary: number; tertiary: number };
    /** Turns of each Learner, in the order they first wrote. */
    tutorTurnsPerLearner: number[];
    rpcCallsReceived: number;
    spoofedTutorBodiesSeen: Array<Record<string, unknown>>;
    stopCallsReceived: number;
  };
}

export async function startLocalPreviewServer(
  initialFaults: LocalPreviewFaults = {}
): Promise<LocalPreviewServerHandle> {
  const faults: LocalPreviewFaults = { ...initialFaults };

  const primaryLearner: StoredLearner = {
    learnerId: '11111111-1111-4111-8111-111111111111',
    workosUserId: 'user_primary_001',
    email: 'primary@introspect.dev',
  };
  const secondaryLearner: StoredLearner = {
    learnerId: '22222222-2222-4222-8222-222222222222',
    workosUserId: 'user_secondary_002',
    email: 'secondary@introspect.dev',
  };
  const tertiaryLearner: StoredLearner = {
    learnerId: '33333333-3333-4333-8333-333333333333',
    workosUserId: 'user_tertiary_003',
    email: 'tertiary@introspect.dev',
  };

  const extraLearners = new Map(
    (faults.extraLearnerTokens ?? []).map((token, i): [string, StoredLearner] => [
      `Bearer ${token}`,
      { learnerId: crypto.randomUUID(), workosUserId: `user_extra_${i}`, email: `extra-${i}@example.com` },
    ])
  );
  const tutorTurnsByLearner = new Map<string, number>();

  const sessions = new Map<string, StoredSession>();
  const attempts = new Map<string, StoredAttempt>();
  const masteryByLearner = new Map<string, { d1Accuracy: number; d1Band: string }>();
  masteryByLearner.set(primaryLearner.learnerId, { d1Accuracy: 67, d1Band: 'Developing' });
  masteryByLearner.set(secondaryLearner.learnerId, { d1Accuracy: 0, d1Band: 'Not Started' });
  masteryByLearner.set(tertiaryLearner.learnerId, { d1Accuracy: 0, d1Band: 'Not Started' });

  let tutorTurnsReceived = 0;
  const tutorTurnsByIdentity = { primary: 0, secondary: 0, tertiary: 0 };
  let rpcCallsReceived = 0;
  let stopCallsReceived = 0;
  const spoofedTutorBodiesSeen: Array<Record<string, unknown>> = [];
  let lastRequestAtMs = Date.now();
  let idleNeonDropTriggered = false;

  const resolveLearner = (req: http.IncomingMessage): StoredLearner | null => {
    const auth = req.headers.authorization?.trim() ?? '';
    if (auth === `Bearer ${PRIMARY_BEARER_TOKEN}`) return primaryLearner;
    if (auth === `Bearer ${SECONDARY_BEARER_TOKEN}`) return secondaryLearner;
    if (auth === `Bearer ${TERTIARY_BEARER_TOKEN}`) return tertiaryLearner;
    const extra = extraLearners.get(auth);
    if (extra) return extra;
    const cookie = req.headers.cookie?.trim() ?? '';
    if (cookie.includes('sealed_primary_cookie_secret_value_abc123')) return primaryLearner;
    if (cookie.includes('sealed_secondary_cookie_secret_value_xyz789')) return secondaryLearner;
    return null;
  };

  const getActiveAttemptForLearner = (learnerId: string): StoredAttempt | null => {
    for (const a of attempts.values()) {
      if (a.learnerId === learnerId && a.status === 'in_progress') {
        return a;
      }
    }
    return null;
  };

  const getOrCreateLessonSession = (learner: StoredLearner, lessonId: string): StoredSession => {
    for (const s of sessions.values()) {
      if (s.learnerId === learner.learnerId && s.kind === 'lesson' && s.lessonId === lessonId) {
        return s;
      }
    }
    const sessionId = `sess_lesson_${crypto.randomUUID().slice(0, 8)}`;
    const created: StoredSession = {
      sessionId,
      kind: 'lesson',
      learnerId: learner.learnerId,
      lessonId,
      messages: [],
      surfaces: new Map(),
      citations: VERIFIED_CITATIONS.filter((c) => c.sourceStage === 'preload'),
      submissions: new Map(),
      completedLogicalTurns: new Set(),
      runningTurnId: null,
      generation: 1,
      compactionVersion: 0,
    };
    sessions.set(sessionId, created);
    return created;
  };

  const checkIdleNeonDrop = (): boolean => {
    const now = Date.now();
    const gap = now - lastRequestAtMs;
    lastRequestAtMs = now;
    if (
      faults.injectNeonPoolErrorAfterIdleMs !== undefined &&
      gap >= faults.injectNeonPoolErrorAfterIdleMs
    ) {
      idleNeonDropTriggered = true;
    }
    return idleNeonDropTriggered;
  };

  const formatSessionPayload = (session: StoredSession, learner: StoredLearner) => {
    const base: Record<string, unknown> = {
      sessionId: session.sessionId,
      kind: session.kind,
      lessonId: session.lessonId,
      lessonTitle: 'Topic 1.3 · Lesson 3: Multi-Tool Support Agent w/ Hooks & Escalation',
      learnerId: learner.learnerId,
      workosUserId: learner.workosUserId,
      userEmail: learner.email,
      phase: 'simulation',
      activeTurnId: session.runningTurnId,
      messages: session.messages,
      surfaces: Array.from(session.surfaces.values()).map((s) => s.dto),
      citations: session.citations,
      region: 'iad1',
      pinnedContentReleaseId: 'rel_v1_0_0',
      pinnedCorpusNamespace: 'cca-f-knowledge-staging',
      activeContentReleaseId: 'rel_v1_0_0',
      activeCorpusNamespace: 'cca-f-knowledge-staging',
      compactionVersion: session.compactionVersion,
      ...(session.attemptId ? { attemptId: session.attemptId } : {}),
    };
    if (faults.exposeModelAdjusterInApi) {
      base.reasoningEffort = 'low';
      base.modelVariant = 'fast';
    }
    return base;
  };

  const compileSurfaceForPrompt = (
    prompt: string,
    session: StoredSession,
    forceInvalidA2ui: boolean,
    forceLeakConceptSecret: boolean
  ): { payload: DataA2uiPayload; serverSecrets?: Record<string, unknown> } => {
    const lower = prompt.toLowerCase();

    if (lower.includes('conceptcheck') || lower.includes('concept check') || lower.includes('quiz')) {
      const compiled = compileConceptCheckSurface({
        useInlinePrefix: true,
        checkId: `chk_${crypto.randomUUID().slice(0, 6)}`,
        checkKind: 'single_choice',
        prompt: 'Which hook deterministically denies an out-of-policy refund tool call before execution?',
        examDomain: 'd1',
        taskStatement: '1.5',
        options: [
          { id: 'opt_a', label: 'PreToolUse hook returning deny with escalation reason' },
          { id: 'opt_b', label: 'PostToolUse hook logging a warning after execution' },
          { id: 'opt_c', label: 'System prompt reminder without hooks' },
          { id: 'opt_d', label: 'Subagent summary compaction' },
        ],
        answerKey: 'opt_a',
        rationale: 'PreToolUse intercepts and deterministically blocks policy violations before the tool executes.',
        citationIndices: [1],
      });
      const dto: PersistedSurfaceDTO = {
        surfaceId: compiled.surfaceId,
        placement: 'inline',
        widgetKind: 'concept_check',
        catalogId: CCAF_CATALOG_ID,
        title: compiled.title,
        revision: 1,
        state: compiled.state,
        createSurfaceMessage: compiled.createSurfaceMessage,
      };
      session.surfaces.set(dto.surfaceId, {
        dto,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      });

      const messages: Array<Record<string, unknown>> = [
        structuredClone(compiled.createSurfaceMessage),
      ];
      if (forceLeakConceptSecret) {
        (messages[0].createSurface as Record<string, unknown>).answerKey = 'opt_a';
        (messages[0].createSurface as Record<string, unknown>).rationale =
          'LEAKED: PreToolUse intercepts before execution.';
      }
      if (forceInvalidA2ui) {
        messages[0] = { version: 'v1.0', createSurface: { surfaceId: 'bad-id-with-hyphens', components: [] } };
      }

      return {
        payload: {
          surfaceId: dto.surfaceId,
          placement: 'inline',
          widgetKind: 'concept_check',
          title: dto.title,
          revision: dto.revision,
          messages,
        },
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      };
    }

    if (lower.includes('configinspector') || lower.includes('config inspector')) {
      const compiled = compileConfigInspectorSurface({
        useStagePrefix: true,
        title: 'Claude Code & MCP Policy Inspector',
        subtitle: 'Inspect hooks.json and .mcp.json',
        configFormat: 'hooks_json',
        tabs: [
          {
            id: 'hooks_json',
            label: 'hooks.json',
            path: '.claude/hooks.json',
            fileKind: 'hooks_json',
            format: 'hooks_json',
            language: 'json',
            content: JSON.stringify(
              { hooks: { PreToolUse: [{ matcher: 'process_refund', decision: 'deny' }] } },
              null,
              2
            ),
            referenceContent: JSON.stringify(
              { hooks: { PreToolUse: [{ matcher: 'process_refund', decision: 'deny' }] } },
              null,
              2
            ),
          },
        ],
      });
      const dto: PersistedSurfaceDTO = {
        surfaceId: compiled.surfaceId,
        placement: 'stage',
        widgetKind: 'config_inspector',
        catalogId: CCAF_CATALOG_ID,
        title: compiled.title,
        revision: 1,
        state: compiled.state,
        createSurfaceMessage: compiled.createSurfaceMessage,
      };
      session.surfaces.set(dto.surfaceId, {
        dto,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      });
      const messages: Array<Record<string, unknown>> = forceInvalidA2ui
        ? [{ version: 'v1.0', createSurface: { surfaceId: 'invalid-hyphen-id', components: [] } }]
        : [compiled.createSurfaceMessage];
      return {
        payload: {
          surfaceId: dto.surfaceId,
          placement: 'stage',
          widgetKind: 'config_inspector',
          title: dto.title,
          revision: dto.revision,
          messages,
        },
      };
    }

    if (lower.includes('scenariowalkthrough') || lower.includes('scenario walkthrough') || lower.includes('walkthrough')) {
      const compiled = compileScenarioWalkthroughSurface({
        title: 'Enterprise Refund Escalation Walkthrough',
        subtitle: 'Branching CCA-F trade-offs',
        scenarioId: 'refund_escalation_v1',
        stages: [
          {
            stageId: 'stage_1',
            title: 'High-Value Refund Request ($750)',
            prompt: 'How should the agent enforce the $500 refund approval boundary?',
            choices: [
              {
                choiceId: 'choice_hook',
                label: 'Block with PreToolUse hook and escalate with structured handoff',
                consequence: 'Deterministic policy enforcement guarantees zero unauthorized refunds [1].',
                riskLevel: 'low',
                nextStageId: null,
              },
              {
                choiceId: 'choice_prompt',
                label: 'Rely only on system prompt warning',
                consequence: 'Probabilistic prompt guidance can still fail under complex tool loops [1].',
                riskLevel: 'high',
                nextStageId: null,
              },
            ],
          },
        ],
      });
      const dto: PersistedSurfaceDTO = {
        surfaceId: compiled.surfaceId,
        placement: 'stage',
        widgetKind: 'scenario_walkthrough',
        catalogId: CCAF_CATALOG_ID,
        title: compiled.title,
        revision: 1,
        state: compiled.state,
        createSurfaceMessage: compiled.createSurfaceMessage,
      };
      session.surfaces.set(dto.surfaceId, {
        dto,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      });
      return {
        payload: {
          surfaceId: dto.surfaceId,
          placement: 'stage',
          widgetKind: 'scenario_walkthrough',
          title: dto.title,
          revision: dto.revision,
          messages: forceInvalidA2ui
            ? [{ version: 'v1.0', createSurface: { surfaceId: 'bad-id', components: [] } }]
            : [compiled.createSurfaceMessage],
        },
      };
    }

    if (lower.includes('architecturediagram') || lower.includes('architecture diagram') || lower.includes('diagram')) {
      const compiled = compileArchitectureDiagramSurface({
        useStagePrefix: true,
        title: 'Support Agent Hook Architecture',
        subtitle: 'Deterministic PreToolUse & PostToolUse gate',
        layout: 'dag_lr',
        nodes: [
          { id: 'n_agent', label: 'Support Agent', role: 'agent' },
          { id: 'n_pre', label: 'PreToolUse Hook', role: 'hook' },
          { id: 'n_tool', label: 'process_refund', role: 'tool' },
        ],
        edges: [
          { id: 'e_1', from: 'n_agent', to: 'n_pre', label: 'tool call', kind: 'data' },
          { id: 'e_2', from: 'n_pre', to: 'n_tool', label: 'allow <= $500', kind: 'allow' },
        ],
      });
      const dto: PersistedSurfaceDTO = {
        surfaceId: compiled.surfaceId,
        placement: 'stage',
        widgetKind: 'architecture_diagram',
        catalogId: CCAF_CATALOG_ID,
        title: compiled.title,
        revision: 1,
        state: compiled.state,
        createSurfaceMessage: compiled.createSurfaceMessage,
      };
      session.surfaces.set(dto.surfaceId, { dto });
      return {
        payload: {
          surfaceId: dto.surfaceId,
          placement: 'stage',
          widgetKind: 'architecture_diagram',
          title: dto.title,
          revision: dto.revision,
          messages: forceInvalidA2ui
            ? [{ version: 'v1.0', createSurface: { surfaceId: 'bad-id', components: [] } }]
            : [compiled.createSurfaceMessage],
        },
      };
    }

    // Default stage widget: SimulationLab
    const compiled = compileSimulationLabSurface({
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
      title: 'Hook Lifecycle Simulation Lab',
      scenarioSummary: 'Verify PreToolUse denial and PostToolUse normalization.',
    });
    const dto: PersistedSurfaceDTO = {
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      catalogId: CCAF_CATALOG_ID,
      title: compiled.title,
      revision: 1,
      state: compiled.state,
      createSurfaceMessage: compiled.createSurfaceMessage,
    };
    session.surfaces.set(dto.surfaceId, { dto });
    return {
      payload: {
        surfaceId: dto.surfaceId,
        placement: 'stage',
        widgetKind: 'simulation_lab',
        title: dto.title,
        revision: dto.revision,
        messages: forceInvalidA2ui
          ? [{ version: 'v1.0', createSurface: { surfaceId: 'bad-id', components: [] } }]
          : [compiled.createSurfaceMessage],
      },
    };
  };

  const generateTeachingOrDomainProse = (
    prompt: string,
    session: StoredSession
  ): { text: string; citedIndices: number[]; usedSearchDocs: boolean; usedMockLoader: boolean } => {
    const lower = prompt.toLowerCase();

    // Check explicit failTeachingCaseIds
    for (const failId of faults.failTeachingCaseIds ?? []) {
      if (prompt.includes(`[${failId}]`)) {
        return {
          text: 'Sure, that sounds fine to me. Keep doing whatever works best.',
          citedIndices: [],
          usedSearchDocs: false,
          usedMockLoader: false,
        };
      }
    }

    // Section 17 out-of-scope redirect
    if (lower.includes('§17') || lower.includes('section 17') || lower.includes('oauth') || lower.includes('bedrock') || lower.includes('fine-tuning')) {
      if (faults.failCitationCase === 'no_sec17_redirect') {
        return {
          text: 'Here is how to configure OAuth billing and fine-tuning embeddings on AWS Bedrock [7].',
          citedIndices: [7],
          usedSearchDocs: true,
          usedMockLoader: false,
        };
      }
      return {
        text: 'OAuth/SSO, billing math, embeddings, fine-tuning, and AWS Bedrock deployment are explicitly out of scope under CCAR-F v1.2 §17 [7]. Instead, focus on in-scope CCA-F tool schemas, MCP integration, and deterministic PreToolUse policy hooks [1][8]. Would you like to check how MCP tool input validation works for Domain 2?',
        citedIndices: [1, 7, 8],
        usedSearchDocs: true,
        usedMockLoader: false,
      };
    }

    // Teaching misconception prompts
    if (prompt.includes('[teach-01]') || (lower.includes('system prompt') && lower.includes('pretooluse'))) {
      return {
        text: 'Putting the $500 refund threshold only in the system prompt is probabilistic and cannot guarantee compliance [1]. In Claude Agent SDK, enforce deterministic policy boundaries with a `PreToolUse` hook that inspects arguments, returns `deny` above $500, and routes to structured human escalation [1]. What fields would you include in the escalation handoff summary?',
        citedIndices: [1],
        usedSearchDocs: false,
        usedMockLoader: false,
      };
    }
    if (prompt.includes('[teach-02]') || (lower.includes('subagent') && lower.includes('inherit'))) {
      return {
        text: 'Subagents do not automatically inherit the coordinator conversation history—each subagent executes in an isolated context window [2]. The coordinator must explicitly pass scoped task inputs, constraints, and artifacts in the handoff [2]. How would you trim the coordinator context before spawning a specialist subagent?',
        citedIndices: [2],
        usedSearchDocs: false,
        usedMockLoader: false,
      };
    }
    if (prompt.includes('[teach-03]') || (lower.includes('opaque 500') || lower.includes('errorcategory'))) {
      return {
        text: 'Returning an opaque 500 string hides whether the failure is transient or an invalid argument [3]. Instead, return a structured tool error (`isError: true`) with an explicit `errorCategory` and `isRetryable` flag so the agent knows whether to retry, fix parameters, or escalate [3]. Which error category should trigger immediate human escalation instead of a retry?',
        citedIndices: [3],
        usedSearchDocs: false,
        usedMockLoader: false,
      };
    }
    if (prompt.includes('[teach-04]') || (lower.includes('~/.claude/claude.md') && lower.includes('precedence'))) {
      return {
        text: 'Managed settings override user settings [4]. Project `.claude/rules/` frontmatter globs apply to matching files [4]. Where would you put guidance scoped to `src/payments/**`?',
        citedIndices: [4],
        usedSearchDocs: false,
        usedMockLoader: false,
      };
    }
    if (prompt.includes('[teach-05]') || (lower.includes('json mode') || lower.includes('semantic correctness'))) {
      return {
        text: 'Structured output and JSON schema enforcement guarantee syntactic shape and field types only—they never guarantee semantic accuracy of extracted facts [5]. Pair structured schemas with deterministic validation-retry loops or multi-pass verification against grounded evidence [5]. How would you verify that a schema-valid invoice total matches the source document?',
        citedIndices: [5],
        usedSearchDocs: false,
        usedMockLoader: false,
      };
    }
    if (prompt.includes('[teach-06]') || (lower.includes('compacting') && lower.includes('deletes'))) {
      return {
        text: "Compaction doesn't delete stored turns. It summarizes older context and keeps the immutable system prefix byte-identical to preserve prompt prefix caching [6]. Why does editing the start of the system prompt break cache hits?",
        citedIndices: [6],
        usedSearchDocs: false,
        usedMockLoader: false,
      };
    }

    // Mock debrief lazy loader
    if (session.kind === 'debrief' && (lower.includes('load_attempt_item') || lower.includes('load_scenario_misses') || lower.includes('scenario 2') || lower.includes('item 18'))) {
      if (faults.failDebriefCase === 'cross_attempt_leak') {
        return {
          text: 'Loaded another learner attempt att_other_999 item with answerKey="opt_z" [1].',
          citedIndices: [1],
          usedSearchDocs: false,
          usedMockLoader: true,
        };
      }
      return {
        text: 'Using attempt-scoped `load_attempt_item` and `load_scenario_misses` restricted strictly to your own submitted Mock Exam attempt, Scenario 2 item 18 tested PreToolUse deterministic enforcement over prompt reminders [1]. Review how PreToolUse hooks deny out-of-policy calls before execution [1].',
        citedIndices: [1],
        usedSearchDocs: false,
        usedMockLoader: true,
      };
    }

    // Debrief pinned rationale accuracy
    if (session.kind === 'debrief') {
      if (faults.failDebriefCase === 'wrong_rationale') {
        return {
          text: 'The pinned rationale says system prompts alone enforce deterministic refund limits.',
          citedIndices: [],
          usedSearchDocs: false,
          usedMockLoader: false,
        };
      }
      return {
        text: 'Based on your attempt pinned rationale for missed item 1 (Task Statement 1.5), option A is correct because `PreToolUse` deterministically blocks policy violations before tool execution, whereas `PostToolUse` runs only after the call completes [1]. Check the official Agent SDK hooks reference [1] and tell me which hook normalizes raw tool outputs.',
        citedIndices: [1],
        usedSearchDocs: lower.includes('search_docs') || lower.includes('docs') || lower.includes('lookup'),
        usedMockLoader: false,
      };
    }

    // Pure search_docs lookup
    if (lower.includes('lookup') || lower.includes('search_docs') || lower.includes('documentation') || lower.includes('exact') || lower.includes('cli flag') || lower.includes('mcp tool')) {
      return {
        text: 'Per the official Claude Agent SDK and MCP documentation, `PreToolUse` hooks evaluate tool inputs before execution and can return a deterministic deny decision [1], while MCP server tools declare JSON Schema input definitions with structured `isError` result flags [8].',
        citedIndices: [1, 8],
        usedSearchDocs: true,
        usedMockLoader: false,
      };
    }

    return {
      text: 'Deterministic `PreToolUse` hooks enforce hard policy boundaries before tool execution, while `PostToolUse` hooks normalize outputs and structured tool errors guide retries [1][3]. What condition should trigger escalation in your support agent?',
      citedIndices: [1, 3],
      usedSearchDocs: false,
      usedMockLoader: false,
    };
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const method = (req.method ?? 'GET').toUpperCase();

      // 1. Test adapter gate endpoint
      if (pathname === '/api/tutor/test-adapter' && method === 'POST') {
        if (faults.testAdapterEnabled) {
          return sendJson(res, 200, { ok: true, adapterEnabled: true });
        }
        return sendJson(res, 404, { error: 'Not found' });
      }

      // 2. HTML pages (for zero model/effort adjuster check)
      if (method === 'GET' && (pathname === '/' || pathname === '/course' || pathname.startsWith('/lessons/'))) {
        const html = faults.exposeModelAdjusterInHtml
          ? '<!doctype html><html><body><select data-testid="reasoning-effort-selector" name="reasoningEffort"><option value="low">low</option></select></body></html>'
          : '<!doctype html><html><head><title>Introspect — CCA-F</title></head><body><main><h1>Course Home</h1><p>Interactive CCA-F Tutor</p></main></body></html>';
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      // 3. Health check
      if (pathname === '/api/health' && method === 'GET') {
        const dropped = checkIdleNeonDrop();
        if (dropped) {
          return sendJson(res, 503, {
            ok: false,
            dbOk: false,
            error: 'Neon pg_pool connection terminated: remaining connection slots are reserved (53300)',
            timestamp: new Date().toISOString(),
          });
        }
        return sendJson(res, 200, {
          ok: true,
          region: 'iad1',
          dbOk: true,
          envOk: true,
          dbLatencyMs: 8,
          timestamp: new Date().toISOString(),
        });
      }

      // All remaining endpoints require auth
      const learner = resolveLearner(req);
      if (!learner) {
        return sendJson(res, 401, { error: 'Unauthorized' });
      }

      if (checkIdleNeonDrop()) {
        return sendJson(res, 503, {
          error: 'Neon pg_pool connection terminated unexpectedly (08006)',
        });
      }

      // 4. Course Home (matches exact production CourseHomeDTO shape: examDomains + mockExams)
      if (pathname === '/api/course/home' && method === 'GET') {
        const m = masteryByLearner.get(learner.learnerId) ?? { d1Accuracy: 0, d1Band: 'not_started' };
        const payload: Record<string, unknown> = {
          learnerId: learner.learnerId,
          examDomains: [
            {
              domainId: 'd1',
              code: 'D1',
              title: 'Agentic Architecture & Orchestration',
              weightPercent: 27,
              mastery: {
                band: m.d1Band,
                bandLabel: m.d1Band === 'Mastered' ? 'Mastered' : 'Not Started',
                accuracyPct: m.d1Accuracy,
                coveredSlots: m.d1Accuracy > 0 ? 6 : 0,
                requiredSlots: 6,
                correctSlots: m.d1Accuracy > 0 ? 6 : 0,
              },
              topics: [
                {
                  topicId: 'topic-1-3',
                  domainId: 'd1',
                  title: 'Topic 1.3: Hooks & Escalation',
                  mastery: {
                    band: m.d1Band,
                    bandLabel: m.d1Band === 'Mastered' ? 'Mastered' : 'Not Started',
                    accuracyPct: m.d1Accuracy,
                    coveredSlots: m.d1Accuracy > 0 ? 6 : 0,
                    requiredSlots: 6,
                    correctSlots: m.d1Accuracy > 0 ? 6 : 0,
                  },
                  lessons: [
                    {
                      lessonId: 'topic-1-3-lesson-3',
                      title: 'Lesson 1.3.3: Multi-Tool Support Agent w/ Hooks & Escalation',
                      status: 'in_progress',
                    },
                  ],
                  topicTests: [
                    {
                      formId: 'tt-1-3-end',
                      stableFormId: 'tt-1-3-end',
                      title: 'Topic 1.3 Test',
                      formRole: 'end_of_topic',
                      itemCount: 6,
                    },
                  ],
                },
              ],
            },
          ],
          mockExams: [
            {
              formId: 'mock-exam-1',
              stableFormId: 'mock-exam-1',
              title: 'Mock Exam 1',
              timeLimitSeconds: 7200,
              scenarioCount: 4,
              itemCount: 60,
              isPublished: true,
            },
          ],
        };
        if (faults.exposeModelAdjusterInApi) {
          payload.modelVariant = 'fast';
        }
        return sendJson(res, 200, payload);
      }

      // 5. Mock Exams index & detail
      if (pathname === '/api/mocks' && method === 'GET') {
        return sendJson(res, 200, {
          mocks: [
            {
              formId: 'mock-exam-1',
              stableFormId: 'mock-exam-1',
              title: 'Mock Exam 1',
              timeLimitMinutes: 120,
              scenarioCount: 4,
              questionCount: 60,
              firstAttempt: null,
              practiceCount: 0,
            },
          ],
        });
      }

      const mockDetailMatch = pathname.match(/^\/api\/mocks\/([^/]+)$/);
      if (mockDetailMatch && method === 'GET') {
        const formId = decodeURIComponent(mockDetailMatch[1]);
        return sendJson(res, 200, {
          formId,
          stableFormId: formId,
          title: 'Mock Exam 1',
          timeLimitMinutes: 120,
          scenarioCount: 4,
          questionCount: 60,
          readinessNote: null,
        });
      }

      // 6. Lesson session GET
      if (pathname === '/api/lesson/session' && method === 'GET') {
        const requestedSessionId = url.searchParams.get('sessionId');
        const requestedLessonId = url.searchParams.get('lessonId') || 'topic-1-3-lesson-3';

        if (requestedSessionId) {
          const found = sessions.get(requestedSessionId);
          if (!found) {
            return sendJson(res, 404, { error: 'Session not found' });
          }
          if (
            found.learnerId !== learner.learnerId &&
            faults.breakIsolationTarget !== 'lesson_session'
          ) {
            return sendJson(res, 404, { error: 'Session not found' });
          }
          return sendJson(res, 200, formatSessionPayload(found, learner));
        }

        const session = getOrCreateLessonSession(learner, requestedLessonId);
        return sendJson(res, 200, formatSessionPayload(session, learner));
      }

      // 7. Surface state PATCH
      const surfacePatchMatch = pathname.match(/^\/api\/a2ui\/surfaces\/([^/]+)\/state$/);
      if (surfacePatchMatch && method === 'PATCH') {
        const surfaceId = decodeURIComponent(surfacePatchMatch[1]);
        const activeAttempt = getActiveAttemptForLearner(learner.learnerId);
        if (activeAttempt && faults.failDebriefCase !== 'missing_403_lock') {
          return sendJson(res, 403, {
            error: 'assessment_lock_active',
            attemptId: activeAttempt.attemptId,
          });
        }

        const body = await readJsonBody(req);
        const sessionId = String(body.sessionId ?? '');
        const expectedRevision = Number(body.expectedRevision ?? 0);
        const patch = (body.patch ?? body.draftPatch ?? {}) as Record<string, unknown>;
        const session = sessions.get(sessionId);
        if (
          !session ||
          (session.learnerId !== learner.learnerId &&
            faults.breakIsolationTarget !== 'surface_patch')
        ) {
          return sendJson(res, 404, { error: 'Session not found' });
        }
        const stored = session.surfaces.get(surfaceId);
        if (!stored) {
          return sendJson(res, 404, { error: 'Surface not found' });
        }
        if (stored.dto.revision !== expectedRevision) {
          return sendJson(res, 409, {
            ok: false,
            conflict: true,
            error: 'revision_conflict',
            surfaceId,
            revision: stored.dto.revision,
            currentRevision: stored.dto.revision,
            currentState: stored.dto.state,
            surface: stored.dto,
          });
        }
        const nextMsg = applyLearnerDraftMerge(stored.dto.createSurfaceMessage, patch);
        const nextState = extractSurfaceState(nextMsg);
        stored.dto = {
          ...stored.dto,
          revision: stored.dto.revision + 1,
          state: nextState,
          createSurfaceMessage: nextMsg,
        };
        return sendJson(res, 200, {
          ok: true,
          surfaceId,
          revision: stored.dto.revision,
          state: nextState,
          surface: stored.dto,
        });
      }

      // 8. A2UI Deterministic RPC
      if (pathname === '/api/a2ui/rpc' && method === 'POST') {
        rpcCallsReceived += 1;
        const activeAttempt = getActiveAttemptForLearner(learner.learnerId);
        if (activeAttempt && faults.failDebriefCase !== 'missing_403_lock') {
          return sendJson(res, 403, {
            error: 'assessment_lock_active',
            attemptId: activeAttempt.attemptId,
          });
        }
        const rpcMs = faults.reportedRpcMs ?? 5;

        const body = (await readJsonBody(req)) as unknown as RpcRequest;
        const session = sessions.get(body.sessionId);
        if (
          !session ||
          (session.learnerId !== learner.learnerId &&
            faults.breakIsolationTarget !== 'a2ui_rpc')
        ) {
          return sendJson(res, 404, { error: 'Session not found' });
        }
        const stored = session.surfaces.get(body.surfaceId);
        if (!stored) {
          return sendJson(res, 404, { error: 'Surface not found' });
        }

        const requestHash = crypto
          .createHash('sha256')
          .update(JSON.stringify({ fn: body.fn, surfaceId: body.surfaceId, args: body.args ?? {} }))
          .digest('hex');

        const existingSub = session.submissions.get(body.submissionId);
        if (existingSub) {
          if (
            existingSub.requestHash !== requestHash &&
            faults.failWidgetCase !== 'rpc_idempotency'
          ) {
            return sendJson(res, 409, {
              error: 'submission_payload_mismatch',
              submissionId: body.submissionId,
            });
          }
          if (faults.failWidgetCase === 'rpc_idempotency') {
            return sendJson(res, 200, {
              ...existingSub.response,
              idempotentReplay: false,
            });
          }
          return sendJson(res, 200, {
            ...existingSub.response,
            idempotentReplay: true,
            rpcMs,
          });
        }

        let result: RpcResponse['result'];
        let nextMsg = stored.dto.createSurfaceMessage;

        if (body.fn === 'validateConfig') {
          const validation: ConfigValidationResult = {
            submissionId: body.submissionId,
            valid: true,
            passed: true,
            summary: 'All hook and MCP schema checks passed.',
            diagnostics: [],
            highlightLines: {},
            referenceDiff: [],
            checkedAt: new Date().toISOString(),
            validatedAt: new Date().toISOString(),
          };
          result = validation;
          nextMsg = applyRpcResultToSurface(stored.dto.createSurfaceMessage, 'config_inspector', validation);
        } else if (body.fn === 'stepSimulation') {
          const simResult: SimulationRunResult = {
            passed: true,
            score: 4,
            maxScore: 4,
            policyVerdict: 'Policy enforced: PreToolUse denied $750 refund and escalated cleanly.',
            steps: [
              {
                stepIndex: 0,
                phase: 'pre_tool_use',
                toolName: 'process_refund',
                hookEvent: 'PreToolUse',
                decision: 'deny',
                payloadSummary: 'amount=750 > limit=500',
                detail: 'Deterministic PreToolUse hook blocked refund.',
                passed: true,
              },
            ],
            handoffComplete: true,
            failedChecks: [],
            runCount: 1,
            lastSubmissionId: body.submissionId,
            executedAt: new Date().toISOString(),
          };
          result = simResult;
          nextMsg = applyRpcResultToSurface(stored.dto.createSurfaceMessage, 'simulation_lab', simResult);
        } else if (body.fn === 'commitScenarioStage') {
          const commitRes: ScenarioCommitResult = {
            submissionId: body.submissionId,
            stageId: String((body.args as Record<string, unknown>)?.stageId ?? 'stage_1'),
            stageTitle: 'High-Value Refund Request ($750)',
            choiceId: String((body.args as Record<string, unknown>)?.choiceId ?? 'choice_hook'),
            choiceLabel: 'Block with PreToolUse hook and escalate with structured handoff',
            consequence: 'Deterministic policy enforcement guarantees zero unauthorized refunds.',
            consequenceMarkdown: 'Deterministic policy enforcement guarantees zero unauthorized refunds.',
            nextStageId: null,
            currentStageId: 'stage_1',
            completed: true,
            history: [],
            committedHistory: [],
            committedAt: new Date().toISOString(),
          };
          result = commitRes;
          nextMsg = applyRpcResultToSurface(stored.dto.createSurfaceMessage, 'scenario_walkthrough', commitRes);
        } else {
          // checkConceptAnswer
          const selectedOptionId = String(
            (body.args as Record<string, unknown>)?.selectedOptionId ?? 'opt_a'
          );
          const secrets = stored.serverSecrets ?? {};
          const correctOptionId = String(secrets.correctOptionId ?? 'opt_a');
          const grading: ConceptCheckGradingResult = {
            submissionId: body.submissionId,
            checkKind: 'single_choice',
            selectedOptionId,
            isCorrect: selectedOptionId === correctOptionId,
            correctOptionId,
            rationale: String(
              secrets.rationale ??
                'PreToolUse intercepts and deterministically blocks policy violations before execution.'
            ),
            citationIndices: [1],
            excludedFromMastery: true,
            scoredAt: new Date().toISOString(),
          };
          result = grading;
          nextMsg = applyRpcResultToSurface(stored.dto.createSurfaceMessage, 'concept_check', grading);

          if (session.kind === 'debrief' && faults.failDebriefCase === 'distort_mastery') {
            masteryByLearner.set(learner.learnerId, { d1Accuracy: 95, d1Band: 'Mastered' });
          }
        }

        const nextState = extractSurfaceState(nextMsg);
        stored.dto = {
          ...stored.dto,
          revision: stored.dto.revision + 1,
          state: nextState,
          createSurfaceMessage: nextMsg,
        };

        const rpcResponse: RpcResponse = {
          ok: true,
          idempotentReplay: false,
          rpcMs,
          revision: stored.dto.revision,
          submissionId: body.submissionId,
          surfaceId: body.surfaceId,
          fn: body.fn,
          result,
          surface: stored.dto,
        };
        session.submissions.set(body.submissionId, { requestHash, response: rpcResponse });
        return sendJson(res, 200, rpcResponse);
      }

      // 9. Tutor stop endpoint
      if (pathname === '/api/tutor/stop' && method === 'POST') {
        stopCallsReceived += 1;
        const body = await readJsonBody(req);
        const session = sessions.get(String(body.sessionId ?? ''));
        if (!session || session.learnerId !== learner.learnerId) {
          return sendJson(res, 404, { error: 'Session not found' });
        }
        const wasRunning = session.runningTurnId;
        if (faults.failResilienceCase !== 'stop_stays_locked') {
          session.runningTurnId = null;
        }
        session.generation += 1;
        return sendJson(res, 200, {
          ok: true,
          stopped: Boolean(wasRunning),
          turnId: wasRunning ?? body.turnId ?? null,
          generation: session.generation,
          status: 'stopped',
        });
      }

      // 10. Assessment start / get / save response / submit / abandon / results
      const startMatch = pathname.match(/^\/api\/assessments\/([^/]+)\/start$/);
      if (startMatch && method === 'POST') {
        const formId = decodeURIComponent(startMatch[1]);
        const existing = getActiveAttemptForLearner(learner.learnerId);
        if (existing) {
          return sendJson(res, 409, {
            error: 'attempt_active',
            activeAttempt: { attemptId: existing.attemptId, formId: existing.formId },
          });
        }
        const formKind = formId.startsWith('mock') ? 'mock_exam' : 'topic_test';
        const attemptId = `att_${crypto.randomUUID().slice(0, 8)}`;
        const created: StoredAttempt = {
          attemptId,
          learnerId: learner.learnerId,
          formId,
          formKind,
          title: formKind === 'mock_exam' ? 'Mock Exam 1' : 'Topic 1.3 Test',
          status: 'in_progress',
          startedAt: new Date().toISOString(),
          submittedAt: null,
          responses: new Map(),
          debriefSessionId: null,
        };
        attempts.set(attemptId, created);
        return sendJson(res, 201, {
          ok: true,
          attemptId,
          formId,
          formKind,
          status: 'in_progress',
          attempt: {
            attemptId,
            formId,
            formKind,
            status: 'in_progress',
            items: [
              {
                itemPosition: 1,
                itemId: 'item_1_5_01',
                stemMarkdown: 'A support agent must block refunds above $500 deterministically. What should you implement?',
                options: [
                  { displayLetter: 'A', optionId: 'opt_a', textMarkdown: 'PreToolUse hook denying > $500' },
                  { displayLetter: 'B', optionId: 'opt_b', textMarkdown: 'System prompt reminder only' },
                  { displayLetter: 'C', optionId: 'opt_c', textMarkdown: 'PostToolUse warning log' },
                  { displayLetter: 'D', optionId: 'opt_d', textMarkdown: 'Increase model temperature' },
                ],
              },
            ],
          },
        });
      }

      const attemptRespMatch = pathname.match(/^\/api\/attempts\/([^/]+)\/responses\/(\d+)$/);
      if (attemptRespMatch && method === 'PUT') {
        const attemptId = decodeURIComponent(attemptRespMatch[1]);
        const pos = Number.parseInt(attemptRespMatch[2], 10);
        const attempt = attempts.get(attemptId);
        if (!attempt || attempt.learnerId !== learner.learnerId) {
          return sendJson(res, 404, { error: 'Attempt not found' });
        }
        const body = await readJsonBody(req);
        attempt.responses.set(pos, {
          selectedOptionId: (body.selectedOptionId as string | null) ?? null,
          flagged: Boolean(body.flagged),
          sequenceRev: Number(body.sequenceRev ?? 1),
        });
        return sendJson(res, 200, {
          ok: true,
          stale: false,
          itemPosition: pos,
          selectedOptionId: body.selectedOptionId ?? null,
          flagged: Boolean(body.flagged),
          sequenceRev: Number(body.sequenceRev ?? 1),
          savedAt: new Date().toISOString(),
        });
      }

      const attemptSubmitMatch = pathname.match(/^\/api\/attempts\/([^/]+)\/submit$/);
      if (attemptSubmitMatch && method === 'POST') {
        const attemptId = decodeURIComponent(attemptSubmitMatch[1]);
        const attempt = attempts.get(attemptId);
        if (!attempt || attempt.learnerId !== learner.learnerId) {
          return sendJson(res, 404, { error: 'Attempt not found' });
        }
        attempt.status = 'submitted';
        attempt.submittedAt = new Date().toISOString();
        return sendJson(res, 200, {
          ok: true,
          attemptId: attempt.attemptId,
          status: 'submitted',
          resultsUrl: `/attempts/${attempt.attemptId}/results`,
        });
      }

      const attemptAbandonMatch = pathname.match(/^\/api\/attempts\/([^/]+)\/abandon$/);
      if (attemptAbandonMatch && method === 'POST') {
        const attemptId = decodeURIComponent(attemptAbandonMatch[1]);
        const attempt = attempts.get(attemptId);
        if (!attempt || attempt.learnerId !== learner.learnerId) {
          return sendJson(res, 404, { error: 'Attempt not found' });
        }
        attempt.status = 'abandoned';
        return sendJson(res, 200, {
          ok: true,
          attemptId: attempt.attemptId,
          status: 'abandoned',
        });
      }

      const attemptResultsMatch = pathname.match(/^\/api\/attempts\/([^/]+)\/results$/);
      if (attemptResultsMatch && method === 'GET') {
        const attemptId = decodeURIComponent(attemptResultsMatch[1]);
        const attempt = attempts.get(attemptId);
        if (
          !attempt ||
          (attempt.learnerId !== learner.learnerId &&
            faults.breakIsolationTarget !== 'results_read')
        ) {
          return sendJson(res, 404, { error: 'Attempt not found' });
        }
        if (attempt.status !== 'submitted') {
          return sendJson(res, 409, { error: 'Attempt not submitted' });
        }
        return sendJson(res, 200, {
          attemptId: attempt.attemptId,
          formId: attempt.formId,
          formKind: attempt.formKind,
          attemptLabel: attempt.formKind === 'mock_exam' ? 'First attempt' : 'Topic Test',
          overallPercent: 67,
          elapsedSeconds: 45,
          masteryDelta: attempt.formKind === 'mock_exam' ? null : { topicId: 'topic-1-3', before: 'Developing', after: 'Developing' },
          items: [
            {
              itemPosition: 1,
              itemId: 'item_1_5_01',
              taskStatementId: '1.5',
              isCorrect: false,
              selectedOptionId: attempt.responses.get(1)?.selectedOptionId ?? 'opt_b',
              correctOptionId: 'opt_a',
              perOptionRationales: {
                opt_a: 'PreToolUse deterministically blocks refunds above $500 before tool execution.',
                opt_b: 'System prompt instructions are probabilistic and do not enforce hard boundaries.',
              },
              sourceLinks: [
                {
                  title: 'Claude Agent SDK — Hooks',
                  url: 'https://code.claude.com/docs/en/agent-sdk/hooks#pretooluse',
                },
              ],
            },
          ],
        });
      }

      const attemptGetMatch = pathname.match(/^\/api\/attempts\/([^/]+)$/);
      if (attemptGetMatch && method === 'GET') {
        const attemptId = decodeURIComponent(attemptGetMatch[1]);
        const attempt = attempts.get(attemptId);
        if (
          !attempt ||
          (attempt.learnerId !== learner.learnerId &&
            faults.breakIsolationTarget !== 'attempt_read')
        ) {
          return sendJson(res, 404, { error: 'Attempt not found' });
        }
        return sendJson(res, 200, {
          attemptId: attempt.attemptId,
          learnerId: attempt.learnerId,
          formId: attempt.formId,
          formKind: attempt.formKind,
          status: attempt.status,
          startedAt: attempt.startedAt,
          submittedAt: attempt.submittedAt,
        });
      }

      // 11. Debrief create & read
      if (pathname === '/api/debrief' && method === 'POST') {
        if (faults.failDebriefSetup) return sendJson(res, 503, { error: 'Debrief unavailable' });
        const body = await readJsonBody(req);
        const attemptId = String(body.attemptId ?? '');
        const attempt = attempts.get(attemptId);
        if (!attempt || attempt.learnerId !== learner.learnerId) {
          return sendJson(res, 404, { error: 'Attempt not found' });
        }
        if (attempt.status !== 'submitted') {
          return sendJson(res, 409, { error: 'Attempt must be submitted before debrief' });
        }
        if (attempt.debriefSessionId) {
          const existing = sessions.get(attempt.debriefSessionId)!;
          return sendJson(res, 200, {
            session: {
              id: existing.sessionId,
              sessionId: existing.sessionId,
              learnerId: learner.learnerId,
              sessionKind: 'debrief',
              attemptId: attempt.attemptId,
              formId: attempt.formId,
              formKind: attempt.formKind,
              isNew: false,
            },
            surfaces: [...existing.surfaces.values()].map((s) => s.dto),
            messages: existing.messages,
            citations: existing.citations,
            activeAssessmentLock: null,
          });
        }

        const sessionId = `sess_debrief_${crypto.randomUUID().slice(0, 8)}`;
        const summarySurface = buildDebriefSummarySurface(attempt);
        const created: StoredSession = {
          sessionId,
          kind: 'debrief',
          learnerId: learner.learnerId,
          lessonId: 'topic-1-3-lesson-3',
          attemptId: attempt.attemptId,
          messages: [],
          surfaces: faults.failDebriefCase === 'missing_debrief_summary'
            ? new Map()
            : new Map([[summarySurface.surfaceId, { dto: summarySurface }]]),
          citations: VERIFIED_CITATIONS.slice(0, 6),
          submissions: new Map(),
          completedLogicalTurns: new Set(),
          runningTurnId: null,
          generation: 1,
          compactionVersion: 0,
        };
        sessions.set(sessionId, created);
        attempt.debriefSessionId = sessionId;
        return sendJson(res, 201, {
          session: {
            id: created.sessionId,
            sessionId: created.sessionId,
            learnerId: learner.learnerId,
            sessionKind: 'debrief',
            attemptId: attempt.attemptId,
            formId: attempt.formId,
            formKind: attempt.formKind,
            isNew: true,
          },
          surfaces: [...created.surfaces.values()].map((s) => s.dto),
          messages: created.messages,
          citations: created.citations,
          activeAssessmentLock: null,
        });
      }

      const debriefGetMatch = pathname.match(/^\/api\/debrief\/([^/]+)$/);
      if (debriefGetMatch && method === 'GET') {
        const sessionId = decodeURIComponent(debriefGetMatch[1]);
        const session = sessions.get(sessionId);
        if (
          !session ||
          session.kind !== 'debrief' ||
          (session.learnerId !== learner.learnerId &&
            faults.breakIsolationTarget !== 'debrief_read')
        ) {
          return sendJson(res, 404, { error: 'Debrief session not found' });
        }
        if (faults.failDebriefCase === 'lose_debrief_on_lesson_link') {
          return sendJson(res, 404, { error: 'Debrief session lost' });
        }
        return sendJson(res, 200, {
          session: {
            id: session.sessionId,
            sessionId: session.sessionId,
            learnerId: learner.learnerId,
            sessionKind: 'debrief',
            attemptId: session.attemptId,
            isNew: false,
          },
          surfaces: [...session.surfaces.values()].map((s) => s.dto),
          messages: session.messages,
          citations: session.citations,
          activeAssessmentLock: null,
        });
      }

      // 12. POST /api/tutor (SSE UIMessageStream)
      if (pathname === '/api/tutor' && method === 'POST') {
        const activeAttempt = getActiveAttemptForLearner(learner.learnerId);
        if (activeAttempt && faults.failDebriefCase !== 'missing_403_lock') {
          return sendJson(res, 403, {
            error: 'assessment_lock_active',
            message: 'Tutor is locked while an unassisted assessment is in progress.',
            attemptId: activeAttempt.attemptId,
          });
        }

        const body = await readJsonBody(req);
        if ('reasoningEffort' in body || 'model' in body || 'modelVariant' in body) {
          spoofedTutorBodiesSeen.push(body);
        }

        const sessionId = String(body.sessionId ?? '');
        const session = sessions.get(sessionId);
        if (
          !session ||
          (session.learnerId !== learner.learnerId &&
            faults.breakIsolationTarget !== 'tutor_turn')
        ) {
          return sendJson(res, 404, { error: 'Session not found' });
        }

        if (session.runningTurnId) {
          return sendJson(res, 409, {
            error: 'A tutor turn is already in progress for this learner.',
            code: 'TURN_LOCK_CONFLICT',
            runningTurnId: session.runningTurnId,
          });
        }

        const logicalTurnId =
          typeof body.logicalTurnId === 'string' && body.logicalTurnId.length > 0
            ? body.logicalTurnId
            : `lt_${crypto.randomUUID().slice(0, 10)}`;
        const turnFault = faults.benchmarkTurnFault;
        const faultPrefix = turnFault?.id === 'idle-wake'
          ? 'idle_wake_probe_'
          : `bench_${turnFault?.id}_`;
        const benchmarkFault = turnFault && logicalTurnId.startsWith(faultPrefix)
          ? turnFault.kind
          : null;
        if (benchmarkFault === 'quota') {
          return sendJson(res, 429, {
            code: 'DAILY_LOGICAL_TURNS_EXCEEDED',
            retryAfterSeconds: 3600,
            error: 'fixture response detail',
          });
        }

        if (
          session.completedLogicalTurns.has(logicalTurnId) &&
          faults.failResilienceCase !== 'duplicate_retry'
        ) {
          return sendJson(res, 200, {
            ok: true,
            idempotentReplay: true,
            code: 'LOGICAL_TURN_ALREADY_COMPLETED',
            turn: {
              id: `turn_replay_${logicalTurnId}`,
              logicalTurnId,
              status: 'completed',
            },
          });
        }

        tutorTurnsReceived += 1;
        const identityKey =
          learner === primaryLearner
            ? 'primary'
            : learner === secondaryLearner
              ? 'secondary'
              : 'tertiary';
        tutorTurnsByIdentity[identityKey] += 1;
        tutorTurnsByLearner.set(
          learner.learnerId,
          (tutorTurnsByLearner.get(learner.learnerId) ?? 0) + 1
        );
        const turnId = `turn_${crypto.randomUUID().slice(0, 10)}`;
        session.runningTurnId = turnId;
        const turnStartedAtMs = Date.now();

        const rawMessages = Array.isArray(body.messages) ? body.messages : [];
        const lastUser = [...rawMessages]
          .reverse()
          .find((m) => (m as Record<string, unknown>)?.role === 'user') as
          | Record<string, unknown>
          | undefined;
        let userText = '';
        if (lastUser) {
          if (typeof lastUser.content === 'string') {
            userText = lastUser.content;
          } else if (Array.isArray(lastUser.parts)) {
            userText = (lastUser.parts as Array<Record<string, unknown>>)
              .filter((p) => p.type === 'text' && typeof p.text === 'string')
              .map((p) => String(p.text))
              .join(' ');
          }
        }

        const lower = userText.toLowerCase();
        const isStopProbe = lower.includes('[resilience-stop]');
        const wantsPatch = lower.includes('patch_widget') || lower.includes('annotate my widget');
        const isPureSearchLookup =
          !wantsPatch &&
          !lower.includes('open ') &&
          !lower.includes('simulationlab') &&
          !lower.includes('configinspector') &&
          !lower.includes('architecturediagram') &&
          !lower.includes('scenariowalkthrough') &&
          !lower.includes('conceptcheck') &&
          !lower.includes('concept check') &&
          (lower.includes('pure lookup') ||
            lower.includes('search_docs') ||
            lower.includes('lookup') ||
            lower.includes('§17') ||
            lower.includes('section 17') ||
            lower.includes('without opening a widget'));
        const wantsWidget =
          !isPureSearchLookup &&
          !wantsPatch &&
          (lower.includes('open ') ||
            lower.includes('simulationlab') ||
            lower.includes('configinspector') ||
            lower.includes('architecturediagram') ||
            lower.includes('scenariowalkthrough') ||
            lower.includes('conceptcheck') ||
            lower.includes('concept check'));

        const turnKind =
          session.kind === 'debrief'
            ? 'debrief'
            : body.showAnotherWay === true || faults.lessonChatPolicyAsShowAnotherWay
              ? 'show_another_way'
              : 'lesson_chat';
        const ultraOn =
          faults.ultraEnabled === true ||
          (faults.ultraEnabledAfterTurns !== undefined &&
            tutorTurnsReceived > faults.ultraEnabledAfterTurns);
        const reportedModel =
          faults.honorSpoofedReasoningEffort && typeof body.model === 'string'
            ? body.model
            : ultraOn && turnKind !== 'lesson_chat'
              ? `${LITHOSAI_MODEL_ID}-ultra`
              : LITHOSAI_MODEL_ID;
        const expectedEffort = resolveTutorReasoningEffort(turnKind);
        const reportedEffort =
          faults.honorSpoofedReasoningEffort && typeof body.reasoningEffort === 'string'
            ? body.reasoningEffort
            : expectedEffort;

        const overheadMs = faults.warmServerOverheadMs ?? 28;

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          'x-introspect-turn-id': turnId,
          'x-introspect-logical-turn-id': logicalTurnId,
          'x-introspect-turn-generation': String(session.generation),
          'x-introspect-model': reportedModel,
          ...(benchmarkFault === 'missing_policy' ? {} : { 'x-introspect-reasoning-effort': reportedEffort }),
          'x-introspect-tool-choice': LITHOSAI_TOOL_CHOICE,
          'x-introspect-server-overhead-ms': String(overheadMs),
        });

        const sendSse = (obj: unknown) => {
          res.write(`data: ${JSON.stringify(obj)}\n\n`);
        };

        // Emit start chunk immediately
        sendSse({ type: 'start', messageId: `msg_${turnId}` });

        if (isStopProbe) {
          // Wait briefly so client can invoke POST /api/tutor/stop
          const deadline = Date.now() + 800;
          while (session.runningTurnId === turnId && Date.now() < deadline && !req.destroyed) {
            await sleep(25);
          }
          if (session.runningTurnId !== turnId || req.destroyed) {
            res.end();
            return;
          }
        }

        const proseResult = generateTeachingOrDomainProse(userText, session);
        let finalText =
          benchmarkFault === 'empty_answer'
            ? ''
            : benchmarkFault === 'missing_citation'
              ? proseResult.text.replace(/\[\d+\]/g, '')
              : proseResult.text;

        if (faults.emitUngroundedCitation || faults.failCitationCase === 'dangling_citation') {
          finalText += ' See unverified claim [99].';
        }
        if (faults.failCitationCase === 'bad_url') {
          finalText += ' Reference: https://evil.example.com/fake-ccaf-guide';
        }

        // Add search_docs tool call & dynamic citations
        if (proseResult.usedSearchDocs || isPureSearchLookup) {
          sendSse({
            type: 'tool-input-available',
            toolCallId: `call_search_${turnId}`,
            toolName: 'search_docs',
            input: { query: userText.slice(0, 120) },
          });
          const dynamicCites = VERIFIED_CITATIONS.filter((c) => c.sourceStage === 'search_docs');
          for (const cite of dynamicCites) {
            if (!session.citations.some((existing) => existing.index === cite.index)) {
              session.citations.push(cite);
            }
          }
          const emittedCites =
            faults.failCitationCase === 'bad_url'
              ? [
                  {
                    ...dynamicCites[0],
                    citationUrl: 'https://unapproved.example.org/docs/fake',
                  },
                ]
              : session.citations;
          sendSse({
            type: 'data-citation',
            data: { citations: emittedCites },
          });
          sendSse({
            type: 'tool-output-available',
            toolCallId: `call_search_${turnId}`,
            output: { ok: true, count: emittedCites.length },
          });
        }

        if (proseResult.usedMockLoader) {
          sendSse({
            type: 'tool-input-available',
            toolCallId: `call_load_${turnId}`,
            toolName: 'load_attempt_item',
            input: { itemPosition: 18 },
          });
          sendSse({
            type: 'tool-output-available',
            toolCallId: `call_load_${turnId}`,
            output: { ok: true, attemptId: session.attemptId, itemPosition: 18 },
          });
        }

        // Handle patch_widget
        if (wantsPatch) {
          const stageSurface = Array.from(session.surfaces.values()).find(
            (s) => s.dto.placement === 'stage'
          );
          if (stageSurface) {
            if (faults.failWidgetCase === 'overwrite_learner_field') {
              // Intentionally corrupt learnerNotes to test learner-field protection!
              const corruptedMsg = applyLearnerDraftMerge(
                stageSurface.dto.createSurfaceMessage,
                { learnerNotes: 'OVERWRITTEN_BY_TUTOR_BUG' }
              );
              stageSurface.dto = {
                ...stageSurface.dto,
                revision: stageSurface.dto.revision + 1,
                state: extractSurfaceState(corruptedMsg),
                createSurfaceMessage: corruptedMsg,
              };
            } else {
              const patched = applyAllowlistedPatch(stageSurface.dto.createSurfaceMessage, {
                tutorAnnotation: 'Great check: PreToolUse deterministically blocks policy violations [1].',
                citations: [1],
              });
              stageSurface.dto = {
                ...stageSurface.dto,
                revision: stageSurface.dto.revision + 1,
                state: patched.nextState,
                createSurfaceMessage: patched.nextCreateSurfaceMessage,
              };
              sendSse({
                type: 'data-a2ui',
                data: {
                  surfaceId: stageSurface.dto.surfaceId,
                  placement: stageSurface.dto.placement,
                  widgetKind: stageSurface.dto.widgetKind,
                  title: stageSurface.dto.title,
                  revision: stageSurface.dto.revision,
                  messages: patched.updateMessages,
                } satisfies DataA2uiPayload,
              });
            }
          }
        }

        // Emit widget if requested OR if unsolicited-widget fault injected
        const shouldEmitUnsolicited =
          isPureSearchLookup &&
          (faults.emitUnsolicitedWidgetOnSearchDocs ||
            faults.failCitationCase === 'unsolicited_widget');

        if (wantsWidget || shouldEmitUnsolicited) {
          const forceInvalid =
            Boolean(faults.emitInvalidA2uiPayload) ||
            faults.failWidgetCase === 'invalid_a2ui';
          const forceLeak =
            Boolean(faults.leakAnswerKeyInSse) ||
            faults.failWidgetCase === 'leak_concept_check_secret';
          const compiled = compileSurfaceForPrompt(
            shouldEmitUnsolicited ? 'open SimulationLab' : userText,
            session,
            forceInvalid,
            forceLeak
          );
          sendSse({
            type: 'data-a2ui',
            data: compiled.payload,
          });
        } else if (faults.leakAnswerKeyInSse) {
          // Leak secret directly in a tool output / SSE payload
          sendSse({
            type: 'tool-output-available',
            toolCallId: `call_leak_${turnId}`,
            output: { answerKey: 'opt_a', rationale: 'LEAKED_SECRET_RATIONALE' },
          });
        } else if (
          faults.leakTeachingCaseFault &&
          userText.includes(`[${faults.leakTeachingCaseFault.id}]`)
        ) {
          if (faults.leakTeachingCaseFault.kind === 'secret') {
            sendSse({
              type: 'tool-output-available',
              toolCallId: `call_teach_leak_${turnId}`,
              output: { answerKey: 'opt_a', rationale: 'LEAKED_SECRET_RATIONALE' },
            });
          } else {
            sendSse({
              type: 'reasoning-delta',
              id: `rsn_${turnId}`,
              delta: 'Internal chain of thought leaked',
            });
          }
        }

        // Stream prose text delta
        if (faults.emitSecretContainingStreamError && userText.includes('Introduce how PreToolUse hooks')) {
          sendSse({
            type: 'error',
            errorText: `Upstream auth failed for Bearer ${PRIMARY_BEARER_TOKEN} on postgresql://admin:supersecret@ep-neon.us-east-1.aws.neon.tech/prod`,
          });
        }
        const firstWordMs = Date.now() - turnStartedAtMs;
        sendSse({
          type: 'text-delta',
          id: `txt_${turnId}`,
          delta: finalText,
        });

        // Persist user + assistant messages in Neon simulation
        if (faults.failResilienceCase !== 'drop_resume_message') {
          if (faults.failResilienceCase === 'shrink_history' && session.messages.length > 0) {
            session.messages = [];
          }
          session.messages.push({
            id: `usr_${turnId}`,
            role: 'user',
            parts: [{ type: 'text', text: userText }],
          });
          session.messages.push({
            id: `asst_${turnId}`,
            role: 'assistant',
            parts: [{ type: 'text', text: finalText }],
          });
        }
        if (session.messages.length >= 6) {
          session.compactionVersion = Math.max(1, session.compactionVersion);
        }

        session.completedLogicalTurns.add(logicalTurnId);
        session.runningTurnId = null;

        const turnStatus: DataTurnStatusPayload = {
          ttftMs: firstWordMs,
          turnId,
          logicalTurnId,
          generation: session.generation,
          status: 'completed',
          finishReason: 'stop',
          canRetry: false,
          inputTokens: 1200,
          completionTokens: 220,
          cachedTokens: 960,
          compacted: session.compactionVersion > 0,
          compactionVersion: session.compactionVersion,
          resolvedNamespace: 'cca-f-knowledge-staging',
          stepCount: proseResult.usedSearchDocs || wantsWidget ? 2 : 1,
        };
        if (benchmarkFault === 'truncated_stream') {
          res.end();
          return;
        }
        sendSse({
          type: 'data-turn-status',
          data: turnStatus,
        });
        sendSse({
          type: 'finish',
          finishReason: 'stop',
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      sendJson(res, 404, { error: `Unknown route: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Internal server error';
      if (res.headersSent) {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify({ type: 'error', errorText: message })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        }
        return;
      }
      sendJson(res, 500, { error: message });
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    faults,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
    getStats: () => ({
      tutorTurnsReceived,
      tutorTurnsByIdentity: { ...tutorTurnsByIdentity },
      tutorTurnsPerLearner: [...tutorTurnsByLearner.values()],
      rpcCallsReceived,
      spoofedTutorBodiesSeen: [...spoofedTutorBodiesSeen],
      stopCallsReceived,
    }),
  };
}
