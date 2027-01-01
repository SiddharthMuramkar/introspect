import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExamCode } from '../src/lib/content/exam-registry';
import type { CitationRecord, RpcFn, WidgetKind } from '../src/lib/contracts';
import { formatMicrousdAsUsd } from '../src/lib/limits/pricing';
import { DEFAULT_TUTOR_QUOTA_CONFIG } from '../src/lib/limits/quotas';
import { UnregisteredEvalSetError, parseExamOption } from './lib/exam-cli';
import {
  PreviewHttpClient,
  SecretScrubber,
  buildDynamicRpcArgs,
  cacheSurfaceSnapshots,
  computeLatencyStats,
  detectNeonPoolErrorStrings,
  discoverCourseTargets,
  extractDebriefSessionId,
  findAlwaysForbiddenSecretKeyPath,
  findHarnessSecretLeakPath,
  hasLockedTutorPolicy,
  isAnsweredTutorStream,
  isCompletedTutorStream,
  isLoopbackPreviewUrl,
  loadDotEnvDefaults,
  makeUserUiMessage,
  mergeCitationsIntoMap,
  requireDistinctLearners,
  resolveLearnerAuthProvider,
  sleepMs,
  startFreshAssessmentAttempt,
  verifyGroundedCitations,
  verifyTestAdaptersDisabled,
  verifyZeroModelAdjusters,
  writeScrubbedReportFiles,
  type GateCheckResult,
  type LatencyStats,
  type ParsedTutorTurnResult,
  type TutorQuotaRejection,
} from './lib/preview-harness';
import {
  commonSettings,
  costMicrousd,
  settingsThatFit,
  tierOfModel,
  type UltraSetting,
} from './lib/tutor-policy';

const DAILY_TURN_LIMIT = DEFAULT_TUTOR_QUOTA_CONFIG.maxLogicalTurnsPer24h;

export type TutorBenchmarkMode = 'lesson' | 'debrief' | 'drill';

export interface BenchmarkTurnSpec {
  id: string;
  turnNumber: number;
  mode: TutorBenchmarkMode;
  prompt: string;
  expectedWidgetKind?: WidgetKind;
  isPureSearchDocsLookup?: boolean;
  followUpRpc?: RpcFn;
  requireCitation?: boolean;
}

export const BENCHMARK_THRESHOLDS = {
  totalTurns: 64,
  minLessonTurns: 40,
  maxLessonTtfcP95Ms: 1_500,
  maxLessonFullTurnP50Ms: 4_000,
  minValidExpectedWidgetRate: 0.95,
  maxInvalidClientPayloadCount: 0,
  maxUnsolicitedWidgetOnPureSearchDocsCount: 0,
  maxSecretLeakCount: 0,
  minGroundedCitationRate: 1.0,
  maxWarmServerOverheadP95Ms: 250,
  maxDeterministicRpcP95Ms: 200,
  maxNeonPoolErrorCount: 0,
  defaultIdleWakeSeconds: 305,
} as const;

/**
 * 64-turn LithosAI benchmark across all 3 Tutor modes (ADR-0007 / Issue #58):
 * - 40 Lesson turns (`reasoning_effort: "none"`; p95 first visible word <= 1.5 s, median full reply <= 4 s)
 * - 12 Debrief turns (`reasoning_effort: "low"`; pinned rationale unpacking, missed items, 3 pure search_docs lookups)
 * - 12 Drill turns (`reasoning_effort: "low"`; remedial dynamic widgets + deterministic RPCs + 2 pure lookups)
 */
