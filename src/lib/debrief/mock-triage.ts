import type { AttemptResultsDTO, ResultsItemDTO } from '@/lib/assessments/types';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import { resolveExamContractForCourse } from '@/lib/course/exam-meta';
import { topicHref } from '@/lib/course/exam-urls';
import {
  UNAVAILABLE_EXAM_SKILL_LABEL,
  formatExamObjectiveLabel,
  isArchitectFoundationsExam,
  isRawSlugId,
} from '@/lib/course/learner-copy';
import { formatAccuracyPct, roundAccuracyPct } from '@/lib/mastery/types';
import type { MockDomainBreakdownRowDTO, MockResultMetadataDTO } from '@/lib/mocks/types';
import {
  formatPerfectScoreTriageLine,
  toDebriefPreloadedItem,
  type DebriefMockGapClusterDTO,
  type DebriefMockGapClusterTaskStatementDTO,
  type DebriefMockReviewSuggestionDTO,
  type DebriefMockScenarioOverviewDTO,
  type DebriefMockSummaryDTO,
  type DebriefPreloadedItemDTO,
} from './types';

/**
 * Strict upper bound on items preloaded into a 60-item Mock Exam Debrief's immutable
 * initial system prompt so initial context remains comfortably within the 32,768-token
 * prompt budget while leaving ample headroom for multi-turn conversation and lazy loaders.
 */
export const MAX_MOCK_PRELOADED_ITEMS = 6;

const MAX_CLUSTER_TASK_STATEMENTS = 2;

function buildScenarioLookup(mockMeta: MockResultMetadataDTO | null | undefined) {
  const byId = new Map<
    string,
    { scenarioId: string; scenarioNumber: number; title: string; archetype: string }
  >();
  if (mockMeta) {
    mockMeta.scenarios.forEach((sc, idx) => {
      byId.set(sc.scenarioId, {
        scenarioId: sc.scenarioId,
        scenarioNumber: idx + 1,
        title: sc.title,
        archetype: sc.archetype,
      });
    });
  }
  return byId;
}

export interface PinnedTaskStatementMeta {
  title: string | null;
  learnerLabel: string | null;
}

export function cleanNonAfSkillText(
  value: string | null | undefined,
  tsId: string
): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return null;
  if (isRawSlugId(trimmed, [tsId])) return null;
  if (/^Exam\s+objectives?\b/i.test(trimmed)) return null;
  if (trimmed === UNAVAILABLE_EXAM_SKILL_LABEL) return null;
  return trimmed;
}

/**
 * Resolves a non-AF Task Statement's guide skill name and plain `learner_label`:
 * 1. Pinned release `task_statements` (`title`, `learner_label`)
 * 2. Stored same-exam historical title / `learner_label`
 * 3. `UNAVAILABLE_EXAM_SKILL_LABEL` with omitted description (`learnerLabel: null`)
 * Never consults another exam's skill mapping.
 */
export function resolveNonAfTaskStatementMetadata(params: {
  taskStatementId: string;
  storedTitle?: string | null;
  storedLearnerLabel?: string | null;
  pinned?: PinnedTaskStatementMeta | null;
}): { title: string; learnerLabel: string | null } {
  const { taskStatementId, storedTitle, storedLearnerLabel, pinned } = params;
  const pinnedTitle = cleanNonAfSkillText(pinned?.title, taskStatementId);
  const pinnedLearnerLabel = cleanNonAfSkillText(pinned?.learnerLabel, taskStatementId);
  const historicalTitle = cleanNonAfSkillText(storedTitle, taskStatementId);
  const historicalLearnerLabel = cleanNonAfSkillText(storedLearnerLabel, taskStatementId);

  const title = pinnedTitle ?? historicalTitle;
  if (title) {
    const rawDesc = pinnedLearnerLabel ?? historicalLearnerLabel ?? null;
    const learnerLabel = rawDesc && rawDesc !== title ? rawDesc : null;
    return { title, learnerLabel };
  }

  const promoted = pinnedLearnerLabel ?? historicalLearnerLabel ?? null;
  if (promoted) {
    return { title: promoted, learnerLabel: null };
  }

  return { title: UNAVAILABLE_EXAM_SKILL_LABEL, learnerLabel: null };
}

