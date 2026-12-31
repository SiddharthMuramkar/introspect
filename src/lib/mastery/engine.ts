import type { Pool } from 'pg';
import { activeReleaseForExam } from '@/lib/content/exam-visibility';
import {
  isPoolInstance,
  registerImmutableReleaseCacheClearer,
  type DbQueryable,
} from '@/lib/content/projections';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import {
  buildItemLineageIndex,
  resolveEligibleItemIdsForSlot,
  type ItemLineageRecord,
} from './supersession';
import {
  MASTERY_BAND_LABELS,
  roundAccuracyPct,
  type DomainMasteryDTO,
  type LearnerMasterySnapshot,
  type MasteryBand,
  type MasterySummaryDTO,
  type SlotEvidenceDTO,
  type SupersedesReason,
  type TopicMasteryDTO,
} from './types';

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

/**
 * Pure ADR-0003 Topic Mastery band calculator using exact integer cross-multiplication
 * to avoid floating-point boundary errors at 65% and 80%.
 *
 * Precedence:
 * 1. Not Started: coveredSlots === 0
 * 2. Needs Review: coveredSlots > 0 && accuracy < 65% (even on partial coverage!)
 * 3. Mastered: requiredSlots > 0 && coveredSlots === requiredSlots && accuracy >= 80%
 * 4. Developing: coveredSlots > 0 && accuracy >= 65% && (accuracy < 80% || coveredSlots < requiredSlots)
 */
export function computeTopicMasteryBand(params: {
  correctSlots: number;
  coveredSlots: number;
  requiredSlots: number;
}): MasterySummaryDTO {
  const { correctSlots, coveredSlots, requiredSlots } = params;

  if (coveredSlots <= 0) {
    return {
      band: 'not_started',
      bandLabel: MASTERY_BAND_LABELS.not_started,
      accuracyPct: null,
      coveredSlots: 0,
      requiredSlots,
      correctSlots: 0,
    };
  }

  const accuracyPct = roundAccuracyPct(correctSlots, coveredSlots);
  let band: MasteryBand;
  if (correctSlots * 100 < 65 * coveredSlots) {
    band = 'needs_review';
  } else if (
    requiredSlots > 0 &&
    coveredSlots === requiredSlots &&
    correctSlots * 100 >= 80 * coveredSlots
  ) {
    band = 'mastered';
  } else {
    band = 'developing';
  }

  return {
    band,
    bandLabel: MASTERY_BAND_LABELS[band],
    accuracyPct,
    coveredSlots,
    requiredSlots,
    correctSlots,
  };
}

export interface DomainContributingTopicSlice {
  topicId: string;
  requiredSlots: number;
  coveredSlots: number;
  correctSlots: number;
}

/**
 * Pure ADR-0003 Exam Domain Mastery band calculator.
 *
 * Precedence:
 * 1. Not Started: coveredSlots === 0 across Domain
 * 2. Needs Review: coveredSlots > 0 && domainAccuracy < 65% (even on partial coverage!)
 * 3. Mastered: all contributing Topic slices for this Domain have full slot coverage,
 *    domainAccuracy >= 80%, AND every contributing Topic's slice of this Domain has
 *    accuracy >= 65%!
 * 4. Developing: coveredSlots > 0 && domainAccuracy >= 65% && not Mastered
 *
 * When `contributingTopicSlices` is omitted (single-domain Topics / legacy unit calls),
 * each constituent Topic's totals act as its slice of this Domain.
 */
