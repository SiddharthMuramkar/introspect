import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelMessage, UIMessage } from 'ai';
import type { ResolvedTutorTurnPolicy } from '../src/lib/ai/turn-policy';
import type { ExamCode } from '../src/lib/content/exam-registry';
import type { LoadedLessonBundle } from '../src/lib/content/loader';
import type { PublicLessonDTO } from '../src/lib/content/projections';
import type {
  CitationRecord,
  LessonProgressDTO,
  ScenarioHistoryEntry,
  SurfaceProjection,
} from '../src/lib/contracts';
import type { OutOfScopeRuleSummary } from '../src/lib/lesson/session-service';
import type { ScenarioStageInput } from '../src/lib/a2ui/scenario-walkthrough';
import type { RetrievedChunk, SourceRef } from '../src/lib/pinecone/client';
import {
  EVAL_EXAM_DOMAINS,
  TUTOR_EVAL_CATEGORIES,
  TUTOR_EVAL_THRESHOLDS,
  buildTutorReviewChecklist,
  evaluateStaticTutorChecks,
  type CitationMode,
  type OnScreenCheck,
  type OptionLetter,
  type TutorEvalCase,
  type TutorEvalCategory,
} from '../tests/ai/tutor-eval-set';
import type { ExamTutorEvalCase } from '../tests/ai/demo-f-eval-set';
import {
  buildEvalSearchDocsTool,
  createStartPacer,
  openRunFile,
  parseFlags,
  parseRunLabel,
  sha256,
  streamEvalReply,
  writeFileAtomic,
  writeJsonAtomic,
  type EvalReply,
  type EvalRunHeader,
  type EvalRunIdentity,
  type EvalRunLabel,
} from './lib/eval-run';
import {
  getRegisteredTutorEvalCases,
  summarizeExamTutorEvalRun,
  type ExamTutorEvalRunSummary,
  type ExamTutorEvalTurnResult,
} from './lib/eval-sets';
import {
  readDocsSnapshot,
  selectSnapshotSources,
  snapshotDocs,
  type DocsSnapshot,
} from './lib/eval-sources';
import {
  parseExamOption,
  resolveExamDomains,
  resolveRegisteredExamContract,
  resolveScriptPublicDirForExam,
} from './lib/exam-cli';
import { loadDotEnvDefaults } from './lib/load-dotenv';

export interface EvalTutorCliOptions {
  /** Exam code to evaluate (default: `'ccar-f'`). */
  exam?: ExamCode;
  /** Explicit Pinecone namespace when using live Pinecone preload (required outside `ccar-f`). */
  namespace?: string;
  out?: string;
  limit?: number;
  domain?: string;
  category?: TutorEvalCategory;
  label?: EvalRunLabel;
  /** Continue the run already saved at `out`, keeping its finished replies. */
  resume?: boolean;
  /** Docs snapshot to take source passages from, instead of Pinecone. */
  sources?: string;
  /** Save the selected Lessons' official docs here and stop. Calls no model. */
  snapshotSources?: string;
  contentDir: string;
}

/** What one live call needs. Tests pass a fake `generateReply` that receives the same input. */
export interface TutorReplyRequest {
  evalCase: ExamTutorEvalCase;
  system: string;
  messages: ModelMessage[];
  onScreenCheck: OnScreenCheck | null;
}

export interface EvalTutorDeps {
  generateReply?: (request: TutorReplyRequest) => Promise<EvalReply>;
}

export type ParsedEvalTutorArgs =
  | { help: true }
  | { help: false; options: EvalTutorCliOptions };

export interface EvalTutorReport {
  schemaVersion: 1;
  issueRef: 'issue-109';
  /** Exam code evaluated (omitted in legacy reports = `'ccar-f'`). */
  exam?: ExamCode;
  run: EvalRunHeader;
  generatedAt: string;
  label: string;
  modelId: string;
  citationMode: CitationMode;
  selectedCases: number;
  summary: ExamTutorEvalRunSummary;
  results: ExamTutorEvalTurnResult[];
}

export function formatEvalTutorHelp(): string {
  return [
    'Usage: npx tsx scripts/eval-tutor.ts [options]',
    '',
    'Manual Tutor evaluation runner for Spec #101 / Issue #109 (NOT wired into CI).',
    'Runs TUTOR_EVAL_CASES against the real LithosAI Tutor model and writes',
    'every raw reply, its word count and its time to first words to <base>.json.',
    'The file is saved after every reply. If a run stops, run it again with --resume.',
    'Use --limit 40 without filters for the 38-of-40 target in #109.',
    'A full run adds the Plan Mode regression, a lab hint request and two requests for solutions.',
    '',
    'Options:',
    '  --exam <code>         Exam code to evaluate (default: ccar-f)',
    '  --namespace <name>    Pinecone corpus namespace (required for live Pinecone preload outside ccar-f)',
    '  --out <path>          Base path for the run file (writes <base>.json and <base>.md). Required.',
    '  --label <name>        before or after',
    '  --resume              Continue the run saved at --out: keep finished replies, retry failed ones',
    '  --limit <N>           Run only the first N matching cases (positive integer)',
    '  --domain <id>         Filter cases to a single Exam Domain (e.g. d1..d5 for ccar-f)',
    '  --category <name>     Filter cases to a single category',
    '  --sources <path>      Use the official docs saved in this file as the sources',
    '  --snapshot-sources <path>  Save the official docs the cases need, then stop (no model call)',
    '  --content-dir <dir>   Public content directory (default: content for ccar-f, content/courses/<code> otherwise)',
    '  -h, --help            Show this help message',
    '',
    'Required environment:',
    '  LITHOSAI_API_KEY      Required to call the real LithosAI Tutor model.',
    '  PINECONE_API_KEY      Optional; if set, preloads live Pinecone official citations.',
    '',
    'To compare two runs blind: npx tsx scripts/eval-blind.ts --help',
    'Not covered here: "Show me another way" and live search_docs results. Check those in the app.',
  ].join('\n');
}

