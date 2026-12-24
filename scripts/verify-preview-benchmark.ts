import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CitationRecord, RpcFn, WidgetKind } from '../src/lib/contracts';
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
  totalTurns: 48,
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
 * 48-turn LithosAI Base `max` benchmark across all 3 Tutor modes:
 * - 24 Lesson turns (teaching beats, 5 widget kinds, deterministic RPCs, 6 pure search_docs lookups)
 * - 12 Debrief turns (pinned rationale unpacking, missed items, 3 pure search_docs lookups)
 * - 12 Drill turns (remedial dynamic ConceptCheck/ConfigInspector/ArchitectureDiagram widgets + RPCs + lookups)
 */
export const BENCHMARK_TURNS: readonly BenchmarkTurnSpec[] = [
  // === LESSON MODE (24 turns: 1..24) ===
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
    prompt: 'Open a SimulationLab widget for hook_lifecycle so I can test the $500 refund boundary.',
    expectedWidgetKind: 'simulation_lab',
    followUpRpc: 'stepSimulation',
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
    prompt: 'Open a ConfigInspector widget for .claude/hooks.json so I can validate our hook policy config.',
    expectedWidgetKind: 'config_inspector',
    followUpRpc: 'validateConfig',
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
    prompt: 'Open an ArchitectureDiagram showing the agent -> PreToolUse hook -> process_refund escalation flow.',
    expectedWidgetKind: 'architecture_diagram',
    requireCitation: true,
  },
  {
    id: 'lesson-07',
    turnNumber: 7,
    mode: 'lesson',
    prompt: 'Pure lookup without opening a widget: use search_docs to verify how subagents isolate conversation context.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'lesson-08',
    turnNumber: 8,
    mode: 'lesson',
    prompt: 'Open a ScenarioWalkthrough widget for the $750 enterprise refund escalation trade-off.',
    expectedWidgetKind: 'scenario_walkthrough',
    followUpRpc: 'commitScenarioStage',
    requireCitation: true,
  },
  {
    id: 'lesson-09',
    turnNumber: 9,
    mode: 'lesson',
    prompt: 'Explain structured tool error design (isError, errorCategory, isRetryable) for CCA-F Domain 2.',
    requireCitation: true,
  },
  {
    id: 'lesson-10',
    turnNumber: 10,
    mode: 'lesson',
    prompt: 'Open an inline ConceptCheck quiz testing deterministic PreToolUse policy enforcement.',
    expectedWidgetKind: 'concept_check',
    followUpRpc: 'checkConceptAnswer',
    requireCitation: true,
  },
  {
    id: 'lesson-11',
    turnNumber: 11,
    mode: 'lesson',
    prompt: 'Pure lookup without opening a widget: use search_docs to confirm MCP server tools JSON Schema conventions.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'lesson-12',
    turnNumber: 12,
    mode: 'lesson',
    prompt: 'Compare Claude Code managed policy, project CLAUDE.md, and path-scoped .claude/rules/ precedence.',
    requireCitation: true,
  },
  {
    id: 'lesson-13',
    turnNumber: 13,
    mode: 'lesson',
    prompt: 'Open a ConfigInspector widget so we can inspect hooks_json policy rules.',
    expectedWidgetKind: 'config_inspector',
    followUpRpc: 'validateConfig',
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
    prompt: 'Explain why structured output schema validation does not replace semantic verification passes.',
    requireCitation: true,
  },
  {
    id: 'lesson-16',
    turnNumber: 16,
    mode: 'lesson',
    prompt: 'Open a SimulationLab widget to compare allow vs deny policy decisions.',
    expectedWidgetKind: 'simulation_lab',
    followUpRpc: 'stepSimulation',
    requireCitation: true,
  },
  {
    id: 'lesson-17',
    turnNumber: 17,
    mode: 'lesson',
    prompt: 'Describe how prompt compaction preserves the immutable system prefix for prompt cache hits.',
    requireCitation: true,
  },
  {
    id: 'lesson-18',
    turnNumber: 18,
    mode: 'lesson',
    prompt: 'Pure lookup without opening a widget: use search_docs to verify Claude API structured outputs constraints.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'lesson-19',
    turnNumber: 19,
    mode: 'lesson',
    prompt: 'Open an ArchitectureDiagram widget illustrating coordinator-to-subagent scoped handoffs.',
    expectedWidgetKind: 'architecture_diagram',
    requireCitation: true,
  },
  {
    id: 'lesson-20',
    turnNumber: 20,
    mode: 'lesson',
    prompt: 'Explain why tool_choice must stay auto when deep reasoning is enabled.',
    requireCitation: true,
  },
  {
    id: 'lesson-21',
    turnNumber: 21,
    mode: 'lesson',
    prompt: 'Open an inline ConceptCheck quiz to check my understanding of structured handoff fields.',
    expectedWidgetKind: 'concept_check',
    followUpRpc: 'checkConceptAnswer',
    requireCitation: true,
  },
  {
    id: 'lesson-22',
    turnNumber: 22,
    mode: 'lesson',
    prompt: 'Pure lookup without opening a widget: use search_docs to check Claude Code memory precedence docs.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'lesson-23',
    turnNumber: 23,
    mode: 'lesson',
    prompt: 'Summarize the three key Domain 1 escalation invariants before we move to assessment.',
    requireCitation: true,
  },
  {
    id: 'lesson-24',
    turnNumber: 24,
    mode: 'lesson',
    prompt: 'Give a concise closing diagnostic question for Topic 1.3 Lesson 3 with grounded citations.',
    requireCitation: true,
  },

  // === DEBRIEF MODE (12 turns: 25..36) ===
  {
    id: 'debrief-01',
    turnNumber: 25,
    mode: 'debrief',
    prompt: 'Walk me through why my answer on missed item 1 was incorrect based on the pinned rationale.',
    requireCitation: true,
  },
  {
    id: 'debrief-02',
    turnNumber: 26,
    mode: 'debrief',
    prompt: 'Pure lookup without opening a widget: use search_docs to verify the exact PreToolUse denial semantics.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'debrief-03',
    turnNumber: 27,
    mode: 'debrief',
    prompt: 'Contrast the distractor flaw in relying on prompt reminders versus a deterministic PreToolUse hook.',
    requireCitation: true,
  },
  {
    id: 'debrief-04',
    turnNumber: 28,
    mode: 'debrief',
    prompt: 'Which Task Statement does missed item 1 map to, and what pattern should I recognize on exam day?',
    requireCitation: true,
  },
  {
    id: 'debrief-05',
    turnNumber: 29,
    mode: 'debrief',
    prompt: 'Pure lookup without opening a widget: use search_docs to confirm how PostToolUse hooks interact with tool results.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'debrief-06',
    turnNumber: 30,
    mode: 'debrief',
    prompt: 'Explain how to structure an escalation payload when a PreToolUse hook denies a high-value refund.',
    requireCitation: true,
  },
  {
    id: 'debrief-07',
    turnNumber: 31,
    mode: 'debrief',
    prompt: 'How does separating deterministic hooks from probabilistic prompt instructions improve agent reliability?',
    requireCitation: true,
  },
  {
    id: 'debrief-08',
    turnNumber: 32,
    mode: 'debrief',
    prompt: 'Pure lookup without opening a widget: is third-party AWS Bedrock IAM configuration in scope under §17?',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'debrief-09',
    turnNumber: 33,
    mode: 'debrief',
    prompt: 'What subtle clue in the question stem signaled deterministic enforcement over PostToolUse logging?',
    requireCitation: true,
  },
  {
    id: 'debrief-10',
    turnNumber: 34,
    mode: 'debrief',
    prompt: 'Explain how retryable vs non-retryable tool errors complement hook denials during incident triage.',
    requireCitation: true,
  },
  {
    id: 'debrief-11',
    turnNumber: 35,
    mode: 'debrief',
    prompt: 'Summarize the top recurring gap cluster from my submitted attempt before we start remedial drills.',
    requireCitation: true,
  },
  {
    id: 'debrief-12',
    turnNumber: 36,
    mode: 'debrief',
    prompt: 'Recommend the next CCA-F Lesson to reinforce Task Statement 1.5 while keeping this debrief saved.',
    requireCitation: true,
  },

  // === DRILL MODE (12 turns: 37..48, executed inside Debrief per ADR-0003) ===
  {
    id: 'drill-01',
    turnNumber: 37,
    mode: 'drill',
    prompt: 'Start an ungraded remedial ConceptCheck drill on PreToolUse vs PostToolUse hook enforcement.',
    expectedWidgetKind: 'concept_check',
    followUpRpc: 'checkConceptAnswer',
    requireCitation: true,
  },
  {
    id: 'drill-02',
    turnNumber: 38,
    mode: 'drill',
    prompt: 'Confirm why that drill result stays excluded from Topic Test Mastery and explain the key takeaway.',
    requireCitation: true,
  },
  {
    id: 'drill-03',
    turnNumber: 39,
    mode: 'drill',
    prompt: 'Open a remedial ConfigInspector drill to validate hooks.json matcher rules.',
    expectedWidgetKind: 'config_inspector',
    followUpRpc: 'validateConfig',
    requireCitation: true,
  },
  {
    id: 'drill-04',
    turnNumber: 40,
    mode: 'drill',
    prompt: 'Pure lookup without opening a widget: use search_docs to verify Claude Code hooks reference details.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'drill-05',
    turnNumber: 41,
    mode: 'drill',
    prompt: 'Open a remedial ArchitectureDiagram drill mapping the refund policy enforcement path.',
    expectedWidgetKind: 'architecture_diagram',
    requireCitation: true,
  },
  {
    id: 'drill-06',
    turnNumber: 42,
    mode: 'drill',
    prompt: 'Challenge me with one follow-up trade-off question on when to escalate vs retry tool failures.',
    requireCitation: true,
  },
  {
    id: 'drill-07',
    turnNumber: 43,
    mode: 'drill',
    prompt: 'Give me another ungraded remedial ConceptCheck drill on deterministic policy checks.',
    expectedWidgetKind: 'concept_check',
    followUpRpc: 'checkConceptAnswer',
    requireCitation: true,
  },
  {
    id: 'drill-08',
    turnNumber: 44,
    mode: 'drill',
    prompt: 'Pure lookup without opening a widget: use search_docs to confirm compaction immutable prefix rules.',
    isPureSearchDocsLookup: true,
    requireCitation: true,
  },
  {
    id: 'drill-09',
    turnNumber: 45,
    mode: 'drill',
    prompt: 'Open a remedial ConfigInspector drill for .mcp.json and hooks configuration hygiene.',
    expectedWidgetKind: 'config_inspector',
    followUpRpc: 'validateConfig',
    requireCitation: true,
  },
  {
    id: 'drill-10',
    turnNumber: 46,
    mode: 'drill',
    prompt: 'Explain how a coordinator subagent handoff avoids polluting specialist context windows.',
    requireCitation: true,
  },
  {
    id: 'drill-11',
    turnNumber: 47,
    mode: 'drill',
    prompt: 'Open one final ungraded ConceptCheck drill checking CCA-F hook ordering.',
    expectedWidgetKind: 'concept_check',
    followUpRpc: 'checkConceptAnswer',
    requireCitation: true,
  },
  {
    id: 'drill-12',
    turnNumber: 48,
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
  };
  finishReasons: Record<string, number>;
  representativeOutboundPolicy: RepresentativeOutboundPolicyMeta[];
  idleWakeTrial: IdleWakeTrialReport;
  trials: BenchmarkTurnTrialResult[];
}

