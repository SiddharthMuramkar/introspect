import type { Pool, QueryResult, QueryResultRow } from 'pg';
import type { LessonNextStepDTO } from '@/lib/contracts';
import { formatLearnerTitle, formatTopicTestName } from '@/lib/course/learner-copy';
import { isLabWidgetKind } from '@/lib/labs/kinds';
import { getExamContract, listRegisteredExamContracts } from './exam-contracts';
import { normalizeExamCode, type ExamCode } from './exam-registry';
import { activeReleaseForExam, normalizeGuideVersion } from './exam-visibility';
import type {
  ContentWidgetKind,
  ItemDifficulty,
  ScenarioArchetype,
} from './schemas';

export interface DbQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
}

export interface ReleaseLessonSummaryRow {
  lesson_id: string;
  topic_id: string;
  title: string;
  learner_title?: string | null;
  is_lab: boolean;
  display_order: number;
}

export interface ReleaseOutOfScopeRuleDTO {
  ruleId: string;
  title: string;
  sectionRef: string;
  description: string;
  redirectConcept: string;
  keywords: string[];
}

// Per-Pool bounded caches for strictly immutable published Content Release rows (ADR-0004).
// Keyed by Pool instance via WeakMap so isolated test databases / fresh pools NEVER collide,
// and never populated for transactional PoolClients mid-publish.
const MAX_IMMUTABLE_CACHE_ENTRIES = 128;
const courseOutlinePoolCache = new WeakMap<Pool, Map<string, CourseOutlineDTO>>();
const publicLessonPoolCache = new WeakMap<Pool, Map<string, PublicLessonDTO>>();
const outOfScopeRulesPoolCache = new WeakMap<Pool, Map<string, ReleaseOutOfScopeRuleDTO[]>>();
const releaseLessonsPoolCache = new WeakMap<Pool, Map<string, ReleaseLessonSummaryRow[]>>();
const guideDifferencesPoolCache = new WeakMap<Pool, Map<string, GuideDifferenceDTO[]>>();
const examWordsPoolCache = new WeakMap<Pool, Map<string, ExamWordDTO[]>>();
const releasePairMetaPoolCache = new WeakMap<Pool, Map<string, ActiveReleasePairDTO>>();
const extraImmutableCacheClearers: Array<(pool: Pool) => void> = [];

export function registerImmutableReleaseCacheClearer(clearer: (pool: Pool) => void): void {
  extraImmutableCacheClearers.push(clearer);
}

export function clearImmutableReleaseCachesForTests(pool: Pool): void {
  courseOutlinePoolCache.delete(pool);
  publicLessonPoolCache.delete(pool);
  outOfScopeRulesPoolCache.delete(pool);
  releaseLessonsPoolCache.delete(pool);
  guideDifferencesPoolCache.delete(pool);
  examWordsPoolCache.delete(pool);
  releasePairMetaPoolCache.delete(pool);
  for (const clearer of extraImmutableCacheClearers) {
    clearer(pool);
  }
}

export function isPoolInstance(db: DbQueryable): db is Pool {
  return (
    'connect' in db &&
    typeof (db as Pool).connect === 'function' &&
    !('release' in db) &&
    'totalCount' in db
  );
}

function getPoolScopedMap<T>(
  weakMap: WeakMap<Pool, Map<string, T>>,
  pool: Pool
): Map<string, T> {
  let map = weakMap.get(pool);
  if (!map) {
    map = new Map<string, T>();
    weakMap.set(pool, map);
  }
  return map;
}

function setBoundedCacheEntry<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.size >= MAX_IMMUTABLE_CACHE_ENTRIES && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

export class SecretLeakageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretLeakageError';
  }
}

const FORBIDDEN_PUBLIC_KEY_NAMES = new Set([
  'item_keys',
  'answer_key',
  'answerkey',
  'correct_option_id',
  'correctoptionid',
  'correct_option_ids',
  'correctoptionids',
  'per_option_rationales',
  'peroptionrationales',
  'per_option_rationales_json',
  'rationale',
  'rationales',
  'explanation_summary',
  'explanationsummary',
  'distractor_flaw_type',
  'distractorflawtype',
  'flaw_type',
  'flawtype',
  'grading_source_refs',
  'gradingsourcerefs',
  'grading_source_refs_json',
  'teaching_steps',
  'teachingsteps',
  'teaching_steps_json',
  'teachingstepsjson',
  'server_only',
  'serveronly',
  'server_secrets',
  'serversecrets',
  'validation_rules',
  'validationrules',
  'item_guide_differences',
  'itemguidedifferences',
  'question_differences',
  'questiondifferences',
]);

/**
 * Defense-in-depth recursive sanitizer for ConceptCheck (and any Lesson widget asset)
 * payloads before returning them in public read projections.
 */
export function stripConceptCheckSecrets<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripConceptCheckSecrets(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_PUBLIC_KEY_NAMES.has(key.toLowerCase())) {
      continue;
    }
    out[key] = stripConceptCheckSecrets(val);
  }
  return out as T;
}

/**
 * Defense-in-depth assertion verifying ZERO answer-key, rationale, distractor flaw_type,
 * or server-only secret fields exist anywhere inside a public projection DTO.
 */