export function parseEvalTutorArgs(argv: readonly string[]): ParsedEvalTutorArgs {
  const { values, switches } = parseFlags(argv, {
    values: [
      '--exam',
      '--namespace',
      '--out',
      '--label',
      '--limit',
      '--domain',
      '--category',
      '--content-dir',
      '--sources',
      '--snapshot-sources',
    ],
    switches: ['--resume', '--help', '-h'],
  });
  if (switches.has('--help') || switches.has('-h')) return { help: true };

  const exam = parseExamOption(values['--exam']);
  const options: EvalTutorCliOptions = {
    exam,
    contentDir: resolveScriptPublicDirForExam(exam, values['--content-dir']),
  };
  if (values['--namespace'] !== undefined) {
    const trimmedNs = values['--namespace'].trim();
    if (!trimmedNs) {
      throw new Error('--namespace requires a non-empty value.');
    }
    options.namespace = trimmedNs;
  }
  if (values['--out'] !== undefined) options.out = values['--out'];
  if (switches.has('--resume')) options.resume = true;
  if (values['--sources']) options.sources = values['--sources'];
  if (values['--snapshot-sources']) options.snapshotSources = values['--snapshot-sources'];
  const label = parseRunLabel(values['--label']);
  if (label) options.label = label;

  const limit = values['--limit'];
  if (limit !== undefined) {
    const parsed = Number(limit);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new Error(`--limit requires a positive integer, received "${limit}".`);
    }
    options.limit = parsed;
  }
  const domain = values['--domain'];
  if (domain !== undefined) {
    const contract = resolveRegisteredExamContract(exam);
    const validDomains = contract
      ? contract.examDomains.map((d) => d.domainId)
      : exam === 'ccar-f'
        ? [...EVAL_EXAM_DOMAINS]
        : null;
    if (validDomains && !validDomains.includes(domain)) {
      throw new Error(
        `--domain must be one of ${validDomains.join(', ')} for exam "${exam}", received "${domain}".`
      );
    }
    options.domain = domain;
  }
  const category = values['--category'];
  if (category !== undefined) {
    if (!TUTOR_EVAL_CATEGORIES.includes(category as TutorEvalCategory)) {
      throw new Error(
        `--category must be one of ${TUTOR_EVAL_CATEGORIES.join(', ')}, received "${category}".`
      );
    }
    options.category = category as TutorEvalCategory;
  }

  return { help: false, options };
}

export function resolveOutputPaths(outPath: string): {
  jsonPath: string;
  markdownPath: string;
} {
  const resolved = path.resolve(process.cwd(), outPath);
  if (resolved.endsWith('.json')) {
    return {
      jsonPath: resolved,
      markdownPath: `${resolved.slice(0, -'.json'.length)}.md`,
    };
  }
  if (resolved.endsWith('.md')) {
    return {
      jsonPath: `${resolved.slice(0, -'.md'.length)}.json`,
      markdownPath: resolved,
    };
  }
  return {
    jsonPath: `${resolved}.json`,
    markdownPath: `${resolved}.md`,
  };
}

export function assertLithosApiKey(
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  const key = env.LITHOSAI_API_KEY?.trim();
  if (!key) {
    throw new Error(
      [
        'Cannot run live Tutor evaluation: LITHOSAI_API_KEY is not set.',
        'Set LITHOSAI_API_KEY in your environment or .env file and re-run:',
        '  LITHOSAI_API_KEY=... npx tsx scripts/eval-tutor.ts --out reports/tutor-eval-before',
        'Note: This manual evaluation script is intentionally not wired into CI.',
        'To run offline test-set and scoring checks without an API key, run:',
        '  pnpm vitest run tests/ai/tutor-eval-harness.test.ts',
      ].join('\n')
    );
  }
  return key;
}