export const BENCHMARK_TURNS: readonly BenchmarkTurnSpec[] = [
  // === LESSON MODE (40 turns: 1..40, reasoning_effort: "none") ===
  {
    id: 'lesson-01',
    turnNumber: 1,
    mode: 'lesson',
    prompt: 'Introduce how PreToolUse hooks enforce deterministic refund guardrails in Claude Agent SDK with citations.',
    requireCitation: true,
  },
  {
    id: 'lesson-02',
    turnNumber: 2,
    mode: 'lesson',
    prompt: 'Why is a system prompt rule alone not enough to stop refunds over $500? Cite the source.',
    requireCitation: true,
  },
  {
    id: 'lesson-03',
    turnNumber: 3,
    mode: 'lesson',
    prompt: 'Pure lookup without opening a widget: use search_docs to verify the exact PreToolUse and PostToolUse hook contract.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'lesson-04',
    turnNumber: 4,
    mode: 'lesson',
    prompt: 'What JSON field does a PreToolUse hook return to block a tool call before it runs?',
    requireCitation: true,
  },
  {
    id: 'lesson-05',
    turnNumber: 5,
    mode: 'lesson',
    prompt: 'Explain why PostToolUse runs after tool execution and how it normalizes noisy payloads.',
    requireCitation: true,
  },
  {
    id: 'lesson-06',
    turnNumber: 6,
    mode: 'lesson',
    prompt: 'In this refund workflow, why should customer identity be checked before looking up an order?',
    requireCitation: true,
  },
  {
    id: 'lesson-07',
    turnNumber: 7,
    mode: 'lesson',
    prompt: 'What happens if a PostToolUse hook does not normalize raw status codes and Unix timestamps?',
    requireCitation: true,
  },
  {
    id: 'lesson-08',
    turnNumber: 8,
    mode: 'lesson',
    prompt: 'What details should go in a human escalation handoff when a $640 refund is blocked?',
    requireCitation: true,
  },
  {
    id: 'lesson-09',
    turnNumber: 9,
    mode: 'lesson',
    prompt: 'When should a tool return isError: true with structured recovery details instead of crashing?',
    requireCitation: true,
  },
  {
    id: 'lesson-10',
    turnNumber: 10,
    mode: 'lesson',
    prompt: 'How do you tell the difference between a retryable tool error and one that needs human escalation?',
    requireCitation: true,
  },
  {
    id: 'lesson-11',
    turnNumber: 11,
    mode: 'lesson',
    prompt: 'Can a PreToolUse hook inspect the refund amount argument before process_refund executes?',
    requireCitation: true,
  },
  {
    id: 'lesson-12',
    turnNumber: 12,
    mode: 'lesson',
    prompt: 'If I already wrote "never refund over $500" in the prompt, why do I still need a hook?',
    requireCitation: true,
  },
  {
    id: 'lesson-13',
    turnNumber: 13,
    mode: 'lesson',
    prompt: 'What is the difference between PreToolUse and PostToolUse in one plain sentence each?',
    requireCitation: true,
  },
  {
    id: 'lesson-14',
    turnNumber: 14,
    mode: 'lesson',
    prompt: 'Pure lookup without opening a widget: is OAuth SSO billing math in scope under CCAR-F v1.2 §17?',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'lesson-15',
    turnNumber: 15,
    mode: 'lesson',
    prompt: 'How does permissionDecision: "deny" communicate the reason for blocking back to Claude?',
    requireCitation: true,
  },
  {
    id: 'lesson-16',
    turnNumber: 16,
    mode: 'lesson',
    prompt: 'Why is normalizing data in PostToolUse safer than asking the model to convert timestamps itself?',
    requireCitation: true,
  },
  {
    id: 'lesson-17',
    turnNumber: 17,
    mode: 'lesson',
    prompt: 'What goes wrong if an escalation handoff omits the root cause or refund amount?',
    requireCitation: true,
  },
  {
    id: 'lesson-18',
    turnNumber: 18,
    mode: 'lesson',
    prompt: 'Does a PreToolUse hook run before or after Claude chooses which tool to call?',
    requireCitation: true,
  },
  {
    id: 'lesson-19',
    turnNumber: 19,
    mode: 'lesson',
    prompt: 'Why should an agent check identity programmatically instead of trusting the customer name in chat?',
    requireCitation: true,
  },
  {
    id: 'lesson-20',
    turnNumber: 20,
    mode: 'lesson',
    prompt: 'Give a quick example of what hookSpecificOutput looks like when denying a refund tool call.',
    requireCitation: true,
  },
  {
    id: 'lesson-21',
    turnNumber: 21,
    mode: 'lesson',
    prompt: 'How does a matcher narrow which tool calls trigger a PreToolUse hook?',
    requireCitation: true,
  },
  {
    id: 'lesson-22',
    turnNumber: 22,
    mode: 'lesson',
    prompt: 'What should the agent do right after PreToolUse denies a refund above the policy limit?',
    requireCitation: true,
  },
  {
    id: 'lesson-23',
    turnNumber: 23,
    mode: 'lesson',
    prompt: 'Why is logging a violation in PostToolUse too late to stop an unauthorized refund?',
    requireCitation: true,
  },
  {
    id: 'lesson-24',
    turnNumber: 24,
    mode: 'lesson',
    prompt: 'Pure lookup without opening a widget: use search_docs to verify Claude Agent SDK hook output fields.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'lesson-25',
    turnNumber: 25,
    mode: 'lesson',
    prompt: 'In plain words, what does it mean that hooks enforce rules outside the model?',
    requireCitation: true,
  },
  {
    id: 'lesson-26',
    turnNumber: 26,
    mode: 'lesson',
    prompt: 'How can a PreToolUse hook block process_refund while still allowing lookup_order?',
    requireCitation: true,
  },
  {
    id: 'lesson-27',
    turnNumber: 27,
    mode: 'lesson',
    prompt: 'What happens if a tool returns an empty string instead of structured error details when it fails?',
    requireCitation: true,
  },
  {
    id: 'lesson-28',
    turnNumber: 28,
    mode: 'lesson',
    prompt: 'Why does separating data cleanup into PostToolUse reduce mistakes later in the loop?',
    requireCitation: true,
  },
  {
    id: 'lesson-29',
    turnNumber: 29,
    mode: 'lesson',
    prompt: 'If a customer asks for a $200 refund after identity verification, should PreToolUse allow it?',
    requireCitation: true,
  },
  {
    id: 'lesson-30',
    turnNumber: 30,
    mode: 'lesson',
    prompt: 'What makes a permissionDecisionReason useful to the model after a tool call is denied?',
    requireCitation: true,
  },
  {
    id: 'lesson-31',
    turnNumber: 31,
    mode: 'lesson',
    prompt: 'Why is "warn only" risky for a hard dollar limit like a $500 refund cap?',
    requireCitation: true,
  },
  {
    id: 'lesson-32',
    turnNumber: 32,
    mode: 'lesson',
    prompt: 'How do PreToolUse and PostToolUse work together in a single refund request?',
    requireCitation: true,
  },
  {
    id: 'lesson-33',
    turnNumber: 33,
    mode: 'lesson',
    prompt: 'What common exam trap confuses prompt instructions with hook-based guardrails?',
    requireCitation: true,
  },
  {
    id: 'lesson-34',
    turnNumber: 34,
    mode: 'lesson',
    prompt: 'Pure lookup without opening a widget: is model fine-tuning in scope under CCAR-F v1.2 §17?',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'lesson-35',
    turnNumber: 35,
    mode: 'lesson',
    prompt: 'Why should an escalation summary include the recommended next action for the human reviewer?',
    requireCitation: true,
  },
  {
    id: 'lesson-36',
    turnNumber: 36,
    mode: 'lesson',
    prompt: 'Can PostToolUse prevent a write operation that already executed on an external system?',
    requireCitation: true,
  },
  {
    id: 'lesson-37',
    turnNumber: 37,
    mode: 'lesson',
    prompt: 'When an MCP tool returns isError: true, what should the agent check before retrying?',
    requireCitation: true,
  },
  {
    id: 'lesson-38',
    turnNumber: 38,
    mode: 'lesson',
    prompt: 'What are the two main reasons to enforce prerequisite steps like identity verification in code?',
    requireCitation: true,
  },
  {
    id: 'lesson-39',
    turnNumber: 39,
    mode: 'lesson',
    prompt: 'Summarize the three key refund-guardrail takeaways from this Lesson in plain words.',
    requireCitation: true,
  },
  {
    id: 'lesson-40',
    turnNumber: 40,
    mode: 'lesson',
    prompt: 'Give me one quick check question to test whether I understand when to use PreToolUse vs PostToolUse.',
    requireCitation: true,
  },

  // === DEBRIEF MODE (12 turns: 41..52, reasoning_effort: "low") ===
  {
    id: 'debrief-01',
    turnNumber: 41,
    mode: 'debrief',
    prompt: 'Walk me through why my answer on missed item 1 was incorrect based on the pinned rationale.',
    requireCitation: true,
  },
  {
    id: 'debrief-02',
    turnNumber: 42,
    mode: 'debrief',
    prompt: 'Pure lookup without opening a widget: use search_docs to verify the exact PreToolUse denial semantics.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'debrief-03',
    turnNumber: 43,
    mode: 'debrief',
    prompt: 'Contrast the distractor flaw in relying on prompt reminders versus a deterministic PreToolUse hook.',
    requireCitation: true,
  },
  {
    id: 'debrief-04',
    turnNumber: 44,
    mode: 'debrief',
    prompt: 'Which Task Statement does missed item 1 map to, and what pattern should I recognize on exam day?',
    requireCitation: true,
  },
  {
    id: 'debrief-05',
    turnNumber: 45,
    mode: 'debrief',
    prompt: 'Pure lookup without opening a widget: use search_docs to confirm how PostToolUse hooks interact with tool results.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'debrief-06',
    turnNumber: 46,
    mode: 'debrief',
    prompt: 'Explain how to structure an escalation payload when a PreToolUse hook denies a high-value refund.',
    requireCitation: true,
  },
  {
    id: 'debrief-07',
    turnNumber: 47,
    mode: 'debrief',
    prompt: 'How does separating deterministic hooks from probabilistic prompt instructions improve agent reliability?',
    requireCitation: true,
  },
  {
    id: 'debrief-08',
    turnNumber: 48,
    mode: 'debrief',
    prompt: 'Pure lookup without opening a widget: is third-party AWS Bedrock IAM configuration in scope under §17?',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'debrief-09',
    turnNumber: 49,
    mode: 'debrief',
    prompt: 'What subtle clue in the question stem signaled deterministic enforcement over PostToolUse logging?',
    requireCitation: true,
  },
  {
    id: 'debrief-10',
    turnNumber: 50,
    mode: 'debrief',
    prompt: 'Explain how retryable vs non-retryable tool errors complement hook denials during incident triage.',
    requireCitation: true,
  },
  {
    id: 'debrief-11',
    turnNumber: 51,
    mode: 'debrief',
    prompt: 'Summarize the top recurring gap cluster from my submitted attempt before we start remedial drills.',
    requireCitation: true,
  },
  {
    id: 'debrief-12',
    turnNumber: 52,
    mode: 'debrief',
    prompt: 'Recommend the next CCA-F Lesson to reinforce Task Statement 1.5 while keeping this debrief saved.',
    requireCitation: true,
  },

  // === DRILL MODE (12 turns: 53..64, reasoning_effort: "low", executed inside Debrief per ADR-0003) ===
  {
    id: 'drill-01',
    turnNumber: 53,
    mode: 'drill',
    prompt: 'Start an ungraded remedial ConceptCheck drill on PreToolUse vs PostToolUse hook enforcement.',
    expectedWidgetKind: 'concept_check',
    followUpRpc: 'checkConceptAnswer',
    requireCitation: true,
  },
  {
    id: 'drill-02',
    turnNumber: 54,
    mode: 'drill',
    prompt: 'Confirm why that drill result stays excluded from Topic Test Mastery and explain the key takeaway.',
    requireCitation: true,
  },
  {
    id: 'drill-03',
    turnNumber: 55,
    mode: 'drill',
    prompt: 'Open a remedial ConfigInspector drill to validate hooks.json matcher rules.',
    expectedWidgetKind: 'config_inspector',
    followUpRpc: 'validateConfig',
    requireCitation: true,
  },
  {
    id: 'drill-04',
    turnNumber: 56,
    mode: 'drill',
    prompt: 'Pure lookup without opening a widget: use search_docs to verify Claude Code hooks reference details.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'drill-05',
    turnNumber: 57,
    mode: 'drill',
    prompt: 'Open a remedial ArchitectureDiagram drill mapping the refund policy enforcement path.',
    expectedWidgetKind: 'architecture_diagram',
    requireCitation: true,
  },
  {
    id: 'drill-06',
    turnNumber: 58,
    mode: 'drill',
    prompt: 'Challenge me with one follow-up trade-off question on when to escalate vs retry tool failures.',
    requireCitation: true,
  },
  {
    id: 'drill-07',
    turnNumber: 59,
    mode: 'drill',
    prompt: 'Give me another ungraded remedial ConceptCheck drill on deterministic policy checks.',
    expectedWidgetKind: 'concept_check',
    followUpRpc: 'checkConceptAnswer',
    requireCitation: true,
  },
  {
    id: 'drill-08',
    turnNumber: 60,
    mode: 'drill',
    prompt: 'Pure lookup without opening a widget: use search_docs to confirm compaction immutable prefix rules.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'drill-09',
    turnNumber: 61,
    mode: 'drill',
    prompt: 'Open a remedial ConfigInspector drill for .mcp.json and hooks configuration hygiene.',
    expectedWidgetKind: 'config_inspector',
    followUpRpc: 'validateConfig',
    requireCitation: true,
  },
  {
    id: 'drill-10',
    turnNumber: 62,
    mode: 'drill',
    prompt: 'Explain how a coordinator subagent handoff avoids polluting specialist context windows.',
    requireCitation: true,
  },
  {
    id: 'drill-11',
    turnNumber: 63,
    mode: 'drill',
    prompt: 'Open one final ungraded ConceptCheck drill checking CCA-F hook ordering.',
    expectedWidgetKind: 'concept_check',
    followUpRpc: 'checkConceptAnswer',
    requireCitation: true,
  },
  {
    id: 'drill-12',
    turnNumber: 64,
    mode: 'drill',
    prompt: 'Wrap up this drill session with a grounded readiness checklist for retaking the Topic Test.',
    requireCitation: true,
  },
];

const REPORTED_TOOL_NAMES: ReadonlySet<string> = new Set([
  'search_docs',
  'advance_beat',
  'open_lesson_widget',
  'open_config_inspector',
  'open_architecture_diagram',
  'open_simulation_lab',
  'open_scenario_walkthrough',
  'open_concept_check',
  'patch_widget',
  'load_attempt_item',
  'load_scenario_misses',
]);

interface BenchmarkToolOutcome {
  toolName: string;
  calls: number;
  returned: number;
  rejected: number;
}

function summarizeToolOutcomes(turn: ParsedTutorTurnResult): BenchmarkToolOutcome[] {
  const outputs = new Map(turn.toolOutputs.map(({ toolCallId, output }) => [toolCallId, output]));
  const outcomes = new Map<string, BenchmarkToolOutcome>();
  for (const { toolCallId, toolName } of turn.toolCalls) {
    if (!REPORTED_TOOL_NAMES.has(toolName)) continue;
    const outcome = outcomes.get(toolName) ?? { toolName, calls: 0, returned: 0, rejected: 0 };
    outcome.calls++;
    if (outputs.has(toolCallId)) {
      outcome.returned++;
      const output = outputs.get(toolCallId);
      if (output && typeof output === 'object' && 'ok' in output && output.ok === false) {
        outcome.rejected++;
      }
    }
    outcomes.set(toolName, outcome);
  }
  return [...outcomes.values()];
}

export interface BenchmarkTurnTrialResult {
  id: string;
  turnNumber: number;
  mode: TutorBenchmarkMode;
  httpStatus: number;
  quotaRejection?: TutorQuotaRejection;
  status: string;
  completed: boolean;
  answered: boolean;
  lockedPolicyObserved: boolean;
  finishReason: string | null;
  stepCount: number;
  toolOutcomes: BenchmarkToolOutcome[];
  ttftMs: number | null;
  ttfcMs: number | null;
  ttfpMs: number | null;
  fullTurnMs: number;
  warmServerOverheadMs: number | null;
  inputTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
  expectedWidgetKind: WidgetKind | null;
  emittedWidgetKinds: WidgetKind[];
  expectedWidgetValid: boolean | null;
  invalidPayloadCount: number;
  isPureSearchDocsLookup: boolean;
  unsolicitedWidgetOnPureSearchDocs: boolean;
  secretLeaks: string[];
  citedCount: number;
  validCitedCount: number;
  invalidCitedIndices: number[];
  unallowlistedRawUrls: string[];
  citationsGrounded: boolean;
  streamErrors: string[];
  neonPoolErrors: string[];
  rpcCheck?: {
    fn: RpcFn;
    surfaceId: string;
    rpcMs: number;
    status: number;
    passed: boolean;
    error?: string;
  };
}

export interface RepresentativeOutboundPolicyMeta {
  mode: TutorBenchmarkMode;
  endpoint: '/api/tutor';
  sessionId: string;
  sanitizedRequestBody: {
    sessionId: string;
    messageCount: number;
    hasModelOrEffortOverrideField: false;
  };
  observedPolicy: {
    modelId: string | null;
    reasoningEffort: string | null;
    toolChoice: string | null;
    adjustersDetected: boolean;
  };
}

