import type {
  AssessmentFormKind,
  AttemptResultsDTO,
  ResultsItemDTO,
} from '@/lib/assessments/types';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';
import type { RetrievedChunk, SourceRef } from '@/lib/pinecone/client';
import {
  markTutorSessionPreloaded,
  upsertTutorSessionCitations,
  type TutorSessionRow,
} from '@/lib/db/tutor-sessions';
import {
  fetchLessonSources,
  searchOfficialDocs,
} from '@/lib/testing/adapters';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import type {
  DebriefPreloadedItemDTO,
  DebriefStrategy,
} from './types';

export function toDebriefPreloadedItem(
  item: ResultsItemDTO,
  scenarioInfo?: {
    scenarioId: string | null;
    scenarioNumber: number | null;
    scenarioTitle: string | null;
    scenarioArchetype: string | null;
  }
): DebriefPreloadedItemDTO {
  return {
    itemPosition: item.itemPosition,
    questionNumber: item.itemPosition + 1,
    itemId: item.itemId,
    itemRevisionId: item.itemRevisionId,
    slotId: item.slotId,
    domainId: item.domainId,
    topicId: item.topicId,
    primaryTaskStatementId: item.primaryTaskStatementId,
    ...(scenarioInfo
      ? {
          scenarioId: scenarioInfo.scenarioId,
          scenarioNumber: scenarioInfo.scenarioNumber,
          scenarioTitle: scenarioInfo.scenarioTitle,
          scenarioArchetype: scenarioInfo.scenarioArchetype,
        }
      : {}),
    selectedOptionId: item.selectedOptionId,
    selectedDisplayLetter: item.selectedDisplayLetter,
    correctOptionId: item.correctOptionId,
    correctDisplayLetter: item.correctDisplayLetter,
    isCorrect: item.isCorrect,
    isUnanswered: item.isUnanswered,
    flagged: item.flagged,
    stemMarkdown: item.stemMarkdown,
    options: item.options,
    explanationSummary: item.explanationSummary,
    sourceRefs: item.sourceRefs,
  };
}

/**
 * Default Topic Test Debrief strategy:
 * Deterministically preloads ALL missed items (plus flagged items, or all items on a 100%
 * attempt) directly from frozen `attempt_outcome_items`.
 */
const DEFAULT_TOPIC_TEST_STRATEGY: DebriefStrategy = {
  formKind: 'topic_test',
  selectPreloadedItems({ results }) {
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
      triageSummaryLines.push(
        `Perfect score (${results.correctCount}/${results.totalItems}, 100%). Learner opted into Debrief for verification, flagged-item review, or enrichment Drills.`
      );
    } else {
      const weakTs = results.taskStatementBreakdown
        .filter((ts) => ts.belowThreshold)
        .map((ts) => `Task Statement ${ts.taskStatementId} (${ts.correct}/${ts.total}, ${ts.accuracyPct}%)`);
      triageSummaryLines.push(
        `Missed ${missed.length} of ${results.totalItems} items (${results.unansweredCount} unanswered, ${results.flaggedCount} flagged).`
      );
      if (weakTs.length > 0) {
        triageSummaryLines.push(`Below-80% Task Statements: ${weakTs.join('; ')}.`);
      }
    }

    return {
      items: chosen.map((item) => toDebriefPreloadedItem(item)),
      triageSummaryLines,
    };
  },
};

/**
 * Default Mock Exam Debrief fallback strategy (clean hook overridden by Ticket #36
 * when adding full 60-item Mock Exam triage + attempt-scoped lazy loaders).
 */
const DEFAULT_MOCK_EXAM_STRATEGY: DebriefStrategy = {
  formKind: 'mock_exam',
  selectPreloadedItems({ results }) {
    const missed = results.items.filter((i) => !i.isCorrect);
    const weakTsIds = new Set(
      results.taskStatementBreakdown
        .filter((ts) => ts.belowThreshold)
        .sort((a, b) => a.accuracyPct - b.accuracyPct)
        .slice(0, 2)
        .map((ts) => ts.taskStatementId)
    );

    const topCluster = missed
      .filter((i) => weakTsIds.has(i.primaryTaskStatementId))
      .slice(0, 8);
    const fallbackItems = topCluster.length > 0 ? topCluster : missed.slice(0, 8);

    const triageSummaryLines = results.taskStatementBreakdown
      .filter((ts) => ts.belowThreshold)
      .sort((a, b) => a.accuracyPct - b.accuracyPct)
      .slice(0, 6)
      .map(
        (ts) =>
          `Task Statement ${ts.taskStatementId} (${ts.title}): ${ts.correct}/${ts.total} (${ts.accuracyPct}%)`
      );

    return {
      items: fallbackItems.map((item) => toDebriefPreloadedItem(item)),
      triageSummaryLines,
    };
  },
};