function resolveOfficialSkillTitleForExam(
  tsId: string,
  explicitTitle: string | null | undefined,
  examCode: ExamCode,
  options?: {
    pinnedTaskStatements?: ReadonlyMap<string, PinnedTaskStatementMeta>;
    explicitLearnerLabel?: string | null;
    hasBreakdownRow?: boolean;
  }
): string | null {
  if (options?.pinnedTaskStatements !== undefined) {
    return resolveNonAfTaskStatementMetadata({
      taskStatementId: tsId,
      storedTitle: explicitTitle,
      storedLearnerLabel: options.explicitLearnerLabel,
      pinned: options.pinnedTaskStatements.get(tsId) ?? null,
    }).title;
  }

  const trimmedExplicit = typeof explicitTitle === 'string' ? explicitTitle.trim() : '';
  if (trimmedExplicit === UNAVAILABLE_EXAM_SKILL_LABEL) {
    return UNAVAILABLE_EXAM_SKILL_LABEL;
  }
  const cleanedTitle = cleanNonAfSkillText(trimmedExplicit, tsId);
  if (cleanedTitle) {
    return cleanedTitle;
  }
  const cleanedLearner = cleanNonAfSkillText(options?.explicitLearnerLabel, tsId);
  if (cleanedLearner) {
    return cleanedLearner;
  }
  // Pure-unit-test fallback ONLY when no breakdown row or DB pinned map was provided.
  // Strictly same-exam; never consults another exam's skill mapping.
  if (!options?.hasBreakdownRow) {
    const contract = resolveExamContractForCourse(examCode);
    const fromContract = contract?.taskStatements
      .find((ts) => ts.taskStatementId === tsId)
      ?.title?.trim();
    if (fromContract && fromContract.length > 0) {
      return fromContract;
    }
  }
  return null;
}

function resolveOfficialSkillLearnerLabelForExam(
  tsId: string,
  resolvedTitle: string,
  explicitLearnerLabel: string | null | undefined,
  examCode: ExamCode,
  pinnedTaskStatements?: ReadonlyMap<string, PinnedTaskStatementMeta>
): string | null {
  if (isArchitectFoundationsExam(examCode)) return null;
  if (resolvedTitle === UNAVAILABLE_EXAM_SKILL_LABEL) return null;
  const pinnedLabel = cleanNonAfSkillText(pinnedTaskStatements?.get(tsId)?.learnerLabel, tsId);
  const storedLabel = cleanNonAfSkillText(explicitLearnerLabel, tsId);
  const candidate = pinnedLabel ?? storedLabel;
  return candidate && candidate !== resolvedTitle ? candidate : null;
}

function formatDebriefSkillLabel(
  tsId: string,
  explicitTitle: string | null | undefined,
  examCode: ExamCode,
  options?: {
    pinnedTaskStatements?: ReadonlyMap<string, PinnedTaskStatementMeta>;
    explicitLearnerLabel?: string | null;
    hasBreakdownRow?: boolean;
  }
): string {
  if (isArchitectFoundationsExam(examCode)) {
    return formatExamObjectiveLabel(tsId);
  }
  return (
    resolveOfficialSkillTitleForExam(tsId, explicitTitle, examCode, options) ??
    UNAVAILABLE_EXAM_SKILL_LABEL
  );
}

