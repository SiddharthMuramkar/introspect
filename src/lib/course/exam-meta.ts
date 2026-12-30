import type { Pool } from 'pg';
import {
  getDefaultCcarFContract,
  getExamContract,
  hasExamContract,
  listRegisteredExamContracts,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import {
  isPoolInstance,
  registerImmutableReleaseCacheClearer,
  type CourseOutlineDTO,
  type DbQueryable,
} from '@/lib/content/projections';
import { isNeonOutageError } from '@/lib/limits/degradation';

export interface CourseReleaseExamMeta {
  readonly examCode: ExamCode;
  readonly examGuideVersion: string | null;
  readonly topicStudyOrder: readonly string[] | null;
}

const releaseExamMetaCacheByPool = new WeakMap<Pool, Map<string, CourseReleaseExamMeta>>();

registerImmutableReleaseCacheClearer((pool) => {
  releaseExamMetaCacheByPool.delete(pool);
});

function getReleaseMetaCache(pool: Pool): Map<string, CourseReleaseExamMeta> {
  let cache = releaseExamMetaCacheByPool.get(pool);
  if (!cache) {
    cache = new Map();
    releaseExamMetaCacheByPool.set(pool, cache);
  }
  return cache;
}

export function normalizeGuideVersionString(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^v/i, '');
  return trimmed.length > 0 ? trimmed : null;
}

export function parseTopicStudyOrder(raw: unknown): readonly string[] | null {
  let value: unknown = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.length > 0 ? out : null;
}

export function safeNormalizeExamCode(raw: string | null | undefined): ExamCode | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  try {
    return normalizeExamCode(raw);
  } catch {
    return null;
  }
}

export function resolveExamCodeFromOutline(
  outline: CourseOutlineDTO | null | undefined
): ExamCode | null {
  return safeNormalizeExamCode(outline?.course?.examCode);
}

/**
 * Resolves the server-only Exam contract for `(examCode, examGuideVersion)` when registered
 * in the active environment (falling back to the registered contract for `examCode` if the
 * version is omitted or unrecognized).
 */
export function resolveExamContractForCourse(
  examCode: ExamCode,
  examGuideVersion?: string | null
): ExamContract | null {
  const normalizedVersion = normalizeGuideVersionString(examGuideVersion);
  if (normalizedVersion && hasExamContract(examCode, normalizedVersion)) {
    return getExamContract(examCode, normalizedVersion);
  }
  const byCode = listRegisteredExamContracts().find((c) => c.examCode === examCode);
  if (byCode) {
    return byCode;
  }
  if (examCode === 'ccar-f') {
    return getDefaultCcarFContract();
  }
  return null;
}

/**
 * Loads immutable `(examCode, examGuideVersion, topicStudyOrder)` metadata for a published
 * `content_release_id` directly from `content_releases` + `courses.metadata_json` without
 * mutating `projections.ts`. Cached immutably per `(Pool, releaseId)` and cleared alongside
 * projection caches in tests.
 */
export async function loadCourseReleaseExamMeta(
  db: DbQueryable,
  releaseId: string | null | undefined
): Promise<CourseReleaseExamMeta | null> {
  if (!releaseId) return null;

  if (isPoolInstance(db)) {
    const cached = getReleaseMetaCache(db).get(releaseId);
    if (cached) {
      return {
        examCode: cached.examCode,
        examGuideVersion: cached.examGuideVersion,
        topicStudyOrder: cached.topicStudyOrder ? [...cached.topicStudyOrder] : null,
      };
    }
  }

  let res: {
    rows: Array<{
      exam_id: string | null;
      exam_code: string | null;
      exam_guide_version: string | null;
      topic_study_order_json: unknown;
    }>;
  };
  try {
    res = await db.query(
      `SELECT cr.exam_id,
              c.exam_code,
              c.exam_guide_version,
              (c.metadata_json -> 'topic_study_order') AS topic_study_order_json
         FROM content_releases cr
         LEFT JOIN courses c ON c.content_release_id = cr.id
        WHERE cr.id = $1
        LIMIT 1`,
      [releaseId]
    );
  } catch (err) {
    if (isNeonOutageError(err)) throw err;
    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    if (pgCode === '42P01' || pgCode === '42703') {
      return null;
    }
    throw err;
  }

  const row = res?.rows?.[0];
  if (!row) return null;

  const rawExamId =
    typeof row.exam_id === 'string' && row.exam_id.trim().length > 0
      ? row.exam_id
      : typeof row.exam_code === 'string' && row.exam_code.trim().length > 0
        ? row.exam_code
        : null;
  const examCode: ExamCode = rawExamId ? normalizeExamCode(rawExamId) : 'ccar-f';
  const examGuideVersion = normalizeGuideVersionString(row.exam_guide_version);
  const topicStudyOrder = parseTopicStudyOrder(row.topic_study_order_json);

  const meta: CourseReleaseExamMeta = {
    examCode,
    examGuideVersion,
    topicStudyOrder,
  };

  if (isPoolInstance(db)) {
    getReleaseMetaCache(db).set(releaseId, {
      examCode: meta.examCode,
      examGuideVersion: meta.examGuideVersion,
      topicStudyOrder: meta.topicStudyOrder ? [...meta.topicStudyOrder] : null,
    });
  }

  return meta;
}
