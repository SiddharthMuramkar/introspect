export type QaGateMode = 'warning' | 'blocker';

/**
 * The 7 Lesson question sets matching the Lesson content tickets (#113–#119).
 */
export const LESSON_SET_IDS = [
  'lessons_1_1_1_2',
  'lessons_1_3_1_4',
  'lessons_d2',
  'lessons_3_1_3_2',
  'lessons_3_3_3_4',
  'lessons_d4',
  'lessons_d5',
] as const;

export type LessonSetId = (typeof LESSON_SET_IDS)[number];

export const LESSON_SET_LABELS: Readonly<Record<LessonSetId, string>> = {
  lessons_1_1_1_2: 'Topics 1.1–1.2',
  lessons_1_3_1_4: 'Topics 1.3–1.4',
  lessons_d2: 'Domain 2',
  lessons_3_1_3_2: 'Topics 3.1–3.2',
  lessons_3_3_3_4: 'Topics 3.3–3.4',
  lessons_d4: 'Domain 4',
  lessons_d5: 'Domain 5',
};

export const LESSON_SET_TOPIC_IDS: Readonly<Record<LessonSetId, readonly string[]>> = {
  lessons_1_1_1_2: ['topic-1-1', 'topic-1-2'],
  lessons_1_3_1_4: ['topic-1-3', 'topic-1-4'],
  lessons_d2: ['topic-2-1', 'topic-2-2', 'topic-2-3', 'topic-2-4'],
  lessons_3_1_3_2: ['topic-3-1', 'topic-3-2'],
  lessons_3_3_3_4: ['topic-3-3', 'topic-3-4'],
  lessons_d4: ['topic-4-1', 'topic-4-2', 'topic-4-3', 'topic-4-4'],
  lessons_d5: ['topic-5-1', 'topic-5-2', 'topic-5-3'],
};

const TOPIC_TO_LESSON_SET: ReadonlyMap<string, LessonSetId> = new Map(
  LESSON_SET_IDS.flatMap((setId) =>
    LESSON_SET_TOPIC_IDS[setId].map((topicId) => [topicId, setId] as const)
  )
);

export function resolveLessonSetIdForTopic(topicId: string): LessonSetId | null {
  return TOPIC_TO_LESSON_SET.get(topicId.trim()) ?? null;
}

/**
 * All 22 canonical Topic Test form_ids across Domains 1–5.
 */
export const TOPIC_TEST_FORM_IDS = [
  'tt-1-1-end',
  'tt-1-2-mid',
  'tt-1-2-end',
  'tt-1-3-end',
  'tt-1-4-end',
  'tt-2-1-end',
  'tt-2-2-end',
  'tt-2-3-end',
  'tt-2-4-end',
  'tt-3-1-mid',
  'tt-3-1-end',
  'tt-3-2-end',
  'tt-3-3-end',
  'tt-3-4-end',
  'tt-4-1-end',
  'tt-4-2-mid',
  'tt-4-2-end',
  'tt-4-3-end',
  'tt-4-4-end',
  'tt-5-1-end',
  'tt-5-2-end',
  'tt-5-3-end',
] as const;

export type TopicTestFormId = (typeof TOPIC_TEST_FORM_IDS)[number];

/**
 * All 4 canonical Mock Exam form_ids.
 */
export const MOCK_EXAM_FORM_IDS = [
  'mock-exam-1',
  'mock-exam-2',
  'mock-exam-3',
  'mock-exam-4',
] as const;

export type MockExamFormId = (typeof MOCK_EXAM_FORM_IDS)[number];

/** Totals across every question of one kind. */
export const BANK_TOTAL_IDS = ['all_topic_tests', 'all_mock_exams', 'all_lesson_questions'] as const;

export type BankTotalId = (typeof BANK_TOTAL_IDS)[number];

export type GuessingCheckGateKey = LessonSetId | TopicTestFormId | MockExamFormId | BankTotalId;
export type TeachingStepGateKey = TopicTestFormId | MockExamFormId;

/**
 * Gate mode of each set in the blind guessing checks (#104). Every set is a blocker. When a mode
 * applies, and when it only warns, is decided in `resolveReleaseGateMode`.
 */
