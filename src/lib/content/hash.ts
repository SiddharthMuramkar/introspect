import crypto from 'node:crypto';

/**
 * Recursively produces a JSON-canonical structure with lexicographically sorted
 * object keys and undefined object properties omitted.
 */
export function canonicalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Cannot canonically serialize non-finite number: ${String(value)}`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalizeValue(item)));
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      out[k] = canonicalizeValue(v);
    }
    return out;
  }
  throw new Error(`Unsupported value type in canonicalization: ${typeof value}`);
}

export function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function computeCanonicalSha256(value: unknown): string {
  return crypto.createHash('sha256').update(canonicalStringify(value), 'utf8').digest('hex');
}

export function computeWidgetAssetSha256(asset: Record<string, unknown>): string {
  return computeCanonicalSha256(asset);
}

/**
 * Computes the deterministic SHA-256 over a Lesson blueprint combined with all of its
 * referenced Interactive Widget assets (sorted by asset_id). Editing either the Lesson
 * or any referenced widget asset changes this hash and invalidates stale approvals (ADR-0004).
 */
export function computeLessonBundleSha256<
  TAsset extends { asset_id: string },
>(lesson: Record<string, unknown>, referencedAssets: ReadonlyArray<TAsset>): string {
  const sortedAssets = [...referencedAssets].sort((a, b) =>
    a.asset_id < b.asset_id ? -1 : a.asset_id > b.asset_id ? 1 : 0
  );
  return computeCanonicalSha256({
    lesson,
    widget_assets: sortedAssets,
  });
}

export function computeItemContentSha256(item: Record<string, unknown>): string {
  return computeCanonicalSha256(item);
}

export interface ReleaseHashGuideDifferenceInput {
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
}

export interface ReleaseHashExamWordInput {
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
}

export interface ReleaseHashQuestionDifferenceInput {
  item_id: string;
  diff_id: string;
}

export interface ReleaseHashInput {
  version_label: string;
  syllabus: unknown;
  lessons: ReadonlyArray<{
    lesson_id: string;
    content_sha256: string;
    lesson: unknown;
    assets: ReadonlyArray<{ asset_id: string; content_sha256: string; asset: unknown }>;
  }>;
  topic_tests: ReadonlyArray<{ form_id: string; data: unknown }>;
  mock_exams: ReadonlyArray<{ form_id: string; data: unknown }>;
  approvals: ReadonlyArray<{ target_type: string; target_id: string; data: unknown }>;
  blind_solve_reviews?: ReadonlyArray<{
    item_id: string;
    reviewer: string;
    solved_at: string;
    [key: string]: unknown;
  }>;
  guide_differences?: ReadonlyArray<ReleaseHashGuideDifferenceInput>;
  exam_words?: ReadonlyArray<ReleaseHashExamWordInput>;
  question_differences?: ReadonlyArray<ReleaseHashQuestionDifferenceInput>;
  /** Shared Lesson entries (normalized, sorted by lesson_id); omitted when absent so ccar-f stays untouched. */
  shared_lessons?: ReadonlyArray<{ lesson_id: string }>;
  /** Canonical ID-only map (`<lesson_id>:<entry_id>` -> sorted active Topic Test item IDs); omitted when absent. */
  shared_lesson_exam_answers?: Readonly<Record<string, readonly string[]>>;
}

function stripLearnerLabelsFromSyllabus(syllabus: unknown): unknown {
  if (!syllabus || typeof syllabus !== 'object' || Array.isArray(syllabus)) {
    return syllabus;
  }
  const rec = syllabus as Record<string, unknown>;
  if (!Array.isArray(rec.task_statements)) {
    return syllabus;
  }
  const hasAnyLearnerLabel = rec.task_statements.some(
    (ts) => ts && typeof ts === 'object' && !Array.isArray(ts) && 'learner_label' in ts
  );
  if (!hasAnyLearnerLabel) {
    return syllabus;
  }
  return {
    ...rec,
    task_statements: rec.task_statements.map((ts) => {
      if (!ts || typeof ts !== 'object' || Array.isArray(ts) || !('learner_label' in ts)) {
        return ts;
      }
      const { learner_label: _ignored, ...rest } = ts as Record<string, unknown>;
      return rest;
    }),
  };
}

/**
 * Computes the deterministic release manifest_hash across all validated Course,
 * Lesson/asset, assessment, and approval content (excluding deployment-specific
 * pinecone_namespace so the same content release can pair cleanly via release_pairs,
 * and excluding task_statements[].learner_label so #207's learner-facing label column
 * sits outside manifest_hash while ccar-f stays byte-identical).
 */
export function computeReleaseManifestHash(input: ReleaseHashInput): string {
  const sortedLessons = [...input.lessons]
    .sort((a, b) => (a.lesson_id < b.lesson_id ? -1 : a.lesson_id > b.lesson_id ? 1 : 0))
    .map((entry) => ({
      lesson_id: entry.lesson_id,
      content_sha256: entry.content_sha256,
      lesson: entry.lesson,
      assets: [...entry.assets].sort((a, b) =>
        a.asset_id < b.asset_id ? -1 : a.asset_id > b.asset_id ? 1 : 0
      ),
    }));

  const sortedTopicTests = [...input.topic_tests].sort((a, b) =>
    a.form_id < b.form_id ? -1 : a.form_id > b.form_id ? 1 : 0
  );

  const sortedMockExams = [...input.mock_exams].sort((a, b) =>
    a.form_id < b.form_id ? -1 : a.form_id > b.form_id ? 1 : 0
  );

  const sortedApprovals = [...input.approvals].sort((a, b) => {
    const ka = `${a.target_type}:${a.target_id}`;
    const kb = `${b.target_type}:${b.target_id}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  const sortedBlindSolveReviews = [...(input.blind_solve_reviews ?? [])].sort((a, b) => {
    const ka = `${a.item_id}:${a.reviewer}:${a.solved_at}`;
    const kb = `${b.item_id}:${b.reviewer}:${b.solved_at}`;
    if (ka !== kb) return ka < kb ? -1 : 1;
    const sa = canonicalStringify(a);
    const sb = canonicalStringify(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });

  const sortedGuideDifferences = [...(input.guide_differences ?? [])].sort((a, b) =>
    a.display_order !== b.display_order
      ? a.display_order - b.display_order
      : a.diff_id < b.diff_id
        ? -1
        : a.diff_id > b.diff_id
          ? 1
          : 0
  );

  const sortedExamWords = [...(input.exam_words ?? [])].sort((a, b) =>
    a.display_order !== b.display_order
      ? a.display_order - b.display_order
      : a.word_id < b.word_id
        ? -1
        : a.word_id > b.word_id
          ? 1
          : 0
  );

  const sortedQuestionDifferences = [...(input.question_differences ?? [])].sort((a, b) =>
    a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0
  );

  const sortedSharedLessons = [...(input.shared_lessons ?? [])].sort((a, b) =>
    a.lesson_id < b.lesson_id ? -1 : a.lesson_id > b.lesson_id ? 1 : 0
  );

  let sortedSharedLessonExamAnswers: Record<string, string[]> | undefined;
  if (input.shared_lesson_exam_answers) {
    const keys = Object.keys(input.shared_lesson_exam_answers).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    if (keys.length > 0) {
      sortedSharedLessonExamAnswers = {};
      for (const key of keys) {
        sortedSharedLessonExamAnswers[key] = [
          ...new Set(input.shared_lesson_exam_answers[key]),
        ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      }
    }
  }

  return computeCanonicalSha256({
    version_label: input.version_label,
    syllabus: stripLearnerLabelsFromSyllabus(input.syllabus),
    lessons: sortedLessons,
    topic_tests: sortedTopicTests,
    mock_exams: sortedMockExams,
    approvals: sortedApprovals,
    ...(sortedBlindSolveReviews.length > 0
      ? { blind_solve_reviews: sortedBlindSolveReviews }
      : {}),
    ...(sortedGuideDifferences.length > 0
      ? { guide_differences: sortedGuideDifferences }
      : {}),
    ...(sortedExamWords.length > 0 ? { exam_words: sortedExamWords } : {}),
    ...(sortedQuestionDifferences.length > 0
      ? { question_differences: sortedQuestionDifferences }
      : {}),
    ...(sortedSharedLessons.length > 0 ? { shared_lessons: sortedSharedLessons } : {}),
    ...(sortedSharedLessonExamAnswers
      ? { shared_lesson_exam_answers: sortedSharedLessonExamAnswers }
      : {}),
  });
}
