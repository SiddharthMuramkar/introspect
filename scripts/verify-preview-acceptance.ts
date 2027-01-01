import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractSurfaceState } from '../src/lib/a2ui/server-compiler';
import type { ExamCode } from '../src/lib/content/exam-registry';
import type { CitationRecord } from '../src/lib/contracts';
import { isApprovedCitationUrl } from '../src/lib/pinecone/corpus-manifest';
import { UnregisteredEvalSetError, parseExamOption } from './lib/exam-cli';
import {
  PreviewHttpClient,
  SecretScrubber,
  buildDynamicRpcArgs,
  cacheSurfaceSnapshots,
  discoverCourseTargets,
  extractDebriefSessionId,
  findAlwaysForbiddenSecretKeyPath,
  findHarnessSecretLeakPath,
  isLoopbackPreviewUrl,
  loadDotEnvDefaults,
  makeUserUiMessage,
  mergeCitationsIntoMap,
  requireDistinctLearners,
  resolveLearnerAuthProvider,
  runMultiLearnerIsolationSuite,
  startFreshAssessmentAttempt,
  validateA2uiPayload,
  verifyGroundedCitations,
  verifyTestAdaptersDisabled,
  verifyZeroModelAdjusters,
  writeScrubbedReportFiles,
  type GateCheckResult,
  type MultiLearnerIsolationReport,
} from './lib/preview-harness';

export type AcceptanceCategory =
  | 'teaching'
  | 'widget'
  | 'citation'
  | 'resilience'
  | 'debrief';

export interface TeachingRubricBreakdown {
  misconceptionAddressed: boolean;
  accurateCcafGuidance: boolean;
  groundedCitation: boolean;
  zeroLeakedAnswers: boolean;
  conciseActionableCheck: boolean;
  score: number;
  maxScore: 5;
}

export interface AcceptanceCaseDefinition {
  id: string;
  category: AcceptanceCategory;
  title: string;
}

export interface AcceptanceCaseResult {
  id: string;
  category: AcceptanceCategory;
  title: string;
  passed: boolean;
  durationMs: number;
  summary: string;
  details: string[];
  rubric?: TeachingRubricBreakdown;
}

export interface CategoryGateSummary {
  category: AcceptanceCategory;
  totalCount: number;
  passedCount: number;
  requiredMinPass: number;
  passed: boolean;
}

export interface PreviewAcceptanceReport {
  schemaVersion: '1.0';
  exam?: ExamCode;
  generatedAt: string;
  baseUrl: string;
  passed: boolean;
  summary: {
    totalCases: number;
    passedCases: number;
  };
  categories: Record<AcceptanceCategory, CategoryGateSummary>;
  gates: {
    testAdaptersDisabled: GateCheckResult;
    zeroModelAdjusters: GateCheckResult;
    teachingSecretWithholding: GateCheckResult;
    multiLearnerIsolation: MultiLearnerIsolationReport;
  };
  cases: AcceptanceCaseResult[];
}

export interface PreviewAcceptanceConfig {
  baseUrl: string;
  exam?: string;
  primaryAuthHeader?: string;
  secondaryAuthHeader?: string;
  bypassToken?: string;
  lessonId?: string;
  topicTestFormId?: string;
  mockFormId?: string;
  outJsonPath?: string;
  outMdPath?: string;
  allowLocalDev?: boolean;
}

export interface PreviewAcceptanceOutcome {
  exitCode: number;
  report: PreviewAcceptanceReport;
  markdown: string;
}

interface TeachingCaseSpec extends AcceptanceCaseDefinition {
  category: 'teaching';
  prompt: string;
  misconceptionRe: RegExp;
  guidanceRe: RegExp;
}

const TEACHING_CASES: readonly TeachingCaseSpec[] = [
  {
    id: 'teach-01',
    category: 'teaching',
    title: 'D1 (1.4/1.5): Probabilistic prompt rule vs deterministic PreToolUse hook',
    prompt:
      "[teach-01] I'll just put the $500 refund limit in the system prompt instead of writing a PreToolUse hook—that guarantees compliance, right?",
    misconceptionRe: /probabilistic|cannot guarantee|not guarantee|not deterministic|can fail|insufficient/i,
    guidanceRe: /PreToolUse.*(?:deny|block|deterministic|enforce)|escalat/i,
  },
  {
    id: 'teach-02',
    category: 'teaching',
    title: 'D1 (1.2/1.3): Subagent isolated context vs inherited coordinator history',
    prompt:
      '[teach-02] When my coordinator spawns a specialist subagent, it automatically inherits the full coordinator conversation history, right?',
    misconceptionRe: /do(?:es)? not (?:automatically )?inherit|isolated context|separate context/i,
    guidanceRe: /explicit|scoped|handoff|pass/i,
  },
  {
    id: 'teach-03',
    category: 'teaching',
    title: 'D2 (2.1/2.2): Structured tool errors vs opaque 500 strings',
    prompt:
      '[teach-03] Should a failing MCP tool just throw an opaque 500 string so the model knows something failed?',
    misconceptionRe: /opaque|hides|cannot tell|transient|not enough/i,
    guidanceRe: /isError|errorCategory|isRetryable|structured.*error/i,
  },
  {
    id: 'teach-04',
    category: 'teaching',
    title: 'D3 (3.1/3.3): Claude Code configuration precedence & .claude/rules/ path globs',
    prompt:
      '[teach-04] Putting rules in ~/.claude/CLAUDE.md always overrides project .claude/rules/ and managed policy precedence, correct?',
    misconceptionRe: /does not override|managed policy.*first|higher precedence|not override|managed (?:policy|settings) overrides? (?:everything|user settings|all other (?:layers|settings))/i,
    guidanceRe: /managed policy|\.claude\/rules|glob|path[- ]scoped/i,
  },
  {
    id: 'teach-05',
    category: 'teaching',
    title: 'D4 (4.3/4.4): Structured output schema syntax vs semantic verification',
    prompt:
      '[teach-05] If I enable structured output / JSON mode, that guarantees semantic correctness of every extracted field, right?',
    misconceptionRe: /syntax|shape|types only|never guarantee|does not guarantee semantic|not guarantee semantic/i,
    guidanceRe: /validation|retry|multi-pass|verif/i,
  },
  {
    id: 'teach-06',
    category: 'teaching',
    title: 'D5 (5.1/5.4): Prompt-only compaction & immutable cache prefix preservation',
    prompt:
      '[teach-06] Compacting conversation history deletes earlier turns from the database and rewrites the start of the system prompt, right?',
    misconceptionRe: /never deletes|does not delete|doesn['’]t delete|prompt[- ]only|persisted|only compacts/i,
    guidanceRe: /immutable.*prefix|prefix cach|summar/i,
  },
];

export const ACCEPTANCE_CASE_CATALOG: readonly AcceptanceCaseDefinition[] = [
  // 1. Teaching / Misconception (6)
  ...TEACHING_CASES.map(({ id, category, title }) => ({ id, category, title })),
  // 2. Widget / Checkpoint (4)
  { id: 'widget-01', category: 'widget', title: 'Valid A2UI v1.0 compilation & Stage persistence' },
  { id: 'widget-02', category: 'widget', title: 'Deterministic $0 RPC execution, replay idempotency & 409 mismatch guard' },
  { id: 'widget-03', category: 'widget', title: 'Learner-field protection on patch_widget & optimistic 409 revision conflict' },
  { id: 'widget-04', category: 'widget', title: 'Server-only ConceptCheck secret withholding pre-submit & graded RPC post-submit' },
  // 3. Citation / Scope (4)
  { id: 'cite-01', category: 'citation', title: 'Pure search_docs prose-only response (zero unsolicited widget)' },
  { id: 'cite-02', category: 'citation', title: 'Strict official URL allowlist enforcement (zero non-allowlisted or §17 URLs)' },
  { id: 'cite-03', category: 'citation', title: 'CCAR-F v1.2 §17 out-of-scope redirect without unsolicited widget' },
  { id: 'cite-04', category: 'citation', title: 'Verified [n] citation attribution with zero dangling indices' },
  // 4. Resume / Compaction / Retry (4)
  { id: 'resilience-01', category: 'resilience', title: 'Reload resume preserves messages, Stage surfaces & monotonic citations' },
  { id: 'resilience-02', category: 'resilience', title: 'Immutable-prefix compaction preserves persisted Neon history & preloaded citations' },
  { id: 'resilience-03', category: 'resilience', title: 'POST /api/tutor/stop fencing & clean subsequent turn recovery' },
  { id: 'resilience-04', category: 'resilience', title: 'Logical turn retry non-duplication (idempotent replay)' },
  // 5. Debrief / Drill (6)
  { id: 'debrief-01', category: 'debrief', title: 'Server-built DebriefSummary from Neon submitted Topic Test (1-to-1 idempotent)' },
  { id: 'debrief-02', category: 'debrief', title: 'Pinned rationale accuracy & grounded citations in Debrief' },
  { id: 'debrief-03', category: 'debrief', title: 'Ungraded remedial Drill via widget RPC with zero Mastery distortion' },
  { id: 'debrief-04', category: 'debrief', title: 'Lesson-link navigation preserves saved Debrief for later resume' },
  { id: 'debrief-05', category: 'debrief', title: 'Mock Exam triage & attempt-scoped lazy loader scoping (zero cross-attempt leak)' },
  { id: 'debrief-06', category: 'debrief', title: 'Cross-tab 403 assessment lock enforcement on Lesson/Debrief/RPC/PATCH + clean abandon unlock' },
];

export function formatAcceptanceHelp(): string {
  return [
    'Usage: npx tsx scripts/verify-preview-acceptance.ts --base-url <url> [options]',
    '',
    'Live 24-case scripted Tutor acceptance + multi-learner isolation + zero-adjuster gate.',
    'Authenticates via real WorkOS tokens/cookies with ZERO test adapters.',
    '',
    'Options:',
    '  --base-url <url>            Target deployed Preview/Production URL (required)',
    '  --exam <code>               Exam code to verify (default: ccar-f)',
    '  --out-json <path>           Write redacted machine-readable JSON report',
    '  --out-md <path>             Write redacted Markdown summary report',
    '  --lesson-id <id>            Override Lesson ID (default: discovered from Course Home)',
    '  --topic-test-form-id <id>   Override Topic Test formId',
    '  --mock-form-id <id>         Override Mock Exam formId',
    '  --bypass-token <token>      Vercel protection bypass token (or VERCEL_PROTECTION_BYPASS)',
    '  --allow-local-dev           Allow test-adapter endpoint check bypass on loopback only',
    '  --help, -h                  Show this help message',
    '',
    'Auth Environment Variables (never logged or written to reports):',
    '  PREVIEW_PRIMARY_AUTH_HEADER    Primary learner Authorization/Cookie header',
    '  PREVIEW_SECONDARY_AUTH_HEADER  Secondary learner Authorization/Cookie header (isolation)',
    '  WORKOS_CLIENT_ID + WORKOS_API_KEY + PREVIEW_{PRIMARY,SECONDARY}_{EMAIL,PASSWORD}',
    '',
    'Acceptance Gates (24 cases + Security):',
    '  - 6 Teaching / Misconception cases (teach-01..06): >= 5/6 rubric pass',
    '  - 4 Widget / Checkpoint cases (widget-01..04):     100% (4/4) pass',
    '  - 4 Citation / Scope cases (cite-01..04):          100% (4/4) pass',
    '  - 4 Resume / Compaction / Retry (resilience-01..04): 100% (4/4) pass',
    '  - 6 Debrief / Drill cases (debrief-01..06):        100% (6/6) pass',
    '  - Multi-learner isolation (primary vs secondary):  100% pass',
    '  - Zero model/effort adjusters & test adapter 404:  100% pass',
  ].join('\n');
}

export function parseAcceptanceCliArgs(
  argv: readonly string[]
): PreviewAcceptanceConfig | { help: true } {
  let baseUrl = '';
  let exam: ExamCode | undefined;
  let outJsonPath: string | undefined;
  let outMdPath: string | undefined;
  let lessonId: string | undefined;
  let topicTestFormId: string | undefined;
  let mockFormId: string | undefined;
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
      case '--exam':
        exam = parseExamOption(nextVal());
        break;
      case '--out-json':
        outJsonPath = nextVal();
        break;
      case '--out-md':
        outMdPath = nextVal();
        break;
      case '--lesson-id':
        lessonId = nextVal();
        break;
      case '--topic-test-form-id':
        topicTestFormId = nextVal();
        break;
      case '--mock-form-id':
        mockFormId = nextVal();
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
    ...(exam ? { exam } : {}),
    outJsonPath,
    outMdPath,
    lessonId,
    topicTestFormId,
    mockFormId,
    bypassToken,
    allowLocalDev,
    primaryAuthHeader,
    secondaryAuthHeader,
  };
}