export const GUESSING_CHECK_MODE: Readonly<Record<GuessingCheckGateKey, QaGateMode>> = {
  // 7 Lesson sets (#113–#119)
  lessons_1_1_1_2: 'blocker',
  lessons_1_3_1_4: 'blocker',
  lessons_d2: 'blocker',
  lessons_3_1_3_2: 'blocker',
  lessons_3_3_3_4: 'blocker',
  lessons_d4: 'blocker',
  lessons_d5: 'blocker',
  // 22 Topic Tests (#120–#124)
  'tt-1-1-end': 'blocker',
  'tt-1-2-mid': 'blocker',
  'tt-1-2-end': 'blocker',
  'tt-1-3-end': 'blocker',
  'tt-1-4-end': 'blocker',
  'tt-2-1-end': 'blocker',
  'tt-2-2-end': 'blocker',
  'tt-2-3-end': 'blocker',
  'tt-2-4-end': 'blocker',
  'tt-3-1-mid': 'blocker',
  'tt-3-1-end': 'blocker',
  'tt-3-2-end': 'blocker',
  'tt-3-3-end': 'blocker',
  'tt-3-4-end': 'blocker',
  'tt-4-1-end': 'blocker',
  'tt-4-2-mid': 'blocker',
  'tt-4-2-end': 'blocker',
  'tt-4-3-end': 'blocker',
  'tt-4-4-end': 'blocker',
  'tt-5-1-end': 'blocker',
  'tt-5-2-end': 'blocker',
  'tt-5-3-end': 'blocker',
  // 4 Mock Exams (#125–#128)
  'mock-exam-1': 'blocker',
  'mock-exam-2': 'blocker',
  'mock-exam-3': 'blocker',
  'mock-exam-4': 'blocker',
  // Totals
  all_topic_tests: 'blocker',
  all_mock_exams: 'blocker',
  all_lesson_questions: 'blocker',
};

/**
 * Gate mode of each form for graded questions without a teaching-step link (#110). Every form is a
 * blocker. A broken link is always a blocker, whatever this says.
 */
export const TEACHING_STEP_CHECK_MODE: Readonly<Record<TeachingStepGateKey, QaGateMode>> = {
  // 22 Topic Tests
  'tt-1-1-end': 'blocker',
  'tt-1-2-mid': 'blocker',
  'tt-1-2-end': 'blocker',
  'tt-1-3-end': 'blocker',
  'tt-1-4-end': 'blocker',
  'tt-2-1-end': 'blocker',
  'tt-2-2-end': 'blocker',
  'tt-2-3-end': 'blocker',
  'tt-2-4-end': 'blocker',
  'tt-3-1-mid': 'blocker',
  'tt-3-1-end': 'blocker',
  'tt-3-2-end': 'blocker',
  'tt-3-3-end': 'blocker',
  'tt-3-4-end': 'blocker',
  'tt-4-1-end': 'blocker',
  'tt-4-2-mid': 'blocker',
  'tt-4-2-end': 'blocker',
  'tt-4-3-end': 'blocker',
  'tt-4-4-end': 'blocker',
  'tt-5-1-end': 'blocker',
  'tt-5-2-end': 'blocker',
  'tt-5-3-end': 'blocker',
  // 4 Mock Exams
  'mock-exam-1': 'blocker',
  'mock-exam-2': 'blocker',
  'mock-exam-3': 'blocker',
  'mock-exam-4': 'blocker',
};

/**
 * Resolves the active gate mode for a given set or form key.
 * - Registered keys use their explicit rollout mode in `map`.
 * - Unregistered keys fail closed to `'blocker'` when `releaseMode` is true,
 *   and default to `'warning'` in non-release / fixture-slice runs.
 */
export function resolveGateMode(
  map: Readonly<Record<string, QaGateMode>>,
  key: string,
  releaseMode?: boolean
): QaGateMode {
  if (Object.prototype.hasOwnProperty.call(map, key)) {
    return map[key];
  }
  return releaseMode ? 'blocker' : 'warning';
}

export interface ReleaseGateContext {
  syllabusScope: 'full' | 'subset';
  releaseMode?: boolean;
  /** Modes a caller asks for by name. */
  overrides?: Readonly<Record<string, QaGateMode>>;
  /** Set only when activating a release that was published before these checks existed. */
  publishedBeforeChecks?: boolean;
  /**
   * When true (non-Architect full-syllabus releases with a registered contract),
   * keys omitted from a partial `map` fail closed to `'blocker'` even in PR checks
   * (`releaseMode` false), still honoring `publishedBeforeChecks`, `overrides`, and
   * `syllabusScope === 'subset'`.
   * Defaults to `false` so `ccar-f` and custom maps preserve `resolveGateMode`.
   */
  failClosedOnMissingKey?: boolean;
}