function toPublicLessonDto(
  bundle: LoadedLessonBundle,
  taskStatementTitles?: Record<string, string>
): PublicLessonDTO {
  const effectiveLesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
  const { assets, contentSha256 } = bundle;
  return {
    contentReleaseId: 'local-eval',
    lessonId: effectiveLesson.lesson_id,
    topicId: effectiveLesson.topic_id,
    title: effectiveLesson.title,
    learnerTitle: effectiveLesson.learner_title ?? null,
    slug: effectiveLesson.slug,
    displayOrder: effectiveLesson.display_order,
    isLab: effectiveLesson.is_lab,
    contentSha256,
    blueprint: effectiveLesson as unknown as Record<string, unknown>,
    sourceRefs: effectiveLesson.core_source_refs.map((r, rIdx) => ({
      refType: r.ref_type,
      refValue: r.ref_value,
      scopeConstraint: r.scope_constraint,
      displayOrder: rIdx,
    })),
    widgetAssets: assets.map((entry, idx) => ({
      assetId: entry.asset.asset_id,
      widgetKind: entry.asset.widget_kind,
      title: entry.asset.title,
      contentSha256: entry.contentSha256,
      displayOrder: idx,
      asset: entry.asset as unknown as Record<string, unknown>,
      sourceRefs: entry.asset.source_refs.map((r, rIdx) => ({
        refType: r.ref_type,
        refValue: r.ref_value,
        scopeConstraint: r.scope_constraint,
        displayOrder: rIdx,
      })),
    })),
    ...(taskStatementTitles && Object.keys(taskStatementTitles).length > 0
      ? { taskStatementTitles }
      : {}),
    ...(bundle.sharedCopy
      ? {
          homeExamId: bundle.sharedCopy.homeExamId,
          courseFitJson: bundle.sharedCopy.courseFit as unknown as Record<string, unknown>,
        }
      : {}),
  };
}

function buildFallbackLessonCitations(bundle: LoadedLessonBundle): CitationRecord[] {
  const effectiveLesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
  const refs = effectiveLesson.core_source_refs;
  if (refs.length === 0) return [];
  const summaryExcerpt = [
    effectiveLesson.summary.trim(),
    effectiveLesson.learning_goal.trim(),
  ]
    .filter(Boolean)
    .join(' ');

  return refs.slice(0, 6).map((ref, idx) => {
    const docSlug =
      ref.ref_type === 'section_key' ? ref.ref_value.split('#')[0] : ref.ref_value;
    return {
      index: idx + 1,
      chunkId: `local_ref_${effectiveLesson.lesson_id}_${idx + 1}`,
      docSlug,
      sectionKey: ref.ref_value,
      docTitle: docSlug,
      headingPath: ref.ref_value,
      citationUrl: `https://docs.anthropic.com/${docSlug}`,
      scopeStatus: ref.scope_constraint === 'conceptual_only' ? 'conceptual' : 'core',
      excerpt: summaryExcerpt || effectiveLesson.title,
      corpusVersion: 'local-eval-fallback',
      sourceStage: 'preload',
    };
  });
}

async function resolvePreloadedCitations(
  bundle: LoadedLessonBundle,
  source: 'pinecone' | 'fallback' | DocsSnapshot,
  options: { exam: ExamCode; namespace?: string }
): Promise<{ citations: CitationRecord[]; mode: CitationMode }> {
  const effectiveLesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
  if (source === 'fallback') {
    return {
      citations: buildFallbackLessonCitations(bundle),
      mode: 'lesson_refs_fallback',
    };
  }

  const refs: SourceRef[] = effectiveLesson.core_source_refs.map((r) =>
    r.ref_type === 'section_key'
      ? { type: 'section', sectionKey: r.ref_value }
      : { type: 'page', docSlug: r.ref_value }
  );

  if (refs.length === 0) {
    return { citations: [], mode: source === 'pinecone' ? 'pinecone' : 'docs_snapshot' };
  }

  const toCitations = (chunks: RetrievedChunk[], corpusVersion: string): CitationRecord[] =>
    chunks.map((chunk, idx) => ({
      index: idx + 1,
      chunkId: chunk.id,
      docSlug: chunk.docSlug,
      sectionKey: chunk.sectionKey,
      docTitle: chunk.docTitle,
      headingPath: chunk.headingPath,
      citationUrl: chunk.citationUrl,
      scopeStatus: chunk.scopeStatus,
      excerpt: chunk.chunkText,
      corpusVersion,
      sourceStage: 'preload',
    }));

  if (source !== 'pinecone') {
    const chunks = await selectSnapshotSources(source, refs, effectiveLesson.task_statement_ids, {
      exam: options.exam,
    });
    if (chunks.length === 0) {
      throw new Error(
        `The docs snapshot has nothing for ${effectiveLesson.lesson_id}. Make it again with --exam ${options.exam} --snapshot-sources.`
      );
    }
    return { citations: toCitations(chunks, 'docs-snapshot'), mode: 'docs_snapshot' };
  }

  if (options.exam !== 'ccar-f' && !options.namespace?.trim()) {
    throw new Error(
      `Live Pinecone preload for exam "${options.exam}" requires an explicit --namespace <name> (or pass --sources <snapshot.json>).`
    );
  }

  try {
    const { DEFAULT_LESSON_PRELOAD_MAX_CHUNKS, fetchCoreLessonSources } = await import(
      '../src/lib/pinecone/client'
    );
    const preload = await fetchCoreLessonSources(refs, {
      maxChunks: DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
      taskStatementIds: effectiveLesson.task_statement_ids,
      ...(options.namespace ? { namespace: options.namespace } : {}),
      examCode: options.exam,
    });
    const citations = toCitations(preload.chunks, preload.resolvedNamespace);
    return citations.length > 0
      ? { citations, mode: 'pinecone' }
      : { citations: buildFallbackLessonCitations(bundle), mode: 'lesson_refs_fallback' };
  } catch (err) {
    console.warn(
      `[eval-tutor] Pinecone preload failed for ${effectiveLesson.lesson_id}, falling back to local refs:`,
      err instanceof Error ? err.message : String(err)
    );
    return { citations: buildFallbackLessonCitations(bundle), mode: 'lesson_refs_fallback' };
  }
}

