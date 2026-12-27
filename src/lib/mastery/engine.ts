import type { Pool } from 'pg';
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

/**
 * Pure ADR-0003 Exam Domain Mastery band calculator.
 *
 * Precedence:
 * 1. Not Started: coveredSlots === 0 across Domain
 * 2. Needs Review: coveredSlots > 0 && domainAccuracy < 65% (even on partial coverage!)
 * 3. Mastered: all constituent Topics with required Topic Tests have full slot coverage,
 *    domainAccuracy >= 80%, AND every constituent Topic has accuracy >= 65%!
 * 4. Developing: coveredSlots > 0 && domainAccuracy >= 65% && not Mastered
 */
export function computeDomainMasteryBand(params: {
  domainId: string;
  title: string;
  displayOrder: number;
  constituentTopics: readonly TopicMasteryDTO[];
}): DomainMasteryDTO {
  const { domainId, title, displayOrder, constituentTopics } = params;

  const topicsWithRequiredTests = constituentTopics.filter((t) => t.requiredSlots > 0);
  const requiredSlots = constituentTopics.reduce((sum, t) => sum + t.requiredSlots, 0);
  const coveredSlots = constituentTopics.reduce((sum, t) => sum + t.coveredSlots, 0);
  const correctSlots = constituentTopics.reduce((sum, t) => sum + t.correctSlots, 0);

  const allTopicsFullyCovered =
    topicsWithRequiredTests.length > 0 &&
    topicsWithRequiredTests.every((t) => t.coveredSlots === t.requiredSlots);

  const everyConstituentTopicAtLeast65 =
    topicsWithRequiredTests.length > 0 &&
    topicsWithRequiredTests.every(
      (t) => t.coveredSlots > 0 && t.correctSlots * 100 >= 65 * t.coveredSlots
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
      topicCount: constituentTopics.length,
      topicsWithRequiredTests: topicsWithRequiredTests.length,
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
    topicCount: constituentTopics.length,
    topicsWithRequiredTests: topicsWithRequiredTests.length,
    allTopicsFullyCovered,
    everyConstituentTopicAtLeast65,
  };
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
  domains: readonly RawActiveDomainRow[];
  topics: readonly RawActiveTopicRow[];
  resolvedSlots: readonly ReleaseMasterySlotContext[];
}

// Per-Pool bounded cache for strictly release-immutable (domains, topics, activeSlots) rows.
// NEVER caches cross-release lineageRes because later releases/rollbacks can introduce new
// supersession edges even when activeReleaseId rolls back to an earlier release.
const MAX_MASTERY_RELEASE_CACHE_ENTRIES = 64;
const staticReleaseMasteryCache = new WeakMap<Pool, Map<string, StaticReleaseMasteryMeta>>();
registerImmutableReleaseCacheClearer((pool) => {
  staticReleaseMasteryCache.delete(pool);
});

async function queryStaticReleaseMasteryMeta(
  db: DbQueryable,
  activeReleaseId: string
): Promise<StaticReleaseMasteryMeta> {
  const poolHandle = isPoolInstance(db) ? db : null;
  if (poolHandle) {
    const cached = staticReleaseMasteryCache.get(poolHandle)?.get(activeReleaseId);
    if (cached) {
      return cached;
    }
  }

  const queryDomains = () =>
    db.query<RawActiveDomainRow>(
      `SELECT domain_id, title, display_order
         FROM exam_domains
        WHERE content_release_id = $1
        ORDER BY display_order ASC, domain_id ASC`,
      [activeReleaseId]
    );
  const queryTopics = () =>
    db.query<RawActiveTopicRow>(
      `SELECT t.topic_id, t.domain_id, t.title,
              NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS learner_title,
              t.display_order,
              ed.display_order AS domain_display_order
         FROM topics t
         JOIN exam_domains ed
           ON ed.content_release_id = t.content_release_id
          AND ed.domain_id = t.domain_id
         LEFT JOIN courses c
           ON c.content_release_id = ed.content_release_id
          AND c.course_id = ed.course_id
        WHERE t.content_release_id = $1
        ORDER BY ed.display_order ASC, t.display_order ASC, t.topic_id ASC`,
      [activeReleaseId]
    );
  const queryActiveSlots = () =>
    db.query<RawActiveSlotRow>(
      `SELECT DISTINCT ON (i.slot_id)
              i.slot_id,
              i.item_id,
              af.topic_id,
              t.domain_id
         FROM assessment_forms af
         JOIN form_items fi
           ON fi.content_release_id = af.content_release_id
          AND fi.form_id = af.form_id
         JOIN items i
           ON i.content_release_id = fi.content_release_id
          AND i.item_id = fi.item_id
         JOIN topics t
           ON t.content_release_id = af.content_release_id
          AND t.topic_id = af.topic_id
        WHERE af.content_release_id = $1
          AND af.form_kind = 'topic_test'
          AND af.topic_id IS NOT NULL
          AND i.item_kind = 'topic_test'
          AND i.status = 'active'
          AND i.slot_id IS NOT NULL
        ORDER BY i.slot_id ASC, af.display_order ASC, fi.display_order ASC`,
      [activeReleaseId]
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
    if (map.size >= MAX_MASTERY_RELEASE_CACHE_ENTRIES && !map.has(activeReleaseId)) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
    map.set(activeReleaseId, meta);
  }

  return meta;
}