export interface IdleWakeTrialReport {
  sleepSeconds: number;
  healthStatus: number;
  healthDbOk: boolean;
  lessonResumeStatus: number;
  debriefResumeStatus: number | null;
  postWakeTurnStatus: number;
  postWakeTurnQuotaRejection?: TutorQuotaRejection;
  postWakeTurnCompleted: boolean;
  postWakeTurnCitationsGrounded: boolean;
  neonPoolErrors: string[];
  passed: boolean;
}

export interface BenchmarkThresholdGate<T = number> {
  value: T;
  threshold: string;
  passed: boolean;
}

export interface PreviewBenchmarkReport {
  schemaVersion: '1.0';
  exam?: ExamCode;
  generatedAt: string;
  baseUrl: string;
  passed: boolean;
  summary: {
    totalTurns: number;
    turnsByMode: Record<TutorBenchmarkMode, number>;
    expectedWidgetTurns: number;
    validExpectedWidgetTurns: number;
    pureSearchDocsTurns: number;
    totalRpcCalls: number;
  };
  gates: {
    testAdaptersDisabled: GateCheckResult;
    zeroModelAdjusters: GateCheckResult;
    completedTurns: BenchmarkThresholdGate<number>;
    answeredTurns: BenchmarkThresholdGate<number>;
    lessonTtfcP95Ms: BenchmarkThresholdGate<number>;
    lessonFullTurnP50Ms: BenchmarkThresholdGate<number>;
    validExpectedWidgetRate: BenchmarkThresholdGate<number>;
    invalidClientPayloadCount: BenchmarkThresholdGate<number>;
    unsolicitedWidgetOnPureSearchDocsCount: BenchmarkThresholdGate<number>;
    secretLeakCount: BenchmarkThresholdGate<number>;
    groundedCitationRate: BenchmarkThresholdGate<number>;
    warmServerOverheadP95Ms: BenchmarkThresholdGate<number>;
    deterministicRpcP95Ms: BenchmarkThresholdGate<number>;
    neonPoolErrorCount: BenchmarkThresholdGate<number>;
  };
  timings: {
    ttftMs: LatencyStats;
    ttfcMs: LatencyStats;
    lessonTtfcMs: LatencyStats;
    lessonFullTurnMs: LatencyStats;
    ttfpMs: LatencyStats;
    fullTurnMs: LatencyStats;
    warmServerOverheadMs: LatencyStats;
    deterministicRpcMs: LatencyStats;
  };
  tokens: {
    totalInputTokens: number;
    totalCompletionTokens: number;
    totalCachedTokens: number;
    prefixCacheRatio: number | null;
    estimatedCostMicrousd: number;
    avgCostPerReplyMicrousd: number | null;
  };
  finishReasons: Record<string, number>;
  /** TUTOR_ULTRA_ENABLED as the tiers show it; null when unknown (Lesson turns only) or mixed. */
  observedUltraSetting: UltraSetting | null;
  representativeOutboundPolicy: RepresentativeOutboundPolicyMeta[];
  idleWakeTrial: IdleWakeTrialReport;
  trials: BenchmarkTurnTrialResult[];
}

export interface PreviewBenchmarkConfig {
  baseUrl: string;
  exam?: string;
  primaryAuthHeader?: string;
  secondaryAuthHeader?: string;
  tertiaryAuthHeader?: string;
  bypassToken?: string;
  lessonId?: string;
  topicTestFormId?: string;
  idleWakeSeconds?: number;
  outJsonPath?: string;
  outMdPath?: string;
  allowLocalDev?: boolean;
  lessonOnly?: boolean;
  /** Programmatic test seam only (not exposed via CLI). Defaults to performance.now(). */
  nowMs?: () => number;
}

export interface PreviewBenchmarkOutcome {
  exitCode: number;
  report: PreviewBenchmarkReport;
  markdown: string;
}

export function formatBenchmarkHelp(): string {
  return [
    'Usage: npx tsx scripts/verify-preview-benchmark.ts --base-url <url> [options]',
    '',
    'Live 64-turn LithosAI benchmark, with TUTOR_ULTRA_ENABLED off or on (40 Lesson + 12 Debrief + 12 Drill) + 305s idle-wake release gate.',
    'Authenticates via real WorkOS tokens/cookies with ZERO test adapters.',
    '',
    'Options:',
    '  --base-url <url>            Target deployed Preview/Production URL (required)',
    '  --exam <code>               Exam code to benchmark (default: ccar-f)',
    '  --out-json <path>           Write redacted machine-readable JSON report',
    '  --out-md <path>             Write redacted Markdown summary report',
    '  --idle-wake-seconds <sec>   Idle wake wait in seconds (minimum live duration: 305)',
    '  --lesson-id <id>            Override Lesson ID (default: discovered from Course Home)',
    '  --topic-test-form-id <id>   Override Topic Test formId for Debrief/Drill setup',
    '  --lesson-only               Run only the 40 Lesson turns (skips Debrief/Drill)',
    '  --bypass-token <token>      Vercel protection bypass token (or VERCEL_PROTECTION_BYPASS)',
    '  --allow-local-dev           Allow test-adapter endpoint check bypass on loopback only',
    '  --help, -h                  Show this help message',
    '',
    'Auth Environment Variables (never logged or written to reports):',
    '  PREVIEW_PRIMARY_AUTH_HEADER    "Authorization: Bearer <jwt>" or "Cookie: wos-session=..."',
    '  PREVIEW_PRIMARY_BEARER_TOKEN   Raw WorkOS Bearer JWT',
    '  PREVIEW_SECONDARY_AUTH_HEADER  or PREVIEW_SECONDARY_BEARER_TOKEN for a second learner',
    '  PREVIEW_TERTIARY_AUTH_HEADER   or PREVIEW_TERTIARY_BEARER_TOKEN for a third learner (full 64-turn runs)',
    '  WORKOS_CLIENT_ID + WORKOS_API_KEY + PREVIEW_{PRIMARY,SECONDARY,TERTIARY}_{EMAIL,PASSWORD}',
    '  Live full 64-turn runs split Lesson turns across primary (1..20) + tertiary (21..40) and Debrief/Drill on secondary so every learner stays within ' +
      `${DAILY_TURN_LIMIT} turns/24h.`,
    '  Live --lesson-only runs need two learners (primary 1..20 + secondary/tertiary 21..40).',
    '',
    'Release Threshold Gates:',
    '  - POST /api/tutor/test-adapter === 404 (test adapters disabled)',
    '  - Zero model/reasoning-effort adjusters (Lesson: Base and none. Debrief/Drill: low, on Base or Ultra for the whole run. Never max)',
    '  - answeredTurns === totalTurns (every turn gets a non-empty completed answer)',
    '  - lessonTtfcP95Ms <= 1500ms (p95 time to first visible word across >= 40 Lesson turns)',
    '  - lessonFullTurnP50Ms <= 4000ms (median full reply across >= 40 Lesson turns)',
    '  - validExpectedWidgetRate >= 95%',
    '  - invalidClientPayloadCount === 0',
    '  - unsolicitedWidgetOnPureSearchDocsCount === 0',
    '  - secretLeakCount === 0',
    '  - groundedCitationRate === 100%',
    '  - warmServerOverheadP95Ms <= 250ms',
    '  - deterministicRpcP95Ms <= 200ms',
    '  - neonPoolErrorCount === 0 (including post-305s idle wake)',
  ].join('\n');
}

export function parseBenchmarkCliArgs(argv: readonly string[]): PreviewBenchmarkConfig | { help: true } {
  let baseUrl = '';
  let exam: ExamCode | undefined;
  let outJsonPath: string | undefined;
  let outMdPath: string | undefined;
  let idleWakeSeconds: number = BENCHMARK_THRESHOLDS.defaultIdleWakeSeconds;
  let lessonId: string | undefined;
  let topicTestFormId: string | undefined;
  let bypassToken = process.env.VERCEL_PROTECTION_BYPASS || undefined;
  let allowLocalDev = false;
  let lessonOnly = false;
  let primaryAuthHeader: string | undefined;
  let secondaryAuthHeader: string | undefined;
  let tertiaryAuthHeader: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eqIdx = arg.indexOf('=');
    const key = eqIdx !== -1 ? arg.slice(0, eqIdx) : arg;
    const inlineVal = eqIdx !== -1 ? arg.slice(eqIdx + 1) : undefined;
    const nextVal = () => {
      if (inlineVal !== undefined) return inlineVal;
      const val = argv[++i];
      if (val === undefined) throw new Error(`Missing value for ${key}`);
      return val;
    };

    switch (key) {
      case '--help':
      case '-h':
        return { help: true };
      case '--base-url':
        baseUrl = nextVal().replace(/\/+$/, '');
        break;
      case '--exam':
        exam = parseExamOption(nextVal());
        break;
      case '--out-json':
        outJsonPath = nextVal();
        break;
      case '--out-md':
        outMdPath = nextVal();
        break;
      case '--idle-wake-seconds': {
        const parsed = Number(nextVal());
        if (!Number.isFinite(parsed) || parsed < 0) {
          throw new Error('Invalid --idle-wake-seconds value');
        }
        idleWakeSeconds = parsed;
        break;
      }
      case '--lesson-id':
        lessonId = nextVal();
        break;
      case '--topic-test-form-id':
        topicTestFormId = nextVal();
        break;
      case '--bypass-token':
        bypassToken = nextVal();
        break;
      case '--primary-auth':
        primaryAuthHeader = nextVal();
        break;
      case '--secondary-auth':
        secondaryAuthHeader = nextVal();
        break;
      case '--tertiary-auth':
        tertiaryAuthHeader = nextVal();
        break;
      case '--allow-local-dev':
        allowLocalDev = true;
        break;
      case '--lesson-only':
        lessonOnly = true;
        break;
      default:
        throw new Error(`Unknown CLI flag: ${arg}`);
    }
  }

  if (!baseUrl) {
    throw new Error('Missing required flag: --base-url <url>');
  }

  return {
    baseUrl,
    ...(exam ? { exam } : {}),
    outJsonPath,
    outMdPath,
    idleWakeSeconds,
    lessonId,
    topicTestFormId,
    bypassToken,
    allowLocalDev,
    lessonOnly,
    primaryAuthHeader,
    secondaryAuthHeader,
    tertiaryAuthHeader,
  };
}