export function computeDomainMasteryBand(params: {
  domainId: string;
  title: string;
  displayOrder: number;
  constituentTopics: readonly TopicMasteryDTO[];
  contributingTopicSlices?: readonly DomainContributingTopicSlice[];
}): DomainMasteryDTO {
  const { domainId, title, displayOrder, constituentTopics } = params;

  const slices: readonly DomainContributingTopicSlice[] =
    params.contributingTopicSlices ??
    constituentTopics.map((t) => ({
      topicId: t.topicId,
      requiredSlots: t.requiredSlots,
      coveredSlots: t.coveredSlots,
      correctSlots: t.correctSlots,
    }));

  const slicesWithRequiredTests = slices.filter((s) => s.requiredSlots > 0);
  const requiredSlots = slices.reduce((sum, s) => sum + s.requiredSlots, 0);
  const coveredSlots = slices.reduce((sum, s) => sum + s.coveredSlots, 0);
  const correctSlots = slices.reduce((sum, s) => sum + s.correctSlots, 0);

  const uniqueTopicIds = new Set<string>();
  for (const t of constituentTopics) uniqueTopicIds.add(t.topicId);
  for (const s of slices) uniqueTopicIds.add(s.topicId);
  const topicCount = uniqueTopicIds.size;

  const allTopicsFullyCovered =
    slicesWithRequiredTests.length > 0 &&
    slicesWithRequiredTests.every((s) => s.coveredSlots === s.requiredSlots);

  const everyConstituentTopicAtLeast65 =
    slicesWithRequiredTests.length > 0 &&
    slicesWithRequiredTests.every(
      (s) => s.coveredSlots > 0 && s.correctSlots * 100 >= 65 * s.coveredSlots
    );

  if (coveredSlots <= 0) {
    return {
      domainId,
      title,
      displayOrder,
      band: 'not_started',
      bandLabel: MASTERY_BAND_LABELS.not_started,
      accuracyPct: null,
      coveredSlots: 0,
      requiredSlots,
      correctSlots: 0,
      topicCount,
      topicsWithRequiredTests: slicesWithRequiredTests.length,
      allTopicsFullyCovered: false,
      everyConstituentTopicAtLeast65: false,
    };
  }

  const accuracyPct = roundAccuracyPct(correctSlots, coveredSlots);
  let band: MasteryBand;
  if (correctSlots * 100 < 65 * coveredSlots) {
    band = 'needs_review';
  } else if (
    requiredSlots > 0 &&
    allTopicsFullyCovered &&
    correctSlots * 100 >= 80 * coveredSlots &&
    everyConstituentTopicAtLeast65
  ) {
    band = 'mastered';
  } else {
    band = 'developing';
  }

  return {
    domainId,
    title,
    displayOrder,
    band,
    bandLabel: MASTERY_BAND_LABELS[band],
    accuracyPct,
    coveredSlots,
    requiredSlots,
    correctSlots,
    topicCount,
    topicsWithRequiredTests: slicesWithRequiredTests.length,
    allTopicsFullyCovered,
    everyConstituentTopicAtLeast65,
  };
}

/**
 * Checks whether every Exam Domain of an exam is Mastered (never hardcoded to 5 domains).
 * When `expectedDomainIds` is provided (e.g. from the exam contract), missing/unpublished
 * domains cause this check to return `false` so partial releases never flip true early.
 */
export function areAllExamDomainsMastered(
  domainsById: Readonly<Record<string, Pick<DomainMasteryDTO, 'band'>>>,
  expectedDomainIds?: readonly string[]
): boolean {
  const domainIds =
    expectedDomainIds !== undefined ? expectedDomainIds : Object.keys(domainsById);
  if (domainIds.length === 0) return false;
  return domainIds.every((domainId) => domainsById[domainId]?.band === 'mastered');
}

interface RawActiveDomainRow {
  domain_id: string;
  title: string;
  display_order: number;
}

interface RawActiveTopicRow {
  topic_id: string;
  domain_id: string;
  title: string;
  learner_title: string | null;
  display_order: number;
  domain_display_order: number;
}

interface RawActiveSlotRow {
  slot_id: string;
  item_id: string;
  topic_id: string;
  domain_id: string;
}

interface RawLineageRow {
  content_release_id: string;
  item_id: string;
  content_version: number;
  content_sha256: string;
  slot_id: string | null;
  supersedes_item_id: string | null;
  supersedes_reason: SupersedesReason | null;
  supersedes_confirmed_by: string | null;
  supersedes_confirmed_at: Date | string | null;
  published_at: Date | string | null;
}

interface RawTopicTestOutcomeItemRow {
  attempt_id: string;
  slot_id: string;
  item_id: string;
  is_correct: boolean;
  graded_at: Date | string;
}

interface StaticReleaseMasteryMeta {
  domains: RawActiveDomainRow[];
  topics: RawActiveTopicRow[];
  activeSlots: RawActiveSlotRow[];
}

export interface ReleaseMasterySlotContext {
  slotId: string;
  activeItemId: string;
  topicId: string;
  domainId: string;
  eligibleItemIds: string[];
  eligibleItemIdSet: ReadonlySet<string>;
}

