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

export type GuessingCheckGateKey = LessonSetId | TopicTestFormId | MockExamFormId;
export type TeachingStepGateKey = TopicTestFormId | MockExamFormId;

/**
 * Per-set gate rollout configuration for blind guessing checks (#104).
 * Every set starts as 'warning'; each content ticket (#113–#128) flips its own
 * set(s) to 'blocker' once rewritten and verified.
 */
export const GUESSING_CHECK_MODE: Readonly<Record<GuessingCheckGateKey, QaGateMode>> = {
  // 7 Lesson sets (#113–#119)
  lessons_1_1_1_2: 'warning',
  lessons_1_3_1_4: 'warning',
  lessons_d2: 'blocker',
  lessons_3_1_3_2: 'blocker',
  lessons_3_3_3_4: 'blocker',
  lessons_d4: 'blocker',
  lessons_d5: 'warning',
  // 22 Topic Tests (#120–#124)
  'tt-1-1-end': 'warning',
  'tt-1-2-mid': 'warning',
  'tt-1-2-end': 'warning',
  'tt-1-3-end': 'warning',
  'tt-1-4-end': 'warning',
  'tt-2-1-end': 'warning',
  'tt-2-2-end': 'warning',
  'tt-2-3-end': 'warning',
  'tt-2-4-end': 'warning',
  'tt-3-1-mid': 'warning',
  'tt-3-1-end': 'warning',
  'tt-3-2-end': 'warning',
  'tt-3-3-end': 'warning',
  'tt-3-4-end': 'warning',
  'tt-4-1-end': 'warning',
  'tt-4-2-mid': 'warning',
  'tt-4-2-end': 'warning',
  'tt-4-3-end': 'warning',
  'tt-4-4-end': 'warning',
  'tt-5-1-end': 'warning',
  'tt-5-2-end': 'warning',
  'tt-5-3-end': 'warning',
  // 4 Mock Exams (#125–#128)
  'mock-exam-1': 'warning',
  'mock-exam-2': 'warning',
  'mock-exam-3': 'warning',
  'mock-exam-4': 'warning',
};

/**
 * Per-form gate rollout configuration for graded-item teaching-step links (#110).
 * Every form starts as 'warning'; each graded content ticket (#120–#128) flips
 * its own form(s) to 'blocker' once teaching steps are linked.
 */
export const TEACHING_STEP_CHECK_MODE: Readonly<Record<TeachingStepGateKey, QaGateMode>> = {
  // 22 Topic Tests
  'tt-1-1-end': 'warning',
  'tt-1-2-mid': 'warning',
  'tt-1-2-end': 'warning',
  'tt-1-3-end': 'warning',
  'tt-1-4-end': 'warning',
  'tt-2-1-end': 'warning',
  'tt-2-2-end': 'warning',
  'tt-2-3-end': 'warning',
  'tt-2-4-end': 'warning',
  'tt-3-1-mid': 'warning',
  'tt-3-1-end': 'warning',
  'tt-3-2-end': 'warning',
  'tt-3-3-end': 'warning',
  'tt-3-4-end': 'warning',
  'tt-4-1-end': 'warning',
  'tt-4-2-mid': 'warning',
  'tt-4-2-end': 'warning',
  'tt-4-3-end': 'warning',
  'tt-4-4-end': 'warning',
  'tt-5-1-end': 'warning',
  'tt-5-2-end': 'warning',
  'tt-5-3-end': 'warning',
  // 4 Mock Exams
  'mock-exam-1': 'warning',
  'mock-exam-2': 'warning',
  'mock-exam-3': 'warning',
  'mock-exam-4': 'warning',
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