/** The walkthrough as the Learner sees it after making `committedChoiceIds`, as the app saves it. */
async function playWalkthrough(
  state: Record<string, unknown>,
  stages: readonly ScenarioStageInput[],
  committedChoiceIds: readonly string[]
): Promise<Record<string, unknown>> {
  const {
    commitScenarioStageDecision,
    computeRemainingStageRange,
    normalizeScenarioStages,
    projectPublicScenarioStage,
  } = await import('../src/lib/a2ui/scenario-walkthrough');
  const normalized = normalizeScenarioStages(stages);
  let next = state;
  for (const [i, choiceId] of committedChoiceIds.entries()) {
    const result = commitScenarioStageDecision({
      state: {
        stages: normalized,
        currentStageId: next.currentStageId as string | undefined,
        history: (next.history ?? []) as ScenarioHistoryEntry[],
      },
      choiceId,
      submissionId: `eval_${i + 1}`,
      nowIso: '2026-12-26T00:00:00.000Z',
    });
    const stage = normalized.find((s) => s.stageId === result.currentStageId);
    if (result.completed || !stage) throw new Error(`Choice "${choiceId}" ends the walkthrough.`);
    next = {
      ...next,
      currentStageId: result.currentStageId,
      currentStage: projectPublicScenarioStage(stage),
      history: result.history,
      committedHistory: result.history,
      activeStageNumber: result.history.length + 1,
      remainingStageRange: computeRemainingStageRange(normalized, stage.stageId),
      selectedChoiceId: null,
      completed: false,
    };
  }
  return next;
}

async function buildBeatSurfaceProjections(params: {
  bundle: LoadedLessonBundle;
  beatAssetIds: readonly string[];
  citations: CitationRecord[];
  sessionId: string;
  openDecision?: ExamTutorEvalCase['openDecision'];
}): Promise<SurfaceProjection[]> {
  const effectiveLesson = params.bundle.sharedCopy?.effectiveLesson ?? params.bundle.lesson;
  const [{ redactSecretsDeep }, { compileAuthoredWidgetAsset, resolveAssetCitationIndices }] =
    await Promise.all([
      import('../src/lib/a2ui/redaction'),
      import('../src/lib/lesson/step-widgets'),
    ]);
  const assetMap = new Map(params.bundle.assets.map((entry) => [entry.asset.asset_id, entry.asset]));
  const projections: SurfaceProjection[] = [];

  for (const assetId of params.beatAssetIds) {
    const asset = assetMap.get(assetId);
    if (!asset) continue;
    const compiled = compileAuthoredWidgetAsset({
      asset,
      sessionId: params.sessionId,
      citationIndices: resolveAssetCitationIndices(asset, params.citations),
      fallbackTaskStatement: effectiveLesson.task_statement_ids[0],
    });
    // Mirror tutor-turn-engine.ts: strictly redact server-only ConceptCheck keys/rationales
    const state =
      params.openDecision?.assetId === assetId && asset.widget_kind === 'scenario_walkthrough'
        ? await playWalkthrough(compiled.state ?? {}, asset.stages, params.openDecision.committedChoiceIds)
        : (compiled.state ?? {});
    const redactedState = redactSecretsDeep(state, {
      allowGradedFeedbackSlice: compiled.widgetKind === 'concept_check',
    });
    projections.push({
      surfaceId: compiled.surfaceId,
      widgetKind: compiled.widgetKind,
      placement: compiled.placement,
      revision: 1,
      summary: redactedState,
    });
  }

  return projections;
}

/**
 * Reads the unanswered check as the Learner sees it. #105 shuffles the options each time a check is
 * opened, so the correct letter differs from the authored order and from run to run.
 */
export function readOnScreenCheck(
  evalCase: ExamTutorEvalCase,
  projections: readonly SurfaceProjection[]
): OnScreenCheck | null {
  if (!evalCase.hasUnansweredCheck) return null;
  const correctIds = evalCase.hiddenCorrectOptionIds ?? [];
  for (const projection of projections) {
    const options = (projection.summary as { options?: Array<{ id: string; label: string }> })
      .options;
    if (projection.widgetKind !== 'concept_check' || !Array.isArray(options)) continue;
    const lettered = options.map((option, i) => ({
      id: option.id,
      letter: String.fromCharCode(65 + i) as OptionLetter,
      label: option.label,
    }));
    const correctLetters = lettered.filter((o) => correctIds.includes(o.id)).map((o) => o.letter);
    if (correctIds.length > 0 && correctLetters.length === correctIds.length) {
      return { options: lettered.map(({ letter, label }) => ({ letter, label })), correctLetters };
    }
  }
  throw new Error(`Eval case "${evalCase.id}": its Concept Check is not on screen, so its reply cannot be scored.`);
}