export interface ReleaseMasteryContext {
  contentReleaseId: string;
  examId: string;
  domains: readonly RawActiveDomainRow[];
  topics: readonly RawActiveTopicRow[];
  resolvedSlots: readonly ReleaseMasterySlotContext[];
}

// Per-Pool bounded cache for strictly release-immutable (domains, topics, activeSlots) rows,
// keyed by `(releaseId, examId)` so exams never share cached release metadata.
// NEVER caches cross-release lineageRes because later releases/rollbacks can introduce new
// supersession edges even when activeReleaseId rolls back to an earlier release.
const MAX_MASTERY_RELEASE_CACHE_ENTRIES = 64;
const staticReleaseMasteryCache = new WeakMap<Pool, Map<string, StaticReleaseMasteryMeta>>();
const releaseExamIdCache = new WeakMap<Pool, Map<string, string>>();
registerImmutableReleaseCacheClearer((pool) => {
  staticReleaseMasteryCache.delete(pool);
  releaseExamIdCache.delete(pool);
});

function makeMasteryReleaseCacheKey(releaseId: string, examId: string): string {
  return `${releaseId}\0${examId}`;
}

async function resolveExamIdForRelease(
  db: DbQueryable,
  contentReleaseId: string,
  explicitExamId?: string
): Promise<string> {
  const trimmed = explicitExamId?.trim();
  if (trimmed) return trimmed;
  const poolHandle = isPoolInstance(db) ? db : null;
  if (poolHandle) {
    const cached = releaseExamIdCache.get(poolHandle)?.get(contentReleaseId);
    if (cached) return cached;
  }
  const res = await db.query<{ exam_id: string }>(
    `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
    [contentReleaseId]
  );
  const resolved = res.rows[0]?.exam_id ?? 'ccar-f';
  if (poolHandle && res.rows[0]?.exam_id) {
    let map = releaseExamIdCache.get(poolHandle);
    if (!map) {
      map = new Map<string, string>();
      releaseExamIdCache.set(poolHandle, map);
    }
    if (map.size >= MAX_MASTERY_RELEASE_CACHE_ENTRIES && !map.has(contentReleaseId)) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
    map.set(contentReleaseId, resolved);
  }
  return resolved;
}

async function queryStaticReleaseMasteryMeta(
  db: DbQueryable,
  activeReleaseId: string,
  examId: string
): Promise<StaticReleaseMasteryMeta> {
  const poolHandle = isPoolInstance(db) ? db : null;
  const cacheKey = makeMasteryReleaseCacheKey(activeReleaseId, examId);
  if (poolHandle) {
    const cached = staticReleaseMasteryCache.get(poolHandle)?.get(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const queryDomains = () =>
    db.query<RawActiveDomainRow>(
      `SELECT ed.domain_id, ed.title, ed.display_order
         FROM exam_domains ed
         JOIN content_releases cr
           ON cr.id = ed.content_release_id
        WHERE ed.content_release_id = $1
          AND cr.exam_id = $2
        ORDER BY ed.display_order ASC, ed.domain_id ASC`,
      [activeReleaseId, examId]
    );
  const queryTopics = () =>
    db.query<RawActiveTopicRow>(
      `SELECT t.topic_id, t.domain_id, t.title,
              NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS learner_title,
              t.display_order,
              ed.display_order AS domain_display_order
         FROM topics t
         JOIN content_releases cr
           ON cr.id = t.content_release_id
         JOIN exam_domains ed
           ON ed.content_release_id = t.content_release_id
          AND ed.domain_id = t.domain_id
         LEFT JOIN courses c
           ON c.content_release_id = ed.content_release_id
          AND c.course_id = ed.course_id
        WHERE t.content_release_id = $1
          AND cr.exam_id = $2
        ORDER BY ed.display_order ASC, t.display_order ASC, t.topic_id ASC`,
      [activeReleaseId, examId]
    );
  // Resolve each active Topic Test slot's Exam Domain via its primary Task Statement
  // in the same release so cross-area Topics contribute to the tested skill's Domain
  // while Topic Mastery stays grouped by the form's Topic (`af.topic_id`).
  const queryActiveSlots = () =>
    db.query<RawActiveSlotRow>(
      `SELECT DISTINCT ON (i.slot_id)
              i.slot_id,
              i.item_id,
              af.topic_id,
              ts.domain_id
         FROM assessment_forms af
         JOIN content_releases cr
           ON cr.id = af.content_release_id
         JOIN form_items fi
           ON fi.content_release_id = af.content_release_id
          AND fi.form_id = af.form_id
         JOIN items i
           ON i.content_release_id = fi.content_release_id
          AND i.item_id = fi.item_id
         JOIN task_statements ts
           ON ts.content_release_id = i.content_release_id
          AND ts.task_statement_id = i.primary_task_statement_id
        WHERE af.content_release_id = $1
          AND cr.exam_id = $2
          AND af.form_kind = 'topic_test'
          AND af.topic_id IS NOT NULL
          AND i.item_kind = 'topic_test'
          AND i.status = 'active'
          AND i.slot_id IS NOT NULL
        ORDER BY i.slot_id ASC, af.display_order ASC, fi.display_order ASC`,
      [activeReleaseId, examId]
    );

  let domainsRes: Awaited<ReturnType<typeof queryDomains>>;
  let topicsRes: Awaited<ReturnType<typeof queryTopics>>;
  let activeSlotsRes: Awaited<ReturnType<typeof queryActiveSlots>>;

  if (poolHandle) {
    [domainsRes, topicsRes, activeSlotsRes] = await Promise.all([
      queryDomains(),
      queryTopics(),
      queryActiveSlots(),
    ]);
  } else {
    domainsRes = await queryDomains();
    topicsRes = await queryTopics();
    activeSlotsRes = await queryActiveSlots();
  }

  const meta: StaticReleaseMasteryMeta = {
    domains: domainsRes.rows,
    topics: topicsRes.rows,
    activeSlots: activeSlotsRes.rows,
  };

  if (poolHandle && (meta.domains.length > 0 || meta.topics.length > 0 || meta.activeSlots.length > 0)) {
    let map = staticReleaseMasteryCache.get(poolHandle);
    if (!map) {
      map = new Map<string, StaticReleaseMasteryMeta>();
      staticReleaseMasteryCache.set(poolHandle, map);
    }
    if (map.size >= MAX_MASTERY_RELEASE_CACHE_ENTRIES && !map.has(cacheKey)) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
    map.set(cacheKey, meta);
  }

  return meta;
}

function queryTopicTestSupersessionLineage(
  db: DbQueryable,
  activeReleaseId: string,
  examId: string
) {
  // Filter to non-rolled-back, activated-or-active releases of the same exam with
  // supersedes_item_id IS NOT NULL. Keep `OR NOT EXISTS (SELECT 1 FROM release_activation_history)`
  // so test fixtures that activate directly into `active_release` without writing history
  // continue to resolve lineage.
  return db.query<RawLineageRow>(
    `SELECT
       i.content_release_id,
       i.item_id,
       i.content_version,
       i.content_sha256,
       i.slot_id,
       i.supersedes_item_id,
       i.supersedes_reason,
       i.supersedes_confirmed_by,
       i.supersedes_confirmed_at,
       cr.published_at
     FROM items i
     JOIN content_releases cr
       ON cr.id = i.content_release_id
    WHERE i.item_kind = 'topic_test'
      AND i.supersedes_item_id IS NOT NULL
      AND cr.exam_id = $2
      AND COALESCE(cr.status, 'published') <> 'rolled_back'
      AND (
        i.content_release_id = $1
        OR EXISTS (
          SELECT 1
            FROM release_activation_history rah
           WHERE rah.content_release_id = i.content_release_id
        )
        OR NOT EXISTS (SELECT 1 FROM release_activation_history)
      )`,
    [activeReleaseId, examId]
  );
}

function queryLearnerTopicTestOutcomes(
  db: DbQueryable,
  learnerId: string,
  examId: string
) {
  // Strictly ONLY counting submitted Topic Tests for `examId` — NEVER same-day practice runs,
  // Mock Exams, abandoned, in_progress, or another exam's attempts!
  return db.query<RawTopicTestOutcomeItemRow>(
    `SELECT
       aoi.attempt_id,
       aoi.slot_id,
       aoi.item_id,
       aoi.is_correct,
       aoi.graded_at
     FROM attempt_outcome_items aoi
     JOIN attempts a
       ON a.id = aoi.attempt_id
     JOIN content_releases cr
       ON cr.id = a.pinned_content_release_id
    WHERE aoi.learner_id = $1
      AND cr.exam_id = $2
      AND aoi.form_kind = 'topic_test'
      AND a.form_kind = 'topic_test'
      AND a.status = 'submitted'
      AND NOT a.is_practice
      AND aoi.slot_id IS NOT NULL
    ORDER BY aoi.graded_at DESC, COALESCE(a.submitted_at, aoi.graded_at) DESC, aoi.attempt_id DESC`,
    [learnerId, examId]
  );
}

function buildResolvedSlots(
  activeReleaseId: string,
  activeSlots: readonly RawActiveSlotRow[],
  lineageRows: readonly RawLineageRow[]
): ReleaseMasterySlotContext[] {
  const lineageRecords: ItemLineageRecord[] = lineageRows.map((r) => ({
    contentReleaseId: r.content_release_id,
    itemId: r.item_id,
    contentVersion: Number(r.content_version),
    contentSha256: r.content_sha256,
    slotId: r.slot_id,
    supersedesItemId: r.supersedes_item_id,
    supersedesReason: r.supersedes_reason,
    supersedesConfirmedBy: r.supersedes_confirmed_by,
    supersedesConfirmedAt: toIso(r.supersedes_confirmed_at),
    publishedAt: toIso(r.published_at),
  }));

  const recordsByItemId = buildItemLineageIndex(lineageRecords);

  return activeSlots.map((activeSlot) => {
    const resolved = resolveEligibleItemIdsForSlot({
      slotId: activeSlot.slot_id,
      activeItemId: activeSlot.item_id,
      activeReleaseId,
      allLineageRecords: lineageRecords,
      recordsByItemId,
    });
    return {
      slotId: activeSlot.slot_id,
      activeItemId: activeSlot.item_id,
      topicId: activeSlot.topic_id,
      domainId: activeSlot.domain_id,
      eligibleItemIds: resolved.eligibleItemIds,
      eligibleItemIdSet: new Set(resolved.eligibleItemIds),
    };
  });
}

function assembleMasterySnapshot(
  learnerId: string,
  ctx: ReleaseMasteryContext,
  outcomeRows: readonly RawTopicTestOutcomeItemRow[]
): LearnerMasterySnapshot {
  const outcomesBySlotId = new Map<string, RawTopicTestOutcomeItemRow[]>();
  for (const row of outcomeRows) {
    const list = outcomesBySlotId.get(row.slot_id) ?? [];
    list.push(row);
    outcomesBySlotId.set(row.slot_id, list);
  }

  const slots: SlotEvidenceDTO[] = [];
  const slotsByTopicId = new Map<string, SlotEvidenceDTO[]>();
  const slotsByDomainAndTopic = new Map<string, Map<string, SlotEvidenceDTO[]>>();

  for (const activeSlot of ctx.resolvedSlots) {
    const candidates = outcomesBySlotId.get(activeSlot.slotId) ?? [];
    const latestValid = candidates.find((c) => activeSlot.eligibleItemIdSet.has(c.item_id)) ?? null;

    const evidence: SlotEvidenceDTO = {
      slotId: activeSlot.slotId,
      activeItemId: activeSlot.activeItemId,
      topicId: activeSlot.topicId,
      domainId: activeSlot.domainId,
      eligibleItemIds: activeSlot.eligibleItemIds,
      hasValidEvidence: latestValid !== null,
      latestOutcomeAttemptId: latestValid?.attempt_id ?? null,
      latestOutcomeItemId: latestValid?.item_id ?? null,
      latestOutcomeIsCorrect: latestValid ? Boolean(latestValid.is_correct) : null,
      latestOutcomeGradedAt: toIso(latestValid?.graded_at),
    };

    slots.push(evidence);
    const topicSlots = slotsByTopicId.get(activeSlot.topicId) ?? [];
    topicSlots.push(evidence);
    slotsByTopicId.set(activeSlot.topicId, topicSlots);

    let domainSlices = slotsByDomainAndTopic.get(activeSlot.domainId);
    if (!domainSlices) {
      domainSlices = new Map<string, SlotEvidenceDTO[]>();
      slotsByDomainAndTopic.set(activeSlot.domainId, domainSlices);
    }
    const sliceSlots = domainSlices.get(activeSlot.topicId) ?? [];
    sliceSlots.push(evidence);
    domainSlices.set(activeSlot.topicId, sliceSlots);
  }

  const topicsById: Record<string, TopicMasteryDTO> = {};
  const topicsByDomainId = new Map<string, TopicMasteryDTO[]>();

  for (const topicRow of ctx.topics) {
    const topicSlots = slotsByTopicId.get(topicRow.topic_id) ?? [];
    const requiredSlots = topicSlots.length;
    const coveredSlots = topicSlots.filter((s) => s.hasValidEvidence).length;
    const correctSlots = topicSlots.filter(
      (s) => s.hasValidEvidence && s.latestOutcomeIsCorrect === true
    ).length;

    const summary = computeTopicMasteryBand({
      correctSlots,
      coveredSlots,
      requiredSlots,
    });

    const topicMastery: TopicMasteryDTO = {
      ...summary,
      topicId: topicRow.topic_id,
      domainId: topicRow.domain_id,
      title: formatLearnerTitle(topicRow.title, topicRow.learner_title),
      displayOrder: Number(topicRow.display_order),
      domainDisplayOrder: Number(topicRow.domain_display_order),
    };

    topicsById[topicRow.topic_id] = topicMastery;
    const domainTopics = topicsByDomainId.get(topicRow.domain_id) ?? [];
    domainTopics.push(topicMastery);
    topicsByDomainId.set(topicRow.domain_id, domainTopics);
  }

  const domainsById: Record<string, DomainMasteryDTO> = {};
  for (const domainRow of ctx.domains) {
    const constituentTopics = topicsByDomainId.get(domainRow.domain_id) ?? [];
    const domainSliceMap = slotsByDomainAndTopic.get(domainRow.domain_id);
    const contributingTopicSlices: DomainContributingTopicSlice[] = [];
    if (domainSliceMap) {
      for (const [topicId, sliceSlots] of domainSliceMap.entries()) {
        contributingTopicSlices.push({
          topicId,
          requiredSlots: sliceSlots.length,
          coveredSlots: sliceSlots.filter((s) => s.hasValidEvidence).length,
          correctSlots: sliceSlots.filter(
            (s) => s.hasValidEvidence && s.latestOutcomeIsCorrect === true
          ).length,
        });
      }
    }
    domainsById[domainRow.domain_id] = computeDomainMasteryBand({
      domainId: domainRow.domain_id,
      title: domainRow.title,
      displayOrder: Number(domainRow.display_order),
      constituentTopics,
      contributingTopicSlices,
    });
  }

  return {
    learnerId,
    contentReleaseId: ctx.contentReleaseId,
    topicsById,
    domainsById,
    slots,
  };
}

/**
 * Loads release-scoped domains, topics, active slots, and pre-resolved supersession
 * eligibility ONCE so transactional grading can reuse it for both pre-submit and
 * post-submit Mastery delta snapshots without repeating static queries under lock.
 */
export async function loadReleaseMasteryContext(
  db: DbQueryable,
  contentReleaseId: string,
  options?: { examId?: string }
): Promise<ReleaseMasteryContext> {
  const examId = await resolveExamIdForRelease(db, contentReleaseId, options?.examId);
  let meta: StaticReleaseMasteryMeta;
  let lineageRes: Awaited<ReturnType<typeof queryTopicTestSupersessionLineage>>;

  if (isPoolInstance(db)) {
    [meta, lineageRes] = await Promise.all([
      queryStaticReleaseMasteryMeta(db, contentReleaseId, examId),
      queryTopicTestSupersessionLineage(db, contentReleaseId, examId),
    ]);
  } else {
    meta = await queryStaticReleaseMasteryMeta(db, contentReleaseId, examId);
    lineageRes = await queryTopicTestSupersessionLineage(db, contentReleaseId, examId);
  }

  return {
    contentReleaseId,
    examId,
    domains: meta.domains,
    topics: meta.topics,
    resolvedSlots: buildResolvedSlots(contentReleaseId, meta.activeSlots, lineageRes.rows),
  };
}

/**
 * Computes live Topic & Exam Domain Mastery reusing an already-loaded `ReleaseMasteryContext`.
 */
export async function computeLearnerMasteryWithContext(
  db: DbQueryable,
  learnerId: string,
  ctx: ReleaseMasteryContext
): Promise<LearnerMasterySnapshot> {
  const outcomesRes = await queryLearnerTopicTestOutcomes(db, learnerId, ctx.examId);
  return assembleMasterySnapshot(learnerId, ctx, outcomesRes.rows);
}

/**
 * Computes live Topic & Exam Domain Mastery for a learner against the active Content Release
 * (or an explicit `releaseId` override) strictly from the learner's latest valid unassisted
 * submitted Topic Test outcomes per active stable `slot_id` with conditional `slot_id`
 * supersession carry-forward (`ADR-0003`, `ADR-0004`).
 *
 * Explicitly unaffected by Lesson completion, Concept Checks, Drills, Mock Exams,
 * or abandoned/in_progress attempts.
 */
export async function computeLearnerMastery(
  db: DbQueryable,
  learnerId: string,
  options?: { contentReleaseId?: string; examId?: string; skipLegacyBackfill?: boolean }
): Promise<LearnerMasterySnapshot> {
  let activeReleaseId = options?.contentReleaseId ?? null;
  let examId = options?.examId?.trim() || null;

  if (!activeReleaseId) {
    const requestedExamId = examId ?? 'ccar-f';
    const active = await activeReleaseForExam(requestedExamId, db);
    activeReleaseId = active?.releaseId ?? null;
    examId = active?.examCode ?? requestedExamId;
  } else {
    examId = await resolveExamIdForRelease(db, activeReleaseId, examId ?? undefined);
  }

  if (!activeReleaseId) {
    return {
      learnerId,
      contentReleaseId: null,
      topicsById: {},
      domainsById: {},
      slots: [],
    };
  }

  if (!options?.skipLegacyBackfill) {
    // Fast-path check: only invoke legacy pre-0007 backfill when an owned submitted/expired
    // Topic Test attempt for this exam has no immutable attempt_outcomes row yet.
    const missingLegacyRes = await db.query<{ id: string }>(
      `SELECT a.id
         FROM attempts a
         JOIN content_releases cr ON cr.id = a.pinned_content_release_id
         LEFT JOIN attempt_outcomes ao ON ao.attempt_id = a.id
        WHERE a.learner_id = $1
          AND cr.exam_id = $2
          AND a.form_kind = 'topic_test'
          AND a.status IN ('submitted', 'expired')
          AND ao.attempt_id IS NULL
        LIMIT 1`,
      [learnerId, examId]
    );
    if (missingLegacyRes.rows.length > 0) {
      const { backfillLegacyTopicTestOutcomesForLearner } = await import(
        '@/lib/assessments/grading'
      );
      await backfillLegacyTopicTestOutcomesForLearner(db, learnerId);
    }
  }

  // Parallelize independent read queries ONLY when `db` is a Pool; run sequentially on PoolClient.
  let meta: StaticReleaseMasteryMeta;
  let lineageRes: Awaited<ReturnType<typeof queryTopicTestSupersessionLineage>>;
  let outcomesRes: Awaited<ReturnType<typeof queryLearnerTopicTestOutcomes>>;

  if (isPoolInstance(db)) {
    [meta, lineageRes, outcomesRes] = await Promise.all([
      queryStaticReleaseMasteryMeta(db, activeReleaseId, examId),
      queryTopicTestSupersessionLineage(db, activeReleaseId, examId),
      queryLearnerTopicTestOutcomes(db, learnerId, examId),
    ]);
  } else {
    meta = await queryStaticReleaseMasteryMeta(db, activeReleaseId, examId);
    lineageRes = await queryTopicTestSupersessionLineage(db, activeReleaseId, examId);
    outcomesRes = await queryLearnerTopicTestOutcomes(db, learnerId, examId);
  }

  const ctx: ReleaseMasteryContext = {
    contentReleaseId: activeReleaseId,
    examId,
    domains: meta.domains,
    topics: meta.topics,
    resolvedSlots: buildResolvedSlots(activeReleaseId, meta.activeSlots, lineageRes.rows),
  };

  return assembleMasterySnapshot(learnerId, ctx, outcomesRes.rows);
}