function enrichItemWithScenario(
  item: ResultsItemDTO,
  mockMeta: MockResultMetadataDTO | null | undefined,
  scenarioById: Map<
    string,
    { scenarioId: string; scenarioNumber: number; title: string; archetype: string }
  >,
  options?: {
    examCode: ExamCode;
    tsMetaById: Map<string, { title: string; learnerLabel?: string | null }>;
    pinnedTaskStatements?: ReadonlyMap<string, PinnedTaskStatementMeta>;
  }
): DebriefPreloadedItemDTO {
  const scId = mockMeta?.itemScenarioByPosition[item.itemPosition] ?? null;
  const scMeta = scId ? scenarioById.get(scId) : undefined;
  const tsMeta = options?.tsMetaById.get(item.primaryTaskStatementId);
  const skillTitle =
    options && !isArchitectFoundationsExam(options.examCode)
      ? formatDebriefSkillLabel(
          item.primaryTaskStatementId,
          item.primaryTaskStatementTitle ?? tsMeta?.title,
          options.examCode,
          {
            pinnedTaskStatements: options.pinnedTaskStatements,
            explicitLearnerLabel: tsMeta?.learnerLabel,
            hasBreakdownRow: Boolean(tsMeta) || item.primaryTaskStatementTitle !== undefined,
          }
        )
      : null;
  return toDebriefPreloadedItem(
    item,
    scMeta
      ? {
          scenarioId: scMeta.scenarioId,
          scenarioNumber: scMeta.scenarioNumber,
          scenarioTitle: scMeta.title,
          scenarioArchetype: scMeta.archetype,
        }
      : undefined,
    skillTitle ? { primaryTaskStatementTitle: skillTitle } : undefined
  );
}

/**
 * Deterministically computes the learner's top recurring gap cluster for a 60-item Mock Exam.
 *
 * Ranking rules (100% deterministic from frozen `attempt_outcome_items`):
 * 1. Below-80% Task Statements before >=80% Task Statements
 * 2. Highest number of missed items (`missed` DESC — recurring gap first)
 * 3. Lowest exact accuracy ratio (`correct / total` ASC)
 * 4. Higher CCAR-F Exam Domain weight (`weightPercent` DESC)
 * 5. Deterministic `taskStatementId` ASC
 */