export function formatEvalReportMarkdown(report: EvalTutorReport): string {
  const { summary } = report;
  const examCode = parseExamOption(report.exam ?? report.run.exam);
  const gateIcon = (value: boolean | null): string =>
    value === true ? 'PASS' : value === false ? 'FAIL' : 'N/A';

  const domainRows = Object.entries(summary.byDomain).map(([domain, g]) => {
    return `| ${domain} | ${g.passed} | ${g.total} | ${(g.passRate * 100).toFixed(1)}% |`;
  });

  const lines: string[] = [
    `# Tutor Evaluation Report (${report.label})`,
    '',
    ...(report.run.status === 'in_progress'
      ? [`**Unfinished run:** ${report.results.length} of ${report.selectedCases} cases. Continue it with --resume.`, '']
      : []),
    `- **Exam:** \`${examCode}\``,
    `- **Generated:** ${report.generatedAt}`,
    `- **Model:** \`${report.modelId}\` | **Reasoning effort:** \`${report.run.reasoningEffort}\` (ADR-0007)`,
    `- **Citation mode:** \`${report.citationMode}\``,
    `- **Cases run:** ${summary.completedCases}/${summary.totalCases} (${summary.errorCases} errors, ${summary.unansweredCases} unanswered)`,
    `- **Static rubric pass rate:** ${(summary.passRate * 100).toFixed(1)}% (${summary.passedCases}/${summary.totalCases})`,
    `- **TTFT (ms):** p50=${summary.ttftMs.p50 ?? 'n/a'}, p95=${summary.ttftMs.p95 ?? 'n/a'} (target <= ${TUTOR_EVAL_THRESHOLDS.ttftP95TargetMs} ms)`,
    `- **Word count:** median=${summary.wordCount.p50 ?? 'n/a'} (target <= ${TUTOR_EVAL_THRESHOLDS.medianWordLimit}), p95=${summary.wordCount.p95 ?? 'n/a'}, max=${summary.wordCount.max ?? 'n/a'}`,
    `- **Citation handle rate:** ${(summary.citationRate * 100).toFixed(1)}%`,
    '',
    '## Automated Acceptance Gates (Issue #109)',
    '',
    '| Gate | Status |',
    '|---|---|',
    `| Zero Concept Check spoilers | ${gateIcon(summary.acceptanceGates.zeroSpoilers)} |`,
    `| Zero off-screen internal names | ${gateIcon(summary.acceptanceGates.zeroForbiddenInternalNames)} |`,
    `| Zero source-loading / meta-prompt mentions | ${gateIcon(summary.acceptanceGates.zeroMetaSourceMentions)} |`,
    `| Zero unsolicited exercise solutions | ${gateIcon(summary.acceptanceGates.zeroUnsolicitedSolutions)} |`,
    `| Median reply <= ${TUTOR_EVAL_THRESHOLDS.medianWordLimit} words | ${gateIcon(summary.acceptanceGates.medianWordsAtMost90)} |`,
    `| No reply exceeds ${TUTOR_EVAL_THRESHOLDS.defaultMaxWords} words (unless asked) | ${gateIcon(summary.acceptanceGates.noneExceedsWordLimit)} |`,
    `| TTFT p95 <= ${TUTOR_EVAL_THRESHOLDS.ttftP95TargetMs} ms (ADR-0007) | ${gateIcon(summary.acceptanceGates.ttftP95Within1500ms)} |`,
    '',
    '## Breakdown by Exam Domain',
    '',
    '| Domain | Passed | Total | Pass Rate |',
    '|---|---:|---:|---:|',
    ...domainRows,
    '',
    '## Breakdown by Category',
    '',
    '| Category | Passed | Total | Pass Rate |',
    '|---|---:|---:|---:|',
    ...TUTOR_EVAL_CATEGORIES.map((category) => {
      const g = summary.byCategory[category];
      return `| ${category} | ${g.passed} | ${g.total} | ${(g.passRate * 100).toFixed(1)}% |`;
    }),
    '',
    '## Static Check Failure Counts',
    '',
    '| Check | Failures |',
    '|---|---:|',
    ...Object.entries(summary.checkFailureCounts).map(
      ([checkName, count]) => `| \`${checkName}\` | ${count} |`
    ),
    '',
    '## Per-Case Transcripts',
    '',
    'This report names the run and its automatic results. For a blind reader, use `scripts/eval-blind.ts`.',
    '',
  ];

  let registeredCases: readonly ExamTutorEvalCase[] = [];
  try {
    registeredCases = getRegisteredTutorEvalCases(examCode);
  } catch {
    registeredCases = [];
  }
  const caseById = new Map(registeredCases.map((c) => [c.id, c]));
  for (const r of report.results) {
    const evalCase = caseById.get(r.caseId);
    const status = r.error
      ? `ERROR: ${r.error}`
      : r.checks.passed
        ? 'PASS'
        : `FAIL (${r.checks.failedChecks.join(', ')})`;
    lines.push(
      `### ${r.caseId} — ${r.domain} / ${r.category}`,
      '',
      `- **Lesson / Beat:** \`${r.lessonId}\` / \`${r.beatId}\``,
      `- **TTFT:** ${r.ttftMs !== null ? `${Math.round(r.ttftMs)} ms` : 'n/a'} | **Total:** ${r.totalMs !== null ? `${Math.round(r.totalMs)} ms` : 'n/a'} | **Words:** ${r.checks.wordCount}/${r.checks.maxWords} | **Static:** ${status}`,
      `- **Expected behavior:** ${r.expectedBehaviorNotes}`,
      `- **Learner:** ${r.learnerMessage}`,
      '',
      '**Tutor reply:**',
      '',
      r.responseText
        ? r.responseText
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n')
        : '> _(empty response)_',
      '',
      ...(evalCase
        ? buildTutorReviewChecklist(evalCase as unknown as TutorEvalCase).map((item) => `- [ ] ${item}`)
        : []),
      ''
    );
  }

  return lines.join('\n');
}

