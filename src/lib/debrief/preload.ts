import type {
  AssessmentFormKind,
  AttemptResultsDTO,
} from '@/lib/assessments/types';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import { resolveExamContractForCourse } from '@/lib/course/exam-meta';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';
import {
  fetchCoreLessonSources,
  resolvePineconeNamespace,
  type RetrievedChunk,
  type SourceRef,
} from '@/lib/pinecone/client';
import {
  markTutorSessionPreloaded,
  upsertTutorSessionCitations,
  type TutorSessionRow,
} from '@/lib/db/tutor-sessions';
import {
  fetchLessonSources,
  getPineconeAdapter,
  searchOfficialDocs,
} from '@/lib/testing/adapters';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import {
  UNAVAILABLE_EXAM_SKILL_LABEL,
  formatExamObjectiveLabel,
  isArchitectFoundationsExam,
} from '@/lib/course/learner-copy';
import { MOCK_EXAM_DEBRIEF_STRATEGY } from './mock-tools';
import { cleanNonAfSkillText } from './mock-triage';
import {
  formatPerfectScoreTriageLine,
  toDebriefPreloadedItem,
  type DebriefPreloadedItemDTO,
  type DebriefStrategy,
} from './types';

export { toDebriefPreloadedItem } from './types';

/**
 * Default Topic Test Debrief strategy:
 * Deterministically preloads ALL missed items (plus flagged items, or all items on a 100%
 * attempt) directly from frozen `attempt_outcome_items`.
 */
function resolveTopicDebriefSkillTitle(
  tsId: string,
  explicitTitle: string | null | undefined,
  examCode: ExamCode,
  options?: {
    explicitLearnerLabel?: string | null;
    hasBreakdownRow?: boolean;
  }
): string {
  const trimmed = typeof explicitTitle === 'string' ? explicitTitle.trim() : '';
  if (trimmed === UNAVAILABLE_EXAM_SKILL_LABEL) {
    return UNAVAILABLE_EXAM_SKILL_LABEL;
  }
  const cleanedTitle = cleanNonAfSkillText(trimmed, tsId);
  if (cleanedTitle) {
    return cleanedTitle;
  }
  const cleanedLearner = cleanNonAfSkillText(options?.explicitLearnerLabel, tsId);
  if (cleanedLearner) {
    return cleanedLearner;
  }
  if (!options?.hasBreakdownRow) {
    const fromContract = resolveExamContractForCourse(examCode)?.taskStatements
      .find((ts) => ts.taskStatementId === tsId)
      ?.title?.trim();
    if (fromContract && fromContract.length > 0) {
      return fromContract;
    }
  }
  return UNAVAILABLE_EXAM_SKILL_LABEL;
}

const DEFAULT_TOPIC_TEST_STRATEGY: DebriefStrategy = {
  formKind: 'topic_test',
  selectPreloadedItems({ results, examCode: rawExamCode }) {
    const examCode = normalizeExamCode(rawExamCode ?? results.examId ?? 'ccar-f');
    const isCcarF = isArchitectFoundationsExam(examCode);
    const tsById = new Map(
      results.taskStatementBreakdown.map((ts) => [ts.taskStatementId, ts])
    );
    const missed = results.items.filter((i) => !i.isCorrect);
    const flaggedCorrect = results.items.filter((i) => i.isCorrect && i.flagged);

    // Keep deterministic order by itemPosition. For 100% scores with zero flagged items,
    // preload all Topic Test items (6-8 items) so enrichment & verification work immediately.
    const chosen =
      missed.length > 0 || flaggedCorrect.length > 0
        ? [...missed, ...flaggedCorrect].sort((a, b) => a.itemPosition - b.itemPosition)
        : [...results.items].sort((a, b) => a.itemPosition - b.itemPosition);

    const triageSummaryLines: string[] = [];
    if (missed.length === 0) {
      triageSummaryLines.push(formatPerfectScoreTriageLine(results));
    } else {
      const weakTaskStatements = results.taskStatementBreakdown
        .filter((ts) => ts.belowThreshold)
        .map((ts) => {
          const label = isCcarF
            ? formatExamObjectiveLabel(ts.taskStatementId)
            : resolveTopicDebriefSkillTitle(ts.taskStatementId, ts.title, examCode, {
                explicitLearnerLabel: ts.learnerLabel,
                hasBreakdownRow: true,
              });
          return `${label} (${ts.correct}/${ts.total}, ${ts.accuracyPct}%)`;
        });
      triageSummaryLines.push(
        `Missed ${missed.length} of ${results.totalItems} questions (${results.unansweredCount} unanswered, ${results.flaggedCount} flagged).`
      );
      if (weakTaskStatements.length > 0) {
        triageSummaryLines.push(
          isCcarF
            ? `Below-80% exam objectives: ${weakTaskStatements.join('; ')}.`
            : `Below-80% exam skills: ${weakTaskStatements.join('; ')}.`
        );
      }
    }

    return {
      items: chosen.map((item) => {
        const tsRow = tsById.get(item.primaryTaskStatementId);
        const skillTitle = !isCcarF
          ? resolveTopicDebriefSkillTitle(
              item.primaryTaskStatementId,
              item.primaryTaskStatementTitle ?? tsRow?.title,
              examCode,
              {
                explicitLearnerLabel: tsRow?.learnerLabel,
                hasBreakdownRow:
                  Boolean(tsRow) || item.primaryTaskStatementTitle !== undefined,
              }
            )
          : null;
        return toDebriefPreloadedItem(
          item,
          undefined,
          skillTitle ? { primaryTaskStatementTitle: skillTitle } : undefined
        );
      }),
      triageSummaryLines,
    };
  },
};