export function computeTopRecurringGapCluster(
  results: AttemptResultsDTO,
  mockMeta?: MockResultMetadataDTO | null,
  options?: {
    examCode?: ExamCode;
    pinnedTaskStatements?: ReadonlyMap<string, PinnedTaskStatementMeta>;
  }
): DebriefMockGapClusterDTO | null {
  const examCode = normalizeExamCode(options?.examCode ?? results.examId ?? 'ccar-f');
  const isCcarF = isArchitectFoundationsExam(examCode);
  const missedItems = results.items.filter((i) => !i.isCorrect);
  if (missedItems.length === 0) return null;

  const domainWeightById = new Map<string, number>();
  const domainMetaById = new Map<string, { code: string; title: string; weightPercent: number }>();

  const contract = resolveExamContractForCourse(examCode);
  for (const d of contract?.examDomains ?? []) {
    domainWeightById.set(d.domainId, d.weightPercent);
    domainMetaById.set(d.domainId, {
      code: d.code?.trim() || `D${d.displayOrder}`,
      title: d.title,
      weightPercent: d.weightPercent,
    });
  }
  for (const row of mockMeta?.domainBreakdown ?? []) {
    domainWeightById.set(row.domainId, row.weightPercent);
    domainMetaById.set(row.domainId, {
      code: row.code,
      title: row.title,
      weightPercent: row.weightPercent,
    });
  }

  const tsMetaById = new Map(
    results.taskStatementBreakdown.map((ts) => [ts.taskStatementId, ts])
  );

  interface TsStats {
    taskStatementId: string;
    title: string;
    learnerLabel: string | null;
    domainId: string;
    domainCode: string;
    topicId: string | null;
    correct: number;
    total: number;
    missed: number;
    accuracyPct: number;
    belowThreshold: boolean;
    domainWeight: number;
    missedPositions: number[];
  }

  const byTs = new Map<string, TsStats>();
  for (const item of results.items) {
    const tsId = item.primaryTaskStatementId;
    const existing = byTs.get(tsId);
    if (existing) {
      existing.total += 1;
      if (item.isCorrect) {
        existing.correct += 1;
      } else {
        existing.missed += 1;
        existing.missedPositions.push(item.itemPosition);
      }
    } else {
      const tsRow = tsMetaById.get(tsId);
      const dom = domainMetaById.get(item.domainId);
      const resolvedTitle = isCcarF
        ? (tsRow?.title ?? `Exam objective ${tsId}`)
        : formatDebriefSkillLabel(
            tsId,
            tsRow?.title ?? item.primaryTaskStatementTitle,
            examCode,
            {
              pinnedTaskStatements: options?.pinnedTaskStatements,
              explicitLearnerLabel: tsRow?.learnerLabel,
              hasBreakdownRow: Boolean(tsRow) || item.primaryTaskStatementTitle !== undefined,
            }
          );
      const resolvedLearnerLabel = isCcarF
        ? null
        : resolveOfficialSkillLearnerLabelForExam(
            tsId,
            resolvedTitle,
            tsRow?.learnerLabel,
            examCode,
            options?.pinnedTaskStatements
          );
      byTs.set(tsId, {
        taskStatementId: tsId,
        title: resolvedTitle,
        learnerLabel: resolvedLearnerLabel,
        domainId: item.domainId,
        domainCode: dom?.code ?? item.domainId.toUpperCase(),
        topicId: tsRow?.topicId ?? item.topicId ?? null,
        correct: item.isCorrect ? 1 : 0,
        total: 1,
        missed: item.isCorrect ? 0 : 1,
        accuracyPct: 0,
        belowThreshold: false,
        domainWeight: domainWeightById.get(item.domainId) ?? 0,
        missedPositions: item.isCorrect ? [] : [item.itemPosition],
      });
    }
  }

  const candidates = [...byTs.values()]
    .filter((entry) => entry.missed > 0)
    .map((entry) => ({
      ...entry,
      accuracyPct: roundAccuracyPct(entry.correct, entry.total),
      belowThreshold: entry.correct * 100 < 80 * entry.total,
    }))
    .sort((a, b) => {
      if (a.belowThreshold !== b.belowThreshold) return a.belowThreshold ? -1 : 1;
      if (a.missed !== b.missed) return b.missed - a.missed;
      const ratioDiff = a.correct * b.total - b.correct * a.total;
      if (ratioDiff !== 0) return ratioDiff;
      if (a.domainWeight !== b.domainWeight) return b.domainWeight - a.domainWeight;
      return a.taskStatementId.localeCompare(b.taskStatementId);
    });

  if (candidates.length === 0) return null;

  const primary = candidates[0];
  const selectedTs: TsStats[] = [primary];

  // Pair primary weak Task Statement with the next strongest gap (preferring same domain when
  // it also has recurring misses) while keeping preloaded cluster items bounded.
  if (candidates.length > 1 && MAX_CLUSTER_TASK_STATEMENTS > 1) {
    const rest = candidates.slice(1);
    const sameDomainPartner = rest.find(
      (c) => c.domainId === primary.domainId && c.missed >= Math.max(1, primary.missed - 1)
    );
    const partner = sameDomainPartner ?? rest[0];
    if (partner) {
      selectedTs.push(partner);
    }
  }

  const primaryDomainMeta = domainMetaById.get(primary.domainId);
  const primaryDomainCode = primaryDomainMeta?.code ?? primary.domainId.toUpperCase();
  const primaryDomainTitle = primaryDomainMeta?.title ?? primary.domainId;

  // Bounded item positions from the cluster: take primary TS missed items first (preserving
  // flagged items first within each TS, then itemPosition), then partner TS missed items,
  // strictly capped at MAX_MOCK_PRELOADED_ITEMS.
  const itemByPos = new Map(results.items.map((i) => [i.itemPosition, i]));
  const orderedClusterPositions: number[] = [];
  const seenPositions = new Set<number>();

  for (const ts of selectedTs) {
    const sortedPositions = [...ts.missedPositions].sort((posA, posB) => {
      const flaggedA = itemByPos.get(posA)?.flagged ? 1 : 0;
      const flaggedB = itemByPos.get(posB)?.flagged ? 1 : 0;
      if (flaggedA !== flaggedB) return flaggedB - flaggedA;
      return posA - posB;
    });
    for (const pos of sortedPositions) {
      if (orderedClusterPositions.length >= MAX_MOCK_PRELOADED_ITEMS) break;
      if (!seenPositions.has(pos)) {
        seenPositions.add(pos);
        orderedClusterPositions.push(pos);
      }
    }
  }
  orderedClusterPositions.sort((a, b) => a - b);

  const isCourseOpen = results.isCourseOpen !== false;
  const taskStatements: DebriefMockGapClusterTaskStatementDTO[] = selectedTs.map((ts) => ({
    taskStatementId: ts.taskStatementId,
    title: ts.title,
    ...(ts.learnerLabel ? { learnerLabel: ts.learnerLabel } : {}),
    domainId: ts.domainId,
    domainCode: ts.domainCode,
    topicId: ts.topicId,
    topicHref: isCourseOpen && ts.topicId ? topicHref(ts.topicId) : null,
    correct: ts.correct,
    total: ts.total,
    missed: ts.missed,
    accuracyPct: ts.accuracyPct,
  }));

  const missedInCluster = selectedTs.reduce((sum, ts) => sum + ts.missed, 0);
  const totalInCluster = selectedTs.reduce((sum, ts) => sum + ts.total, 0);
  const label = isCcarF
    ? selectedTs.length === 1
      ? `${primaryDomainTitle} · Exam objective ${primary.taskStatementId}`
      : `${primaryDomainTitle} · Exam objectives ${selectedTs.map((ts) => ts.taskStatementId).join(' & ')}`
    : `${primaryDomainTitle} · ${selectedTs.map((ts) => ts.title).join(' & ')}`;

  const detailParts = selectedTs.map((ts) =>
    isCcarF
      ? `Exam objective ${ts.taskStatementId} (${ts.missed}/${ts.total} missed, ${formatAccuracyPct(ts.accuracyPct)})`
      : `${ts.title} (${ts.missed}/${ts.total} missed, ${formatAccuracyPct(ts.accuracyPct)})`
  );
  const summary = `${missedInCluster} missed ${
    missedInCluster === 1 ? 'question' : 'questions'
  } concentrated in ${detailParts.join(' and ')} — highest-priority recurring gap cluster.`;

  return {
    label,
    summary,
    primaryDomainId: primary.domainId,
    primaryDomainCode,
    primaryDomainTitle,
    missedInCluster,
    totalInCluster,
    taskStatements,
    itemPositions: orderedClusterPositions,
  };
}