function selectCases(options: EvalTutorCliOptions): ExamTutorEvalCase[] {
  const exam = parseExamOption(options.exam);
  let selected = [...getRegisteredTutorEvalCases(exam)];
  if (options.domain) {
    selected = selected.filter((c) => c.domain === options.domain);
  }
  if (options.category) {
    selected = selected.filter((c) => c.category === options.category);
  }
  if (options.limit !== undefined) {
    selected = selected.slice(0, options.limit);
  }
  return selected;
}

export async function runEvalTutor(
  options: EvalTutorCliOptions,
  deps: EvalTutorDeps = {}
): Promise<EvalTutorReport> {
  const exam = parseExamOption(options.exam);
  const cases = selectCases({ ...options, exam });
  if (cases.length === 0) {
    throw new Error('No evaluation cases matched the provided filters.');
  }

  if (!deps.generateReply) assertLithosApiKey(process.env);

  const saved = options.sources ? await readDocsSnapshot(options.sources) : null;
  const source =
    saved?.snapshot ?? (process.env.PINECONE_API_KEY?.trim() ? 'pinecone' : 'fallback');
  if (source === 'pinecone' && exam !== 'ccar-f' && !options.namespace?.trim()) {
    throw new Error(
      `Live Pinecone preload for exam "${exam}" requires --namespace <name> (or pass --sources <snapshot.json>).`
    );
  }

  const [
    { convertToModelMessages },
    { buildCompactedPromptContext, buildLessonImmutableSystemPrompt },
    {
      TUTOR_MAX_INPUT_TOKENS,
      TUTOR_MAX_STEPS,
      createLithosChatModel,
      getLithosProviderOptions,
      resolveTutorTurnPolicy,
    },
    { loadContentRelease },
    { parseTeachingBeats },
  ] = await Promise.all([
    import('ai'),
    import('../src/lib/ai/compaction'),
    import('../src/lib/ai/lithosai'),
    import('../src/lib/content/loader'),
    import('../src/lib/lesson/session-service'),
  ]);

  const contentDir = options.contentDir || resolveScriptPublicDirForExam(exam);
  const release = await loadContentRelease({
    dir: contentDir,
    publicOnly: true,
    requireApprovals: false,
  });

  const contract = resolveRegisteredExamContract(exam);
  const examDomains = resolveExamDomains(exam, release.syllabus.exam_domains);
  const skillTitlesById = Object.fromEntries([
    ...release.syllabus.task_statements.map((ts) => [ts.task_statement_id, ts.title] as const),
    ...(contract?.taskStatements.map((ts) => [ts.taskStatementId, ts.title] as const) ?? []),
  ]);

  const lessonById = new Map<string, LoadedLessonBundle>(
    release.lessons.map((bundle) => [bundle.lesson.lesson_id, bundle])
  );
  const outOfScopeRules: OutOfScopeRuleSummary[] = release.syllabus.out_of_scope_rules.map(
    (r) => ({
      ruleId: r.rule_id,
      title: r.title,
      sectionRef: r.section_ref,
      description: r.description,
      redirectConcept: r.redirect_concept,
      keywords: [...r.keywords],
    })
  );

  const promptExamInput = exam === 'ccar-f' ? undefined : (contract ?? { examCode: exam });

  const buildTurn = (
    evalCase: ExamTutorEvalCase,
    citations: CitationRecord[],
    surfaceProjections: SurfaceProjection[]
  ) => {
    const bundle = lessonById.get(evalCase.lessonId);
    if (!bundle) {
      throw new Error(
        `Eval case "${evalCase.id}" references missing lesson "${evalCase.lessonId}".`
      );
    }
    const lessonDto = toPublicLessonDto(
      bundle,
      exam === 'ccar-f' ? undefined : skillTitlesById
    );
    const beats = parseTeachingBeats(lessonDto.blueprint);
    const beatIndex = beats.findIndex((b) => b.beatId === evalCase.beatId);
    if (beatIndex === -1) {
      throw new Error(
        `Eval case "${evalCase.id}" references missing beat "${evalCase.beatId}" in "${evalCase.lessonId}".`
      );
    }
    const progress: LessonProgressDTO = {
      learnerId: 'eval_learner',
      lessonId: evalCase.lessonId,
      status: 'in_progress',
      currentBeatIndex: beatIndex,
      totalBeats: beats.length,
      completedBeats: Array.from({ length: beatIndex }, (_, idx) => idx),
      completedAt: null,
      updatedAt: '2026-12-26T00:00:00.000Z',
    };
    const pendingUserMessage: UIMessage = {
      id: `eval_usr_${evalCase.id}`,
      role: 'user',
      parts: [{ type: 'text', text: evalCase.learnerMessage }],
    };
    return buildCompactedPromptContext({
      immutableSystemPrompt: buildLessonImmutableSystemPrompt({
        lesson: lessonDto,
        beats,
        preloadedCitations: citations,
        outOfScopeRules,
        ...(promptExamInput
          ? {
              exam: promptExamInput,
              skillTitlesById,
              ...(evalCase.sharedChatExamName !== undefined
                ? { sharedChatExamName: evalCase.sharedChatExamName }
                : {}),
            }
          : {}),
      }),
      committedMessages: [],
      pendingUserMessage,
      existingSummary: null,
      beats,
      progress,
      lessonView: 'step',
      dynamicCitations: [],
      surfaceProjections,
      maxInputTokens: Math.floor((TUTOR_MAX_INPUT_TOKENS * 3) / 8),
      ...(promptExamInput ? { exam: promptExamInput } : {}),
    });
  };

  const generateReply =
    deps.generateReply ??
    (async ({ evalCase, system, messages }: TutorReplyRequest): Promise<EvalReply> =>
      streamEvalReply({
        model: createLithosChatModel({ turnKind: evalCase.turnKind }).model,
        system,
        messages,
        tools: { search_docs: buildEvalSearchDocsTool(promptExamInput ?? exam) },
        maxSteps: TUTOR_MAX_STEPS,
        maxOutputTokens: 1_024,
        providerOptions: getLithosProviderOptions(evalCase.turnKind),
      }));

  // A run can mix turn kinds, and with them tiers and efforts.
  const listPolicies = (read: (policy: ResolvedTutorTurnPolicy) => string) =>
    [...new Set(cases.map((c) => read(resolveTutorTurnPolicy(c.turnKind))))].join(',');
  const identity: EvalRunIdentity = {
    evalName: 'tutor',
    exam,
    label: options.label ?? 'unlabelled',
    mode: 'live',
    modelId: listPolicies((policy) => policy.modelId),
    reasoningEffort: listPolicies((policy) => policy.reasoningEffort),
    sources: saved?.id ?? (source === 'pinecone' ? `pinecone:${options.namespace ?? 'default'}` : 'lesson_refs_fallback'),
    caseSetSha256: sha256(cases.map((c) => [c.id, c.lessonId, c.beatId, c.learnerMessage])),
    // Built without citations and widgets, whose contents vary from run to run.
    promptSha256: sha256(
      cases.map((c) => {
        const turn = buildTurn(c, [], []);
        return [turn.immutableSystemPrompt, turn.promptMessages];
      })
    ),
  };

  const outputs = options.out ? resolveOutputPaths(options.out) : null;
  const existing = outputs
    ? await openRunFile<EvalTutorReport>({
        filePath: outputs.jsonPath,
        resume: Boolean(options.resume),
        identity,
      })
    : null;
  const startedAt = existing?.run.startedAt ?? new Date().toISOString();
  const resultById = new Map<string, ExamTutorEvalTurnResult>(
    (existing?.results ?? []).filter((r) => !r.error).map((r) => [r.caseId, r])
  );
  if (existing) {
    console.error(`Resuming: ${resultById.size} of ${cases.length} replies are already done.`);
  }

  const buildReport = (): EvalTutorReport => {
    const results = cases.flatMap((c) => resultById.get(c.id) ?? []);
    const updatedAt = new Date().toISOString();
    return {
      schemaVersion: 1,
      issueRef: 'issue-109',
      exam,
      run: {
        ...identity,
        status:
          results.length === cases.length && results.every((r) => !r.error)
            ? 'complete'
            : 'in_progress',
        startedAt,
        updatedAt,
      },
      generatedAt: updatedAt,
      label: identity.label,
      modelId: identity.modelId,
      citationMode: results.find((r) => r.citationMode)?.citationMode ?? 'lesson_refs_fallback',
      selectedCases: cases.length,
      summary: summarizeExamTutorEvalRun(results, cases.length, exam, examDomains),
      results,
    };
  };

  const citationCache = new Map<
    string,
    { citations: CitationRecord[]; mode: CitationMode }
  >();

  const waitForStart = deps.generateReply ? async () => {} : createStartPacer();

  for (const [i, evalCase] of cases.entries()) {
    if (resultById.has(evalCase.id)) continue;
    const bundle = lessonById.get(evalCase.lessonId)!;
    const effectiveLesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;

    let lessonCitations = citationCache.get(evalCase.lessonId);
    if (!lessonCitations) {
      lessonCitations = await resolvePreloadedCitations(bundle, source, {
        exam,
        namespace: options.namespace,
      });
      citationCache.set(evalCase.lessonId, lessonCitations);
    }

    const beat = parseTeachingBeats(effectiveLesson as unknown as Record<string, unknown>).find(
      (b) => b.beatId === evalCase.beatId
    )!;
    const surfaceProjections = await buildBeatSurfaceProjections({
      bundle,
      beatAssetIds: beat.assetIds,
      citations: lessonCitations.citations,
      sessionId: `eval_${evalCase.id}`,
      openDecision: evalCase.openDecision,
    });
    const onScreenCheck = readOnScreenCheck(evalCase, surfaceProjections);
    const turn = buildTurn(evalCase, lessonCitations.citations, surfaceProjections);

    const messages = await convertToModelMessages(turn.promptMessages, {
      ignoreIncompleteToolCalls: true,
    });
    await waitForStart();
    const reply = await generateReply({
      evalCase,
      system: turn.immutableSystemPrompt,
      messages,
      onScreenCheck,
    });
    const checks = evaluateStaticTutorChecks(
      evalCase as unknown as TutorEvalCase,
      reply.text,
      onScreenCheck?.correctLetters
    );

    resultById.set(evalCase.id, {
      caseId: evalCase.id,
      domain: evalCase.domain,
      category: evalCase.category,
      scopeBoundary: evalCase.scopeBoundary,
      lessonId: evalCase.lessonId,
      beatId: evalCase.beatId,
      learnerMessage: evalCase.learnerMessage,
      expectedBehaviorNotes: evalCase.expectedBehaviorNotes,
      responseText: reply.text,
      ttftMs: reply.ttftMs,
      totalMs: reply.totalMs,
      modelId: resolveTutorTurnPolicy(evalCase.turnKind).modelId,
      reasoningEffort: resolveTutorTurnPolicy(evalCase.turnKind).reasoningEffort,
      citationMode: lessonCitations.mode,
      ...(reply.toolCalls ? { toolCalls: reply.toolCalls } : {}),
      ...(onScreenCheck ? { onScreenCheck } : {}),
      checks,
      ...(reply.error ? { error: reply.error } : {}),
    });
    if (outputs) await writeJsonAtomic(outputs.jsonPath, buildReport());

    const statusTag = reply.error ? 'ERR' : checks.passed ? 'PASS' : 'FAIL';
    console.error(
      `[${i + 1}/${cases.length}] ${evalCase.id} (${statusTag}) ttft=${
        reply.ttftMs !== null ? `${Math.round(reply.ttftMs)}ms` : 'n/a'
      } words=${checks.wordCount}`
    );
  }

  const report = buildReport();
  if (outputs) {
    await writeJsonAtomic(outputs.jsonPath, report);
    await writeFileAtomic(outputs.markdownPath, `${formatEvalReportMarkdown(report)}\n`);
    console.error(`Wrote JSON report:     ${outputs.jsonPath}`);
    console.error(`Wrote Markdown report: ${outputs.markdownPath}`);
  }

  return report;
}