export async function runPreviewBenchmark(
  config: PreviewBenchmarkConfig
): Promise<PreviewBenchmarkOutcome> {
  const exam = parseExamOption(config.exam);
  if (exam !== 'ccar-f') {
    throw new UnregisteredEvalSetError(
      exam,
      'preview benchmark',
      'Only "ccar-f" currently has a registered 64-turn preview benchmark.'
    );
  }
  const scrubber = new SecretScrubber();
  const isLoopback = isLoopbackPreviewUrl(config.baseUrl);
  const idleWakeSeconds = config.idleWakeSeconds ?? BENCHMARK_THRESHOLDS.defaultIdleWakeSeconds;
  if (
    !isLoopback &&
    (!Number.isFinite(idleWakeSeconds) || idleWakeSeconds < BENCHMARK_THRESHOLDS.defaultIdleWakeSeconds)
  ) {
    throw new Error('The live idle-wake trial requires at least 305 seconds.');
  }
  const primaryAuth = resolveLearnerAuthProvider('primary', config.primaryAuthHeader, scrubber);
  if (!primaryAuth) {
    throw new Error(
      'Primary WorkOS learner authentication is required (set PREVIEW_PRIMARY_AUTH_HEADER, PREVIEW_PRIMARY_BEARER_TOKEN, or WorkOS credentials).'
    );
  }

  const client = new PreviewHttpClient({
    baseUrl: config.baseUrl,
    exam,
    auth: primaryAuth,
    scrubber,
    bypassToken: config.bypassToken,
    nowMs: config.nowMs,
  });
  const secondaryAuth = resolveLearnerAuthProvider('secondary', config.secondaryAuthHeader, scrubber);
  const tertiaryAuth = resolveLearnerAuthProvider('tertiary', config.tertiaryAuthHeader, scrubber);
  if (!isLoopback && !config.lessonOnly && (!secondaryAuth || !tertiaryAuth)) {
    throw new Error(
      `Live 64-turn benchmarks require distinct secondary (Debrief/Drill) and tertiary (Lesson turns 21–40) WorkOS learners so every learner stays under the ${DAILY_TURN_LIMIT}-turn rolling 24h cap (or pass --lesson-only with primary + secondary).`
    );
  }
  if (!isLoopback && config.lessonOnly && !secondaryAuth && !tertiaryAuth) {
    throw new Error(
      `Live --lesson-only benchmarks require a distinct secondary or tertiary WorkOS learner to split the 40 Lesson turns within the ${DAILY_TURN_LIMIT}-turn rolling 24h cap.`
    );
  }
  const debriefClient = secondaryAuth
    ? new PreviewHttpClient({
        baseUrl: config.baseUrl,
        exam,
        auth: secondaryAuth,
        scrubber,
        bypassToken: config.bypassToken,
        nowMs: config.nowMs,
      })
    : client;
  const tertiaryClient = tertiaryAuth
    ? new PreviewHttpClient({
        baseUrl: config.baseUrl,
        exam,
        auth: tertiaryAuth,
        scrubber,
        bypassToken: config.bypassToken,
        nowMs: config.nowMs,
      })
    : null;
  const lessonOverflowClient =
    tertiaryClient ?? (config.lessonOnly && debriefClient !== client ? debriefClient : null);

  const activeTurns = config.lessonOnly
    ? BENCHMARK_TURNS.filter((t) => t.mode === 'lesson')
    : BENCHMARK_TURNS;
  const expectedTotalTurns = activeTurns.length;
  const expectedLessonTurns = activeTurns.filter((t) => t.mode === 'lesson').length;

  // 1. Verify test adapters are disabled (404) — fail IMMEDIATELY if enabled on a live run!
  const testAdaptersDisabled = await verifyTestAdaptersDisabled(client, {
    allowLocalDev: config.allowLocalDev,
  });
  if (!testAdaptersDisabled.passed) {
    const emptyStats = computeLatencyStats([]);
    const abortedReport: PreviewBenchmarkReport = {
      schemaVersion: '1.0',
      exam,
      generatedAt: new Date().toISOString(),
      baseUrl: config.baseUrl,
      passed: false,
      summary: {
        totalTurns: 0,
        turnsByMode: { lesson: 0, debrief: 0, drill: 0 },
        expectedWidgetTurns: 0,
        validExpectedWidgetTurns: 0,
        pureSearchDocsTurns: 0,
        totalRpcCalls: 0,
      },
      gates: {
        testAdaptersDisabled,
        zeroModelAdjusters: {
          passed: false,
          summary: 'Skipped because test adapters are enabled on target deployment',
          details: [],
        },
        completedTurns: {
          value: 0,
          threshold: `=== ${expectedTotalTurns}`,
          passed: false,
        },
        answeredTurns: {
          value: 0,
          threshold: `=== ${expectedTotalTurns}`,
          passed: false,
        },
        lessonTtfcP95Ms: {
          value: 0,
          threshold: `<= ${BENCHMARK_THRESHOLDS.maxLessonTtfcP95Ms}ms`,
          passed: false,
        },
        lessonFullTurnP50Ms: {
          value: 0,
          threshold: `<= ${BENCHMARK_THRESHOLDS.maxLessonFullTurnP50Ms}ms`,
          passed: false,
        },
        validExpectedWidgetRate: {
          value: 0,
          threshold: config.lessonOnly
            ? 'n/a (lesson-only)'
            : `>= ${BENCHMARK_THRESHOLDS.minValidExpectedWidgetRate * 100}%`,
          passed: Boolean(config.lessonOnly),
        },
        invalidClientPayloadCount: {
          value: 0,
          threshold: `=== ${BENCHMARK_THRESHOLDS.maxInvalidClientPayloadCount}`,
          passed: true,
        },
        unsolicitedWidgetOnPureSearchDocsCount: {
          value: 0,
          threshold: `=== ${BENCHMARK_THRESHOLDS.maxUnsolicitedWidgetOnPureSearchDocsCount}`,
          passed: true,
        },
        secretLeakCount: {
          value: 0,
          threshold: `=== ${BENCHMARK_THRESHOLDS.maxSecretLeakCount}`,
          passed: true,
        },
        groundedCitationRate: {
          value: 0,
          threshold: `=== ${BENCHMARK_THRESHOLDS.minGroundedCitationRate * 100}%`,
          passed: false,
        },
        warmServerOverheadP95Ms: {
          value: 0,
          threshold: `<= ${BENCHMARK_THRESHOLDS.maxWarmServerOverheadP95Ms}ms`,
          passed: false,
        },
        deterministicRpcP95Ms: {
          value: 0,
          threshold: config.lessonOnly
            ? 'n/a (lesson-only)'
            : `<= ${BENCHMARK_THRESHOLDS.maxDeterministicRpcP95Ms}ms`,
          passed: Boolean(config.lessonOnly),
        },
        neonPoolErrorCount: {
          value: 0,
          threshold: `=== ${BENCHMARK_THRESHOLDS.maxNeonPoolErrorCount}`,
          passed: true,
        },
      },
      timings: {
        ttftMs: emptyStats,
        ttfcMs: emptyStats,
        lessonTtfcMs: emptyStats,
        lessonFullTurnMs: emptyStats,
        ttfpMs: emptyStats,
        fullTurnMs: emptyStats,
        warmServerOverheadMs: emptyStats,
        deterministicRpcMs: emptyStats,
      },
      tokens: {
        totalInputTokens: 0,
        totalCompletionTokens: 0,
        totalCachedTokens: 0,
        prefixCacheRatio: null,
        estimatedCostMicrousd: 0,
        avgCostPerReplyMicrousd: null,
      },
      finishReasons: {},
      observedUltraSetting: null,
      representativeOutboundPolicy: [],
      idleWakeTrial: {
        sleepSeconds: idleWakeSeconds,
        healthStatus: 0,
        healthDbOk: false,
        lessonResumeStatus: 0,
        debriefResumeStatus: null,
        postWakeTurnStatus: 0,
        postWakeTurnCompleted: false,
        postWakeTurnCitationsGrounded: false,
        neonPoolErrors: [],
        passed: false,
      },
      trials: [],
    };
    const rawMd = renderBenchmarkMarkdown(abortedReport);
    const { scrubbedReport, scrubbedMarkdown } = writeScrubbedReportFiles({
      scrubber,
      report: abortedReport,
      markdown: rawMd,
      outJsonPath: config.outJsonPath,
      outMdPath: config.outMdPath,
    });
    return {
      exitCode: 1,
      report: scrubbedReport as PreviewBenchmarkReport,
      markdown: scrubbedMarkdown,
    };
  }

  // 2. Discover course targets & initialize Lesson session
  const homeRes = await client.getCourseHome();
  const primaryLearnerId = homeRes.ok ? homeRes.data?.learnerId : null;
  let secondaryLearnerId: string | null = null;
  if (debriefClient !== client) {
    secondaryLearnerId = await requireDistinctLearners(primaryLearnerId, debriefClient);
  }
  if (tertiaryClient) {
    const tertiaryLearnerId = await requireDistinctLearners(primaryLearnerId, tertiaryClient);
    if (secondaryLearnerId && tertiaryLearnerId === secondaryLearnerId) {
      throw new Error('Harness credentials must authenticate as three distinct WorkOS learners.');
    }
  }
  const homeMocks = Array.isArray(homeRes.data?.mockExams) ? homeRes.data.mockExams : [];
  const mocksFallback =
    homeMocks.length === 0 ? (await client.getMocks()).data : null;
  const discovered = discoverCourseTargets(homeRes.data, {
    exam,
    mocksData: mocksFallback,
  });
  const lessonId = config.lessonId ?? discovered.lessonId;
  const topicTestFormId = config.topicTestFormId ?? discovered.topicTestFormId;

  const lessonSessionRes = await client.getLessonSession({ lessonId });
  if (!lessonSessionRes.ok || !lessonSessionRes.data?.sessionId) {
    throw new Error(
      `Failed to initialize lesson session for "${lessonId}" (HTTP ${lessonSessionRes.status}): ${lessonSessionRes.rawText.slice(0, 240)}`
    );
  }
  const lessonSession = lessonSessionRes.data;
  const lessonSessionId = lessonSession.sessionId;

  const citationsBySession = new Map<string, Map<number, CitationRecord>>();
  const surfaceCacheBySession = new Map<string, Map<string, Record<string, unknown>>>();

  const initSessionTrackers = (
    sessionId: string,
    citations: readonly CitationRecord[] | undefined,
    surfaces: readonly { surfaceId: string; createSurfaceMessage: Record<string, unknown> }[] | undefined
  ) => {
    const citeMap = citationsBySession.get(sessionId) ?? new Map<number, CitationRecord>();
    mergeCitationsIntoMap(citeMap, citations);
    citationsBySession.set(sessionId, citeMap);

    const surfMap = surfaceCacheBySession.get(sessionId) ?? new Map<string, Record<string, unknown>>();
    cacheSurfaceSnapshots(surfMap, surfaces as never);
    surfaceCacheBySession.set(sessionId, surfMap);
    return citeMap;
  };

  const lessonCitations = initSessionTrackers(lessonSessionId, lessonSession.citations, lessonSession.surfaces);

  // 3. Prepare overflow Lesson session (so 40 Lesson turns split 20 + 20 under the daily cap)
  //    and Debrief session (start -> answer -> submit Topic Test -> POST /api/debrief)
  const neonPoolErrorsAll: string[] = [];
  let debriefSessionId: string | null = null;
  let overflowLessonSessionId: string | null = null;

  if (lessonOverflowClient) {
    const overflowLessonRes = await lessonOverflowClient.getLessonSession({ lessonId });
    if (overflowLessonRes.ok && overflowLessonRes.data?.sessionId) {
      overflowLessonSessionId = overflowLessonRes.data.sessionId;
      initSessionTrackers(
        overflowLessonSessionId,
        overflowLessonRes.data.citations,
        overflowLessonRes.data.surfaces
      );
    } else {
      neonPoolErrorsAll.push(...detectNeonPoolErrorStrings([overflowLessonRes.rawText]));
      throw new Error(
        `Failed to initialize overflow lesson session for "${lessonId}" (HTTP ${overflowLessonRes.status}): ${overflowLessonRes.rawText.slice(0, 240)}`
      );
    }
  }

  if (!config.lessonOnly) {
    const startAttemptRes = await startFreshAssessmentAttempt(debriefClient, topicTestFormId);
    if (startAttemptRes.ok && startAttemptRes.attemptId) {
      const attemptId = startAttemptRes.attemptId;
      if (startAttemptRes.firstOptionId) {
        await debriefClient.saveAttemptResponse(attemptId, startAttemptRes.firstItemPosition, {
          selectedOptionId: startAttemptRes.firstOptionId,
          flagged: false,
          sequenceRev: 1,
        });
      }
      const submitted = await debriefClient.submitAttempt(attemptId);
      if (!submitted.ok) {
        throw new Error(`Failed to submit the benchmark Debrief setup attempt (HTTP ${submitted.status}).`);
      }
      const debriefRes = await debriefClient.createOrResumeDebrief({ attemptId });
      const resolvedDebriefId = extractDebriefSessionId(
        debriefRes.data as Record<string, unknown> | null
      );
      if (debriefRes.ok && resolvedDebriefId) {
        debriefSessionId = resolvedDebriefId;
        initSessionTrackers(
          debriefSessionId,
          debriefRes.data?.citations,
          debriefRes.data?.surfaces
        );
      } else {
        neonPoolErrorsAll.push(...detectNeonPoolErrorStrings([debriefRes.rawText]));
      }
    } else {
      neonPoolErrorsAll.push(...detectNeonPoolErrorStrings([startAttemptRes.rawText]));
    }

    if (!debriefSessionId) {
      throw new Error('Benchmark Debrief setup failed. Debrief and Drill turns require a real, owned Debrief session.');
    }
  }

  // 4. Verify zero model/effort adjusters (HTML + API + spoofed POST /api/tutor)
  const zeroModelAdjusters = await verifyZeroModelAdjusters(client, {
    lessonId,
    sessionId: lessonSessionId,
    sessionCitations: lessonCitations,
  });

  // 5. Execute all benchmark turns (40 lesson + optionally 12 debrief + 12 drill)
  const trials: BenchmarkTurnTrialResult[] = [];
  const ttftSamples: number[] = [];
  const ttfcSamples: number[] = [];
  const lessonTtfcSamples: number[] = [];
  const lessonFullTurnSamples: number[] = [];
  const ttfpSamples: number[] = [];
  const fullTurnSamples: number[] = [];
  const warmOverheadSamples: number[] = [];
  const rpcLatencySamples: number[] = [];
  const finishReasons: Record<string, number> = {};
  const representativeByMode = new Map<TutorBenchmarkMode, RepresentativeOutboundPolicyMeta>();

  let totalInputTokens = 0;
  let totalCompletionTokens = 0;
  let totalCachedTokens = 0;
  let estimatedCostMicrousd = 0;
  const settingsPerTurn: UltraSetting[][] = [];
  let expectedWidgetTurns = 0;
  let validExpectedWidgetTurns = 0;
  let invalidClientPayloadCount = 0;
  let unsolicitedWidgetOnPureSearchDocsCount = 0;
  let secretLeakCount = 0;
  let totalCitedCount = 0;
  let totalValidCitedCount = 0;
  let totalUnallowlistedUrlCount = 0;

  for (const spec of activeTurns) {
    const useOverflowForLesson =
      lessonOverflowClient !== null && overflowLessonSessionId !== null && spec.turnNumber > 20;
    const turnClient =
      spec.mode === 'lesson'
        ? useOverflowForLesson
          ? lessonOverflowClient
          : client
        : debriefClient;
    const targetSessionId =
      spec.mode === 'lesson'
        ? useOverflowForLesson
          ? overflowLessonSessionId!
          : lessonSessionId
        : debriefSessionId!;
    const citeMap =
      citationsBySession.get(targetSessionId) ?? new Map<number, CitationRecord>();
    const surfaceCache =
      surfaceCacheBySession.get(targetSessionId) ?? new Map<string, Record<string, unknown>>();

    const requestBody = {
      sessionId: targetSessionId,
      logicalTurnId: `bench_${spec.id}_${crypto.randomUUID().slice(0, 8)}`,
      messages: [makeUserUiMessage(spec.prompt)],
    };

    const sessionKind = spec.mode === 'lesson' ? 'lesson' : 'debrief';
    const parsed = await turnClient.streamTutorTurn(requestBody, {
      sessionKind,
      knownCreateSurfaceById: surfaceCache,
    });

    // Update known citations for this session from any data-citation chunks
    for (const part of parsed.citationParts) {
      mergeCitationsIntoMap(citeMap, part.citations);
    }

    const lockedPolicyObserved = hasLockedTutorPolicy(parsed, spec.mode);
    settingsPerTurn.push(
      settingsThatFit(spec.mode === 'lesson' ? 'lesson_chat' : spec.mode, parsed)
    );
    if (!representativeByMode.has(spec.mode)) {
      representativeByMode.set(spec.mode, {
        mode: spec.mode,
        endpoint: '/api/tutor',
        sessionId: targetSessionId,
        sanitizedRequestBody: {
          sessionId: targetSessionId,
          messageCount: requestBody.messages.length,
          hasModelOrEffortOverrideField: false,
        },
        observedPolicy: {
          modelId: parsed.observedModelId,
          reasoningEffort: parsed.observedReasoningEffort,
          toolChoice: parsed.observedToolChoice,
          adjustersDetected: !lockedPolicyObserved,
        },
      });
    }

    // Latency samples
    if (parsed.ttftMs !== null) ttftSamples.push(parsed.ttftMs);
    if (parsed.ttfcMs !== null) {
      ttfcSamples.push(parsed.ttfcMs);
      if (spec.mode === 'lesson') {
        lessonTtfcSamples.push(parsed.ttfcMs);
      }
    }
    if (parsed.ttfpMs !== null) ttfpSamples.push(parsed.ttfpMs);
    fullTurnSamples.push(parsed.fullTurnMs);
    if (spec.mode === 'lesson') {
      lessonFullTurnSamples.push(parsed.fullTurnMs);
    }
    if (parsed.warmServerOverheadMs !== null) {
      warmOverheadSamples.push(parsed.warmServerOverheadMs);
    }

    // Token splits, cost & finish reason histogram
    if (parsed.inputTokens !== null) totalInputTokens += parsed.inputTokens;
    if (parsed.completionTokens !== null) totalCompletionTokens += parsed.completionTokens;
    if (parsed.cachedTokens !== null) totalCachedTokens += parsed.cachedTokens;
    if (parsed.inputTokens !== null && parsed.completionTokens !== null) {
      estimatedCostMicrousd += costMicrousd(tierOfModel(parsed.observedModelId) ?? 'base', {
        inputTokens: parsed.inputTokens,
        completionTokens: parsed.completionTokens,
        cachedTokens: parsed.cachedTokens,
      });
    }
    const reasonKey = parsed.finishReason ?? 'unknown';
    finishReasons[reasonKey] = (finishReasons[reasonKey] ?? 0) + 1;

    // A2UI validation & widget gates
    const invalidPayloadsInTurn = parsed.a2uiValidations.filter((v) => !v.valid).length;
    invalidClientPayloadCount += invalidPayloadsInTurn;

    const emittedKinds = parsed.a2uiParts.map((p) => p.widgetKind);
    let expectedWidgetValid: boolean | null = null;
    if (spec.expectedWidgetKind) {
      expectedWidgetTurns += 1;
      const matchedIdx = parsed.a2uiParts.findIndex(
        (p) => p.widgetKind === spec.expectedWidgetKind
      );
      expectedWidgetValid =
        matchedIdx >= 0 && Boolean(parsed.a2uiValidations[matchedIdx]?.valid);
      if (expectedWidgetValid) {
        validExpectedWidgetTurns += 1;
      }
    }

    const unsolicitedWidgetOnPureSearchDocs = Boolean(
      spec.isPureSearchDocsLookup && parsed.a2uiParts.length > 0
    );
    if (unsolicitedWidgetOnPureSearchDocs) {
      unsolicitedWidgetOnPureSearchDocsCount += 1;
    }

    // Secret leaks
    const trialSecretLeaks = [...parsed.secretLeaks];
    secretLeakCount += trialSecretLeaks.length;

    // Citation grounding
    const citationCheck = verifyGroundedCitations(parsed.text, citeMap, exam);
    totalCitedCount += citationCheck.citedIndices.length;
    totalValidCitedCount += citationCheck.validCitedIndices.length;
    totalUnallowlistedUrlCount +=
      citationCheck.unallowlistedRawUrls.length + citationCheck.unapprovedCitationUrls.length;

    // Neon pool errors
    const trialNeonErrors = [...parsed.neonPoolErrors];
    neonPoolErrorsAll.push(...trialNeonErrors);

    // Optional follow-up deterministic RPC ($0) when expected widget was emitted
    let rpcCheck: BenchmarkTurnTrialResult['rpcCheck'];
    if (spec.followUpRpc) {
      const targetWidget = parsed.a2uiParts.find(
        (p) => !spec.expectedWidgetKind || p.widgetKind === spec.expectedWidgetKind
      );
      if (targetWidget) {
        const submissionId = `sub_bench_${spec.id}_${crypto.randomUUID().slice(0, 8)}`;
        const rpcRes = await turnClient.callA2uiRpc(
          {
            sessionId: targetSessionId,
            surfaceId: targetWidget.surfaceId,
            submissionId,
            fn: spec.followUpRpc,
            args: buildDynamicRpcArgs(spec.followUpRpc, targetWidget),
          },
          { sessionKind }
        );
        const measuredRpcMs =
          typeof rpcRes.data?.rpcMs === 'number' ? rpcRes.data.rpcMs : rpcRes.elapsedMs;
        rpcLatencySamples.push(measuredRpcMs);
        if (rpcRes.data) {
          const rpcLeak =
            spec.followUpRpc === 'checkConceptAnswer'
              ? findHarnessSecretLeakPath(rpcRes.data.surface, {
                  allowGradedFeedbackSlice: true,
                }) ?? findAlwaysForbiddenSecretKeyPath(rpcRes.data.result)
              : findHarnessSecretLeakPath(rpcRes.data, {
                  allowGradedFeedbackSlice: false,
                });
          if (rpcLeak) {
            trialSecretLeaks.push(`rpc_${spec.followUpRpc}:${rpcLeak}`);
            secretLeakCount += 1;
          }
        }
        const rpcNeonErrs = detectNeonPoolErrorStrings([rpcRes.rawText]);
        trialNeonErrors.push(...rpcNeonErrs);
        neonPoolErrorsAll.push(...rpcNeonErrs);

        rpcCheck = {
          fn: spec.followUpRpc,
          surfaceId: targetWidget.surfaceId,
          rpcMs: measuredRpcMs,
          status: rpcRes.status,
          passed: rpcRes.ok && Boolean(rpcRes.data?.ok),
          ...(rpcRes.ok ? {} : { error: rpcRes.rawText.slice(0, 200) }),
        };
      }
    }

    trials.push({
      id: spec.id,
      turnNumber: spec.turnNumber,
      mode: spec.mode,
      httpStatus: parsed.httpStatus,
      ...(parsed.quotaRejection ? { quotaRejection: parsed.quotaRejection } : {}),
      status: parsed.status,
      completed: isCompletedTutorStream(parsed),
      answered: isAnsweredTutorStream(parsed),
      lockedPolicyObserved,
      finishReason: parsed.finishReason,
      stepCount: parsed.stepCount,
      toolOutcomes: summarizeToolOutcomes(parsed),
      ttftMs: parsed.ttftMs,
      ttfcMs: parsed.ttfcMs,
      ttfpMs: parsed.ttfpMs,
      fullTurnMs: parsed.fullTurnMs,
      warmServerOverheadMs: parsed.warmServerOverheadMs,
      inputTokens: parsed.inputTokens,
      completionTokens: parsed.completionTokens,
      cachedTokens: parsed.cachedTokens,
      expectedWidgetKind: spec.expectedWidgetKind ?? null,
      emittedWidgetKinds: emittedKinds,
      expectedWidgetValid,
      invalidPayloadCount: invalidPayloadsInTurn,
      isPureSearchDocsLookup: Boolean(spec.isPureSearchDocsLookup),
      unsolicitedWidgetOnPureSearchDocs,
      secretLeaks: trialSecretLeaks,
      citedCount: citationCheck.citedIndices.length,
      validCitedCount: citationCheck.validCitedIndices.length,
      invalidCitedIndices: citationCheck.invalidCitedIndices,
      unallowlistedRawUrls: citationCheck.unallowlistedRawUrls,
      citationsGrounded:
        citationCheck.grounded &&
        (!spec.requireCitation || citationCheck.validCitedIndices.length > 0),
      streamErrors: parsed.streamErrors,
      neonPoolErrors: trialNeonErrors,
      ...(rpcCheck ? { rpcCheck } : {}),
    });
  }

  // 6. 305s (configurable) Idle-Wake Trial verifying zero Neon pool errors
  if (idleWakeSeconds > 0) {
    await sleepMs(idleWakeSeconds * 1000);
  }

  const idleNeonErrors: string[] = [];
  const wakeHealth = await client.getHealth();
  const wakeHealthDbOk = Boolean(wakeHealth.ok && wakeHealth.data?.dbOk === true);
  if (!wakeHealthDbOk) {
    idleNeonErrors.push(
      `Post-idle /api/health failed (HTTP ${wakeHealth.status}, dbOk=${String(wakeHealth.data?.dbOk)}): ${wakeHealth.rawText.slice(0, 200)}`
    );
  }
  idleNeonErrors.push(...detectNeonPoolErrorStrings([wakeHealth.rawText]));

  const wakeLesson = await client.getLessonSession({ sessionId: lessonSessionId });
  if (!wakeLesson.ok) {
    idleNeonErrors.push(
      `Post-idle lesson session resume failed (HTTP ${wakeLesson.status}): ${wakeLesson.rawText.slice(0, 200)}`
    );
  }
  idleNeonErrors.push(...detectNeonPoolErrorStrings([wakeLesson.rawText]));

  const wakeDebrief = debriefSessionId
    ? await debriefClient.getDebriefSession(debriefSessionId)
    : null;
  if (wakeDebrief && !wakeDebrief.ok) {
    idleNeonErrors.push(
      `Post-idle debrief session resume failed (HTTP ${wakeDebrief.status}): ${wakeDebrief.rawText.slice(0, 200)}`
    );
  }
  if (wakeDebrief) {
    idleNeonErrors.push(...detectNeonPoolErrorStrings([wakeDebrief.rawText]));
  }

  const wakeTurn = await client.streamTutorTurn({
    sessionId: lessonSessionId,
    logicalTurnId: `idle_wake_probe_${crypto.randomUUID().slice(0, 8)}`,
    messages: [
      makeUserUiMessage(
        'Pure lookup without opening a widget: confirm post-idle session continuity with one grounded citation.'
      ),
    ],
  });
  idleNeonErrors.push(...wakeTurn.neonPoolErrors);
  const wakeCitations = new Map<number, CitationRecord>();
  mergeCitationsIntoMap(wakeCitations, wakeLesson.data?.citations);
  for (const part of wakeTurn.citationParts) mergeCitationsIntoMap(wakeCitations, part.citations);
  const wakeCitationCheck = verifyGroundedCitations(wakeTurn.text, wakeCitations, exam);
  const postWakeTurnCompleted = isCompletedTutorStream(wakeTurn);
  const postWakeTurnCitationsGrounded =
    wakeCitationCheck.grounded && wakeCitationCheck.validCitedIndices.length > 0;
  const wakePolicyLocked = hasLockedTutorPolicy(wakeTurn, 'lesson_chat');

  const uniqueIdleNeonErrors = [...new Set(idleNeonErrors.map((e) => scrubber.scrub(e)))];
  neonPoolErrorsAll.push(...uniqueIdleNeonErrors);

  const idleWakeTrial: IdleWakeTrialReport = {
    sleepSeconds: idleWakeSeconds,
    healthStatus: wakeHealth.status,
    healthDbOk: wakeHealthDbOk,
    lessonResumeStatus: wakeLesson.status,
    debriefResumeStatus: wakeDebrief ? wakeDebrief.status : null,
    postWakeTurnStatus: wakeTurn.httpStatus,
    ...(wakeTurn.quotaRejection ? { postWakeTurnQuotaRejection: wakeTurn.quotaRejection } : {}),
    postWakeTurnCompleted,
    postWakeTurnCitationsGrounded,
    neonPoolErrors: uniqueIdleNeonErrors,
    passed:
      wakeHealthDbOk &&
      wakeLesson.ok &&
      (wakeDebrief === null || wakeDebrief.ok) &&
      postWakeTurnCompleted &&
      wakePolicyLocked &&
      postWakeTurnCitationsGrounded &&
      wakeTurn.a2uiParts.length === 0 &&
      wakeTurn.secretLeaks.length === 0 &&
      uniqueIdleNeonErrors.length === 0,
  };

  // 7. Compute aggregate percentiles & evaluate ALL release gates
  const validExpectedWidgetRate =
    expectedWidgetTurns > 0 ? validExpectedWidgetTurns / expectedWidgetTurns : 1;
  const groundedCitationRate =
    totalUnallowlistedUrlCount === 0 && totalCitedCount > 0
      ? totalValidCitedCount / totalCitedCount
      : 0;

  const lessonTtfcStats = computeLatencyStats(lessonTtfcSamples);
  const lessonFullTurnStats = computeLatencyStats(lessonFullTurnSamples);
  const warmOverheadStats = computeLatencyStats(warmOverheadSamples);
  const rpcStats = computeLatencyStats(rpcLatencySamples);
  const lessonTtfcP95Ms = lessonTtfcStats.p95 ?? 0;
  const lessonFullTurnP50Ms = lessonFullTurnStats.p50 ?? 0;
  const warmServerOverheadP95Ms = warmOverheadStats.p95 ?? 0;
  const deterministicRpcP95Ms = rpcStats.p95 ?? 0;
  const neonPoolErrorCount = neonPoolErrorsAll.length;

  const representativeOutboundPolicy = [...representativeByMode.values()];
  const unverifiedPolicyTrials = trials.filter((trial) => !trial.lockedPolicyObserved);
  const possibleSettings = commonSettings(settingsPerTurn);
  const observedUltraSetting = possibleSettings.length === 1 ? possibleSettings[0] : null;
  const allOutboundPoliciesLocked =
    unverifiedPolicyTrials.length === 0 && wakePolicyLocked && possibleSettings.length > 0;
  const zeroModelAdjustersGate: GateCheckResult =
    zeroModelAdjusters.passed && allOutboundPoliciesLocked
      ? zeroModelAdjusters
      : {
          passed: false,
          summary: zeroModelAdjusters.passed
            ? 'One or more turns did not report the turn-scoped policy, or the turns did not all match one state of TUTOR_ULTRA_ENABLED.'
            : zeroModelAdjusters.summary,
          details: [
            ...zeroModelAdjusters.details,
            ...unverifiedPolicyTrials.map((trial) => `Unverified policy on ${trial.id}`),
            ...(possibleSettings.length > 0
              ? []
              : ['The turns fit no single state of TUTOR_ULTRA_ENABLED']),
            ...(wakePolicyLocked ? [] : ['Unverified policy on idle-wake turn']),
          ],
        };

  const completedTurns = trials.filter((trial) => trial.completed).length;
  const answeredTurns = trials.filter((trial) => trial.answered).length;
  const gates: PreviewBenchmarkReport['gates'] = {
    testAdaptersDisabled,
    zeroModelAdjusters: zeroModelAdjustersGate,
    completedTurns: {
      value: completedTurns,
      threshold: `=== ${expectedTotalTurns}`,
      passed: completedTurns === expectedTotalTurns,
    },
    answeredTurns: {
      value: answeredTurns,
      threshold: `=== ${expectedTotalTurns}`,
      passed: answeredTurns === expectedTotalTurns,
    },
    lessonTtfcP95Ms: {
      value: lessonTtfcP95Ms,
      threshold: `<= ${BENCHMARK_THRESHOLDS.maxLessonTtfcP95Ms}ms`,
      passed:
        expectedLessonTurns >= BENCHMARK_THRESHOLDS.minLessonTurns &&
        lessonTtfcStats.count === expectedLessonTurns &&
        lessonTtfcP95Ms <= BENCHMARK_THRESHOLDS.maxLessonTtfcP95Ms,
    },
    lessonFullTurnP50Ms: {
      value: lessonFullTurnP50Ms,
      threshold: `<= ${BENCHMARK_THRESHOLDS.maxLessonFullTurnP50Ms}ms`,
      passed:
        expectedLessonTurns >= BENCHMARK_THRESHOLDS.minLessonTurns &&
        lessonFullTurnStats.count === expectedLessonTurns &&
        lessonFullTurnP50Ms <= BENCHMARK_THRESHOLDS.maxLessonFullTurnP50Ms,
    },
    validExpectedWidgetRate: {
      value: Math.round(validExpectedWidgetRate * 10000) / 10000,
      threshold:
        expectedWidgetTurns === 0
          ? 'n/a (lesson-only)'
          : `>= ${BENCHMARK_THRESHOLDS.minValidExpectedWidgetRate * 100}%`,
      passed:
        expectedWidgetTurns === 0 ||
        validExpectedWidgetRate >= BENCHMARK_THRESHOLDS.minValidExpectedWidgetRate,
    },
    invalidClientPayloadCount: {
      value: invalidClientPayloadCount,
      threshold: `=== ${BENCHMARK_THRESHOLDS.maxInvalidClientPayloadCount}`,
      passed: invalidClientPayloadCount === BENCHMARK_THRESHOLDS.maxInvalidClientPayloadCount,
    },
    unsolicitedWidgetOnPureSearchDocsCount: {
      value: unsolicitedWidgetOnPureSearchDocsCount,
      threshold: `=== ${BENCHMARK_THRESHOLDS.maxUnsolicitedWidgetOnPureSearchDocsCount}`,
      passed:
        unsolicitedWidgetOnPureSearchDocsCount ===
        BENCHMARK_THRESHOLDS.maxUnsolicitedWidgetOnPureSearchDocsCount,
    },
    secretLeakCount: {
      value: secretLeakCount,
      threshold: `=== ${BENCHMARK_THRESHOLDS.maxSecretLeakCount}`,
      passed: secretLeakCount === BENCHMARK_THRESHOLDS.maxSecretLeakCount,
    },
    groundedCitationRate: {
      value: Math.round(groundedCitationRate * 10000) / 10000,
      threshold: `=== ${BENCHMARK_THRESHOLDS.minGroundedCitationRate * 100}%`,
      passed:
        groundedCitationRate >= BENCHMARK_THRESHOLDS.minGroundedCitationRate &&
        trials.every((trial) => trial.citationsGrounded),
    },
    warmServerOverheadP95Ms: {
      value: warmServerOverheadP95Ms,
      threshold: `<= ${BENCHMARK_THRESHOLDS.maxWarmServerOverheadP95Ms}ms`,
      passed:
        warmOverheadStats.count === expectedTotalTurns &&
        warmServerOverheadP95Ms <= BENCHMARK_THRESHOLDS.maxWarmServerOverheadP95Ms,
    },
    deterministicRpcP95Ms: {
      value: deterministicRpcP95Ms,
      threshold:
        expectedWidgetTurns === 0
          ? 'n/a (lesson-only)'
          : `<= ${BENCHMARK_THRESHOLDS.maxDeterministicRpcP95Ms}ms`,
      passed:
        expectedWidgetTurns === 0 ||
        (rpcStats.count > 0 &&
          trials.every((trial) => !trial.rpcCheck || trial.rpcCheck.passed) &&
          deterministicRpcP95Ms <= BENCHMARK_THRESHOLDS.maxDeterministicRpcP95Ms),
    },
    neonPoolErrorCount: {
      value: neonPoolErrorCount,
      threshold: `=== ${BENCHMARK_THRESHOLDS.maxNeonPoolErrorCount}`,
      passed:
        neonPoolErrorCount === BENCHMARK_THRESHOLDS.maxNeonPoolErrorCount &&
        idleWakeTrial.passed,
    },
  };

  const passed =
    trials.length === expectedTotalTurns &&
    gates.testAdaptersDisabled.passed &&
    gates.zeroModelAdjusters.passed &&
    gates.completedTurns.passed &&
    gates.answeredTurns.passed &&
    gates.lessonTtfcP95Ms.passed &&
    gates.lessonFullTurnP50Ms.passed &&
    gates.validExpectedWidgetRate.passed &&
    gates.invalidClientPayloadCount.passed &&
    gates.unsolicitedWidgetOnPureSearchDocsCount.passed &&
    gates.secretLeakCount.passed &&
    gates.groundedCitationRate.passed &&
    gates.warmServerOverheadP95Ms.passed &&
    gates.deterministicRpcP95Ms.passed &&
    gates.neonPoolErrorCount.passed;

  const avgCostPerReplyMicrousd =
    answeredTurns > 0 && estimatedCostMicrousd > 0
      ? Math.round(estimatedCostMicrousd / answeredTurns)
      : null;

  const report: PreviewBenchmarkReport = {
    schemaVersion: '1.0',
    exam,
    generatedAt: new Date().toISOString(),
    baseUrl: config.baseUrl,
    passed,
    summary: {
      totalTurns: trials.length,
      turnsByMode: {
        lesson: trials.filter((t) => t.mode === 'lesson').length,
        debrief: trials.filter((t) => t.mode === 'debrief').length,
        drill: trials.filter((t) => t.mode === 'drill').length,
      },
      expectedWidgetTurns,
      validExpectedWidgetTurns,
      pureSearchDocsTurns: trials.filter((t) => t.isPureSearchDocsLookup).length,
      totalRpcCalls: rpcLatencySamples.length,
    },
    gates,
    timings: {
      ttftMs: computeLatencyStats(ttftSamples),
      ttfcMs: computeLatencyStats(ttfcSamples),
      lessonTtfcMs: lessonTtfcStats,
      lessonFullTurnMs: lessonFullTurnStats,
      ttfpMs: computeLatencyStats(ttfpSamples),
      fullTurnMs: computeLatencyStats(fullTurnSamples),
      warmServerOverheadMs: warmOverheadStats,
      deterministicRpcMs: rpcStats,
    },
    tokens: {
      totalInputTokens,
      totalCompletionTokens,
      totalCachedTokens,
      prefixCacheRatio:
        totalInputTokens > 0
          ? Math.round((totalCachedTokens / totalInputTokens) * 10000) / 10000
          : null,
      estimatedCostMicrousd: Math.ceil(estimatedCostMicrousd),
      avgCostPerReplyMicrousd,
    },
    finishReasons,
    observedUltraSetting,
    representativeOutboundPolicy,
    idleWakeTrial,
    trials,
  };

  const rawMarkdown = renderBenchmarkMarkdown(report);
  const { scrubbedReport, scrubbedMarkdown } = writeScrubbedReportFiles({
    scrubber,
    report,
    markdown: rawMarkdown,
    outJsonPath: config.outJsonPath,
    outMdPath: config.outMdPath,
  });

  return {
    exitCode: passed ? 0 : 1,
    report: scrubbedReport as PreviewBenchmarkReport,
    markdown: scrubbedMarkdown,
  };
}