/**
 * The gate mode for one set or form in one release. A full course uses the configured mode, with
 * two exceptions that only warn:
 * - a subset syllabus (test fixtures; refused in production), unless a caller names the set. It
 *   holds too few of a set's questions to judge the set;
 * - a release published before these checks existed, so going back to it always works.
 */
export function resolveReleaseGateMode(
  map: Readonly<Record<string, QaGateMode>>,
  key: string,
  context: ReleaseGateContext
): QaGateMode {
  if (context.publishedBeforeChecks) return 'warning';
  const { overrides } = context;
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, key)) return overrides[key];
  if (context.syllabusScope === 'subset') return 'warning';
  if (Object.prototype.hasOwnProperty.call(map, key)) {
    return map[key];
  }
  if (context.failClosedOnMissingKey) {
    return 'blocker';
  }
  return resolveGateMode(map, key, context.releaseMode);
}

/**
 * Canonical Lesson-set key for a non-Architect Exam Domain (never uses `'lessons_other'`).
 */
export function lessonSetIdForExamDomain(domainId: string): string {
  return `lessons_${domainId.trim()}`;
}

export interface ReleaseFormsForGateConfig {
  syllabus: {
    exam_domains: ReadonlyArray<{ domain_id: string }>;
  };
  topicTests: ReadonlyArray<{ form_id: string }>;
  mockExams: ReadonlyArray<{ form_id: string }>;
}

/**
 * Builds the default guessing-gate mode map for a loaded release:
 * - `ccar-f`: returns `GUESSING_CHECK_MODE` (7 Lesson sets, 22 Topic Tests, 4 Mock Exams, 3 totals).
 * - Non-Architect courses: builds one entry per loaded Exam Domain Lesson set (`lessons_<domain_id>`),
 *   every loaded Topic Test `form_id`, every loaded Mock Exam `form_id`, and all 3 per-exam bank totals,
 *   defaulting to `'blocker'` (or `defaultMode` when explicitly overridden, e.g. `'warning'` on
 *   contract-less non-release fallback).
 */
export function buildGuessingGateModeMapForRelease(
  loaded: ReleaseFormsForGateConfig,
  options?: { isCcarF?: boolean; defaultMode?: QaGateMode }
): Readonly<Record<string, QaGateMode>> {
  if (options?.isCcarF) {
    return GUESSING_CHECK_MODE;
  }
  const mode: QaGateMode = options?.defaultMode ?? 'blocker';
  const map: Record<string, QaGateMode> = {};
  for (const domain of loaded.syllabus.exam_domains) {
    map[lessonSetIdForExamDomain(domain.domain_id)] = mode;
  }
  for (const tt of loaded.topicTests) {
    map[tt.form_id] = mode;
  }
  for (const mock of loaded.mockExams) {
    map[mock.form_id] = mode;
  }
  for (const totalId of BANK_TOTAL_IDS) {
    map[totalId] = mode;
  }
  return map;
}

/**
 * Builds the default teaching-step gate mode map for a loaded release:
 * - `ccar-f`: returns `TEACHING_STEP_CHECK_MODE` (22 Topic Tests + 4 Mock Exams).
 * - Non-Architect courses: builds one entry per loaded Topic Test `form_id` and Mock Exam `form_id`,
 *   defaulting to `'blocker'` (or `defaultMode`).
 */
export function buildTeachingStepGateModeMapForRelease(
  loaded: Pick<ReleaseFormsForGateConfig, 'topicTests' | 'mockExams'>,
  options?: { isCcarF?: boolean; defaultMode?: QaGateMode }
): Readonly<Record<string, QaGateMode>> {
  if (options?.isCcarF) {
    return TEACHING_STEP_CHECK_MODE;
  }
  const mode: QaGateMode = options?.defaultMode ?? 'blocker';
  const map: Record<string, QaGateMode> = {};
  for (const tt of loaded.topicTests) {
    map[tt.form_id] = mode;
  }
  for (const mock of loaded.mockExams) {
    map[mock.form_id] = mode;
  }
  return map;
}