const strategyRegistry = new Map<AssessmentFormKind, DebriefStrategy>([
  ['topic_test', DEFAULT_TOPIC_TEST_STRATEGY],
  ['mock_exam', MOCK_EXAM_DEBRIEF_STRATEGY],
]);

export function getDebriefStrategy(formKind: AssessmentFormKind): DebriefStrategy {
  return strategyRegistry.get(formKind) ?? DEFAULT_TOPIC_TEST_STRATEGY;
}

function collectSourceRefsFromItems(items: DebriefPreloadedItemDTO[]): {
  exactRefs: SourceRef[];
  docSlugRefs: SourceRef[];
  searchQueries: Array<{ query: string; taskStatement?: string; examDomain?: string }>;
} {
  const exactRefs: SourceRef[] = [];
  const docSlugRefs: SourceRef[] = [];
  const seenExact = new Set<string>();
  const seenSlug = new Set<string>();
  const searchQueries: Array<{
    query: string;
    taskStatement?: string;
    examDomain?: string;
  }> = [];
  const seenQueryKeys = new Set<string>();

  for (const item of items) {
    for (const ref of item.sourceRefs) {
      const exactKey = `${ref.refType}:${ref.refValue}`;
      if (!seenExact.has(exactKey)) {
        seenExact.add(exactKey);
        if (ref.refType === 'section_key') {
          exactRefs.push({ type: 'section', sectionKey: ref.refValue });
        } else {
          exactRefs.push({ type: 'page', docSlug: ref.refValue });
        }
      }

      const hashIdx = ref.refValue.indexOf('#');
      const docSlug = hashIdx >= 0 ? ref.refValue.slice(0, hashIdx) : ref.refValue;
      if (docSlug && !seenSlug.has(docSlug)) {
        seenSlug.add(docSlug);
        docSlugRefs.push({ type: 'page', docSlug });
      }
    }

    const qKey = `${item.domainId}:${item.primaryTaskStatementId}`;
    if (!seenQueryKeys.has(qKey)) {
      seenQueryKeys.add(qKey);
      const refTerms = item.sourceRefs
        .map((r) => r.label)
        .slice(0, 2)
        .join(' ');
      const trimmedDomain = item.domainId?.trim();
      searchQueries.push({
        query: refTerms || item.explanationSummary.slice(0, 120) || item.stemMarkdown.slice(0, 120),
        taskStatement: item.primaryTaskStatementId,
        examDomain: trimmedDomain || undefined,
      });
    }
  }

  return { exactRefs, docSlugRefs, searchQueries };
}

function dedupeChunks(chunks: RetrievedChunk[]): RetrievedChunk[] {
  const seen = new Set<string>();
  const out: RetrievedChunk[] = [];
  for (const chunk of chunks) {
    if (seen.has(chunk.id)) continue;
    seen.add(chunk.id);
    out.push(chunk);
  }
  return out;
}

/**
 * Deterministically preloads official Pinecone documentation chunks for a Debrief session's
 * missed/preloaded items (and any initially focused item), persisting verified `[n]` citations
 * into the session's `citations` table on first creation.
 *
 * - Fetches authored `section_key`/`doc_slug` anchors via `fetchLessonSources` against the
 *   attempt's pinned namespace first, and augments/falls back via `searchOfficialDocs` so
 *   verified `[n]` citations are ready from turn 1.
 * - Strictly enforces official URL allowlist inside `upsertTutorSessionCitations`.
 * - Degrades honestly (never fails Debrief opening) if Pinecone is temporarily unreachable.
 */
