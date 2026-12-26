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
  return resolveGateMode(map, key, context.releaseMode);
}