/**
 * Selects a strictly bounded set of items (`<= MAX_MOCK_PRELOADED_ITEMS`) and compact triage
 * lines for a 60-item Mock Exam Debrief's immutable system prompt.
 *
 * Intentionally independent of dynamic `focusItemPosition` so the immutable system prompt
 * stays byte-identical across turns for LithosAI 256-token prefix caching! Any focused item
 * outside this bounded set is attached dynamically in the latest user-turn context tail or
 * fetched lazily via `load_attempt_item` / `load_scenario_misses`.
 */
export function selectMockExamPreloadedItems(params: {
  results: AttemptResultsDTO;
  mockMeta?: MockResultMetadataDTO | null;
  timeLimitMinutes?: number | null;
  examCode?: ExamCode;
  pinnedTaskStatements?: ReadonlyMap<string, PinnedTaskStatementMeta>;
}): {
  items: DebriefPreloadedItemDTO[];
  triageSummaryLines: string[];
  topGapCluster: DebriefMockGapClusterDTO | null;
} {
  const { results, mockMeta = null } = params;
  const examCode = normalizeExamCode(params.examCode ?? results.examId ?? 'ccar-f');
  const isCcarF = isArchitectFoundationsExam(examCode);
  const contractTimeLimitMinutes =
    resolveExamContractForCourse(examCode)?.mockShape.timeLimitMinutes ?? null;
  const resolvedTimeLimitMinutes =
    typeof params.timeLimitMinutes === 'number' &&
    Number.isFinite(params.timeLimitMinutes) &&
    params.timeLimitMinutes > 0
      ? Math.round(params.timeLimitMinutes)
      : (contractTimeLimitMinutes ?? 120);
  const scenarioById = buildScenarioLookup(mockMeta);
  const topGapCluster = computeTopRecurringGapCluster(results, mockMeta, {
    examCode,
    pinnedTaskStatements: params.pinnedTaskStatements,
  });
  const tsMetaById = new Map(
    results.taskStatementBreakdown.map((ts) => [
      ts.taskStatementId,
      { title: ts.title, learnerLabel: ts.learnerLabel },
    ])
  );

  const itemByPos = new Map(results.items.map((i) => [i.itemPosition, i]));
  const selectedPositions: number[] = [];
  const seen = new Set<number>();

  if (topGapCluster) {
    for (const pos of topGapCluster.itemPositions) {
      if (selectedPositions.length >= MAX_MOCK_PRELOADED_ITEMS) break;
      if (!seen.has(pos) && itemByPos.has(pos)) {
        seen.add(pos);
        selectedPositions.push(pos);
      }
    }

    // If the top cluster has fewer than MAX_MOCK_PRELOADED_ITEMS missed questions, top up with
    // highest-priority remaining missed items (flagged misses first, then lowest TS accuracy).
    if (selectedPositions.length < MAX_MOCK_PRELOADED_ITEMS) {
      const tsAccById = new Map(
        results.taskStatementBreakdown.map((ts) => [ts.taskStatementId, ts.accuracyPct])
      );
      const remainingMisses = results.items
        .filter((i) => !i.isCorrect && !seen.has(i.itemPosition))
        .sort((a, b) => {
          if (a.flagged !== b.flagged) return a.flagged ? -1 : 1;
          const accA = tsAccById.get(a.primaryTaskStatementId) ?? 100;
          const accB = tsAccById.get(b.primaryTaskStatementId) ?? 100;
          if (accA !== accB) return accA - accB;
          return a.itemPosition - b.itemPosition;
        });

      for (const item of remainingMisses) {
        if (selectedPositions.length >= MAX_MOCK_PRELOADED_ITEMS) break;
        seen.add(item.itemPosition);
        selectedPositions.push(item.itemPosition);
      }
    }
  } else {
    // 100% score on Mock Exam: preload flagged items (up to 4) or first 2 items for verification.
    const flagged = results.items.filter((i) => i.flagged).slice(0, 4);
    const fallback = flagged.length > 0 ? flagged : results.items.slice(0, 2);
    for (const item of fallback) {
      seen.add(item.itemPosition);
      selectedPositions.push(item.itemPosition);
    }
  }

  selectedPositions.sort((a, b) => a - b);
  const items = selectedPositions
    .map((pos) => itemByPos.get(pos))
    .filter((i): i is ResultsItemDTO => Boolean(i))
    .map((item) =>
      enrichItemWithScenario(item, mockMeta, scenarioById, {
        examCode,
        tsMetaById,
        pinnedTaskStatements: params.pinnedTaskStatements,
      })
    );

  // Compact triage summary lines (bounded for 60-item prompt budget!)
  const triageSummaryLines: string[] = [];

  if (mockMeta) {
    const attemptKindLabel = mockMeta.isFirstAttempt
      ? 'First attempt (preserved permanently; separate from Topic test progress)'
      : 'Practice retake (never alters first-attempt score, progress, or review suggestions)';
    const expiryNote = mockMeta.autoSubmittedOnExpiry
      ? ` · Auto-submitted on ${resolvedTimeLimitMinutes}-minute timer expiry.`
      : '';
    triageSummaryLines.push(`Attempt classification: ${attemptKindLabel}${expiryNote}`);

    if (mockMeta.domainBreakdown.length > 0) {
      const domainParts = mockMeta.domainBreakdown.map(
        (d) =>
          `${d.code} (${d.weightPercent}%): ${d.correct}/${d.total} (${formatAccuracyPct(
            d.accuracyPct
          )})${d.belowThreshold ? ' [<80%]' : ''}`
      );
      triageSummaryLines.push(
        `${mockMeta.domainBreakdown.length}-Domain breakdown: ${domainParts.join(' | ')}.`
      );
    }

    if (mockMeta.scenarioBreakdown.length > 0) {
      const scParts = mockMeta.scenarioBreakdown.map((sc, idx) => {
        const missed = Math.max(0, sc.total - sc.correct);
        return `Scenario ${idx + 1} (${sc.title}): ${sc.correct}/${sc.total} (${missed} missed)`;
      });
      triageSummaryLines.push(`Scenario overview: ${scParts.join('; ')}.`);
    }

    if (mockMeta.isFirstAttempt) {
      if (mockMeta.reviewSuggestionsRaised.length > 0) {
        const raised = mockMeta.reviewSuggestionsRaised
          .slice(0, 8)
          .map(
            (ev) =>
              `${formatDebriefSkillLabel(ev.taskStatementId, ev.title, examCode, {
                pinnedTaskStatements: params.pinnedTaskStatements,
                explicitLearnerLabel: ev.learnerLabel,
                hasBreakdownRow: true,
              })} (${ev.correct}/${ev.total}, ${formatAccuracyPct(ev.accuracyPct)})`
          );
        const overflow =
          mockMeta.reviewSuggestionsRaised.length > 8
            ? ` +${mockMeta.reviewSuggestionsRaised.length - 8} more`
            : '';
        triageSummaryLines.push(
          `Raised/refreshed review suggestions (<80%): ${raised.join(', ')}${overflow}.`
        );
      } else {
        triageSummaryLines.push(
          isCcarF
            ? 'Review suggestions: zero exam objectives fell below 80%.'
            : 'Review suggestions: zero exam skills fell below 80%.'
        );
      }
      if (mockMeta.reviewSuggestionsCleared.length > 0) {
        const cleared = mockMeta.reviewSuggestionsCleared.map((ev) =>
          formatDebriefSkillLabel(ev.taskStatementId, ev.title, examCode, {
            pinnedTaskStatements: params.pinnedTaskStatements,
            explicitLearnerLabel: ev.learnerLabel,
            hasBreakdownRow: true,
          })
        );
        triageSummaryLines.push(`Cleared prior review suggestions (>=80%): ${cleared.join(', ')}.`);
      }
    }
  }

  if (topGapCluster) {
    triageSummaryLines.push(
      `Top recurring gap cluster: ${topGapCluster.label} — ${topGapCluster.summary} Preloaded questions: ${items
        .map((i) => `Q${i.questionNumber}`)
        .join(', ')}.`
    );
  } else {
    triageSummaryLines.push(formatPerfectScoreTriageLine(results));
  }

  const lazyRemaining = Math.max(0, results.totalItems - items.length);
  triageSummaryLines.push(
    `Context budget guard: preloaded ${items.length} of ${results.totalItems} questions; ${lazyRemaining} remaining questions load on demand.`
  );

  return { items, triageSummaryLines, topGapCluster };
}