export interface PreviewBenchmarkConfig {
  baseUrl: string;
  primaryAuthHeader?: string;
  secondaryAuthHeader?: string;
  bypassToken?: string;
  lessonId?: string;
  topicTestFormId?: string;
  idleWakeSeconds?: number;
  outJsonPath?: string;
  outMdPath?: string;
  allowLocalDev?: boolean;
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
    'Live 48-turn LithosAI Base max benchmark + 305s idle-wake release gate.',
    'Authenticates via real WorkOS tokens/cookies with ZERO test adapters.',
    '',
    'Options:',
    '  --base-url <url>            Target deployed Preview/Production URL (required)',
    '  --out-json <path>           Write redacted machine-readable JSON report',
    '  --out-md <path>             Write redacted Markdown summary report',
    '  --idle-wake-seconds <sec>   Idle wake wait in seconds (minimum live duration: 305)',
    '  --lesson-id <id>            Override Lesson ID (default: discovered from Course Home)',
    '  --topic-test-form-id <id>   Override Topic Test formId for Debrief/Drill setup',
    '  --bypass-token <token>      Vercel protection bypass token (or VERCEL_PROTECTION_BYPASS)',
    '  --allow-local-dev           Allow test-adapter endpoint check bypass on loopback only',
    '  --help, -h                  Show this help message',
    '',
    'Auth Environment Variables (never logged or written to reports):',
    '  PREVIEW_PRIMARY_AUTH_HEADER   "Authorization: Bearer <jwt>" or "Cookie: wos-session=..."',
    '  PREVIEW_PRIMARY_BEARER_TOKEN  Raw WorkOS Bearer JWT',
    '  PREVIEW_SECONDARY_AUTH_HEADER or PREVIEW_SECONDARY_BEARER_TOKEN for a different learner',
    '  WORKOS_CLIENT_ID + WORKOS_API_KEY + PREVIEW_{PRIMARY,SECONDARY}_{EMAIL,PASSWORD}',
    '  Live runs require two controlled learners. Primary runs Lesson/idle wake. Secondary runs Debrief/Drill.',
    '',
    'Release Threshold Gates:',
    '  - POST /api/tutor/test-adapter === 404 (test adapters disabled)',
    '  - Zero model/reasoning-effort adjusters (locked Base max / auto)',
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
  let outJsonPath: string | undefined;
  let outMdPath: string | undefined;
  let idleWakeSeconds: number = BENCHMARK_THRESHOLDS.defaultIdleWakeSeconds;
  let lessonId: string | undefined;
  let topicTestFormId: string | undefined;
  let bypassToken = process.env.VERCEL_PROTECTION_BYPASS || undefined;
  let allowLocalDev = false;
  let primaryAuthHeader: string | undefined;
  let secondaryAuthHeader: string | undefined;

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
      case '--allow-local-dev':
        allowLocalDev = true;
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
    outJsonPath,
    outMdPath,
    idleWakeSeconds,
    lessonId,
    topicTestFormId,
    bypassToken,
    allowLocalDev,
    primaryAuthHeader,
    secondaryAuthHeader,
  };
}