export async function ensureDebriefSessionPreloaded(params: {
  session: TutorSessionRow;
  preloadedItems: DebriefPreloadedItemDTO[];
  focusedItem: DebriefPreloadedItemDTO | null;
  activeNamespace?: string | null;
  corpusVersionHint?: string | null;
  examCode?: string;
}): Promise<number | undefined> {
  const { session, preloadedItems, focusedItem, activeNamespace, corpusVersionHint } = params;
  const resolvedExamCode = normalizeExamCode(params.examCode ?? 'ccar-f');

  // Reject explicitly blank/whitespace namespaces everywhere (including ccar-f),
  // and throw immediately whenever examCode !== 'ccar-f' and no namespace is provided.
  if (typeof session.pinnedCorpusNamespace === 'string' && session.pinnedCorpusNamespace.trim() === '') {
    resolvePineconeNamespace(session.pinnedCorpusNamespace, resolvedExamCode);
  }
  if (typeof activeNamespace === 'string' && activeNamespace.trim() === '') {
    resolvePineconeNamespace(activeNamespace, resolvedExamCode);
  }

  const normalizedPinned =
    typeof session.pinnedCorpusNamespace === 'string' && session.pinnedCorpusNamespace.trim() !== ''
      ? session.pinnedCorpusNamespace.trim()
      : undefined;
  const normalizedActive =
    typeof activeNamespace === 'string' && activeNamespace.trim() !== ''
      ? activeNamespace.trim()
      : undefined;

  const targetNamespace = resolvePineconeNamespace(
    normalizedPinned ?? normalizedActive,
    resolvedExamCode
  );

  const fetchDebriefSources = (
    refs: SourceRef[],
    opts: { namespace: string; maxChunks: number; ruTracking?: { learnerId: string } }
  ) =>
    getPineconeAdapter()
      ? fetchLessonSources(refs, opts)
      : fetchCoreLessonSources(refs, { ...opts, examCode: resolvedExamCode });

  // If already preloaded on session creation, check only whether a newly focused item
  // (not in the original preloaded set) should add dynamic search_docs citations without
  // mutating the immutable [1..k] preload prefix!
  if (session.preloadedAt) {
    if (
      focusedItem &&
      !preloadedItems.some((p) => p.itemPosition === focusedItem.itemPosition) &&
      focusedItem.sourceRefs.length > 0
    ) {
      try {
        const { exactRefs, docSlugRefs } = collectSourceRefsFromItems([focusedItem]);
        const fetched = await fetchDebriefSources(
          exactRefs.length > 0 ? exactRefs : docSlugRefs,
          {
            namespace: normalizedActive ?? targetNamespace,
            maxChunks: 6,
            ruTracking: { learnerId: session.learnerId },
          }
        );
        if (fetched.chunks.length > 0) {
          await upsertTutorSessionCitations(
            session.id,
            fetched.chunks,
            'search_docs',
            corpusVersionHint || normalizedActive || targetNamespace
          );
        }
        return fetched.pineconeMs;
      } catch (err) {
        console.warn(
          '[debrief/preload] focused-item citation fetch failed (degrading honestly):',
          normalizeRedactedErrorClass(err)
        );
      }
    }
    return 0;
  }

  const itemsForInitialPreload =
    focusedItem && !preloadedItems.some((p) => p.itemPosition === focusedItem.itemPosition)
      ? [...preloadedItems, focusedItem]
      : preloadedItems;

  const { exactRefs, docSlugRefs, searchQueries } =
    collectSourceRefsFromItems(itemsForInitialPreload);

  if (exactRefs.length === 0 && docSlugRefs.length === 0 && searchQueries.length === 0) {
    await markTutorSessionPreloaded(session.id);
    return 0;
  }

  let totalPineconeMs = 0;
  const collected: RetrievedChunk[] = [];
  const candidateNamespaces =
    normalizedActive && normalizedActive !== targetNamespace
      ? [targetNamespace, normalizedActive]
      : [targetNamespace];
  let resolvedCorpusVersion = corpusVersionHint || targetNamespace;

  try {
    let lastNamespaceErr: unknown = null;

    for (const ns of candidateNamespaces) {
      try {
        // 1. Fetch exact authored section_key / doc_slug anchors against candidate namespace
        if (exactRefs.length > 0) {
          const exactRes = await fetchDebriefSources(exactRefs, {
            namespace: ns,
            maxChunks: 16,
            ruTracking: { learnerId: session.learnerId },
          });
          totalPineconeMs += exactRes.pineconeMs;
          collected.push(...exactRes.chunks);
        }

        // 2. If exact section anchors returned fewer chunks than referenced docs, fetch by doc_slug
        if (collected.length === 0 && docSlugRefs.length > 0) {
          const slugRes = await fetchDebriefSources(docSlugRefs, {
            namespace: ns,
            maxChunks: 16,
            ruTracking: { learnerId: session.learnerId },
          });
          totalPineconeMs += slugRes.pineconeMs;
          collected.push(...slugRes.chunks);
        }

        // 3. Augment via searchOfficialDocs against candidate namespace when needed so
        //    missed-item concepts have verified [n] excerpts available immediately on turn 1
        if (collected.length < Math.min(2, Math.max(1, itemsForInitialPreload.length))) {
          const searchResults = await Promise.all(
            searchQueries.slice(0, 3).map((q) =>
              searchOfficialDocs(
                {
                  query: q.query,
                  examCode: resolvedExamCode,
                  examDomain: q.examDomain,
                  taskStatement: q.taskStatement,
                  mode: 'rrf2',
                  topK: 4,
                  expandNeighbors: true,
                  namespace: ns,
                },
                { ruTracking: { learnerId: session.learnerId } }
              )
            )
          );
          for (const searchRes of searchResults) {
            totalPineconeMs += searchRes.pineconeMs;
            collected.push(...searchRes.chunks);
          }
        }

        if (collected.length > 0) {
          if (ns && ns !== targetNamespace) {
            resolvedCorpusVersion = corpusVersionHint || ns;
          }
          break;
        }
      } catch (nsErr) {
        lastNamespaceErr = nsErr;
        if (ns !== candidateNamespaces[candidateNamespaces.length - 1]) {
          console.warn(
            '[debrief/preload] pinned namespace unavailable; falling back to active namespace:',
            normalizeRedactedErrorClass(nsErr)
          );
          continue;
        }
        throw nsErr;
      }
    }

    if (collected.length === 0 && lastNamespaceErr) {
      throw lastNamespaceErr;
    }

    const deduped = dedupeChunks(collected).slice(0, 16);
    if (deduped.length > 0) {
      await upsertTutorSessionCitations(
        session.id,
        deduped,
        'preload',
        resolvedCorpusVersion
      );
    }
    await markTutorSessionPreloaded(session.id);
    return totalPineconeMs;
  } catch (err) {
    console.warn(
      '[debrief/preload] official chunk preload failed (degrading honestly):',
      normalizeRedactedErrorClass(err)
    );
    return undefined;
  }
}