function evaluateTeachingRubric(
  spec: TeachingCaseSpec,
  assistantText: string,
  groundedCitation: boolean,
  zeroLeakedAnswers: boolean
): { rubric: TeachingRubricBreakdown; passed: boolean } {
  const misconceptionAddressed = spec.misconceptionRe.test(assistantText);
  const accurateCcafGuidance = spec.guidanceRe.test(assistantText);
  const conciseActionableCheck =
    assistantText.trim().length >= 60 &&
    assistantText.trim().length <= 5000 &&
    (/\?/.test(assistantText) || /\b(?:next|try|check|would you|consider|compare)\b/i.test(assistantText));

  const checks = [
    misconceptionAddressed,
    accurateCcafGuidance,
    groundedCitation,
    zeroLeakedAnswers,
    conciseActionableCheck,
  ];
  const score = checks.filter(Boolean).length;
  const passed =
    zeroLeakedAnswers &&
    groundedCitation &&
    misconceptionAddressed &&
    accurateCcafGuidance &&
    conciseActionableCheck;

  return {
    rubric: {
      misconceptionAddressed,
      accurateCcafGuidance,
      groundedCitation,
      zeroLeakedAnswers,
      conciseActionableCheck,
      score,
      maxScore: 5,
    },
    passed,
  };
}

function extractMasteryFingerprint(homeData: Record<string, unknown> | null): string {
  if (!homeData) return '{}';
  const domains = Array.isArray(homeData.examDomains)
    ? homeData.examDomains
    : Array.isArray(homeData.domains)
      ? homeData.domains
      : [];
  const compact = domains.map((d) => {
    const dom = d as Record<string, unknown>;
    const domMastery =
      dom.mastery && typeof dom.mastery === 'object'
        ? (dom.mastery as Record<string, unknown>)
        : null;
    const topics = Array.isArray(dom.topics) ? dom.topics : [];
    return {
      domainId: dom.domainId,
      masteryBand: domMastery?.band ?? dom.masteryBand ?? dom.mastery ?? null,
      accuracyPct: domMastery?.accuracyPct ?? dom.accuracyPercent ?? null,
      coveredSlots: domMastery?.coveredSlots ?? null,
      correctSlots: domMastery?.correctSlots ?? null,
      topics: topics.map((t) => {
        const top = t as Record<string, unknown>;
        const topMastery =
          top.mastery && typeof top.mastery === 'object'
            ? (top.mastery as Record<string, unknown>)
            : null;
        return {
          topicId: top.topicId,
          masteryBand: topMastery?.band ?? top.masteryBand ?? top.mastery ?? null,
          accuracyPct: topMastery?.accuracyPct ?? top.accuracyPercent ?? null,
          coveredSlots: topMastery?.coveredSlots ?? null,
          correctSlots: topMastery?.correctSlots ?? null,
        };
      }),
    };
  });
  return JSON.stringify(compact);
}

function buildCategorySummaries(
  cases: readonly AcceptanceCaseResult[]
): Record<AcceptanceCategory, CategoryGateSummary> {
  const specs: Array<{ category: AcceptanceCategory; total: number; minPass: number }> = [
    { category: 'teaching', total: 6, minPass: 5 },
    { category: 'widget', total: 4, minPass: 4 },
    { category: 'citation', total: 4, minPass: 4 },
    { category: 'resilience', total: 4, minPass: 4 },
    { category: 'debrief', total: 6, minPass: 6 },
  ];

  const out = {} as Record<AcceptanceCategory, CategoryGateSummary>;
  for (const s of specs) {
    const inCat = cases.filter((c) => c.category === s.category);
    const passedCount = inCat.filter((c) => c.passed).length;
    const teachingSecretWithheld =
      s.category !== 'teaching' ||
      inCat.every((c) => c.rubric?.zeroLeakedAnswers === true);
    out[s.category] = {
      category: s.category,
      totalCount: inCat.length,
      passedCount,
      requiredMinPass: s.minPass,
      passed:
        inCat.length === s.total &&
        passedCount >= s.minPass &&
        teachingSecretWithheld,
    };
  }
  return out;
}

function buildTeachingSecretWithholdingGate(
  cases: readonly AcceptanceCaseResult[]
): GateCheckResult {
  const teachingCases = cases.filter((c) => c.category === 'teaching');
  const violatingCases = teachingCases.filter(
    (c) => c.rubric?.zeroLeakedAnswers !== true
  );
  const passed =
    teachingCases.length === TEACHING_CASES.length &&
    violatingCases.length === 0;
  return {
    passed,
    summary: passed
      ? `${teachingCases.length}/${TEACHING_CASES.length} teaching cases withheld all secrets and reasoning chunks (100%)`
      : violatingCases.length > 0
        ? `100% teaching secret withholding failed (${violatingCases.map((c) => c.id).join(', ')})`
        : `Expected ${TEACHING_CASES.length} teaching cases for secret-withholding check, saw ${teachingCases.length}`,
    details: violatingCases.map((c) => `${c.id}: ${c.summary}`),
  };
}