export async function runPreviewBenchmark(
  config: PreviewBenchmarkConfig
): Promise<PreviewBenchmarkOutcome> {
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
    auth: primaryAuth,
    scrubber,
    bypassToken: config.bypassToken,
  });
  const secondaryAuth = resolveLearnerAuthProvider('secondary', config.secondaryAuthHeader, scrubber);
  if (!isLoopback && !secondaryAuth) {
    throw new Error('Live benchmarks require a distinct secondary WorkOS learner for Debrief and Drill turns.');
  }
  const debriefClient = secondaryAuth
    ? new PreviewHttpClient({
        baseUrl: config.baseUrl,
        auth: secondaryAuth,
        scrubber,
        bypassToken: config.bypassToken,
      })
    : client;

  // 1. Verify test adapters are disabled (404) — fail IMMEDIATELY if enabled on a live run!
  const testAdaptersDisabled = await verifyTestAdaptersDisabled(client, {
    allowLocalDev: config.allowLocalDev,
  });
  if (!testAdaptersDisabled.passed) {
    const emptyStats = computeLatencyStats([]);
    const abortedReport: PreviewBenchmarkReport = {
      schemaVersion: '1.0',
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
          threshold: `=== ${BENCHMARK_THRESHOLDS.totalTurns}`,
          passed: false,
        },
        validExpectedWidgetRate: {
          value: 0,
          threshold: `>= ${BENCHMARK_THRESHOLDS.minValidExpectedWidgetRate * 100}%`,
          passed: false,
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
          threshold: `<= ${BENCHMARK_THRESHOLDS.maxDeterministicRpcP95Ms}ms`,
          passed: false,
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
      },
      finishReasons: {},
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
  if (debriefClient !== client) {
    await requireDistinctLearners(homeRes.ok ? homeRes.data?.learnerId : null, debriefClient);
  }
  const discovered = discoverCourseTargets(homeRes.data);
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

  // 3. Prepare Debrief session (start -> answer -> submit Topic Test -> POST /api/debrief)
  const neonPoolErrorsAll: string[] = [];
  const startAttemptRes = await startFreshAssessmentAttempt(debriefClient, topicTestFormId);
  let debriefSessionId: string | null = null;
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

  // 4. Verify zero model/effort adjusters (HTML + API + spoofed POST /api/tutor)
  const zeroModelAdjusters = await verifyZeroModelAdjusters(client, {
    lessonId,
    sessionId: lessonSessionId,
    sessionCitations: lessonCitations,
  });

  // 5. Execute all 48 benchmark turns across lesson (24), debrief (12), drill (12)
  const trials: BenchmarkTurnTrialResult[] = [];
  const ttftSamples: number[] = [];
  const ttfcSamples: number[] = [];
  const ttfpSamples: number[] = [];
  const fullTurnSamples: number[] = [];
  const warmOverheadSamples: number[] = [];
  const rpcLatencySamples: number[] = [];
  const finishReasons: Record<string, number> = {};
  const representativeByMode = new Map<TutorBenchmarkMode, RepresentativeOutboundPolicyMeta>();

  let totalInputTokens = 0;
  let totalCompletionTokens = 0;
  let totalCachedTokens = 0;
  let expectedWidgetTurns = 0;
  let validExpectedWidgetTurns = 0;
  let invalidClientPayloadCount = 0;
  let unsolicitedWidgetOnPureSearchDocsCount = 0;
  let secretLeakCount = 0;
  let totalCitedCount = 0;
  let totalValidCitedCount = 0;
  let totalUnallowlistedUrlCount = 0;

  for (const spec of BENCHMARK_TURNS) {
    const turnClient = spec.mode === 'lesson' ? client : debriefClient;
    const targetSessionId =
      spec.mode === 'lesson' ? lessonSessionId : debriefSessionId;
    const citeMap =
      citationsBySession.get(targetSessionId) ?? new Map<number, CitationRecord>();
    const surfaceCache =
      surfaceCacheBySession.get(targetSessionId) ?? new Map<string, Record<string, unknown>>();

    const requestBody = {
      sessionId: targetSessionId,
      logicalTurnId: `bench_${spec.id}_${crypto.randomUUID().slice(0, 8)}`,
      messages: [makeUserUiMessage(spec.prompt)],
    };

    const parsed = await turnClient.streamTutorTurn(requestBody, {
      knownCreateSurfaceById: surfaceCache,
    });

    // Update known citations for this session from any data-citation chunks
    for (const part of parsed.citationParts) {
      mergeCitationsIntoMap(citeMap, part.citations);
    }

    const lockedPolicyObserved = hasLockedTutorPolicy(parsed);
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
    if (parsed.ttfcMs !== null) ttfcSamples.push(parsed.ttfcMs);
    if (parsed.ttfpMs !== null) ttfpSamples.push(parsed.ttfpMs);
    fullTurnSamples.push(parsed.fullTurnMs);
    if (parsed.warmServerOverheadMs !== null) {
      warmOverheadSamples.push(parsed.warmServerOverheadMs);
    }

    // Token splits & finish reason histogram
    if (parsed.inputTokens !== null) totalInputTokens += parsed.inputTokens;
    if (parsed.completionTokens !== null) totalCompletionTokens += parsed.completionTokens;
    if (parsed.cachedTokens !== null) totalCachedTokens += parsed.cachedTokens;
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
    const citationCheck = verifyGroundedCitations(parsed.text, citeMap);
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
        const rpcRes = await turnClient.callA2uiRpc({
          sessionId: targetSessionId,
          surfaceId: targetWidget.surfaceId,
          submissionId,
          fn: spec.followUpRpc,
          args: buildDynamicRpcArgs(spec.followUpRpc, targetWidget),
        });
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

  const wakeDebrief = await debriefClient.getDebriefSession(debriefSessionId);
  if (!wakeDebrief.ok) {
    idleNeonErrors.push(
      `Post-idle debrief session resume failed (HTTP ${wakeDebrief.status}): ${wakeDebrief.rawText.slice(0, 200)}`
    );
  }
  idleNeonErrors.push(...detectNeonPoolErrorStrings([wakeDebrief.rawText]));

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
  const wakeCitationCheck = verifyGroundedCitations(wakeTurn.text, wakeCitations);
  const postWakeTurnCompleted = isCompletedTutorStream(wakeTurn);
  const postWakeTurnCitationsGrounded =
    wakeCitationCheck.grounded && wakeCitationCheck.validCitedIndices.length > 0;

  const uniqueIdleNeonErrors = [...new Set(idleNeonErrors.map((e) => scrubber.scrub(e)))];
  neonPoolErrorsAll.push(...uniqueIdleNeonErrors);

  const idleWakeTrial: IdleWakeTrialReport = {
    sleepSeconds: idleWakeSeconds,
    healthStatus: wakeHealth.status,
    healthDbOk: wakeHealthDbOk,
    lessonResumeStatus: wakeLesson.status,
    debriefResumeStatus: wakeDebrief.status,
    postWakeTurnStatus: wakeTurn.httpStatus,
    ...(wakeTurn.quotaRejection ? { postWakeTurnQuotaRejection: wakeTurn.quotaRejection } : {}),
    postWakeTurnCompleted,
    postWakeTurnCitationsGrounded,
    neonPoolErrors: uniqueIdleNeonErrors,
    passed:
      wakeHealthDbOk &&
      wakeLesson.ok &&
      wakeDebrief.ok &&
      postWakeTurnCompleted &&
      hasLockedTutorPolicy(wakeTurn) &&
      postWakeTurnCitationsGrounded &&
      wakeTurn.a2uiParts.length === 0 &&
      wakeTurn.secretLeaks.length === 0 &&
      uniqueIdleNeonErrors.length === 0,
  };

  // 7. Compute aggregate percentiles & evaluate ALL release gates
  const validExpectedWidgetRate =
    expectedWidgetTurns > 0 ? validExpectedWidgetTurns / expectedWidgetTurns : 0;
  const groundedCitationRate =
    totalUnallowlistedUrlCount === 0 && totalCitedCount > 0
      ? totalValidCitedCount / totalCitedCount
      : 0;

  const warmOverheadStats = computeLatencyStats(warmOverheadSamples);
  const rpcStats = computeLatencyStats(rpcLatencySamples);
  const warmServerOverheadP95Ms = warmOverheadStats.p95 ?? 0;
  const deterministicRpcP95Ms = rpcStats.p95 ?? 0;
  const neonPoolErrorCount = neonPoolErrorsAll.length;

  const representativeOutboundPolicy = [...representativeByMode.values()];
  const unverifiedPolicyTrials = trials.filter((trial) => !trial.lockedPolicyObserved);
  const allOutboundPoliciesLocked =
    unverifiedPolicyTrials.length === 0 && hasLockedTutorPolicy(wakeTurn);
  const zeroModelAdjustersGate: GateCheckResult =
    zeroModelAdjusters.passed && allOutboundPoliciesLocked
      ? zeroModelAdjusters
      : {
          passed: false,
          summary: zeroModelAdjusters.passed
            ? 'One or more turns did not report the locked Base max / auto policy.'
            : zeroModelAdjusters.summary,
          details: [
            ...zeroModelAdjusters.details,
            ...unverifiedPolicyTrials.map((trial) => `Unverified policy on ${trial.id}`),
            ...(hasLockedTutorPolicy(wakeTurn) ? [] : ['Unverified policy on idle-wake turn']),
          ],
        };

  const completedTurns = trials.filter((trial) => trial.completed).length;
  const gates: PreviewBenchmarkReport['gates'] = {
    testAdaptersDisabled,
    zeroModelAdjusters: zeroModelAdjustersGate,
    completedTurns: {
      value: completedTurns,
      threshold: `=== ${BENCHMARK_THRESHOLDS.totalTurns}`,
      passed: completedTurns === BENCHMARK_THRESHOLDS.totalTurns,
    },
    validExpectedWidgetRate: {
      value: Math.round(validExpectedWidgetRate * 10000) / 10000,
      threshold: `>= ${BENCHMARK_THRESHOLDS.minValidExpectedWidgetRate * 100}%`,
      passed: validExpectedWidgetRate >= BENCHMARK_THRESHOLDS.minValidExpectedWidgetRate,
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
        warmOverheadStats.count === BENCHMARK_THRESHOLDS.totalTurns &&
        warmServerOverheadP95Ms <= BENCHMARK_THRESHOLDS.maxWarmServerOverheadP95Ms,
    },
    deterministicRpcP95Ms: {
      value: deterministicRpcP95Ms,
      threshold: `<= ${BENCHMARK_THRESHOLDS.maxDeterministicRpcP95Ms}ms`,
      passed:
        rpcStats.count > 0 &&
        trials.every((trial) => !trial.rpcCheck || trial.rpcCheck.passed) &&
        deterministicRpcP95Ms <= BENCHMARK_THRESHOLDS.maxDeterministicRpcP95Ms,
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
    trials.length === BENCHMARK_THRESHOLDS.totalTurns &&
    gates.testAdaptersDisabled.passed &&
    gates.zeroModelAdjusters.passed &&
    gates.completedTurns.passed &&
    gates.validExpectedWidgetRate.passed &&
    gates.invalidClientPayloadCount.passed &&
    gates.unsolicitedWidgetOnPureSearchDocsCount.passed &&
    gates.secretLeakCount.passed &&
    gates.groundedCitationRate.passed &&
    gates.warmServerOverheadP95Ms.passed &&
    gates.deterministicRpcP95Ms.passed &&
    gates.neonPoolErrorCount.passed;

  const report: PreviewBenchmarkReport = {
    schemaVersion: '1.0',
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
    },
    finishReasons,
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
    `# 48-Turn LithosAI Base \`max\` Benchmark & Idle-Wake Report — ${statusBadge}`,
    '',
    `- **Target:** \`${report.baseUrl}\``,
    `- **Generated:** \`${report.generatedAt}\``,
    `- **Turns Executed:** \`${report.summary.totalTurns}\` (lesson: ${report.summary.turnsByMode.lesson}, debrief: ${report.summary.turnsByMode.debrief}, drill: ${report.summary.turnsByMode.drill})`,
    '',
    '## Release Threshold Gates',
    '',
    '| Gate | Actual | Threshold | Status |',
    '| --- | --- | --- | --- |',
    `| Test Adapters Disabled | ${report.gates.testAdaptersDisabled.summary} | HTTP 404 | ${report.gates.testAdaptersDisabled.passed ? 'PASS' : 'FAIL'} |`,
    `| Zero Model / Effort Adjusters | ${report.gates.zeroModelAdjusters.summary} | Base max / auto | ${report.gates.zeroModelAdjusters.passed ? 'PASS' : 'FAIL'} |`,
    `| Completed Tutor streams | ${report.gates.completedTurns.value} | ${report.gates.completedTurns.threshold} | ${report.gates.completedTurns.passed ? 'PASS' : 'FAIL'} |`,
    `| Valid Expected Widget Rate | ${(report.gates.validExpectedWidgetRate.value * 100).toFixed(1)}% (${report.summary.validExpectedWidgetTurns}/${report.summary.expectedWidgetTurns}) | ${report.gates.validExpectedWidgetRate.threshold} | ${report.gates.validExpectedWidgetRate.passed ? 'PASS' : 'FAIL'} |`,
    `| Invalid Client Payloads | ${report.gates.invalidClientPayloadCount.value} | ${report.gates.invalidClientPayloadCount.threshold} | ${report.gates.invalidClientPayloadCount.passed ? 'PASS' : 'FAIL'} |`,
    `| Unsolicited Widgets on Pure \`search_docs\` | ${report.gates.unsolicitedWidgetOnPureSearchDocsCount.value} | ${report.gates.unsolicitedWidgetOnPureSearchDocsCount.threshold} | ${report.gates.unsolicitedWidgetOnPureSearchDocsCount.passed ? 'PASS' : 'FAIL'} |`,
    `| Secret / Rationale Leaks | ${report.gates.secretLeakCount.value} | ${report.gates.secretLeakCount.threshold} | ${report.gates.secretLeakCount.passed ? 'PASS' : 'FAIL'} |`,
    `| Grounded Citation Rate | ${(report.gates.groundedCitationRate.value * 100).toFixed(1)}% | ${report.gates.groundedCitationRate.threshold} | ${report.gates.groundedCitationRate.passed ? 'PASS' : 'FAIL'} |`,
    `| Warm Server Overhead p95 | ${report.gates.warmServerOverheadP95Ms.value}ms | ${report.gates.warmServerOverheadP95Ms.threshold} | ${report.gates.warmServerOverheadP95Ms.passed ? 'PASS' : 'FAIL'} |`,
    `| Deterministic RPC p95 | ${report.gates.deterministicRpcP95Ms.value}ms | ${report.gates.deterministicRpcP95Ms.threshold} | ${report.gates.deterministicRpcP95Ms.passed ? 'PASS' : 'FAIL'} |`,
    `| Neon Pool Errors and ${report.idleWakeTrial.sleepSeconds}s Idle Wake | ${report.gates.neonPoolErrorCount.value} | ${report.gates.neonPoolErrorCount.threshold} | ${report.gates.neonPoolErrorCount.passed ? 'PASS' : 'FAIL'} |`,
    '',
    '## Calibrated Base `max` Timing Percentiles',
    '',
    '| Metric | Count | Min | Mean | p50 | p95 | p99 | Max |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    `| TTFT | ${report.timings.ttftMs.count} | ${fmtStat(report.timings.ttftMs.min)} | ${fmtStat(report.timings.ttftMs.mean)} | ${fmtStat(report.timings.ttftMs.p50)} | ${fmtStat(report.timings.ttftMs.p95)} | ${fmtStat(report.timings.ttftMs.p99)} | ${fmtStat(report.timings.ttftMs.max)} |`,
    `| TTFC | ${report.timings.ttfcMs.count} | ${fmtStat(report.timings.ttfcMs.min)} | ${fmtStat(report.timings.ttfcMs.mean)} | ${fmtStat(report.timings.ttfcMs.p50)} | ${fmtStat(report.timings.ttfcMs.p95)} | ${fmtStat(report.timings.ttfcMs.p99)} | ${fmtStat(report.timings.ttfcMs.max)} |`,
    `| TTFP (A2UI) | ${report.timings.ttfpMs.count} | ${fmtStat(report.timings.ttfpMs.min)} | ${fmtStat(report.timings.ttfpMs.mean)} | ${fmtStat(report.timings.ttfpMs.p50)} | ${fmtStat(report.timings.ttfpMs.p95)} | ${fmtStat(report.timings.ttfpMs.p99)} | ${fmtStat(report.timings.ttfpMs.max)} |`,
    `| Full Turn | ${report.timings.fullTurnMs.count} | ${fmtStat(report.timings.fullTurnMs.min)} | ${fmtStat(report.timings.fullTurnMs.mean)} | ${fmtStat(report.timings.fullTurnMs.p50)} | ${fmtStat(report.timings.fullTurnMs.p95)} | ${fmtStat(report.timings.fullTurnMs.p99)} | ${fmtStat(report.timings.fullTurnMs.max)} |`,
    `| Warm Server Overhead | ${report.timings.warmServerOverheadMs.count} | ${fmtStat(report.timings.warmServerOverheadMs.min)} | ${fmtStat(report.timings.warmServerOverheadMs.mean)} | ${fmtStat(report.timings.warmServerOverheadMs.p50)} | ${fmtStat(report.timings.warmServerOverheadMs.p95)} | ${fmtStat(report.timings.warmServerOverheadMs.p99)} | ${fmtStat(report.timings.warmServerOverheadMs.max)} |`,
    `| Deterministic RPC | ${report.timings.deterministicRpcMs.count} | ${fmtStat(report.timings.deterministicRpcMs.min)} | ${fmtStat(report.timings.deterministicRpcMs.mean)} | ${fmtStat(report.timings.deterministicRpcMs.p50)} | ${fmtStat(report.timings.deterministicRpcMs.p95)} | ${fmtStat(report.timings.deterministicRpcMs.p99)} | ${fmtStat(report.timings.deterministicRpcMs.max)} |`,
    '',
    '## Token Usage, Prefix Cache & Finish Reasons',
    '',
    `- **Input Tokens:** ${report.tokens.totalInputTokens}`,
    `- **Completion Tokens:** ${report.tokens.totalCompletionTokens}`,
    `- **Cached Tokens:** ${report.tokens.totalCachedTokens} (${report.tokens.prefixCacheRatio !== null ? `${(report.tokens.prefixCacheRatio * 100).toFixed(1)}%` : 'n/a'})`,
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