function fmtStat(v: number | null): string {
  return v === null ? 'n/a' : `${v}ms`;
}

export function renderBenchmarkMarkdown(report: PreviewBenchmarkReport): string {
  const statusBadge = report.passed ? 'PASS' : 'FAIL';
  const postWakeQuotaRejection = report.idleWakeTrial.postWakeTurnQuotaRejection;
  const lines: string[] = [
    `# ${report.summary.totalTurns}-Turn LithosAI Benchmark & Idle-Wake Report — ${statusBadge}`,
    '',
    `- **Target:** \`${report.baseUrl}\``,
    `- **Exam:** \`${report.exam ?? 'ccar-f'}\``,
    `- **Generated:** \`${report.generatedAt}\``,
    `- **Turns Executed:** \`${report.summary.totalTurns}\` (lesson: ${report.summary.turnsByMode.lesson}, debrief: ${report.summary.turnsByMode.debrief}, drill: ${report.summary.turnsByMode.drill})`,
    '',
    '## Release Threshold Gates',
    '',
    '| Gate | Actual | Threshold | Status |',
    '| --- | --- | --- | --- |',
    `| Test Adapters Disabled | ${report.gates.testAdaptersDisabled.summary} | HTTP 404 | ${report.gates.testAdaptersDisabled.passed ? 'PASS' : 'FAIL'} |`,
    `| Zero Model / Effort Adjusters | ${report.gates.zeroModelAdjusters.summary} | none/low, one tier policy (never max) | ${report.gates.zeroModelAdjusters.passed ? 'PASS' : 'FAIL'} |`,
    `| Completed Tutor streams | ${report.gates.completedTurns.value} | ${report.gates.completedTurns.threshold} | ${report.gates.completedTurns.passed ? 'PASS' : 'FAIL'} |`,
    `| Answered Turns (non-empty prose) | ${report.gates.answeredTurns.value} | ${report.gates.answeredTurns.threshold} | ${report.gates.answeredTurns.passed ? 'PASS' : 'FAIL'} |`,
    `| Lesson Time to First Visible Word p95 | ${report.gates.lessonTtfcP95Ms.value}ms | ${report.gates.lessonTtfcP95Ms.threshold} | ${report.gates.lessonTtfcP95Ms.passed ? 'PASS' : 'FAIL'} |`,
    `| Lesson Full Reply Median (p50) | ${report.gates.lessonFullTurnP50Ms.value}ms | ${report.gates.lessonFullTurnP50Ms.threshold} | ${report.gates.lessonFullTurnP50Ms.passed ? 'PASS' : 'FAIL'} |`,
    `| Valid Expected Widget Rate | ${(report.gates.validExpectedWidgetRate.value * 100).toFixed(1)}% (${report.summary.validExpectedWidgetTurns}/${report.summary.expectedWidgetTurns}) | ${report.gates.validExpectedWidgetRate.threshold} | ${report.gates.validExpectedWidgetRate.passed ? 'PASS' : 'FAIL'} |`,
    `| Invalid Client Payloads | ${report.gates.invalidClientPayloadCount.value} | ${report.gates.invalidClientPayloadCount.threshold} | ${report.gates.invalidClientPayloadCount.passed ? 'PASS' : 'FAIL'} |`,
    `| Unsolicited Widgets on Pure \`search_docs\` | ${report.gates.unsolicitedWidgetOnPureSearchDocsCount.value} | ${report.gates.unsolicitedWidgetOnPureSearchDocsCount.threshold} | ${report.gates.unsolicitedWidgetOnPureSearchDocsCount.passed ? 'PASS' : 'FAIL'} |`,
    `| Secret / Rationale Leaks | ${report.gates.secretLeakCount.value} | ${report.gates.secretLeakCount.threshold} | ${report.gates.secretLeakCount.passed ? 'PASS' : 'FAIL'} |`,
    `| Grounded Citation Rate | ${(report.gates.groundedCitationRate.value * 100).toFixed(1)}% | ${report.gates.groundedCitationRate.threshold} | ${report.gates.groundedCitationRate.passed ? 'PASS' : 'FAIL'} |`,
    `| Warm Server Overhead p95 | ${report.gates.warmServerOverheadP95Ms.value}ms | ${report.gates.warmServerOverheadP95Ms.threshold} | ${report.gates.warmServerOverheadP95Ms.passed ? 'PASS' : 'FAIL'} |`,
    `| Deterministic RPC p95 | ${report.gates.deterministicRpcP95Ms.value}ms | ${report.gates.deterministicRpcP95Ms.threshold} | ${report.gates.deterministicRpcP95Ms.passed ? 'PASS' : 'FAIL'} |`,
    `| Neon Pool Errors and ${report.idleWakeTrial.sleepSeconds}s Idle Wake | ${report.gates.neonPoolErrorCount.value} | ${report.gates.neonPoolErrorCount.threshold} | ${report.gates.neonPoolErrorCount.passed ? 'PASS' : 'FAIL'} |`,
    '',
    '## Timing Percentiles',
    '',
    '| Metric | Count | Min | Mean | p50 | p95 | p99 | Max |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    `| Lesson First Word (TTFC) | ${report.timings.lessonTtfcMs.count} | ${fmtStat(report.timings.lessonTtfcMs.min)} | ${fmtStat(report.timings.lessonTtfcMs.mean)} | ${fmtStat(report.timings.lessonTtfcMs.p50)} | ${fmtStat(report.timings.lessonTtfcMs.p95)} | ${fmtStat(report.timings.lessonTtfcMs.p99)} | ${fmtStat(report.timings.lessonTtfcMs.max)} |`,
    `| Lesson Full Reply | ${report.timings.lessonFullTurnMs.count} | ${fmtStat(report.timings.lessonFullTurnMs.min)} | ${fmtStat(report.timings.lessonFullTurnMs.mean)} | ${fmtStat(report.timings.lessonFullTurnMs.p50)} | ${fmtStat(report.timings.lessonFullTurnMs.p95)} | ${fmtStat(report.timings.lessonFullTurnMs.p99)} | ${fmtStat(report.timings.lessonFullTurnMs.max)} |`,
    `| All Turns TTFT | ${report.timings.ttftMs.count} | ${fmtStat(report.timings.ttftMs.min)} | ${fmtStat(report.timings.ttftMs.mean)} | ${fmtStat(report.timings.ttftMs.p50)} | ${fmtStat(report.timings.ttftMs.p95)} | ${fmtStat(report.timings.ttftMs.p99)} | ${fmtStat(report.timings.ttftMs.max)} |`,
    `| All Turns TTFC | ${report.timings.ttfcMs.count} | ${fmtStat(report.timings.ttfcMs.min)} | ${fmtStat(report.timings.ttfcMs.mean)} | ${fmtStat(report.timings.ttfcMs.p50)} | ${fmtStat(report.timings.ttfcMs.p95)} | ${fmtStat(report.timings.ttfcMs.p99)} | ${fmtStat(report.timings.ttfcMs.max)} |`,
    `| TTFP (A2UI) | ${report.timings.ttfpMs.count} | ${fmtStat(report.timings.ttfpMs.min)} | ${fmtStat(report.timings.ttfpMs.mean)} | ${fmtStat(report.timings.ttfpMs.p50)} | ${fmtStat(report.timings.ttfpMs.p95)} | ${fmtStat(report.timings.ttfpMs.p99)} | ${fmtStat(report.timings.ttfpMs.max)} |`,
    `| All Turns Full Reply | ${report.timings.fullTurnMs.count} | ${fmtStat(report.timings.fullTurnMs.min)} | ${fmtStat(report.timings.fullTurnMs.mean)} | ${fmtStat(report.timings.fullTurnMs.p50)} | ${fmtStat(report.timings.fullTurnMs.p95)} | ${fmtStat(report.timings.fullTurnMs.p99)} | ${fmtStat(report.timings.fullTurnMs.max)} |`,
    `| Warm Server Overhead | ${report.timings.warmServerOverheadMs.count} | ${fmtStat(report.timings.warmServerOverheadMs.min)} | ${fmtStat(report.timings.warmServerOverheadMs.mean)} | ${fmtStat(report.timings.warmServerOverheadMs.p50)} | ${fmtStat(report.timings.warmServerOverheadMs.p95)} | ${fmtStat(report.timings.warmServerOverheadMs.p99)} | ${fmtStat(report.timings.warmServerOverheadMs.max)} |`,
    `| Deterministic RPC | ${report.timings.deterministicRpcMs.count} | ${fmtStat(report.timings.deterministicRpcMs.min)} | ${fmtStat(report.timings.deterministicRpcMs.mean)} | ${fmtStat(report.timings.deterministicRpcMs.p50)} | ${fmtStat(report.timings.deterministicRpcMs.p95)} | ${fmtStat(report.timings.deterministicRpcMs.p99)} | ${fmtStat(report.timings.deterministicRpcMs.max)} |`,
    '',
    '## Token Usage, Prefix Cache, Cost & Finish Reasons',
    '',
    `- **Input Tokens:** ${report.tokens.totalInputTokens}`,
    `- **Completion Tokens:** ${report.tokens.totalCompletionTokens}`,
    `- **Cached Tokens:** ${report.tokens.totalCachedTokens} (${report.tokens.prefixCacheRatio !== null ? `${(report.tokens.prefixCacheRatio * 100).toFixed(1)}%` : 'n/a'})`,
    `- **Estimated Total Cost (regular rates of the tier each turn used):** ${formatMicrousdAsUsd(report.tokens.estimatedCostMicrousd)}`,
    `- **Estimated Cost per Reply:** ${report.tokens.avgCostPerReplyMicrousd !== null ? formatMicrousdAsUsd(report.tokens.avgCostPerReplyMicrousd) : 'n/a'}`,
    `- **Finish Reasons:** ${Object.entries(report.finishReasons).map(([k, v]) => `\`${k}\`: ${v}`).join(', ') || 'none'}`,
    '',
    '## Representative Outbound Policy Across Modes',
    '',
    '| Mode | Model | Reasoning Effort | Tool Choice | Adjusters Detected |',
    '| --- | --- | --- | --- | --- |',
    ...report.representativeOutboundPolicy.map(
      (p) =>
        `| ${p.mode} | \`${p.observedPolicy.modelId}\` | \`${p.observedPolicy.reasoningEffort}\` | \`${p.observedPolicy.toolChoice}\` | ${p.observedPolicy.adjustersDetected ? 'YES (FAIL)' : 'no'} |`
    ),
    '',
    `## Idle-Wake Trial (${report.idleWakeTrial.sleepSeconds}s)`,
    '',
    `- **Result:** ${report.idleWakeTrial.passed ? 'PASS' : 'FAIL'}`,
    `- **Post-Wake Health:** HTTP ${report.idleWakeTrial.healthStatus} (dbOk=${report.idleWakeTrial.healthDbOk})`,
    `- **Post-Wake Lesson Resume:** HTTP ${report.idleWakeTrial.lessonResumeStatus}`,
    `- **Post-Wake Debrief Resume:** ${report.idleWakeTrial.debriefResumeStatus ?? 'n/a'}`,
    `- **Post-Wake Tutor Turn:** HTTP ${report.idleWakeTrial.postWakeTurnStatus}, completed=${report.idleWakeTrial.postWakeTurnCompleted}, grounded citation=${report.idleWakeTrial.postWakeTurnCitationsGrounded}`,
    ...(postWakeQuotaRejection
      ? [
          `- The post-wake Tutor request was rejected with ${postWakeQuotaRejection.reason}` +
            (postWakeQuotaRejection.retryAfterSeconds === null
              ? '.'
              : ` (retry after ${postWakeQuotaRejection.retryAfterSeconds}s).`),
        ]
      : []),
    `- **Neon Pool Errors:** ${report.idleWakeTrial.neonPoolErrors.length}`,
    '',
  ];

  const errorTrials = report.trials.filter((t) => t.streamErrors.length > 0);
  if (errorTrials.length > 0) {
    lines.push('## Redacted Stream Errors', '');
    for (const t of errorTrials) {
      lines.push(`- **${t.id}** (${t.mode}): ${t.streamErrors.join(' | ')}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

async function main() {
  loadDotEnvDefaults();
  const parsed = parseBenchmarkCliArgs(process.argv.slice(2));
  if ('help' in parsed) {
    console.log(formatBenchmarkHelp());
    process.exit(0);
  }
  const outcome = await runPreviewBenchmark(parsed);
  console.log(outcome.markdown);
  if (outcome.exitCode !== 0) {
    process.exit(outcome.exitCode);
  }
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  main().catch((err) => {
    const scrubber = new SecretScrubber();
    console.error(
      'Preview benchmark runner failed:',
      scrubber.scrub(err instanceof Error ? err.message : String(err))
    );
    process.exit(1);
  });
}