export function assertNoSecretFields(value: unknown, contextLabel: string): void {
  const walk = (node: unknown, currentPath: string): void => {
    if (node === null || node === undefined || typeof node !== 'object') {
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${currentPath}[${i}]`);
      }
      return;
    }
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_PUBLIC_KEY_NAMES.has(key.toLowerCase())) {
        throw new SecretLeakageError(
          `Security violation in ${contextLabel}: forbidden secret key "${key}" detected at ${currentPath}.${key}`
        );
      }
      walk(val, `${currentPath}.${key}`);
    }
  };
  walk(value, '$');
}

export interface ActiveReleasePairDTO {
  contentReleaseId: string;
  pineconeNamespace: string;
  corpusVersion: string | null;
  versionLabel: string;
  manifestHash: string;
  activatedBy: string | null;
  activatedAt: string;
}

export interface PublicSourceRefDTO {
  refType: 'section_key' | 'doc_slug';
  refValue: string;
  scopeConstraint: 'standard' | 'conceptual_only';
  displayOrder: number;
}

export interface CourseOutlineDTO {
  contentReleaseId: string;
  course: {
    courseId: string;
    title: string;
    examCode: string;
    examGuideVersion: string;
    summary: string;
    outOfScopeRules: Array<Record<string, unknown>>;
    topicStudyOrder?: string[];
  };
  examDomains: Array<{
    domainId: string;
    title: string;
    weightPercent: number;
    displayOrder: number;
    taskStatements: Array<{
      taskStatementId: string;
      title: string;
      learnerLabel?: string | null;
      description: string;
      examGuideVersion: string;
      isV12Addition: boolean;
      displayOrder: number;
    }>;
    topics: Array<{
      topicId: string;
      title: string;
      learnerTitle?: string | null;
      summary: string;
      displayOrder: number;
      taskStatementIds: string[];
      lessons: Array<{
        lessonId: string;
        title: string;
        learnerTitle?: string | null;
        slug: string;
        displayOrder: number;
        isLab: boolean;
        contentSha256: string;
      }>;
      topicTests: Array<{
        formId: string;
        stableFormId: string;
        title: string;
        slug: string;
        formRole: 'end_of_topic' | 'mid_topic';
        afterLessonId?: string | null;
        displayOrder: number;
        itemCount: number;
      }>;
    }>;
  }>;
  mockExams: Array<{
    formId: string;
    stableFormId: string;
    title: string;
    slug: string;
    timeLimitSeconds: number;
    displayOrder: number;
    description: string;
    scenarioCount: number;
    itemCount: number;
    scenarios?: Array<{
      scenarioId: string;
      archetype: ScenarioArchetype;
      displayOrder: number;
    }>;
  }>;
}

export interface PublicLessonDTO {
  contentReleaseId: string;
  lessonId: string;
  topicId: string;
  topicTitle?: string;
  lessonPositionInTopic?: number;
  topicLessonCount?: number;
  title: string;
  learnerTitle?: string | null;
  slug: string;
  displayOrder: number;
  isLab: boolean;
  contentSha256: string;
  /**
   * Set only on a Shared Lesson copy (#207): the Lesson's Home exam. `blueprint` and
   * `contentSha256` stay the unchanged Home Lesson; `courseFitJson` holds this exam's
   * `{ skills, sentences, out_of_scope_guardrails? }` (parse with `CourseFitJsonSchema`).
   */
  homeExamId?: string;
  courseFitJson?: unknown;
  /** Official guide skill names (`task_statements.title`) keyed by `task_statement_id` for this release. */
  taskStatementTitles?: Record<string, string>;
  blueprint: Record<string, unknown>;
  sourceRefs: PublicSourceRefDTO[];
  widgetAssets: Array<{
    assetId: string;
    widgetKind: ContentWidgetKind;
    title: string;
    contentSha256: string;
    displayOrder: number;
    asset: Record<string, unknown>;
    sourceRefs: PublicSourceRefDTO[];
  }>;
  nextStep?: LessonNextStepDTO | null;
}

export interface PublicAssessmentOptionDTO {
  optionId: string;
  textMarkdown: string;
  displayOrder: number;
}

export interface PublicAssessmentItemDTO {
  itemId: string;
  contentVersion: number;
  itemKind: 'topic_test' | 'mock_exam';
  slotId: string | null;
  scenarioId: string | null;
  primaryTaskStatementId: string;
  secondaryTaskStatementIds: string[];
  difficulty: ItemDifficulty;
  stemMarkdown: string;
  displayOrder: number;
  options: PublicAssessmentOptionDTO[];
}

export interface PublicScenarioDTO {
  scenarioId: string;
  archetype: ScenarioArchetype;
  title: string;
  bodyMarkdown: string;
  artifacts: Array<Record<string, unknown>>;
  displayOrder: number;
}

export interface GuideDifferenceDTO {
  diffId: string;
  domainId: string;
  examObjective: string;
  situation: string;
  examGuideSays: string;
  todaySays: string;
  lessonId: string;
  lessonTitle: string;
  beatId: string;
  stepNumber: number;
  docTitle: string;
  docUrl: string;
  docSlug: string;
  checkedDate: string;
  displayOrder: number;
}

export interface ExamWordDTO {
  wordId: string;
  word: string;
  plainSentence: string;
  webDevComparison: string | null;
  lessonId: string;
  lessonTitle: string;
  beatId: string;
  stepNumber: number;
  docUrl: string;
  displayOrder: number;
}

export interface PublicAssessmentFormDTO {
  contentReleaseId: string;
  formId: string;
  stableFormId: string;
  formKind: 'topic_test' | 'mock_exam';
  formRole: 'end_of_topic' | 'mid_topic' | 'mock';
  topicId: string | null;
  afterLessonId?: string | null;
  title: string;
  slug: string;
  timeLimitSeconds: number | null;
  displayOrder: number;
  description: string;
  scenarios: PublicScenarioDTO[];
  items: PublicAssessmentItemDTO[];
}

async function resolveTargetReleaseId(
  db: DbQueryable,
  releaseId?: string
): Promise<string | null> {
  if (releaseId) {
    const check = await db.query<{ id: string }>(
      `SELECT id FROM content_releases WHERE id = $1`,
      [releaseId]
    );
    return check.rows[0]?.id ?? null;
  }
  const active = await activeReleaseForExam('ccar-f', db);
  return active?.releaseId ?? null;
}

/**
 * Resolves the immutable release-pair metadata (`corpusVersion`, `versionLabel`, `manifestHash`)
 * for an already-known `(contentReleaseId, pineconeNamespace)` pair without touching `active_release`.
 * Memoized per `Pool` instance (ADR-0004) so warm callers pay 0 extra DB queries.
 */
export async function getReleasePairMetadata(
  db: DbQueryable,
  contentReleaseId: string,
  pineconeNamespace: string
): Promise<ActiveReleasePairDTO | null> {
  const poolHandle = isPoolInstance(db) ? db : null;
  const cacheKey = `${contentReleaseId}::${pineconeNamespace}`;
  if (poolHandle) {
    const cached = releasePairMetaPoolCache.get(poolHandle)?.get(cacheKey);
    if (cached) {
      return structuredClone(cached);
    }
  }

  const res = await db.query<{
    content_release_id: string;
    pinecone_namespace: string;
    corpus_version: string | null;
    version_label: string;
    manifest_hash: string;
    activated_by: string | null;
    activated_at: Date | string;
  }>(
    `SELECT
       rp.content_release_id,
       rp.pinecone_namespace,
       rp.corpus_version,
       cr.version_label,
       cr.manifest_hash,
       rah.actor AS activated_by,
       COALESCE(rah.created_at, cr.published_at) AS activated_at
     FROM release_pairs rp
     JOIN content_releases cr
       ON cr.id = rp.content_release_id
     LEFT JOIN LATERAL (
       SELECT actor, created_at
         FROM release_activation_history
        WHERE content_release_id = rp.content_release_id
          AND pinecone_namespace = rp.pinecone_namespace
        ORDER BY id DESC
        LIMIT 1
     ) rah ON TRUE
    WHERE rp.content_release_id = $1
      AND rp.pinecone_namespace = $2
    LIMIT 1`,
    [contentReleaseId, pineconeNamespace]
  );

  const row = res.rows[0];
  if (!row) return null;

  const dto: ActiveReleasePairDTO = {
    contentReleaseId: row.content_release_id,
    pineconeNamespace: row.pinecone_namespace,
    corpusVersion: row.corpus_version,
    versionLabel: row.version_label,
    manifestHash: row.manifest_hash,
    activatedBy: row.activated_by,
    activatedAt:
      row.activated_at instanceof Date
        ? row.activated_at.toISOString()
        : String(row.activated_at),
  };

  if (poolHandle) {
    setBoundedCacheEntry(
      getPoolScopedMap(releasePairMetaPoolCache, poolHandle),
      cacheKey,
      structuredClone(dto)
    );
  }

  return dto;
}

/**
 * Reads the active `(content_release_id, pinecone_namespace)` release pair for an exam
 * (defaulting to `'ccar-f'` for backward compatibility with existing unit tests),
 * delegating the `active_release` lookup exclusively through `exam-visibility.ts`.
 */
export async function getActiveReleasePair(
  db: DbQueryable,
  examCode: ExamCode = 'ccar-f'
): Promise<ActiveReleasePairDTO | null> {
  const active = await activeReleaseForExam(examCode, db);
  if (!active) return null;

  return getReleasePairMetadata(db, active.releaseId, active.namespace);
}

/**
 * Returns the public Course outline (domains, task statements, topics, lesson summaries,
 * topic test summaries, and mock exam summaries) for a published `(content_release_id, exam_id)` pair.
 *
 * App callers supply both `releaseId` and `examId`; mismatches return `null` without caching.
 * Legacy test calls that omit `examId` derive the exam from the selected release's `content_releases.exam_id`
 * (or the active `'ccar-f'` release when both arguments are omitted).
 */
export async function getCourseOutline(
  db: DbQueryable,
  releaseId?: string,
  examId?: ExamCode | string
): Promise<CourseOutlineDTO | null> {
  const expectedExamCode: ExamCode | null =
    examId !== undefined ? normalizeExamCode(examId) : null;
  const effectiveExpectedExam: ExamCode | null =
    expectedExamCode ?? (!releaseId ? 'ccar-f' : null);

  let targetReleaseId = releaseId;
  if (!targetReleaseId) {
    const active = await activeReleaseForExam(effectiveExpectedExam ?? 'ccar-f', db);
    targetReleaseId = active?.releaseId;
  }
  if (!targetReleaseId) return null;

  const poolHandle = isPoolInstance(db) ? db : null;
  if (poolHandle && effectiveExpectedExam !== null) {
    const cached = courseOutlinePoolCache
      .get(poolHandle)
      ?.get(`${targetReleaseId}\0${effectiveExpectedExam}`);
    if (cached) {
      return structuredClone(cached);
    }
  }

  const courseRes = await db.query<{
    course_id: string;
    title: string;
    exam_code: string;
    exam_guide_version: string;
    summary: string;
    out_of_scope_rules_json: Array<Record<string, unknown>>;
    metadata_json: Record<string, unknown> | null;
    release_exam_id: string;
  }>(
    `SELECT c.course_id, c.title, c.exam_code, c.exam_guide_version, c.summary,
            c.out_of_scope_rules_json, c.metadata_json, cr.exam_id AS release_exam_id
       FROM courses c
       JOIN content_releases cr
         ON cr.id = c.content_release_id
      WHERE c.content_release_id = $1
        AND ($2::text IS NULL OR cr.exam_id = $2)
      LIMIT 1`,
    [targetReleaseId, effectiveExpectedExam]
  );
  const courseRow = courseRes.rows[0];
  if (!courseRow) return null;

  const resolvedExamId: ExamCode =
    effectiveExpectedExam ??
    (() => {
      try {
        return normalizeExamCode(courseRow.release_exam_id);
      } catch {
        return normalizeExamCode(courseRow.exam_code);
      }
    })();

  const cacheKey = `${targetReleaseId}\0${resolvedExamId}`;
  if (poolHandle && effectiveExpectedExam === null) {
    const cached = courseOutlinePoolCache.get(poolHandle)?.get(cacheKey);
    if (cached) {
      return structuredClone(cached);
    }
  }

  const rawTopicLearnerTitles =
    courseRow.metadata_json &&
    typeof courseRow.metadata_json === 'object' &&
    typeof courseRow.metadata_json.topic_learner_titles === 'object' &&
    courseRow.metadata_json.topic_learner_titles !== null &&
    !Array.isArray(courseRow.metadata_json.topic_learner_titles)
      ? (courseRow.metadata_json.topic_learner_titles as Record<string, unknown>)
      : null;

  const rawTopicStudyOrder =
    courseRow.metadata_json &&
    typeof courseRow.metadata_json === 'object' &&
    Array.isArray(courseRow.metadata_json.topic_study_order)
      ? courseRow.metadata_json.topic_study_order
          .filter((entry): entry is string => typeof entry === 'string')
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
      : [];

  let contractMockTimeLimitSeconds = 7200;
  try {
    const normalizedCode = normalizeExamCode(courseRow.exam_code);
    const normalizedVersion = normalizeGuideVersion(courseRow.exam_guide_version);
    const contract =
      normalizedVersion !== null
        ? getExamContract(normalizedCode, normalizedVersion)
        : listRegisteredExamContracts().find((c) => c.examCode === normalizedCode) ?? null;
    if (contract && contract.mockShape.timeLimitMinutes > 0) {
      contractMockTimeLimitSeconds = contract.mockShape.timeLimitMinutes * 60;
    }
  } catch {
    contractMockTimeLimitSeconds = 7200;
  }

  const queryDomains = () =>
    db.query<{
      domain_id: string;
      title: string;
      weight_percent: number;
      display_order: number;
    }>(
      `SELECT domain_id, title, weight_percent, display_order
         FROM exam_domains
        WHERE content_release_id = $1
        ORDER BY display_order ASC, domain_id ASC`,
      [targetReleaseId]
    );
  const queryTaskStatements = () =>
    db.query<{
      task_statement_id: string;
      domain_id: string;
      title: string;
      learner_label: string | null;
      description: string;
      exam_guide_version: string;
      is_v1_2_addition: boolean;
      display_order: number;
    }>(
      `SELECT task_statement_id, domain_id, title,
              NULLIF(BTRIM(to_jsonb(task_statements) ->> 'learner_label'), '') AS learner_label,
              description, exam_guide_version,
              is_v1_2_addition, display_order
         FROM task_statements
        WHERE content_release_id = $1
        ORDER BY display_order ASC, task_statement_id ASC`,
      [targetReleaseId]
    );
  const queryTopics = () =>
    db.query<{
      topic_id: string;
      domain_id: string;
      title: string;
      summary: string;
      display_order: number;
    }>(
      `SELECT topic_id, domain_id, title, summary, display_order
         FROM topics
        WHERE content_release_id = $1
        ORDER BY display_order ASC, topic_id ASC`,
      [targetReleaseId]
    );
  const queryTopicTs = () =>
    db.query<{ topic_id: string; task_statement_id: string }>(
      `SELECT topic_id, task_statement_id
         FROM topic_task_statements
        WHERE content_release_id = $1
        ORDER BY display_order ASC, task_statement_id ASC`,
      [targetReleaseId]
    );
  const queryLessons = () =>
    db.query<{
      lesson_id: string;
      topic_id: string;
      title: string;
      learner_title: string | null;
      slug: string;
      display_order: number;
      is_lab: boolean;
      content_sha256: string;
    }>(
      `SELECT lesson_id, topic_id, title,
              NULLIF(BTRIM(blueprint_json->>'learner_title'), '') AS learner_title,
              slug, display_order, is_lab, content_sha256
         FROM lessons
        WHERE content_release_id = $1
        ORDER BY display_order ASC, lesson_id ASC`,
      [targetReleaseId]
    );
  const queryForms = () =>
    db.query<{
      form_id: string;
      stable_form_id: string;
      form_kind: 'topic_test' | 'mock_exam';
      form_role: 'end_of_topic' | 'mid_topic' | 'mock';
      topic_id: string | null;
      after_lesson_id: string | null;
      title: string;
      slug: string;
      time_limit_seconds: number | null;
      display_order: number;
      description: string;
      item_count: number;
      scenario_count: number;
      scenarios_json: unknown;
    }>(
      `SELECT
         af.form_id,
         af.stable_form_id,
         af.form_kind,
         af.form_role,
         af.topic_id,
         -- Read through to_jsonb so pages keep working on a database without migration 0019.
         to_jsonb(af) ->> 'after_lesson_id' AS after_lesson_id,
         af.title,
         af.slug,
         af.time_limit_seconds,
         af.display_order,
         af.description,
         COALESCE(fi_counts.item_count, 0) AS item_count,
         COALESCE(sc_counts.scenario_count, 0) AS scenario_count,
         COALESCE(sc_counts.scenarios_json, '[]'::json) AS scenarios_json
       FROM assessment_forms af
       LEFT JOIN (
         SELECT form_id, count(*)::int AS item_count
           FROM form_items
          WHERE content_release_id = $1
          GROUP BY form_id
       ) fi_counts ON fi_counts.form_id = af.form_id
       LEFT JOIN (
         SELECT
           form_id,
           count(*)::int AS scenario_count,
           json_agg(
             json_build_object(
               'scenarioId', scenario_id,
               'archetype', archetype,
               'displayOrder', display_order
             )
             ORDER BY display_order ASC, scenario_id ASC
           ) AS scenarios_json
           FROM scenarios
          WHERE content_release_id = $1
          GROUP BY form_id
       ) sc_counts ON sc_counts.form_id = af.form_id
      WHERE af.content_release_id = $1
      ORDER BY af.display_order ASC, af.form_id ASC`,
      [targetReleaseId]
    );

  // Only fan out parallel queries on a Pool; run sequentially on a transactional PoolClient.
  let domainsRes: Awaited<ReturnType<typeof queryDomains>>;
  let tsRes: Awaited<ReturnType<typeof queryTaskStatements>>;
  let topicsRes: Awaited<ReturnType<typeof queryTopics>>;
  let topicTsRes: Awaited<ReturnType<typeof queryTopicTs>>;
  let lessonsRes: Awaited<ReturnType<typeof queryLessons>>;
  let formsRes: Awaited<ReturnType<typeof queryForms>>;

  if (poolHandle) {
    [domainsRes, tsRes, topicsRes, topicTsRes, lessonsRes, formsRes] = await Promise.all([
      queryDomains(),
      queryTaskStatements(),
      queryTopics(),
      queryTopicTs(),
      queryLessons(),
      queryForms(),
    ]);
  } else {
    domainsRes = await queryDomains();
    tsRes = await queryTaskStatements();
    topicsRes = await queryTopics();
    topicTsRes = await queryTopicTs();
    lessonsRes = await queryLessons();
    formsRes = await queryForms();
  }

  const tsByDomain = new Map<string, CourseOutlineDTO['examDomains'][number]['taskStatements']>();
  for (const row of tsRes.rows) {
    const list = tsByDomain.get(row.domain_id) ?? [];
    list.push({
      taskStatementId: row.task_statement_id,
      title: row.title,
      ...(row.learner_label ? { learnerLabel: row.learner_label } : {}),
      description: row.description,
      examGuideVersion: row.exam_guide_version,
      isV12Addition: row.is_v1_2_addition,
      displayOrder: row.display_order,
    });
    tsByDomain.set(row.domain_id, list);
  }

  const tsByTopic = new Map<string, string[]>();
  for (const row of topicTsRes.rows) {
    const list = tsByTopic.get(row.topic_id) ?? [];
    list.push(row.task_statement_id);
    tsByTopic.set(row.topic_id, list);
  }

  const lessonsByTopic = new Map<
    string,
    CourseOutlineDTO['examDomains'][number]['topics'][number]['lessons']
  >();
  for (const row of lessonsRes.rows) {
    const list = lessonsByTopic.get(row.topic_id) ?? [];
    list.push({
      lessonId: row.lesson_id,
      title: row.title,
      learnerTitle: typeof row.learner_title === 'string' && row.learner_title.trim() ? row.learner_title.trim() : null,
      slug: row.slug,
      displayOrder: row.display_order,
      isLab: row.is_lab,
      contentSha256: row.content_sha256,
    });
    lessonsByTopic.set(row.topic_id, list);
  }

  const topicTestsByTopic = new Map<
    string,
    CourseOutlineDTO['examDomains'][number]['topics'][number]['topicTests']
  >();
  const mockExams: CourseOutlineDTO['mockExams'] = [];

  for (const form of formsRes.rows) {
    if (form.form_kind === 'topic_test' && form.topic_id) {
      const list = topicTestsByTopic.get(form.topic_id) ?? [];
      list.push({
        formId: form.form_id,
        stableFormId: form.stable_form_id,
        title: form.title,
        slug: form.slug,
        formRole: form.form_role as 'end_of_topic' | 'mid_topic',
        afterLessonId: form.after_lesson_id ?? null,
        displayOrder: form.display_order,
        itemCount: Number(form.item_count),
      });
      topicTestsByTopic.set(form.topic_id, list);
    } else if (form.form_kind === 'mock_exam') {
      const parsedScenarios: Array<{
        scenarioId: string;
        archetype: ScenarioArchetype;
        displayOrder: number;
      }> = [];
      if (Array.isArray(form.scenarios_json)) {
        for (const entry of form.scenarios_json) {
          if (!entry || typeof entry !== 'object') continue;
          const obj = entry as Record<string, unknown>;
          const scenarioId = typeof obj.scenarioId === 'string' ? obj.scenarioId : '';
          const archetype = typeof obj.archetype === 'string' ? obj.archetype : '';
          const displayOrder = Number(obj.displayOrder);
          if (!scenarioId || !archetype || !Number.isFinite(displayOrder)) continue;
          parsedScenarios.push({
            scenarioId,
            archetype: archetype as ScenarioArchetype,
            displayOrder,
          });
        }
        parsedScenarios.sort(
          (a, b) => a.displayOrder - b.displayOrder || a.scenarioId.localeCompare(b.scenarioId)
        );
      }
      mockExams.push({
        formId: form.form_id,
        stableFormId: form.stable_form_id,
        title: form.title,
        slug: form.slug,
        timeLimitSeconds: form.time_limit_seconds ?? contractMockTimeLimitSeconds,
        displayOrder: form.display_order,
        description: form.description,
        scenarioCount: Number(form.scenario_count),
        itemCount: Number(form.item_count),
        scenarios: parsedScenarios,
      });
    }
  }

  const topicsByDomain = new Map<string, CourseOutlineDTO['examDomains'][number]['topics']>();
  for (const row of topicsRes.rows) {
    const list = topicsByDomain.get(row.domain_id) ?? [];
    const rawLearnerTitle = rawTopicLearnerTitles?.[row.topic_id];
    const learnerTitle =
      typeof rawLearnerTitle === 'string' && rawLearnerTitle.trim()
        ? rawLearnerTitle.trim()
        : null;
    list.push({
      topicId: row.topic_id,
      title: row.title,
      learnerTitle,
      summary: row.summary,
      displayOrder: row.display_order,
      taskStatementIds: tsByTopic.get(row.topic_id) ?? [],
      lessons: lessonsByTopic.get(row.topic_id) ?? [],
      topicTests: topicTestsByTopic.get(row.topic_id) ?? [],
    });
    topicsByDomain.set(row.domain_id, list);
  }

  const outline: CourseOutlineDTO = {
    contentReleaseId: targetReleaseId,
    course: {
      courseId: courseRow.course_id,
      title: courseRow.title,
      examCode: courseRow.exam_code,
      examGuideVersion: courseRow.exam_guide_version,
      summary: courseRow.summary,
      outOfScopeRules: courseRow.out_of_scope_rules_json,
      ...(rawTopicStudyOrder.length > 0 ? { topicStudyOrder: rawTopicStudyOrder } : {}),
    },
    examDomains: domainsRes.rows.map((d) => ({
      domainId: d.domain_id,
      title: d.title,
      weightPercent: d.weight_percent,
      displayOrder: d.display_order,
      taskStatements: tsByDomain.get(d.domain_id) ?? [],
      topics: topicsByDomain.get(d.domain_id) ?? [],
    })),
    mockExams,
  };

  assertNoSecretFields(outline, 'getCourseOutline');
  if (poolHandle) {
    setBoundedCacheEntry(
      getPoolScopedMap(courseOutlinePoolCache, poolHandle),
      cacheKey,
      structuredClone(outline)
    );
  }
  return outline;
}

/**
 * Returns a public Lesson blueprint, its official source references, and its
 * Interactive Widget assets for the active or pinned content_release_id.
 * Strictly strips any ConceptCheck answer keys, rationales, and server-only fields.
 */
export async function getPublicLesson(
  db: DbQueryable,
  lessonId: string,
  releaseId?: string
): Promise<PublicLessonDTO | null> {
  const poolHandle = isPoolInstance(db) ? db : null;
  if (releaseId && poolHandle) {
    const cached = publicLessonPoolCache.get(poolHandle)?.get(`${releaseId}\0${lessonId}`);
    if (cached) {
      return structuredClone(cached);
    }
  }

  // When an explicit releaseId is provided, skip the extra content_releases lookup:
  // lessons.content_release_id references content_releases(id), so an unknown releaseId
  // naturally returns 0 rows.
  const targetReleaseId = releaseId ?? (await resolveTargetReleaseId(db, undefined));
  if (!targetReleaseId) return null;

  if (!releaseId && poolHandle) {
    const cached = publicLessonPoolCache.get(poolHandle)?.get(`${targetReleaseId}\0${lessonId}`);
    if (cached) {
      return structuredClone(cached);
    }
  }

  type RawSourceRefJson = {
    ref_type: 'section_key' | 'doc_slug';
    ref_value: string;
    scope_constraint: 'standard' | 'conceptual_only';
    display_order: number;
  };
  type RawAssetJson = {
    asset_id: string;
    widget_kind: ContentWidgetKind;
    title: string;
    asset_json: Record<string, unknown>;
    content_sha256: string;
    display_order: number;
    source_refs: RawSourceRefJson[];
  };

  type RawNextLessonJson = {
    lesson_id: string;
    title: string;
    learner_title: string | null;
  } | null;
  type RawTopicTestJson = {
    form_id: string;
    form_role: string | null;
    test_number: number | null;
    total_tests_in_topic: number | null;
  } | null;

  const lessonRes = await db.query<{
    lesson_id: string;
    topic_id: string;
    topic_title: string | null;
    topic_learner_title: string | null;
    lesson_position_in_topic: number | null;
    topic_lesson_count: number | null;
    title: string;
    slug: string;
    display_order: number;
    is_lab: boolean;
    blueprint_json: Record<string, unknown>;
    content_sha256: string;
    home_exam_id: string | null;
    course_fit_json: unknown;
    task_statement_titles_json: Record<string, unknown> | null;
    lesson_refs_json: RawSourceRefJson[];
    assets_json: RawAssetJson[];
    after_lesson_test_json: RawTopicTestJson;
    next_lesson_json: RawNextLessonJson;
    topic_test_json: RawTopicTestJson;
  }>(
    `SELECT
       l.lesson_id,
       l.topic_id,
       t.title AS topic_title,
       NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS topic_learner_title,
       (
         SELECT COUNT(*)::int
         FROM lessons tl
         WHERE tl.content_release_id = l.content_release_id
           AND tl.topic_id = l.topic_id
           AND (
             tl.display_order < l.display_order
             OR (tl.display_order = l.display_order AND tl.lesson_id <= l.lesson_id)
           )
       ) AS lesson_position_in_topic,
       (
         SELECT COUNT(*)::int
         FROM lessons tl
         WHERE tl.content_release_id = l.content_release_id
           AND tl.topic_id = l.topic_id
       ) AS topic_lesson_count,
       l.title,
       l.slug,
       l.display_order,
       l.is_lab,
       l.blueprint_json,
       l.content_sha256,
       -- Read through to_jsonb so pages keep working on a database without migration 0034.
       to_jsonb(l) ->> 'home_exam_id' AS home_exam_id,
       to_jsonb(l) -> 'course_fit_json' AS course_fit_json,
       COALESCE(
         (
           SELECT json_object_agg(ts.task_statement_id, ts.title)
           FROM task_statements ts
           WHERE ts.content_release_id = l.content_release_id
         ),
         '{}'::json
       ) AS task_statement_titles_json,
       COALESCE(
         (
           SELECT json_agg(
             json_build_object(
               'ref_type', sr.ref_type,
               'ref_value', sr.ref_value,
               'scope_constraint', sr.scope_constraint,
               'display_order', sr.display_order
             )
             ORDER BY sr.display_order ASC, sr.ref_value ASC
           )
           FROM source_refs sr
           WHERE sr.content_release_id = l.content_release_id
             AND sr.owner_type = 'lesson'
             AND sr.owner_id = l.lesson_id
         ),
         '[]'::json
       ) AS lesson_refs_json,
       COALESCE(
         (
           SELECT json_agg(
             json_build_object(
               'asset_id', la.asset_id,
               'widget_kind', la.widget_kind,
               'title', la.title,
               'asset_json', la.asset_json,
               'content_sha256', la.content_sha256,
               'display_order', la.display_order,
               'source_refs', COALESCE(
                 (
                   SELECT json_agg(
                     json_build_object(
                       'ref_type', asr.ref_type,
                       'ref_value', asr.ref_value,
                       'scope_constraint', asr.scope_constraint,
                       'display_order', asr.display_order
                     )
                     ORDER BY asr.display_order ASC, asr.ref_value ASC
                   )
                   FROM source_refs asr
                   WHERE asr.content_release_id = la.content_release_id
                     AND asr.owner_type = 'lesson_asset'
                     AND asr.owner_id = la.asset_id
                 ),
                 '[]'::json
               )
             )
             ORDER BY la.display_order ASC, la.asset_id ASC
           )
           FROM lesson_assets la
           WHERE la.content_release_id = l.content_release_id
             AND la.lesson_id = l.lesson_id
         ),
         '[]'::json
       ) AS assets_json,
       (
         SELECT json_build_object(
           'form_id', ranked.form_id,
           'form_role', ranked.form_role,
           'test_number', ranked.test_number,
           'total_tests_in_topic', ranked.total_tests_in_topic
         )
         FROM (
           SELECT
             af.form_id,
             af.form_role,
             to_jsonb(af) ->> 'after_lesson_id' AS after_lesson_id,
             ROW_NUMBER() OVER (
               ORDER BY
                 CASE
                   WHEN af.form_role = 'mid_topic' THEN 0
                   WHEN af.form_role = 'end_of_topic' THEN 1
                   ELSE 2
                 END ASC,
                 af.display_order ASC,
                 af.stable_form_id ASC,
                 af.form_id ASC
             )::int AS test_number,
             COUNT(*) OVER ()::int AS total_tests_in_topic
           FROM assessment_forms af
           WHERE af.content_release_id = l.content_release_id
             AND af.form_kind = 'topic_test'
             AND af.topic_id = l.topic_id
         ) ranked
         WHERE ranked.after_lesson_id = l.lesson_id
         ORDER BY ranked.test_number ASC
         LIMIT 1
       ) AS after_lesson_test_json,
       (
         SELECT json_build_object(
           'lesson_id', nl.lesson_id,
           'title', nl.title,
           'learner_title', NULLIF(BTRIM(nl.blueprint_json->>'learner_title'), '')
         )
         FROM lessons nl
         WHERE nl.content_release_id = l.content_release_id
           AND nl.topic_id = l.topic_id
           AND (
             nl.display_order > l.display_order
             OR (nl.display_order = l.display_order AND nl.lesson_id > l.lesson_id)
           )
         ORDER BY nl.display_order ASC, nl.lesson_id ASC
         LIMIT 1
       ) AS next_lesson_json,
       (
         SELECT json_build_object(
           'form_id', ranked.form_id,
           'form_role', ranked.form_role,
           'test_number', ranked.test_number,
           'total_tests_in_topic', ranked.total_tests_in_topic
         )
         FROM (
           SELECT
             af.form_id,
             af.form_role,
             to_jsonb(af) ->> 'after_lesson_id' AS after_lesson_id,
             ROW_NUMBER() OVER (
               ORDER BY
                 CASE
                   WHEN af.form_role = 'mid_topic' THEN 0
                   WHEN af.form_role = 'end_of_topic' THEN 1
                   ELSE 2
                 END ASC,
                 af.display_order ASC,
                 af.stable_form_id ASC,
                 af.form_id ASC
             )::int AS test_number,
             COUNT(*) OVER ()::int AS total_tests_in_topic
           FROM assessment_forms af
           WHERE af.content_release_id = l.content_release_id
             AND af.form_kind = 'topic_test'
             AND af.topic_id = l.topic_id
         ) ranked
         -- Tests placed after an earlier Lesson are offered there, not at the end of the Topic.
         WHERE ranked.after_lesson_id IS NULL
         ORDER BY CASE WHEN ranked.form_role = 'end_of_topic' THEN 0 ELSE 1 END,
                  ranked.test_number ASC
         LIMIT 1
       ) AS topic_test_json
     FROM lessons l
     LEFT JOIN topics t
       ON t.content_release_id = l.content_release_id
      AND t.topic_id = l.topic_id
     LEFT JOIN exam_domains ed
       ON ed.content_release_id = t.content_release_id
      AND ed.domain_id = t.domain_id
     LEFT JOIN courses c
       ON c.content_release_id = ed.content_release_id
      AND c.course_id = ed.course_id
    WHERE l.content_release_id = $1 AND l.lesson_id = $2`,
    [targetReleaseId, lessonId]
  );

  const lessonRow = lessonRes.rows[0];
  if (!lessonRow) return null;

  const lessonRefs = Array.isArray(lessonRow.lesson_refs_json)
    ? lessonRow.lesson_refs_json
    : [];
  const rawAssets = Array.isArray(lessonRow.assets_json) ? lessonRow.assets_json : [];

  const rawLessonLearnerTitle = lessonRow.blueprint_json?.learner_title;
  const lessonLearnerTitle =
    typeof rawLessonLearnerTitle === 'string' && rawLessonLearnerTitle.trim()
      ? rawLessonLearnerTitle.trim()
      : null;

  const topicTitle = lessonRow.topic_title
    ? formatLearnerTitle(lessonRow.topic_title, lessonRow.topic_learner_title)
    : undefined;
  const lessonPositionInTopic =
    typeof lessonRow.lesson_position_in_topic === 'number' &&
    Number.isInteger(lessonRow.lesson_position_in_topic) &&
    lessonRow.lesson_position_in_topic >= 1
      ? lessonRow.lesson_position_in_topic
      : undefined;
  const topicLessonCount =
    typeof lessonRow.topic_lesson_count === 'number' &&
    Number.isInteger(lessonRow.topic_lesson_count) &&
    lessonRow.topic_lesson_count >= 1
      ? lessonRow.topic_lesson_count
      : undefined;

  let nextStep: LessonNextStepDTO;
  if (lessonRow.after_lesson_test_json && lessonRow.after_lesson_test_json.form_id) {
    const tt = lessonRow.after_lesson_test_json;
    const cleanTitle = formatTopicTestName({
      scope: 'global',
      topicTitle: lessonRow.topic_title,
      topicLearnerTitle: lessonRow.topic_learner_title,
      formRole: tt.form_role,
      testNumber: tt.test_number,
      totalTestsInTopic: tt.total_tests_in_topic,
    });
    nextStep = {
      kind: 'topic_test',
      href: `/topics/${encodeURIComponent(lessonRow.topic_id)}/tests/${encodeURIComponent(tt.form_id)}`,
      label: 'Take the topic test',
      title: cleanTitle,
      formId: tt.form_id,
    };
  } else if (lessonRow.next_lesson_json && lessonRow.next_lesson_json.lesson_id) {
    const cleanTitle = formatLearnerTitle(
      lessonRow.next_lesson_json.title,
      lessonRow.next_lesson_json.learner_title
    );
    nextStep = {
      kind: 'next_lesson',
      href: `/lessons/${encodeURIComponent(lessonRow.next_lesson_json.lesson_id)}`,
      label: 'Next lesson',
      title: cleanTitle,
      lessonId: lessonRow.next_lesson_json.lesson_id,
    };
  } else if (lessonRow.topic_test_json && lessonRow.topic_test_json.form_id) {
    const tt = lessonRow.topic_test_json;
    const cleanTitle = formatTopicTestName({
      scope: 'global',
      topicTitle: lessonRow.topic_title,
      topicLearnerTitle: lessonRow.topic_learner_title,
      formRole: tt.form_role,
      testNumber: tt.test_number,
      totalTestsInTopic: tt.total_tests_in_topic,
    });
    nextStep = {
      kind: 'topic_test',
      href: `/topics/${encodeURIComponent(lessonRow.topic_id)}/tests/${encodeURIComponent(tt.form_id)}`,
      label: 'Take the topic test',
      title: cleanTitle,
      formId: tt.form_id,
    };
  } else {
    nextStep = {
      kind: 'course_home',
      href: '/course',
      label: 'Back to course',
      title: 'Course',
    };
  }

  const taskStatementTitles: Record<string, string> = {};
  if (
    lessonRow.task_statement_titles_json &&
    typeof lessonRow.task_statement_titles_json === 'object' &&
    !Array.isArray(lessonRow.task_statement_titles_json)
  ) {
    for (const [tsId, rawTitle] of Object.entries(lessonRow.task_statement_titles_json)) {
      if (typeof rawTitle === 'string' && rawTitle.trim().length > 0) {
        taskStatementTitles[tsId] = rawTitle.trim();
      }
    }
  }

  const dto: PublicLessonDTO = {
    contentReleaseId: targetReleaseId,
    lessonId: lessonRow.lesson_id,
    topicId: lessonRow.topic_id,
    ...(topicTitle ? { topicTitle } : {}),
    ...(lessonPositionInTopic !== undefined ? { lessonPositionInTopic } : {}),
    ...(topicLessonCount !== undefined ? { topicLessonCount } : {}),
    title: lessonRow.title,
    learnerTitle: lessonLearnerTitle,
    slug: lessonRow.slug,
    displayOrder: lessonRow.display_order,
    isLab: lessonRow.is_lab,
    contentSha256: lessonRow.content_sha256,
    ...(lessonRow.home_exam_id
      ? {
          homeExamId: lessonRow.home_exam_id,
          courseFitJson: lessonRow.course_fit_json ?? null,
        }
      : {}),
    ...(Object.keys(taskStatementTitles).length > 0 ? { taskStatementTitles } : {}),
    blueprint: stripConceptCheckSecrets(lessonRow.blueprint_json),
    sourceRefs: lessonRefs.map((r) => ({
      refType: r.ref_type,
      refValue: r.ref_value,
      scopeConstraint: r.scope_constraint,
      displayOrder: r.display_order,
    })),
    widgetAssets: rawAssets
      .filter((a) => {
        const twinOf = a.asset_json?.twin_of_asset_id;
        return typeof twinOf !== 'string' || twinOf.trim().length === 0;
      })
      .map((a) => ({
      assetId: a.asset_id,
      widgetKind: a.widget_kind,
      title: a.title,
      contentSha256: a.content_sha256,
      displayOrder: a.display_order,
      // A lab's table of results stays on the server. The surface state holds what is on screen.
      asset: isLabWidgetKind(a.widget_kind)
        ? { asset_id: a.asset_id, widget_kind: a.widget_kind, title: a.title }
        : stripConceptCheckSecrets(a.asset_json),
      sourceRefs: (Array.isArray(a.source_refs) ? a.source_refs : []).map((r) => ({
        refType: r.ref_type,
        refValue: r.ref_value,
        scopeConstraint: r.scope_constraint,
        displayOrder: r.display_order,
      })),
    })),
    nextStep,
  };

  assertNoSecretFields(dto, 'getPublicLesson');
  if (poolHandle) {
    setBoundedCacheEntry(
      getPoolScopedMap(publicLessonPoolCache, poolHandle),
      `${targetReleaseId}\0${lessonId}`,
      structuredClone(dto)
    );
  }
  return dto;
}

/**
 * Returns immutable out-of-scope rules for a published `(content_release_id, exam_id)` pair.
 * Joins `content_releases` so `content_releases.exam_id = $2` strictly scopes the release
 * whenever `examId` is supplied, memoized per Pool instance by `(releaseId, examId)` (ADR-0004).
 */
export async function getReleaseOutOfScopeRules(
  db: DbQueryable,
  releaseId: string,
  examId?: ExamCode | string
): Promise<ReleaseOutOfScopeRuleDTO[]> {
  const normalizedExamId = examId !== undefined ? normalizeExamCode(examId) : null;
  const cacheKey = `${releaseId}\0${normalizedExamId ?? '*'}`;
  const poolHandle = isPoolInstance(db) ? db : null;
  if (poolHandle) {
    const cached = outOfScopeRulesPoolCache.get(poolHandle)?.get(cacheKey);
    if (cached) {
      return structuredClone(cached);
    }
  }

  const res = await db.query<{
    out_of_scope_rules_json: Array<Record<string, unknown>> | null;
  }>(
    `SELECT c.out_of_scope_rules_json
       FROM courses c
       JOIN content_releases cr
         ON cr.id = c.content_release_id
      WHERE c.content_release_id = $1
        AND ($2::text IS NULL OR cr.exam_id = $2)
      LIMIT 1`,
    [releaseId, normalizedExamId]
  );
  if (res.rows.length === 0) return [];
  const rawRules = res.rows[0]?.out_of_scope_rules_json;
  const rules: ReleaseOutOfScopeRuleDTO[] = Array.isArray(rawRules)
    ? rawRules.map((raw) => ({
        ruleId: String(raw.rule_id ?? ''),
        title: String(raw.title ?? ''),
        sectionRef:
          typeof raw.section_ref === 'string'
            ? raw.section_ref
            : raw.section_ref === null || raw.section_ref === undefined
              ? ''
              : String(raw.section_ref),
        description: String(raw.description ?? ''),
        redirectConcept: String(raw.redirect_concept ?? ''),
        keywords: Array.isArray(raw.keywords) ? raw.keywords.map(String) : [],
      }))
    : [];

  if (poolHandle) {
    setBoundedCacheEntry(
      getPoolScopedMap(outOfScopeRulesPoolCache, poolHandle),
      cacheKey,
      structuredClone(rules)
    );
  }
  return rules;
}

/**
 * Returns immutable ordered Lesson metadata for a published `content_release_id`
 * (used by Debrief recommended lesson triage). Memoized per Pool instance (ADR-0004).
 */
export async function getReleaseLessonsSummary(
  db: DbQueryable,
  releaseId: string
): Promise<ReleaseLessonSummaryRow[]> {
  const poolHandle = isPoolInstance(db) ? db : null;
  if (poolHandle) {
    const cached = releaseLessonsPoolCache.get(poolHandle)?.get(releaseId);
    if (cached) {
      return structuredClone(cached);
    }
  }

  const res = await db.query<ReleaseLessonSummaryRow>(
    `SELECT l.lesson_id, l.topic_id, l.title,
            NULLIF(BTRIM(l.blueprint_json->>'learner_title'), '') AS learner_title,
            l.is_lab, l.display_order
       FROM lessons l
       JOIN topics t
         ON t.content_release_id = l.content_release_id
        AND t.topic_id = l.topic_id
      WHERE l.content_release_id = $1
      ORDER BY t.display_order ASC, l.display_order ASC, l.lesson_id ASC`,
    [releaseId]
  );
  if (res.rows.length > 0 && poolHandle) {
    setBoundedCacheEntry(
      getPoolScopedMap(releaseLessonsPoolCache, poolHandle),
      releaseId,
      structuredClone(res.rows)
    );
  }
  return res.rows;
}

/**
 * Returns a public Topic Test or Mock Exam form with Scenarios, items, and opaque options.
 * Strictly NEVER queries item_keys, correct_option_id, per-option rationales,
 * explanation_summary, distractor_flaw_type, or grading source references.
 */
export async function getPublicAssessmentForm(
  db: DbQueryable,
  formId: string,
  releaseId?: string
): Promise<PublicAssessmentFormDTO | null> {
  const targetReleaseId = await resolveTargetReleaseId(db, releaseId);
  if (!targetReleaseId) return null;

  const formRes = await db.query<{
    form_id: string;
    stable_form_id: string;
    form_kind: 'topic_test' | 'mock_exam';
    form_role: 'end_of_topic' | 'mid_topic' | 'mock';
    topic_id: string | null;
    after_lesson_id: string | null;
    title: string;
    slug: string;
    time_limit_seconds: number | null;
    display_order: number;
    description: string;
  }>(
    `SELECT
       form_id, stable_form_id, form_kind, form_role, topic_id,
       to_jsonb(assessment_forms) ->> 'after_lesson_id' AS after_lesson_id,
       title, slug, time_limit_seconds, display_order, description
     FROM assessment_forms
    WHERE content_release_id = $1 AND form_id = $2`,
    [targetReleaseId, formId]
  );

  const formRow = formRes.rows[0];
  if (!formRow) return null;

  const queryScenarios = () =>
    db.query<{
      scenario_id: string;
      archetype: ScenarioArchetype;
      title: string;
      body_markdown: string;
      artifacts_json: Array<Record<string, unknown>>;
      display_order: number;
    }>(
      `SELECT scenario_id, archetype, title, body_markdown, artifacts_json, display_order
         FROM scenarios
        WHERE content_release_id = $1 AND form_id = $2
        ORDER BY display_order ASC, scenario_id ASC`,
      [targetReleaseId, formId]
    );
  const queryItems = () =>
    db.query<{
      item_id: string;
      content_version: number;
      item_kind: 'topic_test' | 'mock_exam';
      slot_id: string | null;
      scenario_id: string | null;
      primary_task_statement_id: string;
      secondary_task_statement_ids: string[];
      difficulty: ItemDifficulty;
      stem_markdown: string;
      display_order: number;
    }>(
      `SELECT
         i.item_id,
         i.content_version,
         i.item_kind,
         i.slot_id,
         fi.scenario_id,
         i.primary_task_statement_id,
         i.secondary_task_statement_ids,
         i.difficulty,
         i.stem_markdown,
         fi.display_order
       FROM form_items fi
       JOIN items i
         ON i.content_release_id = fi.content_release_id
        AND i.item_id = fi.item_id
      WHERE fi.content_release_id = $1
        AND fi.form_id = $2
        AND i.status = 'active'
      ORDER BY fi.display_order ASC, i.item_id ASC`,
      [targetReleaseId, formId]
    );

  // Only run parallel queries on a Pool; execute sequentially on a transactional PoolClient.
  let scenariosRes: Awaited<ReturnType<typeof queryScenarios>>;
  let itemsRes: Awaited<ReturnType<typeof queryItems>>;
  if (isPoolInstance(db)) {
    [scenariosRes, itemsRes] = await Promise.all([queryScenarios(), queryItems()]);
  } else {
    scenariosRes = await queryScenarios();
    itemsRes = await queryItems();
  }

  const itemIds = itemsRes.rows.map((row) => row.item_id);
  const optionsByItemId = new Map<string, PublicAssessmentOptionDTO[]>();

  if (itemIds.length > 0) {
    // Explicitly select ONLY public option columns — NEVER distractor_flaw_type!
    const optionsRes = await db.query<{
      item_id: string;
      option_id: string;
      text_markdown: string;
      display_order: number;
    }>(
      `SELECT item_id, option_id, text_markdown, display_order
         FROM item_options
        WHERE content_release_id = $1
          AND item_id = ANY($2::text[])
        ORDER BY item_id ASC, display_order ASC, option_id ASC`,
      [targetReleaseId, itemIds]
    );

    for (const opt of optionsRes.rows) {
      const list = optionsByItemId.get(opt.item_id) ?? [];
      list.push({
        optionId: opt.option_id,
        textMarkdown: opt.text_markdown,
        displayOrder: opt.display_order,
      });
      optionsByItemId.set(opt.item_id, list);
    }
  }

  const dto: PublicAssessmentFormDTO = {
    contentReleaseId: targetReleaseId,
    formId: formRow.form_id,
    stableFormId: formRow.stable_form_id,
    formKind: formRow.form_kind,
    formRole: formRow.form_role,
    topicId: formRow.topic_id,
    afterLessonId: formRow.after_lesson_id ?? null,
    title: formRow.title,
    slug: formRow.slug,
    timeLimitSeconds: formRow.time_limit_seconds,
    displayOrder: formRow.display_order,
    description: formRow.description,
    scenarios: scenariosRes.rows.map((s) => ({
      scenarioId: s.scenario_id,
      archetype: s.archetype,
      title: s.title,
      bodyMarkdown: s.body_markdown,
      artifacts: s.artifacts_json,
      displayOrder: s.display_order,
    })),
    items: itemsRes.rows.map((i) => ({
      itemId: i.item_id,
      contentVersion: i.content_version,
      itemKind: i.item_kind,
      slotId: i.slot_id,
      scenarioId: i.scenario_id,
      primaryTaskStatementId: i.primary_task_statement_id,
      secondaryTaskStatementIds: i.secondary_task_statement_ids,
      difficulty: i.difficulty,
      stemMarkdown: i.stem_markdown,
      displayOrder: i.display_order,
      options: optionsByItemId.get(i.item_id) ?? [],
    })),
  };

  assertNoSecretFields(dto, 'getPublicAssessmentForm');
  return dto;
}

function isUndefinedTableError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === '42P01'
  );
}

/**
 * Returns the public list of Exam Guide v1.2 vs. Today's Docs differences for the active
 * or pinned content release, ordered by display_order.
 * Strictly NEVER queries or exposes `item_guide_differences`.
 */
export async function getGuideDifferences(
  db: DbQueryable,
  releaseId?: string
): Promise<GuideDifferenceDTO[]> {
  const poolHandle = isPoolInstance(db) ? db : null;
  if (releaseId && poolHandle) {
    const cached = guideDifferencesPoolCache.get(poolHandle)?.get(releaseId);
    if (cached) return structuredClone(cached);
  }

  const targetReleaseId = releaseId ?? (await resolveTargetReleaseId(db, undefined));
  if (!targetReleaseId) return [];

  if (!releaseId && poolHandle) {
    const cached = guideDifferencesPoolCache.get(poolHandle)?.get(targetReleaseId);
    if (cached) return structuredClone(cached);
  }

  let rows: Array<{
    diff_id: string;
    domain_id: string;
    exam_objective: string;
    situation: string;
    exam_guide_says: string;
    today_says: string;
    lesson_id: string;
    lesson_title: string;
    beat_id: string;
    step_number: number;
    doc_title: string;
    doc_url: string;
    doc_slug: string;
    checked_date: string;
    display_order: number;
  }>;
  try {
    const res = await db.query<{
      diff_id: string;
      domain_id: string;
      exam_objective: string;
      situation: string;
      exam_guide_says: string;
      today_says: string;
      lesson_id: string;
      lesson_title: string;
      beat_id: string;
      step_number: number;
      doc_title: string;
      doc_url: string;
      doc_slug: string;
      checked_date: string;
      display_order: number;
    }>(
      `SELECT diff_id, domain_id, exam_objective,
              situation, exam_guide_says, today_says,
              lesson_id, lesson_title, beat_id, step_number,
              doc_title, doc_url, doc_slug,
              to_char(checked_date, 'YYYY-MM-DD') AS checked_date,
              display_order
         FROM guide_differences
        WHERE content_release_id = $1
        ORDER BY display_order ASC, diff_id ASC`,
      [targetReleaseId]
    );
    rows = res.rows;
  } catch (err) {
    if (isUndefinedTableError(err)) return [];
    throw err;
  }

  const dtos: GuideDifferenceDTO[] = rows.map((r) => ({
    diffId: r.diff_id,
    domainId: r.domain_id,
    examObjective: r.exam_objective,
    situation: r.situation,
    examGuideSays: r.exam_guide_says,
    todaySays: r.today_says,
    lessonId: r.lesson_id,
    lessonTitle: r.lesson_title,
    beatId: r.beat_id,
    stepNumber: Number(r.step_number),
    docTitle: r.doc_title,
    docUrl: r.doc_url,
    docSlug: r.doc_slug,
    checkedDate: r.checked_date,
    displayOrder: Number(r.display_order),
  }));

  assertNoSecretFields(dtos, 'getGuideDifferences');
  if (poolHandle) {
    setBoundedCacheEntry(
      getPoolScopedMap(guideDifferencesPoolCache, poolHandle),
      targetReleaseId,
      structuredClone(dtos)
    );
  }
  return dtos;
}

/**
 * Returns the public Guide Differences taught by a specific Lesson (`lesson_id`).
 */
export async function getGuideDifferencesForLesson(
  db: DbQueryable,
  lessonId: string,
  releaseId?: string
): Promise<GuideDifferenceDTO[]> {
  const all = await getGuideDifferences(db, releaseId);
  return all.filter((d) => d.lessonId === lessonId);
}

/**
 * Returns the public alphabetized Exam Words list (#188) for the active or pinned release.
 */
export async function getExamWords(
  db: DbQueryable,
  releaseId?: string
): Promise<ExamWordDTO[]> {
  const poolHandle = isPoolInstance(db) ? db : null;
  if (releaseId && poolHandle) {
    const cached = examWordsPoolCache.get(poolHandle)?.get(releaseId);
    if (cached) return structuredClone(cached);
  }

  const targetReleaseId = releaseId ?? (await resolveTargetReleaseId(db, undefined));
  if (!targetReleaseId) return [];

  if (!releaseId && poolHandle) {
    const cached = examWordsPoolCache.get(poolHandle)?.get(targetReleaseId);
    if (cached) return structuredClone(cached);
  }

  let rows: Array<{
    word_id: string;
    word: string;
    plain_sentence: string;
    web_dev_comparison: string | null;
    lesson_id: string;
    lesson_title: string;
    beat_id: string;
    step_number: number;
    doc_url: string;
    display_order: number;
  }>;
  try {
    const res = await db.query<{
      word_id: string;
      word: string;
      plain_sentence: string;
      web_dev_comparison: string | null;
      lesson_id: string;
      lesson_title: string;
      beat_id: string;
      step_number: number;
      doc_url: string;
      display_order: number;
    }>(
      `SELECT word_id, word, plain_sentence, web_dev_comparison,
              lesson_id, lesson_title, beat_id, step_number, doc_url, display_order
         FROM exam_words
        WHERE content_release_id = $1
        ORDER BY display_order ASC, word_id ASC`,
      [targetReleaseId]
    );
    rows = res.rows;
  } catch (err) {
    if (isUndefinedTableError(err)) return [];
    throw err;
  }

  const dtos: ExamWordDTO[] = rows.map((r) => ({
    wordId: r.word_id,
    word: r.word,
    plainSentence: r.plain_sentence,
    webDevComparison: r.web_dev_comparison ?? null,
    lessonId: r.lesson_id,
    lessonTitle: r.lesson_title,
    beatId: r.beat_id,
    stepNumber: Number(r.step_number),
    docUrl: r.doc_url,
    displayOrder: Number(r.display_order),
  }));

  assertNoSecretFields(dtos, 'getExamWords');
  if (poolHandle) {
    setBoundedCacheEntry(
      getPoolScopedMap(examWordsPoolCache, poolHandle),
      targetReleaseId,
      structuredClone(dtos)
    );
  }
  return dtos;
}