function queryTopicTestSupersessionLineage(db: DbQueryable, activeReleaseId: string) {
  // Filter to non-rolled-back, activated-or-active releases with supersedes_item_id IS NOT NULL.
  // Keep `OR NOT EXISTS (SELECT 1 FROM release_activation_history)` so test fixtures that
  // activate directly into `active_release` without writing history continue to resolve lineage.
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
     LEFT JOIN content_releases cr
       ON cr.id = i.content_release_id
    WHERE i.item_kind = 'topic_test'
      AND i.supersedes_item_id IS NOT NULL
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
    [activeReleaseId]
  );
}

function queryLearnerTopicTestOutcomes(db: DbQueryable, learnerId: string) {
  // Strictly ONLY counting submitted Topic Tests — NEVER same-day practice runs,
  // Mock Exams, abandoned, or in_progress attempts!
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
    WHERE aoi.learner_id = $1
      AND aoi.form_kind = 'topic_test'
      AND a.form_kind = 'topic_test'
      AND a.status = 'submitted'
      AND NOT a.is_practice
      AND aoi.slot_id IS NOT NULL
    ORDER BY aoi.graded_at DESC, COALESCE(a.submitted_at, aoi.graded_at) DESC, aoi.attempt_id DESC`,
    [learnerId]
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
    domainsById[domainRow.domain_id] = computeDomainMasteryBand({
      domainId: domainRow.domain_id,
      title: domainRow.title,
      displayOrder: Number(domainRow.display_order),
      constituentTopics,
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
  contentReleaseId: string
): Promise<ReleaseMasteryContext> {
  let meta: StaticReleaseMasteryMeta;
  let lineageRes: Awaited<ReturnType<typeof queryTopicTestSupersessionLineage>>;

  if (isPoolInstance(db)) {
    [meta, lineageRes] = await Promise.all([
      queryStaticReleaseMasteryMeta(db, contentReleaseId),
      queryTopicTestSupersessionLineage(db, contentReleaseId),
    ]);
  } else {
    meta = await queryStaticReleaseMasteryMeta(db, contentReleaseId);
    lineageRes = await queryTopicTestSupersessionLineage(db, contentReleaseId);
  }

  return {
    contentReleaseId,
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
  const outcomesRes = await queryLearnerTopicTestOutcomes(db, learnerId);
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
  options?: { contentReleaseId?: string; skipLegacyBackfill?: boolean }
): Promise<LearnerMasterySnapshot> {
  if (!options?.skipLegacyBackfill) {
    // Fast-path check: only invoke legacy pre-0007 backfill when an owned submitted/expired
    // Topic Test attempt has no immutable attempt_outcomes row yet (upgrade compatibility).
    const missingLegacyRes = await db.query<{ id: string }>(
      `SELECT a.id
         FROM attempts a
         LEFT JOIN attempt_outcomes ao ON ao.attempt_id = a.id
        WHERE a.learner_id = $1
          AND a.form_kind = 'topic_test'
          AND a.status IN ('submitted', 'expired')
          AND ao.attempt_id IS NULL
        LIMIT 1`,
      [learnerId]
    );
    if (missingLegacyRes.rows.length > 0) {
      const { backfillLegacyTopicTestOutcomesForLearner } = await import(
        '@/lib/assessments/grading'
      );
      await backfillLegacyTopicTestOutcomesForLearner(db, learnerId);
    }
  }

  let activeReleaseId = options?.contentReleaseId ?? null;
  if (!activeReleaseId) {
    const activeRes = await db.query<{ content_release_id: string }>(
      `SELECT content_release_id FROM active_release WHERE singleton_id = 1 LIMIT 1`
    );
    activeReleaseId = activeRes.rows[0]?.content_release_id ?? null;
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

  // Parallelize independent read queries ONLY when `db` is a Pool; run sequentially on PoolClient.
  let meta: StaticReleaseMasteryMeta;
  let lineageRes: Awaited<ReturnType<typeof queryTopicTestSupersessionLineage>>;
  let outcomesRes: Awaited<ReturnType<typeof queryLearnerTopicTestOutcomes>>;

  if (isPoolInstance(db)) {
    [meta, lineageRes, outcomesRes] = await Promise.all([
      queryStaticReleaseMasteryMeta(db, activeReleaseId),
      queryTopicTestSupersessionLineage(db, activeReleaseId),
      queryLearnerTopicTestOutcomes(db, learnerId),
    ]);
  } else {
    meta = await queryStaticReleaseMasteryMeta(db, activeReleaseId);
    lineageRes = await queryTopicTestSupersessionLineage(db, activeReleaseId);
    outcomesRes = await queryLearnerTopicTestOutcomes(db, learnerId);
  }

  const ctx: ReleaseMasteryContext = {
    contentReleaseId: activeReleaseId,
    domains: meta.domains,
    topics: meta.topics,
    resolvedSlots: buildResolvedSlots(activeReleaseId, meta.activeSlots, lineageRes.rows),
  };

  return assembleMasterySnapshot(learnerId, ctx, outcomesRes.rows);
}
