import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelMessage, UIMessage } from 'ai';
import type { LoadedLessonBundle } from '../src/lib/content/loader';
import type { PublicLessonDTO } from '../src/lib/content/projections';
import type {
  CitationRecord,
  LessonProgressDTO,
  SurfaceProjection,
} from '../src/lib/contracts';
import type { OutOfScopeRuleSummary } from '../src/lib/lesson/session-service';
import type { SourceRef } from '../src/lib/pinecone/client';
import {
  EVAL_EXAM_DOMAINS,
  TUTOR_EVAL_CASES,
  TUTOR_EVAL_CATEGORIES,
  TUTOR_EVAL_THRESHOLDS,
  buildTutorReviewChecklist,
  evaluateStaticTutorChecks,
  summarizeEvalRun,
  type EvalExamDomain,
  type OnScreenCheck,
  type OptionLetter,
  type TutorEvalCase,
  type TutorEvalCategory,
  type TutorEvalRunSummary,
  type TutorEvalTurnResult,
} from '../tests/ai/tutor-eval-set';
import {
  buildEvalSearchDocsTool,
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
import { loadDotEnvDefaults } from './lib/load-dotenv';

export interface EvalTutorCliOptions {
  out?: string;
  limit?: number;
  domain?: EvalExamDomain;
  category?: TutorEvalCategory;
  label?: EvalRunLabel;
  /** Continue the run already saved at `out`, keeping its finished replies. */
  resume?: boolean;
  contentDir: string;
}

/** What one live call needs. Tests pass a fake `generateReply` that receives the same input. */
export interface TutorReplyRequest {
  evalCase: TutorEvalCase;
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
  run: EvalRunHeader;
  generatedAt: string;
  label: string;
  modelId: string;
  citationMode: 'pinecone' | 'lesson_refs_fallback';
  selectedCases: number;
  summary: TutorEvalRunSummary;
  results: TutorEvalTurnResult[];
}

export function formatEvalTutorHelp(): string {
  return [
    'Usage: npx tsx scripts/eval-tutor.ts [options]',
    '',
    'Manual Tutor evaluation runner for Spec #101 / Issue #109 (NOT wired into CI).',
    'Runs TUTOR_EVAL_CASES against the real LithosAI Tutor model and writes',
    'every raw reply, its word count and its time to first words to <base>.json.',
    'The file is saved after every reply. If a run stops, run it again with --resume.',
    '',
    'Options:',
    '  --out <path>          Base path for the run file (writes <base>.json and <base>.md). Required.',
    '  --label <name>        before or after',
    '  --resume              Continue the run saved at --out: keep finished replies, retry failed ones',
    '  --limit <N>           Run only the first N matching cases (positive integer)',
    '  --domain <d1..d5>     Filter cases to a single Exam Domain',
    '  --category <name>     Filter cases to a single category',
    '  --content-dir <dir>   Public content directory (default: content)',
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
    values: ['--out', '--label', '--limit', '--domain', '--category', '--content-dir'],
    switches: ['--resume', '--help', '-h'],
  });
  if (switches.has('--help') || switches.has('-h')) return { help: true };

  const options: EvalTutorCliOptions = {
    contentDir: path.resolve(process.cwd(), values['--content-dir'] ?? 'content'),
  };
  if (values['--out'] !== undefined) options.out = values['--out'];
  if (switches.has('--resume')) options.resume = true;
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
    if (!EVAL_EXAM_DOMAINS.includes(domain as EvalExamDomain)) {
      throw new Error(
        `--domain must be one of ${EVAL_EXAM_DOMAINS.join(', ')}, received "${domain}".`
      );
    }
    options.domain = domain as EvalExamDomain;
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

function toPublicLessonDto(bundle: LoadedLessonBundle): PublicLessonDTO {
  const { lesson, assets, contentSha256 } = bundle;
  return {
    contentReleaseId: 'local-eval',
    lessonId: lesson.lesson_id,
    topicId: lesson.topic_id,
    title: lesson.title,
    learnerTitle: lesson.learner_title ?? null,
    slug: lesson.slug,
    displayOrder: lesson.display_order,
    isLab: lesson.is_lab,
    contentSha256,
    blueprint: lesson as unknown as Record<string, unknown>,
    sourceRefs: lesson.core_source_refs.map((r, rIdx) => ({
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
  };
}

function buildFallbackLessonCitations(bundle: LoadedLessonBundle): CitationRecord[] {
  const refs = bundle.lesson.core_source_refs;
  if (refs.length === 0) return [];
  const summaryExcerpt = [
    bundle.lesson.summary.trim(),
    bundle.lesson.learning_goal.trim(),
  ]
    .filter(Boolean)
    .join(' ');

  return refs.slice(0, 6).map((ref, idx) => {
    const docSlug =
      ref.ref_type === 'section_key' ? ref.ref_value.split('#')[0] : ref.ref_value;
    return {
      index: idx + 1,
      chunkId: `local_ref_${bundle.lesson.lesson_id}_${idx + 1}`,
      docSlug,
      sectionKey: ref.ref_value,
      docTitle: docSlug,
      headingPath: ref.ref_value,
      citationUrl: `https://docs.anthropic.com/${docSlug}`,
      scopeStatus: ref.scope_constraint === 'conceptual_only' ? 'conceptual' : 'core',
      excerpt: summaryExcerpt || bundle.lesson.title,
      corpusVersion: 'local-eval-fallback',
      sourceStage: 'preload',
    };
  });
}

async function resolvePreloadedCitations(
  bundle: LoadedLessonBundle,
  usePinecone: boolean
): Promise<{ citations: CitationRecord[]; usedPinecone: boolean }> {
  if (!usePinecone) {
    return {
      citations: buildFallbackLessonCitations(bundle),
      usedPinecone: false,
    };
  }

  const refs: SourceRef[] = bundle.lesson.core_source_refs.map((r) =>
    r.ref_type === 'section_key'
      ? { type: 'section', sectionKey: r.ref_value }
      : { type: 'page', docSlug: r.ref_value }
  );

  if (refs.length === 0) {
    return { citations: [], usedPinecone: true };
  }

  try {
    const { DEFAULT_LESSON_PRELOAD_MAX_CHUNKS, fetchCoreLessonSources } = await import(
      '../src/lib/pinecone/client'
    );
    const preload = await fetchCoreLessonSources(refs, {
      maxChunks: DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
      taskStatementIds: bundle.lesson.task_statement_ids,
    });
    const citations: CitationRecord[] = preload.chunks.map((chunk, idx) => ({
      index: idx + 1,
      chunkId: chunk.id,
      docSlug: chunk.docSlug,
      sectionKey: chunk.sectionKey,
      docTitle: chunk.docTitle,
      headingPath: chunk.headingPath,
      citationUrl: chunk.citationUrl,
      scopeStatus: chunk.scopeStatus,
      excerpt: chunk.chunkText,
      corpusVersion: preload.resolvedNamespace,
      sourceStage: 'preload',
    }));
    return {
      citations: citations.length > 0 ? citations : buildFallbackLessonCitations(bundle),
      usedPinecone: citations.length > 0,
    };
  } catch (err) {
    console.warn(
      `[eval-tutor] Pinecone preload failed for ${bundle.lesson.lesson_id}, falling back to local refs:`,
      err instanceof Error ? err.message : String(err)
    );
    return {
      citations: buildFallbackLessonCitations(bundle),
      usedPinecone: false,
    };
  }
}

async function buildBeatSurfaceProjections(params: {
  bundle: LoadedLessonBundle;
  beatAssetIds: readonly string[];
  citations: CitationRecord[];
  sessionId: string;
}): Promise<SurfaceProjection[]> {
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
      fallbackTaskStatement: params.bundle.lesson.task_statement_ids[0],
    });
    // Mirror tutor-turn-engine.ts: strictly redact server-only ConceptCheck keys/rationales
    const redactedState = redactSecretsDeep(compiled.state ?? {}, {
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
  evalCase: TutorEvalCase,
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
  const gateIcon = (value: boolean | null): string =>
    value === true ? 'PASS' : value === false ? 'FAIL' : 'N/A';

  const lines: string[] = [
    `# Tutor Evaluation Report (${report.label})`,
    '',
    ...(report.run.status === 'in_progress'
      ? [`**Unfinished run:** ${report.results.length} of ${report.selectedCases} cases. Continue it with --resume.`, '']
      : []),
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
    ...EVAL_EXAM_DOMAINS.map((domain) => {
      const g = summary.byDomain[domain];
      return `| ${domain} | ${g.passed} | ${g.total} | ${(g.passRate * 100).toFixed(1)}% |`;
    }),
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

  const caseById = new Map(TUTOR_EVAL_CASES.map((c) => [c.id, c]));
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
      ...(evalCase ? buildTutorReviewChecklist(evalCase).map((item) => `- [ ] ${item}`) : []),
      ''
    );
  }

  return lines.join('\n');
}

function selectCases(options: EvalTutorCliOptions): TutorEvalCase[] {
  let selected = [...TUTOR_EVAL_CASES];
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
  if (!deps.generateReply) assertLithosApiKey(process.env);

  const cases = selectCases(options);
  if (cases.length === 0) {
    throw new Error('No evaluation cases matched the provided filters.');
  }

  const [
    { convertToModelMessages },
    { buildCompactedPromptContext, buildLessonImmutableSystemPrompt },
    {
      LITHOSAI_MODEL_ID,
      TUTOR_MAX_COMPLETION_TOKENS,
      TUTOR_MAX_INPUT_TOKENS,
      TUTOR_MAX_STEPS,
      createLithosChatModel,
      getLithosProviderOptions,
      resolveTutorReasoningEffort,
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

  const release = await loadContentRelease({
    dir: options.contentDir,
    publicOnly: true,
    requireApprovals: false,
  });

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

  const buildTurn = (
    evalCase: TutorEvalCase,
    citations: CitationRecord[],
    surfaceProjections: SurfaceProjection[]
  ) => {
    const bundle = lessonById.get(evalCase.lessonId);
    if (!bundle) {
      throw new Error(
        `Eval case "${evalCase.id}" references missing lesson "${evalCase.lessonId}".`
      );
    }
    const lessonDto = toPublicLessonDto(bundle);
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
    });
  };

  const generateReply =
    deps.generateReply ??
    (async ({ evalCase, system, messages }: TutorReplyRequest): Promise<EvalReply> =>
      streamEvalReply({
        model: createLithosChatModel({ turnKind: evalCase.turnKind }).model,
        system,
        messages,
        tools: { search_docs: buildEvalSearchDocsTool() },
        maxSteps: TUTOR_MAX_STEPS,
        maxOutputTokens: Math.min(1_024, TUTOR_MAX_COMPLETION_TOKENS),
        providerOptions: getLithosProviderOptions(evalCase.turnKind),
      }));

  const hasPineconeKey = Boolean(process.env.PINECONE_API_KEY?.trim());
  const identity: EvalRunIdentity = {
    evalName: 'tutor',
    label: options.label ?? 'unlabelled',
    mode: 'live',
    modelId: LITHOSAI_MODEL_ID,
    reasoningEffort: [...new Set(cases.map((c) => resolveTutorReasoningEffort(c.turnKind)))].join(','),
    sources: hasPineconeKey ? 'pinecone' : 'lesson_refs_fallback',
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
  const resultById = new Map<string, TutorEvalTurnResult>(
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
      modelId: LITHOSAI_MODEL_ID,
      citationMode: results.some((r) => r.citationMode === 'pinecone')
        ? 'pinecone'
        : 'lesson_refs_fallback',
      selectedCases: cases.length,
      summary: summarizeEvalRun(results, cases.length),
      results,
    };
  };

  const citationCache = new Map<
    string,
    { citations: CitationRecord[]; usedPinecone: boolean }
  >();

  for (const [i, evalCase] of cases.entries()) {
    if (resultById.has(evalCase.id)) continue;
    const bundle = lessonById.get(evalCase.lessonId)!;

    let lessonCitations = citationCache.get(evalCase.lessonId);
    if (!lessonCitations) {
      lessonCitations = await resolvePreloadedCitations(bundle, hasPineconeKey);
      citationCache.set(evalCase.lessonId, lessonCitations);
    }

    const beat = parseTeachingBeats(bundle.lesson as unknown as Record<string, unknown>).find(
      (b) => b.beatId === evalCase.beatId
    )!;
    const surfaceProjections = await buildBeatSurfaceProjections({
      bundle,
      beatAssetIds: beat.assetIds,
      citations: lessonCitations.citations,
      sessionId: `eval_${evalCase.id}`,
    });
    const onScreenCheck = readOnScreenCheck(evalCase, surfaceProjections);
    const turn = buildTurn(evalCase, lessonCitations.citations, surfaceProjections);

    const reply = await generateReply({
      evalCase,
      system: turn.immutableSystemPrompt,
      messages: await convertToModelMessages(turn.promptMessages, {
        ignoreIncompleteToolCalls: true,
      }),
      onScreenCheck,
    });
    const checks = evaluateStaticTutorChecks(evalCase, reply.text, onScreenCheck?.correctLetters);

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
      modelId: LITHOSAI_MODEL_ID,
      reasoningEffort: resolveTutorReasoningEffort(evalCase.turnKind),
      citationMode: lessonCitations.usedPinecone ? 'pinecone' : 'lesson_refs_fallback',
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