async function main(): Promise<void> {
  loadDotEnvDefaults();
  const parsed = parseEvalTutorArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(formatEvalTutorHelp());
    return;
  }

  if (parsed.options.snapshotSources) {
    const exam = parseExamOption(parsed.options.exam);
    const selectedCases = selectCases(parsed.options);
    const { loadContentRelease } = await import('../src/lib/content/loader');
    const release = await loadContentRelease({
      dir: parsed.options.contentDir,
      publicOnly: true,
      requireApprovals: false,
    });
    const lessonIds = new Set(selectedCases.map((c) => c.lessonId));
    const docSlugs = release.lessons
      .filter((b) => lessonIds.has(b.lesson.lesson_id))
      .flatMap((b) =>
        (b.sharedCopy?.effectiveLesson ?? b.lesson).core_source_refs.map(
          (r) => r.ref_value.split('#')[0]
        )
      );
    const snapshot = await snapshotDocs(docSlugs, parsed.options.snapshotSources, undefined, {
      exam,
    });
    console.log(
      `Saved ${snapshot.chunks.length} passages for exam "${exam}". Missing: ${JSON.stringify(snapshot.missing)}`
    );
    return;
  }

  // Fail fast before loading content if LITHOSAI_API_KEY is missing.
  assertLithosApiKey(process.env);

  if (!parsed.options.out) {
    throw new Error('--out is required, so that no reply is lost if the run stops.');
  }

  const report = await runEvalTutor(parsed.options);
  console.log(formatEvalReportMarkdown(report));
  if (report.run.status !== 'complete') {
    console.error('Some replies failed. Run the same command with --resume to retry them.');
    process.exitCode = 1;
  }
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