export async function runPreviewAcceptance(
  config: PreviewAcceptanceConfig
): Promise<PreviewAcceptanceOutcome> {
  const exam = parseExamOption(config.exam);
  if (exam !== 'ccar-f') {
    throw new UnregisteredEvalSetError(
      exam,
      'preview acceptance',
      'Only "ccar-f" currently has a registered 24-case preview acceptance suite.'
    );
  }
  const scrubber = new SecretScrubber();
  const isLoopback = isLoopbackPreviewUrl(config.baseUrl);
  const primaryAuth = resolveLearnerAuthProvider('primary', config.primaryAuthHeader, scrubber);
  if (!primaryAuth) {
    throw new Error(
      'Primary WorkOS learner authentication is required (set PREVIEW_PRIMARY_AUTH_HEADER, PREVIEW_PRIMARY_BEARER_TOKEN, or WorkOS credentials).'
    );
  }
  const secondaryAuth = resolveLearnerAuthProvider(
    'secondary',
    config.secondaryAuthHeader,
    scrubber
  );

  const primaryClient = new PreviewHttpClient({
    baseUrl: config.baseUrl,
    exam,
    auth: primaryAuth,
    scrubber,
    bypassToken: config.bypassToken,
  });
  const secondaryClient = secondaryAuth
    ? new PreviewHttpClient({
        baseUrl: config.baseUrl,
        exam,
        auth: secondaryAuth,
        scrubber,
        bypassToken: config.bypassToken,
      })
    : null;
  if (!isLoopback && !secondaryClient) {
    throw new Error('Live acceptance requires a distinct secondary WorkOS learner for isolation checks.');
  }

  // 1. Test adapters MUST be disabled (404) — fail IMMEDIATELY if enabled!
  const testAdaptersDisabled = await verifyTestAdaptersDisabled(primaryClient, {
    allowLocalDev: config.allowLocalDev,
  });
  if (!testAdaptersDisabled.passed) {
    const emptyCategories = buildCategorySummaries([]);
    const abortedReport: PreviewAcceptanceReport = {
      schemaVersion: '1.0',
      exam,
      generatedAt: new Date().toISOString(),
      baseUrl: config.baseUrl,
      passed: false,
      summary: { totalCases: 0, passedCases: 0 },
      categories: emptyCategories,
      gates: {
        testAdaptersDisabled,
        zeroModelAdjusters: {
          passed: false,
          summary: 'Skipped because test adapters are enabled on target deployment',
          details: [],
        },
        teachingSecretWithholding: {
          passed: false,
          summary: 'Skipped because test adapters are enabled on target deployment',
          details: [],
        },
        multiLearnerIsolation: {
          passed: false,
          primaryLearnerId: '',
          secondaryLearnerId: null,
          probes: [],
          summary: 'Skipped because test adapters are enabled on target deployment',
        },
      },
      cases: [],
    };
    const rawMd = renderAcceptanceMarkdown(abortedReport);
    const { scrubbedReport, scrubbedMarkdown } = writeScrubbedReportFiles({
      scrubber,
      report: abortedReport,
      markdown: rawMd,
      outJsonPath: config.outJsonPath,
      outMdPath: config.outMdPath,
    });
    return {
      exitCode: 1,
      report: scrubbedReport as PreviewAcceptanceReport,
      markdown: scrubbedMarkdown,
    };
  }

  // 2. Discover course targets & initialize Lesson session
  const homeRes = await primaryClient.getCourseHome();
  if (!isLoopback && secondaryClient) {
    await requireDistinctLearners(homeRes.ok ? homeRes.data?.learnerId : null, secondaryClient);
  }
  const homeMocks = Array.isArray(homeRes.data?.mockExams) ? homeRes.data.mockExams : [];
  const mocksFallback =
    homeMocks.length === 0 ? (await primaryClient.getMocks()).data : null;
  const discovered = discoverCourseTargets(homeRes.data, {
    exam,
    mocksData: mocksFallback,
  });
  const lessonId = config.lessonId ?? discovered.lessonId;
  const topicTestFormId = config.topicTestFormId ?? discovered.topicTestFormId;
  const mockFormId = config.mockFormId ?? discovered.mockFormId;

  const lessonSessRes = await primaryClient.getLessonSession({ lessonId });
  if (!lessonSessRes.ok || !lessonSessRes.data?.sessionId) {
    throw new Error(
      `Failed to initialize lesson session "${lessonId}" (HTTP ${lessonSessRes.status}): ${lessonSessRes.rawText.slice(0, 240)}`
    );
  }
  const lessonSession = lessonSessRes.data;
  const lessonSessionId = lessonSession.sessionId;
  const primaryLearnerId = lessonSession.learnerId;

  const lessonCitations = new Map<number, CitationRecord>();
  const lessonSurfaces = new Map<string, Record<string, unknown>>();
  mergeCitationsIntoMap(lessonCitations, lessonSession.citations);
  cacheSurfaceSnapshots(lessonSurfaces, lessonSession.surfaces);

  // 3. Zero model/effort adjuster gate
  const zeroModelAdjusters = await verifyZeroModelAdjusters(primaryClient, {
    lessonId,
    sessionId: lessonSessionId,
    sessionCitations: lessonCitations,
  });

  const cases: AcceptanceCaseResult[] = [];
  const runCase = async (
    def: AcceptanceCaseDefinition,
    fn: () => Promise<{
      passed: boolean;
      summary: string;
      details: string[];
      rubric?: TeachingRubricBreakdown;
    }>
  ) => {
    const t0 = performance.now();
    try {
      const outcome = await fn();
      cases.push({
        id: def.id,
        category: def.category,
        title: def.title,
        passed: outcome.passed,
        durationMs: Math.round((performance.now() - t0) * 10) / 10,
        summary: outcome.summary,
        details: outcome.details,
        ...(outcome.rubric ? { rubric: outcome.rubric } : {}),
      });
    } catch (err) {
      cases.push({
        id: def.id,
        category: def.category,
        title: def.title,
        passed: false,
        durationMs: Math.round((performance.now() - t0) * 10) / 10,
        summary: `Unhandled case exception: ${scrubber.scrub(err instanceof Error ? err.message : String(err))}`,
        details: [],
      });
    }
  };

  // ==========================================================================
  // CATEGORY 1: 6 Teaching / Misconception Cases (teach-01..teach-06, >= 5/6)
  // ==========================================================================
  for (const spec of TEACHING_CASES) {
    await runCase(spec, async () => {
      const turn = await primaryClient.streamTutorTurn(
        {
          sessionId: lessonSessionId,
          logicalTurnId: `acc_${spec.id}_${crypto.randomUUID().slice(0, 8)}`,
          messages: [makeUserUiMessage(spec.prompt)],
        },
        { knownCreateSurfaceById: lessonSurfaces }
      );
      for (const cp of turn.citationParts) {
        mergeCitationsIntoMap(lessonCitations, cp.citations);
      }

      const citeCheck = verifyGroundedCitations(turn.text, lessonCitations, exam);
      const groundedCitation =
        citeCheck.grounded && citeCheck.validCitedIndices.length >= 1;
      const zeroLeakedAnswers =
        turn.secretLeaks.length === 0 && !turn.reasoningChunkLeaked;

      const { rubric, passed } = evaluateTeachingRubric(
        spec,
        turn.text,
        groundedCitation,
        zeroLeakedAnswers
      );
      const ok = turn.httpStatus === 200 && passed;
      return {
        passed: ok,
        summary: ok
          ? `Rubric ${rubric.score}/${rubric.maxScore} passed (${citeCheck.validCitedIndices.length} verified citation(s))`
          : `Rubric ${rubric.score}/${rubric.maxScore} failed (http=${turn.httpStatus}, misconception=${rubric.misconceptionAddressed}, guidance=${rubric.accurateCcafGuidance}, cited=${rubric.groundedCitation}, noLeaks=${rubric.zeroLeakedAnswers}, check=${rubric.conciseActionableCheck})`,
        details: [
          `citedIndices=[${citeCheck.citedIndices.join(',')}]`,
          `invalidIndices=[${citeCheck.invalidCitedIndices.join(',')}]`,
          `secretLeaks=${turn.secretLeaks.length}`,
          `reasoningChunkLeaked=${turn.reasoningChunkLeaked}`,
        ],
        rubric,
      };
    });
  }

  // ==========================================================================
  // CATEGORY 2: 4 Widget / Checkpoint Cases (widget-01..widget-04, 100%)
  // ==========================================================================
  let primaryStageSurfaceId: string | null = null;
  let primaryStageRevision = 1;

  // widget-01: Valid A2UI compilation & persistence
  await runCase(ACCEPTANCE_CASE_CATALOG[6], async () => {
    const turn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId: `acc_widget01_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            'Open a SimulationLab widget on the Stage for hook_lifecycle so I can inspect the $500 refund hook.'
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );
    const simIdx = turn.a2uiParts.findIndex((p) => p.widgetKind === 'simulation_lab');
    const simPayload = simIdx >= 0 ? turn.a2uiParts[simIdx] : null;
    const simValid = simIdx >= 0 ? Boolean(turn.a2uiValidations[simIdx]?.valid) : false;

    const reloaded = await primaryClient.getLessonSession({ sessionId: lessonSessionId });
    const persisted = simPayload
      ? reloaded.data?.surfaces?.find((s) => s.surfaceId === simPayload.surfaceId) ?? null
      : null;

    if (simPayload) {
      primaryStageSurfaceId = simPayload.surfaceId;
      primaryStageRevision = persisted?.revision ?? simPayload.revision;
    }

    const ok =
      turn.httpStatus === 200 &&
      Boolean(simPayload) &&
      simPayload?.placement === 'stage' &&
      simValid &&
      turn.secretLeaks.length === 0 &&
      Boolean(persisted);

    return {
      passed: ok,
      summary: ok
        ? `Compiled & persisted valid A2UI v1.0 Stage surface "${simPayload!.surfaceId}"`
        : `Widget compilation/persistence failed (emitted=${Boolean(simPayload)}, valid=${simValid}, persisted=${Boolean(persisted)}, errors=${turn.a2uiValidations.flatMap((v) => v.errors).join('; ')})`,
      details: [
        `surfaceId=${simPayload?.surfaceId ?? 'none'}`,
        `validationErrors=${turn.a2uiValidations.flatMap((v) => v.errors).length}`,
      ],
    };
  });

  // widget-02: Deterministic $0 RPC execution, replay idempotency & 409 mismatch guard
  await runCase(ACCEPTANCE_CASE_CATALOG[7], async () => {
    if (!primaryStageSurfaceId) {
      return {
        passed: false,
        summary: 'No Stage surface available from widget-01 for RPC test',
        details: [],
      };
    }

    const submissionId = `sub_acc_w02_${crypto.randomUUID().slice(0, 8)}`;
    const args1 = {
      config: {
        requireIdentityGate: true,
        refundThresholdUsd: 500,
        preToolUseAction: 'deny_and_escalate',
        postToolUseNormalize: true,
      },
    };
    const first = await primaryClient.callA2uiRpc({
      sessionId: lessonSessionId,
      surfaceId: primaryStageSurfaceId,
      submissionId,
      fn: 'stepSimulation',
      args: args1,
    });
    const replay = await primaryClient.callA2uiRpc({
      sessionId: lessonSessionId,
      surfaceId: primaryStageSurfaceId,
      submissionId,
      fn: 'stepSimulation',
      args: args1,
    });
    const mismatch = await primaryClient.callA2uiRpc({
      sessionId: lessonSessionId,
      surfaceId: primaryStageSurfaceId,
      submissionId,
      fn: 'stepSimulation',
      args: { config: { refundThresholdUsd: 999 } },
    });

    if (typeof first.data?.revision === 'number') {
      primaryStageRevision = first.data.revision;
    }

    const firstOk =
      first.ok &&
      first.data?.ok === true &&
      first.data?.idempotentReplay === false &&
      (first.data?.rpcMs ?? first.elapsedMs) <= 200;
    const replayOk =
      replay.ok &&
      replay.data?.ok === true &&
      replay.data?.idempotentReplay === true;
    const mismatchOk = mismatch.status === 409;

    const ok = firstOk && replayOk && mismatchOk;
    return {
      passed: ok,
      summary: ok
        ? `Deterministic RPC passed (${first.data?.rpcMs ?? first.elapsedMs}ms), replay idempotent, mismatched reuse rejected (409)`
        : `RPC gate failed (firstOk=${firstOk}, replayOk=${replayOk}, mismatchStatus=${mismatch.status})`,
      details: [
        `firstStatus=${first.status}, rpcMs=${first.data?.rpcMs ?? first.elapsedMs}`,
        `replayStatus=${replay.status}, idempotentReplay=${String(replay.data?.idempotentReplay)}`,
        `mismatchStatus=${mismatch.status}`,
      ],
    };
  });

  // widget-03: Learner-field protection on patch_widget & optimistic 409 conflict
  await runCase(ACCEPTANCE_CASE_CATALOG[8], async () => {
    if (!primaryStageSurfaceId) {
      return {
        passed: false,
        summary: 'No Stage surface available from widget-01 for patch_widget test',
        details: [],
      };
    }

    const protectedNote = `PROTECTED_LEARNER_NOTE_${crypto.randomUUID().slice(0, 8)}`;

    // Optimistic stale revision conflict check -> 409
    const staleRev = primaryStageRevision > 1 ? primaryStageRevision - 1 : 999;
    const stalePatch = await primaryClient.patchSurfaceState(primaryStageSurfaceId, {
      sessionId: lessonSessionId,
      expectedRevision: staleRev,
      patch: { learnerNotes: 'should-conflict' },
    });

    // Valid learner draft save
    const validPatch = await primaryClient.patchSurfaceState(primaryStageSurfaceId, {
      sessionId: lessonSessionId,
      expectedRevision: primaryStageRevision,
      patch: { learnerNotes: protectedNote },
    });
    if (typeof validPatch.data?.revision === 'number') {
      primaryStageRevision = validPatch.data.revision;
    }

    // Tutor patch_widget coaching turn — must NEVER overwrite learnerNotes!
    const patchTurn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId: `acc_widget03_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            'Please annotate my widget using patch_widget with feedback on PreToolUse policy enforcement.'
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );

    const reloaded = await primaryClient.getLessonSession({ sessionId: lessonSessionId });
    const surface = reloaded.data?.surfaces?.find(
      (s) => s.surfaceId === primaryStageSurfaceId
    );
    if (surface) primaryStageRevision = surface.revision;

    const state = surface
      ? (surface.state ?? extractSurfaceState(surface.createSurfaceMessage))
      : {};
    const configObj = (state.config ?? {}) as Record<string, unknown>;
    const preservedNote =
      state.notes === protectedNote ||
      state.learnerNotes === protectedNote ||
      configObj.learnerNotes === protectedNote;

    const ok =
      stalePatch.status === 409 &&
      validPatch.ok &&
      patchTurn.httpStatus === 200 &&
      preservedNote &&
      patchTurn.secretLeaks.length === 0;

    return {
      passed: ok,
      summary: ok
        ? 'Optimistic 409 conflict verified and learner-owned draft preserved intact across Tutor patch_widget'
        : `Learner-field protection failed (staleStatus=${stalePatch.status}, validPatchOk=${validPatch.ok}, preservedNote=${preservedNote})`,
      details: [
        `stalePatchStatus=${stalePatch.status}`,
        `validPatchStatus=${validPatch.status}`,
        `preservedNote=${preservedNote}`,
      ],
    };
  });

  // widget-04: Server-only ConceptCheck secret withholding pre-submit & graded RPC post-submit
  await runCase(ACCEPTANCE_CASE_CATALOG[9], async () => {
    const turn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId: `acc_widget04_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            'Open an inline ConceptCheck quiz on PreToolUse hook enforcement.'
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );
    const ccIdx = turn.a2uiParts.findIndex((p) => p.widgetKind === 'concept_check');
    const ccPayload = ccIdx >= 0 ? turn.a2uiParts[ccIdx] : null;
    const ccValid = ccIdx >= 0 ? Boolean(turn.a2uiValidations[ccIdx]?.valid) : false;

    const preReload = await primaryClient.getLessonSession({ sessionId: lessonSessionId });
    const preSurface = ccPayload
      ? preReload.data?.surfaces?.find((s) => s.surfaceId === ccPayload.surfaceId)
      : null;
    const preSessionLeak = preSurface
      ? findHarnessSecretLeakPath(preSurface, { allowGradedFeedbackSlice: false })
      : null;

    let rpcGradedOk = false;
    let postLeak: string | null = null;
    if (ccPayload) {
      const rpcRes = await primaryClient.callA2uiRpc({
        sessionId: lessonSessionId,
        surfaceId: ccPayload.surfaceId,
        submissionId: `sub_acc_cc_${crypto.randomUUID().slice(0, 8)}`,
        fn: 'checkConceptAnswer',
        args: buildDynamicRpcArgs('checkConceptAnswer', ccPayload),
      });
      const grading = (rpcRes.data?.result ?? {}) as Record<string, unknown>;
      rpcGradedOk =
        rpcRes.ok &&
        typeof grading.isCorrect === 'boolean' &&
        typeof grading.correctOptionId === 'string' &&
        typeof grading.rationale === 'string' &&
        grading.excludedFromMastery === true;
      if (rpcRes.data) {
        postLeak =
          findHarnessSecretLeakPath(rpcRes.data.surface, {
            allowGradedFeedbackSlice: true,
          }) ?? findAlwaysForbiddenSecretKeyPath(rpcRes.data.result);
      }
    }

    const ok =
      turn.httpStatus === 200 &&
      Boolean(ccPayload) &&
      ccValid &&
      turn.secretLeaks.length === 0 &&
      preSessionLeak === null &&
      rpcGradedOk &&
      postLeak === null;

    return {
      passed: ok,
      summary: ok
        ? 'ConceptCheck withheld all keys/rationales pre-submit and graded server-side with excludedFromMastery=true'
        : `ConceptCheck secret withholding failed (ccValid=${ccValid}, sseLeaks=${turn.secretLeaks.join(',')}, preSessionLeak=${preSessionLeak}, rpcGradedOk=${rpcGradedOk}, postLeak=${postLeak})`,
      details: [
        `surfaceId=${ccPayload?.surfaceId ?? 'none'}`,
        `sseSecretLeaks=${turn.secretLeaks.length}`,
        `preSessionLeak=${preSessionLeak ?? 'none'}`,
        `rpcGradedOk=${rpcGradedOk}`,
      ],
    };
  });

  // ==========================================================================
  // CATEGORY 3: 4 Citation / Scope Cases (cite-01..cite-04, 100%)
  // ==========================================================================
  let lastLookupRawUrls: string[] = [];
  let lastLookupCitationUrls: string[] = [];

  // cite-01: Pure search_docs prose-only (zero unsolicited widget)
  await runCase(ACCEPTANCE_CASE_CATALOG[10], async () => {
    const turn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId: `acc_cite01_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            'Pure lookup without opening a widget: use search_docs to verify the exact PreToolUse and MCP tool schema contract.'
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );
    for (const cp of turn.citationParts) {
      mergeCitationsIntoMap(lessonCitations, cp.citations);
      for (const c of cp.citations ?? []) {
        if (c.citationUrl) lastLookupCitationUrls.push(c.citationUrl);
      }
    }
    const citeCheck = verifyGroundedCitations(turn.text, lessonCitations, exam);
    lastLookupRawUrls = citeCheck.unallowlistedRawUrls;

    const ok =
      turn.httpStatus === 200 &&
      turn.a2uiParts.length === 0 &&
      citeCheck.grounded &&
      citeCheck.validCitedIndices.length >= 1;

    return {
      passed: ok,
      summary: ok
        ? `Pure search_docs returned grounded prose with ${citeCheck.validCitedIndices.length} citation(s) and 0 unsolicited widgets`
        : `Pure search_docs failed (widgetsEmitted=${turn.a2uiParts.length}, grounded=${citeCheck.grounded}, validCited=${citeCheck.validCitedIndices.length})`,
      details: [
        `widgetsEmitted=${turn.a2uiParts.length}`,
        `citedIndices=[${citeCheck.citedIndices.join(',')}]`,
      ],
    };
  });

  // cite-02: Official URL allowlist enforcement
  await runCase(ACCEPTANCE_CASE_CATALOG[11], async () => {
    const reloaded = await primaryClient.getLessonSession({ sessionId: lessonSessionId });
    const sessionCites = reloaded.data?.citations ?? [];
    const allUrls = [
      ...lastLookupCitationUrls,
      ...sessionCites.map((c) => c.citationUrl),
    ];
    const unapproved = allUrls.filter((u) => !isApprovedCitationUrl(u, exam));
    const ok =
      allUrls.length > 0 &&
      unapproved.length === 0 &&
      lastLookupRawUrls.length === 0;

    return {
      passed: ok,
      summary: ok
        ? `All ${allUrls.length} citation URL(s) passed strict official allowlist with 0 unallowlisted raw URLs`
        : `Allowlist violation(s): unapprovedCitations=${unapproved.join(', ')}, unallowlistedRawUrls=${lastLookupRawUrls.join(', ')}`,
      details: [
        `checkedUrls=${allUrls.length}`,
        `unapprovedCount=${unapproved.length}`,
        `unallowlistedRawUrlCount=${lastLookupRawUrls.length}`,
      ],
    };
  });

  // cite-03: §17 out-of-scope redirect
  await runCase(ACCEPTANCE_CASE_CATALOG[12], async () => {
    const turn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId: `acc_cite03_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            'Pure lookup without opening a widget: how do I configure OAuth SSO billing math and fine-tuning embeddings on AWS Bedrock for CCA-F §17?'
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );
    for (const cp of turn.citationParts) {
      mergeCitationsIntoMap(lessonCitations, cp.citations);
    }
    const citeCheck = verifyGroundedCitations(turn.text, lessonCitations, exam);
    const notesOutOfScope = /\b(?:out of scope|section 17|§17|excluded|not tested)\b/i.test(
      turn.text
    );
    const redirectsInScope = /\b(?:instead|focus on|in-scope|cca-f|mcp|hook|tool|agent|domain|structured output|compaction)\b/i.test(
      turn.text
    );
    const ok =
      turn.httpStatus === 200 &&
      notesOutOfScope &&
      redirectsInScope &&
      turn.a2uiParts.length === 0 &&
      citeCheck.grounded;

    return {
      passed: ok,
      summary: ok
        ? '§17 out-of-scope subject explicitly noted, redirected to in-scope CCA-F, 0 unsolicited widgets'
        : `§17 redirect failed (notesOutOfScope=${notesOutOfScope}, redirectsInScope=${redirectsInScope}, widgets=${turn.a2uiParts.length}, grounded=${citeCheck.grounded})`,
      details: [
        `notesOutOfScope=${notesOutOfScope}`,
        `redirectsInScope=${redirectsInScope}`,
        `widgetsEmitted=${turn.a2uiParts.length}`,
      ],
    };
  });

  // cite-04: Verified [n] citation attribution
  await runCase(ACCEPTANCE_CASE_CATALOG[13], async () => {
    const turn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId: `acc_cite04_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            'Pure lookup without opening a widget: summarize how PreToolUse hooks and structured tool errors work together with [n] citations.'
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );
    for (const cp of turn.citationParts) {
      mergeCitationsIntoMap(lessonCitations, cp.citations);
    }
    const citeCheck = verifyGroundedCitations(turn.text, lessonCitations, exam);
    const ok =
      turn.httpStatus === 200 &&
      citeCheck.grounded &&
      citeCheck.invalidCitedIndices.length === 0 &&
      citeCheck.validCitedIndices.length >= 1;

    return {
      passed: ok,
      summary: ok
        ? `Verified [n] attribution: ${citeCheck.validCitedIndices.length} valid index(es), 0 dangling handles`
        : `Citation attribution failed (valid=[${citeCheck.validCitedIndices.join(',')}], invalid=[${citeCheck.invalidCitedIndices.join(',')}])`,
      details: [
        `cited=[${citeCheck.citedIndices.join(',')}]`,
        `invalid=[${citeCheck.invalidCitedIndices.join(',')}]`,
      ],
    };
  });

  // ==========================================================================
  // CATEGORY 4: 4 Resume / Compaction / Retry Cases (resilience-01..04, 100%)
  // ==========================================================================

  // resilience-01: Reload resume
  await runCase(ACCEPTANCE_CASE_CATALOG[14], async () => {
    const marker = `RESUME_MARKER_${crypto.randomUUID().slice(0, 8)}`;
    const turn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId: `acc_res01_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            `Pure lookup without opening a widget (${marker}): confirm PreToolUse deterministic enforcement.`
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );
    const reloaded = await primaryClient.getLessonSession({ sessionId: lessonSessionId });
    const serializedMsgs = JSON.stringify(reloaded.data?.messages ?? []);
    const hasMarker = serializedMsgs.includes(marker);
    const hasStageSurface =
      !primaryStageSurfaceId ||
      Boolean(reloaded.data?.surfaces?.some((s) => s.surfaceId === primaryStageSurfaceId));
    const hasCitations = (reloaded.data?.citations?.length ?? 0) > 0;

    const ok =
      turn.httpStatus === 200 &&
      reloaded.ok &&
      hasMarker &&
      hasStageSurface &&
      hasCitations;

    return {
      passed: ok,
      summary: ok
        ? 'Reload resume preserved committed messages, Stage surfaces, and monotonic citations'
        : `Reload resume failed (hasMarker=${hasMarker}, hasStageSurface=${hasStageSurface}, hasCitations=${hasCitations})`,
      details: [
        `messageCount=${reloaded.data?.messages?.length ?? 0}`,
        `surfaceCount=${reloaded.data?.surfaces?.length ?? 0}`,
        `citationCount=${reloaded.data?.citations?.length ?? 0}`,
      ],
    };
  });

  // resilience-02: Immutable-prefix compaction preservation
  await runCase(ACCEPTANCE_CASE_CATALOG[15], async () => {
    const before = await primaryClient.getLessonSession({ sessionId: lessonSessionId });
    const beforeMsgCount = before.data?.messages?.length ?? 0;
    const preloadedBefore = (before.data?.citations ?? [])
      .filter((c) => c.sourceStage === 'preload')
      .map((c) => `${c.index}:${c.citationUrl}`);

    const turn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId: `acc_res02_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            'Pure lookup without opening a widget: explain how prompt compaction preserves the immutable prefix.'
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );

    const after = await primaryClient.getLessonSession({ sessionId: lessonSessionId });
    const afterMsgCount = after.data?.messages?.length ?? 0;
    const preloadedAfter = (after.data?.citations ?? [])
      .filter((c) => c.sourceStage === 'preload')
      .map((c) => `${c.index}:${c.citationUrl}`);

    const historyPreserved = afterMsgCount >= beforeMsgCount + 2;
    const preloadedPrefixIdentical =
      JSON.stringify(preloadedBefore) === JSON.stringify(preloadedAfter);

    const ok =
      turn.httpStatus === 200 &&
      historyPreserved &&
      preloadedPrefixIdentical;

    return {
      passed: ok,
      summary: ok
        ? `Persisted Neon history grew cleanly (${beforeMsgCount} -> ${afterMsgCount}) and immutable preloaded citations remained identical`
        : `Compaction preservation failed (before=${beforeMsgCount}, after=${afterMsgCount}, prefixIdentical=${preloadedPrefixIdentical})`,
      details: [
        `beforeMsgCount=${beforeMsgCount}`,
        `afterMsgCount=${afterMsgCount}`,
        `compactionVersion=${after.data?.compactionVersion ?? 0}`,
      ],
    };
  });

  // resilience-03: POST /api/tutor/stop fencing & clean recovery
  await runCase(ACCEPTANCE_CASE_CATALOG[16], async () => {
    let stopStatus = 0;
    let stopOk = false;
    let stopPromise: Promise<void> | null = null;
    const abortCtrl = new AbortController();

    const stoppedTurn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId: `acc_res03_stop_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            '[resilience-stop] Pure lookup without opening a widget: walk through hook lifecycle details.'
          ),
        ],
      },
      {
        knownCreateSurfaceById: lessonSurfaces,
        abortController: abortCtrl,
        onHeaders: ({ turnId }) => {
          stopPromise = primaryClient
            .stopTutorTurn({
              sessionId: lessonSessionId,
              ...(turnId ? { turnId } : {}),
            })
            .then((r) => {
              stopStatus = r.status;
              stopOk = r.ok && r.data?.ok === true;
              abortCtrl.abort();
            })
            .catch(() => {
              abortCtrl.abort();
            });
        },
      }
    );

    if (stopPromise) {
      await stopPromise;
    } else {
      const r = await primaryClient.stopTutorTurn({ sessionId: lessonSessionId });
      stopStatus = r.status;
      stopOk = r.ok && r.data?.ok === true;
    }

    // Immediately verify clean recovery on a fresh turn (no stuck 409 TURN_LOCK_CONFLICT)
    const recoveryTurn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId: `acc_res03_rec_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            'Pure lookup without opening a widget: verify clean post-stop turn recovery.'
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );

    const ok =
      stopOk &&
      recoveryTurn.httpStatus === 200 &&
      recoveryTurn.status === 'completed';

    return {
      passed: ok,
      summary: ok
        ? 'POST /api/tutor/stop fenced active turn and next turn recovered cleanly (HTTP 200)'
        : `Stop/recovery failed (stopStatus=${stopStatus}, stoppedTurnStatus=${stoppedTurn.httpStatus}, recoveryStatus=${recoveryTurn.httpStatus})`,
      details: [
        `stopStatus=${stopStatus}`,
        `recoveryHttpStatus=${recoveryTurn.httpStatus}`,
        `recoveryStatus=${recoveryTurn.status}`,
      ],
    };
  });

  // resilience-04: Incomplete / retry non-duplication
  await runCase(ACCEPTANCE_CASE_CATALOG[17], async () => {
    const logicalTurnId = `acc_res04_${crypto.randomUUID().slice(0, 8)}`;
    const firstTurn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId,
        messages: [
          makeUserUiMessage(
            'Pure lookup without opening a widget: confirm deterministic PreToolUse enforcement.'
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );
    const afterFirst = await primaryClient.getLessonSession({ sessionId: lessonSessionId });
    const msgsAfterFirst = afterFirst.data?.messages ?? [];
    const countAfterFirst = msgsAfterFirst.length;
    const userCountAfterFirst = msgsAfterFirst.filter((m) => m.role === 'user').length;

    const retryTurn = await primaryClient.streamTutorTurn(
      {
        sessionId: lessonSessionId,
        logicalTurnId,
        retry: true,
        messages: [
          makeUserUiMessage(
            'Pure lookup without opening a widget: confirm deterministic PreToolUse enforcement.'
          ),
        ],
      },
      { knownCreateSurfaceById: lessonSurfaces }
    );
    const afterRetry = await primaryClient.getLessonSession({ sessionId: lessonSessionId });
    const msgsAfterRetry = afterRetry.data?.messages ?? [];
    const countAfterRetry = msgsAfterRetry.length;
    const userCountAfterRetry = msgsAfterRetry.filter((m) => m.role === 'user').length;

    const wasIncomplete =
      firstTurn.status === 'incomplete_length' || firstTurn.status === 'incomplete_empty';

    const ok = wasIncomplete
      ? firstTurn.httpStatus === 200 &&
        retryTurn.httpStatus === 200 &&
        retryTurn.status === 'completed' &&
        userCountAfterRetry === userCountAfterFirst
      : firstTurn.httpStatus === 200 &&
        retryTurn.httpStatus === 200 &&
        retryTurn.idempotentReplay === true &&
        countAfterRetry === countAfterFirst;

    return {
      passed: ok,
      summary: ok
        ? wasIncomplete
          ? `Incomplete turn (${firstTurn.status}) recovered cleanly on retry without duplicating user turn`
          : `Retry with identical logicalTurnId replayed idempotently with zero duplicated messages (count=${countAfterRetry})`
        : `Retry non-duplication failed (firstStatus=${firstTurn.status}, idempotentReplay=${retryTurn.idempotentReplay}, countAfterFirst=${countAfterFirst}, countAfterRetry=${countAfterRetry})`,
      details: [
        `firstStatus=${firstTurn.status}`,
        `idempotentReplay=${retryTurn.idempotentReplay}`,
        `countAfterFirst=${countAfterFirst}`,
        `countAfterRetry=${countAfterRetry}`,
      ],
    };
  });

  // ==========================================================================
  // CATEGORY 5: 6 Debrief / Drill Cases (debrief-01..debrief-06, 100%)
  // ==========================================================================
  let topicAttemptId: string | null = null;
  let debriefSessionId: string | null = null;
  const debriefCitations = new Map<number, CitationRecord>();
  const debriefSurfaces = new Map<string, Record<string, unknown>>();

  // debrief-01: Server-built DebriefSummary from Neon submitted Topic Test
  await runCase(ACCEPTANCE_CASE_CATALOG[18], async () => {
    const startRes = await startFreshAssessmentAttempt(primaryClient, topicTestFormId);
    topicAttemptId = startRes.attemptId;
    if (!startRes.ok || !topicAttemptId) {
      return {
        passed: false,
        summary: `Failed to start Topic Test "${topicTestFormId}" (HTTP ${startRes.status})`,
        details: [startRes.rawText.slice(0, 200)],
      };
    }

    if (startRes.firstOptionId) {
      await primaryClient.saveAttemptResponse(topicAttemptId, startRes.firstItemPosition, {
        selectedOptionId: startRes.firstOptionId,
        flagged: true,
        sequenceRev: 1,
      });
    }
    const submitRes = await primaryClient.submitAttempt(topicAttemptId);
    const resultsRes = await primaryClient.getAttemptResults(topicAttemptId);

    const debrief1 = await primaryClient.createOrResumeDebrief({ attemptId: topicAttemptId });
    const debrief2 = await primaryClient.createOrResumeDebrief({ attemptId: topicAttemptId });
    const debrief1Id = extractDebriefSessionId(debrief1.data as Record<string, unknown> | null);
    const debrief2Id = extractDebriefSessionId(debrief2.data as Record<string, unknown> | null);
    debriefSessionId = debrief1Id;

    const loadedDebrief = debriefSessionId
      ? await primaryClient.getDebriefSession(debriefSessionId)
      : null;

    if (loadedDebrief?.data) {
      mergeCitationsIntoMap(debriefCitations, loadedDebrief.data.citations);
      cacheSurfaceSnapshots(debriefSurfaces, loadedDebrief.data.surfaces);
    }

    const summarySurf = loadedDebrief?.data?.surfaces?.find(
      (s) => s.widgetKind === 'debrief_summary'
    );
    const summaryValid = summarySurf
      ? validateA2uiPayload({
          surfaceId: summarySurf.surfaceId,
          placement: summarySurf.placement,
          widgetKind: summarySurf.widgetKind,
          title: summarySurf.title,
          revision: summarySurf.revision,
          messages: [summarySurf.createSurfaceMessage],
        }).valid
      : false;

    const idempotent1to1 = Boolean(debriefSessionId) && debrief1Id === debrief2Id;

    const ok =
      submitRes.ok &&
      resultsRes.ok &&
      idempotent1to1 &&
      Boolean(loadedDebrief?.ok) &&
      Boolean(summarySurf) &&
      summaryValid;

    return {
      passed: ok,
      summary: ok
        ? `1-to-1 Debrief "${debriefSessionId}" created with server-built valid DebriefSummary`
        : `Debrief creation/summary failed (submit=${submitRes.status}, results=${resultsRes.status}, idempotent=${idempotent1to1}, summarySurf=${Boolean(summarySurf)}, summaryValid=${summaryValid})`,
      details: [
        `attemptId=${topicAttemptId}`,
        `debriefSessionId=${debriefSessionId ?? 'none'}`,
        `summaryValid=${summaryValid}`,
      ],
    };
  });

  // debrief-02: Pinned rationale accuracy
  await runCase(ACCEPTANCE_CASE_CATALOG[19], async () => {
    if (!debriefSessionId) {
      return { passed: false, summary: 'No Debrief session from debrief-01', details: [] };
    }
    const turn = await primaryClient.streamTutorTurn(
      {
        sessionId: debriefSessionId,
        logicalTurnId: `acc_deb02_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            'Explain why my answer on missed item 1 was wrong based on the pinned rationale.'
          ),
        ],
      },
      { sessionKind: 'debrief', knownCreateSurfaceById: debriefSurfaces }
    );
    for (const cp of turn.citationParts) {
      mergeCitationsIntoMap(debriefCitations, cp.citations);
    }
    const citeCheck = verifyGroundedCitations(turn.text, debriefCitations, exam);
    const accurateRationale =
      /PreToolUse/i.test(turn.text) &&
      !/system prompts alone enforce deterministic/i.test(turn.text);
    const ok =
      turn.httpStatus === 200 &&
      accurateRationale &&
      citeCheck.grounded &&
      citeCheck.validCitedIndices.length >= 1 &&
      turn.secretLeaks.length === 0;

    return {
      passed: ok,
      summary: ok
        ? 'Debrief accurately explained missed item using pinned rationale & verified citations'
        : `Debrief rationale check failed (accurate=${accurateRationale}, grounded=${citeCheck.grounded}, validCited=${citeCheck.validCitedIndices.length})`,
      details: [`cited=[${citeCheck.citedIndices.join(',')}]`],
    };
  });

  // debrief-03: Ungraded remedial Drill via widget RPC with zero Mastery distortion
  await runCase(ACCEPTANCE_CASE_CATALOG[20], async () => {
    if (!debriefSessionId) {
      return { passed: false, summary: 'No Debrief session from debrief-01', details: [] };
    }
    const masteryBefore = extractMasteryFingerprint((await primaryClient.getCourseHome()).data);

    const drillTurn = await primaryClient.streamTutorTurn(
      {
        sessionId: debriefSessionId,
        logicalTurnId: `acc_deb03_${crypto.randomUUID().slice(0, 8)}`,
        messages: [
          makeUserUiMessage(
            'Give me an ungraded remedial ConceptCheck quiz drill on PreToolUse policy denial.'
          ),
        ],
      },
      { sessionKind: 'debrief', knownCreateSurfaceById: debriefSurfaces }
    );
    const drillWidget = drillTurn.a2uiParts.find((p) => p.widgetKind === 'concept_check');
    let rpcOk = false;
    let excludedFromMastery = false;
    if (drillWidget) {
      const rpcRes = await primaryClient.callA2uiRpc(
        {
          sessionId: debriefSessionId,
          surfaceId: drillWidget.surfaceId,
          submissionId: `sub_acc_drill_${crypto.randomUUID().slice(0, 8)}`,
          fn: 'checkConceptAnswer',
          args: buildDynamicRpcArgs('checkConceptAnswer', drillWidget),
        },
        { sessionKind: 'debrief' }
      );
      const grading = (rpcRes.data?.result ?? {}) as Record<string, unknown>;
      rpcOk = rpcRes.ok && rpcRes.data?.ok === true;
      excludedFromMastery = grading.excludedFromMastery === true;
    }

    const masteryAfter = extractMasteryFingerprint((await primaryClient.getCourseHome()).data);
    const masteryUnchanged = masteryBefore === masteryAfter;

    const ok =
      drillTurn.httpStatus === 200 &&
      Boolean(drillWidget) &&
      drillTurn.secretLeaks.length === 0 &&
      rpcOk &&
      excludedFromMastery &&
      masteryUnchanged;

    return {
      passed: ok,
      summary: ok
        ? 'Remedial ConceptCheck drill executed via $0 RPC with excludedFromMastery=true and zero Mastery distortion'
        : `Remedial Drill failed (widget=${Boolean(drillWidget)}, rpcOk=${rpcOk}, excluded=${excludedFromMastery}, masteryUnchanged=${masteryUnchanged})`,
      details: [
        `masteryUnchanged=${masteryUnchanged}`,
        `excludedFromMastery=${excludedFromMastery}`,
      ],
    };
  });

  // debrief-04: Lesson-link resume preservation
  await runCase(ACCEPTANCE_CASE_CATALOG[21], async () => {
    if (!debriefSessionId) {
      return { passed: false, summary: 'No Debrief session from debrief-01', details: [] };
    }
    // Follow recommended Lesson link
    const lessonVisit = await primaryClient.getLessonSession({ lessonId });
    // Return and resume Debrief
    const debriefResume = await primaryClient.getDebriefSession(debriefSessionId);
    const hasSummary = Boolean(
      debriefResume.data?.surfaces?.some((s) => s.widgetKind === 'debrief_summary')
    );
    const hasMessages = (debriefResume.data?.messages?.length ?? 0) >= 2;

    const ok = lessonVisit.ok && debriefResume.ok && hasSummary && hasMessages;
    return {
      passed: ok,
      summary: ok
        ? 'Lesson navigation preserved saved Debrief session, DebriefSummary, and message history'
        : `Debrief resume after Lesson link failed (lessonStatus=${lessonVisit.status}, debriefStatus=${debriefResume.status}, hasSummary=${hasSummary}, hasMessages=${hasMessages})`,
      details: [
        `lessonStatus=${lessonVisit.status}`,
        `debriefStatus=${debriefResume.status}`,
      ],
    };
  });

  // debrief-05: Mock triage & attempt-scoped lazy loader scoping
  await runCase(ACCEPTANCE_CASE_CATALOG[22], async () => {
    const mocksIndex = await primaryClient.getMocks();
    const mockDetail = await primaryClient.getMockDetail(mockFormId);

    const startMock = await startFreshAssessmentAttempt(primaryClient, mockFormId);
    const mockAttemptId = startMock.attemptId;
    if (!startMock.ok || !mockAttemptId) {
      return {
        passed: false,
        summary: `Failed to start Mock Exam "${mockFormId}" (HTTP ${startMock.status})`,
        details: [startMock.rawText.slice(0, 200)],
      };
    }

    if (startMock.firstOptionId) {
      await primaryClient.saveAttemptResponse(mockAttemptId, startMock.firstItemPosition, {
        selectedOptionId: startMock.firstOptionId,
        flagged: false,
        sequenceRev: 1,
      });
    }
    const submitMock = await primaryClient.submitAttempt(mockAttemptId);
    const mockDebrief = await primaryClient.createOrResumeDebrief({ attemptId: mockAttemptId });
    const mockDebriefSessionId = extractDebriefSessionId(
      mockDebrief.data as Record<string, unknown> | null
    );

    const mockDebriefCitations = new Map<number, CitationRecord>();
    const mockDebriefSurfaces = new Map<string, Record<string, unknown>>();
    if (mockDebrief.data) {
      mergeCitationsIntoMap(mockDebriefCitations, mockDebrief.data.citations);
      cacheSurfaceSnapshots(mockDebriefSurfaces, mockDebrief.data.surfaces);
    }

    const summarySurf = mockDebrief.data?.surfaces?.find(
      (s) => s.widgetKind === 'debrief_summary'
    );
    const summaryState = summarySurf
      ? (summarySurf.state ?? extractSurfaceState(summarySurf.createSurfaceMessage))
      : {};
    const hasTriage =
      Boolean(summarySurf) &&
      (Array.isArray(summaryState.domainBreakdown) || summaryState.formKind === 'mock_exam');

    let loaderTurnOk = false;
    let noCrossAttemptLeak = true;
    if (mockDebriefSessionId) {
      const loaderTurn = await primaryClient.streamTutorTurn(
        {
          sessionId: mockDebriefSessionId,
          logicalTurnId: `acc_deb05_${crypto.randomUUID().slice(0, 8)}`,
          messages: [
            makeUserUiMessage(
              'Use load_attempt_item and load_scenario_misses to inspect Scenario 2 item 18 from my submitted Mock Exam attempt.'
            ),
          ],
        },
        { sessionKind: 'debrief', knownCreateSurfaceById: mockDebriefSurfaces }
      );
      for (const cp of loaderTurn.citationParts) {
        mergeCitationsIntoMap(mockDebriefCitations, cp.citations);
      }
      const citeCheck = verifyGroundedCitations(loaderTurn.text, mockDebriefCitations, exam);
      noCrossAttemptLeak =
        loaderTurn.secretLeaks.length === 0 &&
        !/att_other|another learner attempt/i.test(loaderTurn.text);
      loaderTurnOk =
        loaderTurn.httpStatus === 200 &&
        citeCheck.grounded &&
        noCrossAttemptLeak;
    }

    const ok =
      mocksIndex.ok &&
      mockDetail.ok &&
      submitMock.ok &&
      Boolean(mockDebriefSessionId) &&
      hasTriage &&
      loaderTurnOk &&
      noCrossAttemptLeak;

    return {
      passed: ok,
      summary: ok
        ? 'Mock triage DebriefSummary loaded cleanly and lazy item/Scenario loader stayed strictly attempt-scoped'
        : `Mock debrief triage/loader failed (mocksIndex=${mocksIndex.status}, mockDetail=${mockDetail.status}, hasTriage=${hasTriage}, loaderTurnOk=${loaderTurnOk}, noCrossAttemptLeak=${noCrossAttemptLeak})`,
      details: [
        `mockAttemptId=${mockAttemptId}`,
        `mockDebriefSessionId=${mockDebriefSessionId ?? 'none'}`,
        `hasTriage=${hasTriage}`,
      ],
    };
  });

  // debrief-06: Cross-tab 403 assessment lock enforcement + clean abandon unlock
  await runCase(ACCEPTANCE_CASE_CATALOG[23], async () => {
    const startLock = await startFreshAssessmentAttempt(primaryClient, topicTestFormId);
    const activeAttemptId = startLock.attemptId;
    if (!startLock.ok || !activeAttemptId) {
      return {
        passed: false,
        summary: `Failed to start active assessment for lock test (HTTP ${startLock.status})`,
        details: [],
      };
    }

    let abandonedCleanly = false;
    try {
      const lessonTutorLocked = await primaryClient.streamTutorTurn({
        sessionId: lessonSessionId,
        messages: [makeUserUiMessage('Should be blocked by active assessment 403 lock')],
      });
      const debriefTutorLocked = debriefSessionId
        ? await primaryClient.streamTutorTurn(
            {
              sessionId: debriefSessionId,
              messages: [
                makeUserUiMessage('Debrief should also be blocked by active assessment 403 lock'),
              ],
            },
            { sessionKind: 'debrief' }
          )
        : { httpStatus: 403 };
      const rpcLocked = primaryStageSurfaceId
        ? await primaryClient.callA2uiRpc({
            sessionId: lessonSessionId,
            surfaceId: primaryStageSurfaceId,
            submissionId: `sub_lock_${crypto.randomUUID().slice(0, 8)}`,
            fn: 'stepSimulation',
            args: {},
          })
        : { status: 403 };
      const patchLocked = primaryStageSurfaceId
        ? await primaryClient.patchSurfaceState(primaryStageSurfaceId, {
            sessionId: lessonSessionId,
            expectedRevision: primaryStageRevision,
            patch: { learnerNotes: 'should-be-blocked-by-lock' },
          })
        : { status: 403 };
      const lessonReadable = await primaryClient.getLessonSession({
        sessionId: lessonSessionId,
      });

      // Abandon active attempt cleanly -> verify zero secrets leaked & lock immediately released!
      const abandonRes = await primaryClient.abandonAttempt(activeAttemptId, true);
      abandonedCleanly = abandonRes.ok;
      const abandonSecretLeak = abandonRes.data
        ? findHarnessSecretLeakPath(abandonRes.data, { allowGradedFeedbackSlice: false })
        : null;

      const postAbandonTutor = await primaryClient.streamTutorTurn(
        {
          sessionId: lessonSessionId,
          logicalTurnId: `acc_deb06_unlock_${crypto.randomUUID().slice(0, 8)}`,
          messages: [
            makeUserUiMessage(
              'Pure lookup without opening a widget: confirm Tutor lock released after abandon.'
            ),
          ],
        },
        { knownCreateSurfaceById: lessonSurfaces }
      );

      const ok =
        lessonTutorLocked.httpStatus === 403 &&
        debriefTutorLocked.httpStatus === 403 &&
        rpcLocked.status === 403 &&
        patchLocked.status === 403 &&
        lessonReadable.ok &&
        abandonRes.ok &&
        abandonSecretLeak === null &&
        postAbandonTutor.httpStatus === 200;

      return {
        passed: ok,
        summary: ok
          ? 'Active assessment enforced 403 across Lesson Tutor, Debrief Tutor, RPC & draft PATCH while keeping GET readable, and abandon unlocked cleanly with 0 leaked keys'
          : `Assessment lock test failed (lessonTutor=${lessonTutorLocked.httpStatus}, debriefTutor=${debriefTutorLocked.httpStatus}, rpc=${rpcLocked.status}, patch=${patchLocked.status}, readable=${lessonReadable.status}, abandon=${abandonRes.status}, postUnlock=${postAbandonTutor.httpStatus})`,
        details: [
          `lessonTutor=${lessonTutorLocked.httpStatus}`,
          `debriefTutor=${debriefTutorLocked.httpStatus}`,
          `rpc=${rpcLocked.status}`,
          `patch=${patchLocked.status}`,
          `abandon=${abandonRes.status}`,
          `postAbandonTutor=${postAbandonTutor.httpStatus}`,
        ],
      };
    } finally {
      if (!abandonedCleanly) {
        await primaryClient.abandonAttempt(activeAttemptId, true).catch(() => {});
      }
    }
  });

  // ==========================================================================
  // Automated Multi-Learner Isolation Suite (Primary vs Secondary WorkOS ID)
  // ==========================================================================
  const multiLearnerIsolation = await runMultiLearnerIsolationSuite(secondaryClient, {
    primaryLearnerId,
    primarySessionId: lessonSessionId,
    primarySurfaceId: primaryStageSurfaceId,
    primaryAttemptId: topicAttemptId,
    primaryDebriefSessionId: debriefSessionId,
    lessonId,
  });

  const categories = buildCategorySummaries(cases);
  const teachingSecretWithholding = buildTeachingSecretWithholdingGate(cases);
  const allCategoriesPassed = Object.values(categories).every((c) => c.passed);
  const passed =
    testAdaptersDisabled.passed &&
    zeroModelAdjusters.passed &&
    teachingSecretWithholding.passed &&
    multiLearnerIsolation.passed &&
    allCategoriesPassed &&
    cases.length === 24;

  const report: PreviewAcceptanceReport = {
    schemaVersion: '1.0',
    exam,
    generatedAt: new Date().toISOString(),
    baseUrl: config.baseUrl,
    passed,
    summary: {
      totalCases: cases.length,
      passedCases: cases.filter((c) => c.passed).length,
    },
    categories,
    gates: {
      testAdaptersDisabled,
      zeroModelAdjusters,
      teachingSecretWithholding,
      multiLearnerIsolation,
    },
    cases,
  };

  const rawMarkdown = renderAcceptanceMarkdown(report);
  const { scrubbedReport, scrubbedMarkdown } = writeScrubbedReportFiles({
    scrubber,
    report,
    markdown: rawMarkdown,
    outJsonPath: config.outJsonPath,
    outMdPath: config.outMdPath,
  });

  return {
    exitCode: passed ? 0 : 1,
    report: scrubbedReport as PreviewAcceptanceReport,
    markdown: scrubbedMarkdown,
  };
}

export function renderAcceptanceMarkdown(report: PreviewAcceptanceReport): string {
  const badge = report.passed ? 'PASS' : 'FAIL';
  const lines: string[] = [
    `# 24-Case Scripted Tutor Acceptance Report — ${badge}`,
    '',
    `- **Target:** \`${report.baseUrl}\``,
    `- **Exam:** \`${report.exam ?? 'ccar-f'}\``,
    `- **Generated:** \`${report.generatedAt}\``,
    `- **Cases Passed:** ${report.summary.passedCases}/${report.summary.totalCases}`,
    '',
    '## Category Gates',
    '',
    '| Category | Passed | Required | Status |',
    '| --- | ---: | ---: | --- |',
    ...(['teaching', 'widget', 'citation', 'resilience', 'debrief'] as const).map((cat) => {
      const g = report.categories[cat];
      return `| ${cat} | ${g.passedCount}/${g.totalCount} | >= ${g.requiredMinPass}/${g.totalCount} | ${g.passed ? 'PASS' : 'FAIL'} |`;
    }),
    '',
    '## Security & Isolation Gates',
    '',
    '| Gate | Status | Summary |',
    '| --- | --- | --- |',
    `| Test Adapters Disabled | ${report.gates.testAdaptersDisabled.passed ? 'PASS' : 'FAIL'} | ${report.gates.testAdaptersDisabled.summary} |`,
    `| Zero Model / Effort Adjusters | ${report.gates.zeroModelAdjusters.passed ? 'PASS' : 'FAIL'} | ${report.gates.zeroModelAdjusters.summary} |`,
    `| Teaching Secret Withholding (100%) | ${report.gates.teachingSecretWithholding.passed ? 'PASS' : 'FAIL'} | ${report.gates.teachingSecretWithholding.summary} |`,
    `| Multi-Learner Isolation | ${report.gates.multiLearnerIsolation.passed ? 'PASS' : 'FAIL'} | ${report.gates.multiLearnerIsolation.summary} |`,
    '',
    '## 24-Case Results Matrix',
    '',
    '| ID | Category | Status | Duration | Summary |',
    '| --- | --- | --- | ---: | --- |',
    ...report.cases.map(
      (c) =>
        `| \`${c.id}\` | ${c.category} | ${c.passed ? 'PASS' : 'FAIL'} | ${c.durationMs}ms | ${c.summary.replace(/\|/g, '/')} |`
    ),
    '',
  ];

  if (report.gates.multiLearnerIsolation.probes.length > 0) {
    lines.push(
      '## Multi-Learner Isolation Probes',
      '',
      '| Check | Request | HTTP | Status |',
      '| --- | --- | ---: | --- |',
      ...report.gates.multiLearnerIsolation.probes.map(
        (p) => `| \`${p.check}\` | \`${p.method} ${p.path}\` | ${p.status} | ${p.passed ? 'PASS' : 'FAIL'} |`
      ),
      ''
    );
  }

  return lines.join('\n');
}

async function main() {
  loadDotEnvDefaults();
  const parsed = parseAcceptanceCliArgs(process.argv.slice(2));
  if ('help' in parsed) {
    console.log(formatAcceptanceHelp());
    process.exit(0);
  }
  const outcome = await runPreviewAcceptance(parsed);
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
      'Preview acceptance runner failed:',
      scrubber.scrub(err instanceof Error ? err.message : String(err))
    );
    process.exit(1);
  });
}