const strategyRegistry = new Map<AssessmentFormKind, DebriefStrategy>([
  ['topic_test', DEFAULT_TOPIC_TEST_STRATEGY],
  ['mock_exam', DEFAULT_MOCK_EXAM_STRATEGY],
]);

/**
 * Registers or overrides a form-kind Debrief strategy (used by #36 for Mock Exam triage
 * and attempt-scoped `load_attempt_item` / `load_scenario_misses` tools).
 */
export function registerDebriefStrategy(strategy: DebriefStrategy): void {
  strategyRegistry.set(strategy.formKind, strategy);
}

export function getDebriefStrategy(formKind: AssessmentFormKind): DebriefStrategy {
  return strategyRegistry.get(formKind) ?? DEFAULT_TOPIC_TEST_STRATEGY;
}

function collectSourceRefsFromItems(items: DebriefPreloadedItemDTO[]): {
  exactRefs: SourceRef[];
  docSlugRefs: SourceRef[];
  searchQueries: Array<{ query: string; taskStatement?: string; examDomain?: 'd1' | 'd2' | 'd3' | 'd4' | 'd5' }>;
} {
  const exactRefs: SourceRef[] = [];
  const docSlugRefs: SourceRef[] = [];
  const seenExact = new Set<string>();
  const seenSlug = new Set<string>();
  const searchQueries: Array<{
    query: string;
    taskStatement?: string;
    examDomain?: 'd1' | 'd2' | 'd3' | 'd4' | 'd5';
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
      const domainId =
        item.domainId === 'd1' ||
        item.domainId === 'd2' ||
        item.domainId === 'd3' ||
        item.domainId === 'd4' ||
        item.domainId === 'd5'
          ? item.domainId
          : undefined;
      searchQueries.push({
        query: refTerms || item.explanationSummary.slice(0, 120) || item.stemMarkdown.slice(0, 120),
        taskStatement: item.primaryTaskStatementId,
        examDomain: domainId,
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
}): Promise<number | undefined> {
  const { session, preloadedItems, focusedItem, activeNamespace, corpusVersionHint } = params;

  const targetNamespace = session.pinnedCorpusNamespace || activeNamespace || undefined;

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
        const fetched = await fetchLessonSources(
          exactRefs.length > 0 ? exactRefs : docSlugRefs,
          { namespace: activeNamespace || targetNamespace, maxChunks: 6 }
        );
        if (fetched.chunks.length > 0) {
          await upsertTutorSessionCitations(
            session.id,
            fetched.chunks,
            'search_docs',
            corpusVersionHint || activeNamespace || session.pinnedCorpusNamespace
          );
        }
      } catch (err) {
        console.warn(
          '[debrief/preload] focused-item citation fetch failed (degrading honestly):',
          normalizeRedactedErrorClass(err)
        );
      }
    }
    return undefined;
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
    activeNamespace && activeNamespace !== targetNamespace
      ? [targetNamespace, activeNamespace]
      : [targetNamespace];
  let resolvedCorpusVersion = corpusVersionHint || session.pinnedCorpusNamespace;

  try {
    let lastNamespaceErr: unknown = null;

    for (const ns of candidateNamespaces) {
      try {
        // 1. Fetch exact authored section_key / doc_slug anchors against candidate namespace
        if (exactRefs.length > 0) {
          const exactRes = await fetchLessonSources(exactRefs, {
            namespace: ns,
            maxChunks: 16,
            ruTracking: { learnerId: session.learnerId },
          });
          totalPineconeMs += exactRes.pineconeMs;
          collected.push(...exactRes.chunks);
        }

        // 2. If exact section anchors returned fewer chunks than referenced docs, fetch by doc_slug
        if (collected.length === 0 && docSlugRefs.length > 0) {
          const slugRes = await fetchLessonSources(docSlugRefs, {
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
          for (const q of searchQueries.slice(0, 3)) {
            const searchRes = await searchOfficialDocs(
              {
                query: q.query,
                examDomain: q.examDomain,
                taskStatement: q.taskStatement,
                mode: 'rrf2',
                topK: 4,
                expandNeighbors: true,
                namespace: ns,
              },
              { ruTracking: { learnerId: session.learnerId } }
            );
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
}): {
  items: DebriefPreloadedItemDTO[];
  triageSummaryLines: string[];
  focusedItem: DebriefPreloadedItemDTO | null;
} {
  const strategy = getDebriefStrategy(params.results.formKind);
  const selected = strategy.selectPreloadedItems(params);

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
      focusedItem = toDebriefPreloadedItem(
        found,
        scMeta
          ? {
              scenarioId: scMeta.scenarioId,
              scenarioNumber: scMeta.scenarioNumber,
              scenarioTitle: scMeta.title,
              scenarioArchetype: scMeta.archetype,
            }
          : undefined
      );
    }
  }

  return {
    items: selected.items,
    triageSummaryLines: selected.triageSummaryLines,
    focusedItem,
  };
}