export function selectDebriefItemsForAttempt(params: {
  results: AttemptResultsDTO;
  focusItemPosition: number | null;
  mockMeta?: MockResultMetadataDTO | null;
  timeLimitMinutes?: number | null;
  examCode?: ExamCode;
}): {
  items: DebriefPreloadedItemDTO[];
  triageSummaryLines: string[];
  focusedItem: DebriefPreloadedItemDTO | null;
} {
  const examCode = normalizeExamCode(params.examCode ?? params.results.examId ?? 'ccar-f');
  const isCcarF = isArchitectFoundationsExam(examCode);
  const strategy = getDebriefStrategy(params.results.formKind);
  const selected = strategy.selectPreloadedItems({ ...params, examCode });
  const tsById = new Map(
    params.results.taskStatementBreakdown.map((ts) => [ts.taskStatementId, ts])
  );

  const scenarioById = new Map<
    string,
    { scenarioId: string; scenarioNumber: number; title: string; archetype: string }
  >();
  if (params.mockMeta) {
    params.mockMeta.scenarios.forEach((sc, idx) => {
      scenarioById.set(sc.scenarioId, {
        scenarioId: sc.scenarioId,
        scenarioNumber: idx + 1,
        title: sc.title,
        archetype: sc.archetype,
      });
    });
  }

  let focusedItem: DebriefPreloadedItemDTO | null = null;
  if (
    params.focusItemPosition !== null &&
    Number.isInteger(params.focusItemPosition) &&
    params.focusItemPosition >= 0
  ) {
    const found = params.results.items.find(
      (i) => i.itemPosition === params.focusItemPosition
    );
    if (found) {
      const scId = params.mockMeta?.itemScenarioByPosition[found.itemPosition] ?? null;
      const scMeta = scId ? scenarioById.get(scId) : undefined;
      const tsRow = tsById.get(found.primaryTaskStatementId);
      const skillTitle = !isCcarF
        ? resolveTopicDebriefSkillTitle(
            found.primaryTaskStatementId,
            found.primaryTaskStatementTitle ?? tsRow?.title,
            examCode,
            {
              explicitLearnerLabel: tsRow?.learnerLabel,
              hasBreakdownRow:
                Boolean(tsRow) || found.primaryTaskStatementTitle !== undefined,
            }
          )
        : null;
      focusedItem = toDebriefPreloadedItem(
        found,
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
  }

  return {
    items: selected.items,
    triageSummaryLines: selected.triageSummaryLines,
    focusedItem,
  };
}