/**
 * Deterministically builds the sanitized `DebriefMockSummaryDTO` embedded inside the
 * server-built `DebriefSummary` A2UI widget for Mock Exams.
 * Strictly omits all forbidden secret keys and JSON-Pointer `path` keys.
 */
export function buildDebriefMockSummary(params: {
  results: AttemptResultsDTO;
  mockMeta: MockResultMetadataDTO;
  preloadedItemPositions: number[];
  topGapCluster?: DebriefMockGapClusterDTO | null;
  examCode?: ExamCode;
  timeLimitMinutes?: number | null;
  pinnedTaskStatements?: ReadonlyMap<string, PinnedTaskStatementMeta>;
}): DebriefMockSummaryDTO {
  const { results, mockMeta, preloadedItemPositions } = params;
  const examCode = normalizeExamCode(params.examCode ?? results.examId ?? 'ccar-f');
  const isCcarF = isArchitectFoundationsExam(examCode);
  const topGapCluster =
    params.topGapCluster !== undefined
      ? params.topGapCluster
      : computeTopRecurringGapCluster(results, mockMeta, {
          examCode,
          pinnedTaskStatements: params.pinnedTaskStatements,
        });
  const resolvedTimeLimitMinutes =
    typeof params.timeLimitMinutes === 'number' &&
    Number.isFinite(params.timeLimitMinutes) &&
    params.timeLimitMinutes > 0
      ? Math.round(params.timeLimitMinutes)
      : null;

  const scenarioIndexById = new Map<string, number>();
  mockMeta.scenarios.forEach((sc, idx) => {
    scenarioIndexById.set(sc.scenarioId, idx + 1);
  });

  const scenarioBreakdown: DebriefMockScenarioOverviewDTO[] = mockMeta.scenarioBreakdown.map(
    (row, idx) => ({
      scenarioId: row.scenarioId,
      scenarioNumber: scenarioIndexById.get(row.scenarioId) ?? idx + 1,
      title: row.title,
      archetype: row.archetype,
      correct: row.correct,
      total: row.total,
      missed: Math.max(0, row.total - row.correct),
      accuracyPct: row.accuracyPct,
    })
  );

  const tsById = new Map(
    results.taskStatementBreakdown.map((ts) => [ts.taskStatementId, ts])
  );
  const isCourseOpen = results.isCourseOpen !== false;
  const mapReviewEvent = (
    ev: MockResultMetadataDTO['reviewSuggestionsRaised'][number]
  ): DebriefMockReviewSuggestionDTO => {
    if (isCcarF) {
      return {
        taskStatementId: ev.taskStatementId,
        title: ev.title,
        ...(ev.learnerLabel ? { learnerLabel: ev.learnerLabel } : {}),
        topicId: ev.topicId,
        topicTitle: ev.topicTitle,
        topicHref: isCourseOpen ? topicHref(ev.topicId) : null,
        domainId: ev.domainId,
        correct: ev.correct,
        total: ev.total,
        accuracyPct: ev.accuracyPct,
        action: ev.action,
      };
    }
    const tsFallback = tsById.get(ev.taskStatementId);
    const resolvedTitle = formatDebriefSkillLabel(
      ev.taskStatementId,
      ev.title || tsFallback?.title,
      examCode,
      {
        pinnedTaskStatements: params.pinnedTaskStatements,
        explicitLearnerLabel: ev.learnerLabel ?? tsFallback?.learnerLabel,
        hasBreakdownRow: true,
      }
    );
    const resolvedLearnerLabel = resolveOfficialSkillLearnerLabelForExam(
      ev.taskStatementId,
      resolvedTitle,
      ev.learnerLabel ?? tsFallback?.learnerLabel,
      examCode,
      params.pinnedTaskStatements
    );
    return {
      taskStatementId: ev.taskStatementId,
      title: resolvedTitle,
      ...(resolvedLearnerLabel ? { learnerLabel: resolvedLearnerLabel } : {}),
      topicId: ev.topicId,
      topicTitle: ev.topicTitle,
      topicHref: isCourseOpen ? topicHref(ev.topicId) : null,
      domainId: ev.domainId,
      correct: ev.correct,
      total: ev.total,
      accuracyPct: ev.accuracyPct,
      action: ev.action,
    };
  };

  const domainBreakdown: MockDomainBreakdownRowDTO[] = mockMeta.domainBreakdown.map((d) => ({
    domainId: d.domainId,
    code: d.code,
    title: d.title,
    weightPercent: d.weightPercent,
    correct: d.correct,
    total: d.total,
    accuracyPct: d.accuracyPct,
    belowThreshold: d.belowThreshold,
  }));

  return {
    stableFormId: mockMeta.stableFormId,
    attemptKind: mockMeta.attemptKind,
    isFirstAttempt: mockMeta.isFirstAttempt,
    isPractice: mockMeta.isPractice,
    autoSubmittedOnExpiry: mockMeta.autoSubmittedOnExpiry,
    ...(resolvedTimeLimitMinutes !== null
      ? { timeLimitMinutes: resolvedTimeLimitMinutes }
      : {}),
    domainBreakdown,
    scenarioBreakdown,
    reviewSuggestionsRaised: mockMeta.reviewSuggestionsRaised.map(mapReviewEvent),
    reviewSuggestionsCleared: mockMeta.reviewSuggestionsCleared.map(mapReviewEvent),
    topGapCluster,
    preloadedItemPositions: [...preloadedItemPositions].sort((a, b) => a - b),
    lazyLoadAvailableCount: Math.max(0, results.totalItems - preloadedItemPositions.length),
  };
}
