import {
  MASTERY_BAND_LABELS,
  type AttemptMasteryDeltaDTO,
  type MasteryDeltaEntryDTO,
  type MasterySummaryDTO,
} from '@/lib/mastery/types';

export type ExamDomainId = 'd1' | 'd2' | 'd3' | 'd4' | 'd5';

export const EXAM_DOMAIN_PLAIN_LINES: Readonly<Record<ExamDomainId, string>> = {
  d1: 'How agents work, alone and in teams',
  d2: 'Giving Claude tools it can use without mistakes',
  d3: 'Setting up Claude Code for a real project',
  d4: 'Asking clearly and getting answers you can use',
  d5: 'Keeping long tasks on track',
};

export function getExamDomainPlainLine(domainId: string): string | null {
  const key = domainId.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(EXAM_DOMAIN_PLAIN_LINES, key)) {
    return EXAM_DOMAIN_PLAIN_LINES[key as ExamDomainId];
  }
  return null;
}

/**
 * Formats a Topic or Lesson title for learner-facing UI:
 * - Uses `learner_title` when authored and non-empty.
 * - Otherwise strips leading `"Topic 1.1 · Lesson 1:"`, `"Lesson 1.2.1:"`, or `"Topic 1.1:"`
 *   prefixes and bracketed engineering tags such as `"[Ex 4 A2UI Lab]"` or `"[Lab]"`.
 */
export function formatLearnerTitle(
  rawTitle: string,
  learnerTitle?: string | null
): string {
  const authored = learnerTitle?.trim();
  if (authored) return authored;

  const trimmed = rawTitle.trim();
  if (!trimmed) return '';

  const stripped = trimmed
    .replace(
      /^(?:Topic\s+\d+(?:\.\d+)*\s*[·•,:\-–—]\s*)?Lesson\s+\d+(?:\.\d+)*\s*:\s*/i,
      ''
    )
    .replace(/^Topic\s+\d+(?:\.\d+)*\s*:\s*/i, '')
    .replace(/\s*\[[^\]]+\]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return stripped || trimmed;
}

export interface FormatTopicTestNameInput {
  /** 'topic' on a page about its Topic -> "Topic test" / "Topic test 1 of 2".
   *  'global' anywhere else -> "Topic test: How agents loop" / "Topic test 1 of 2: Teams of agents". */
  scope: 'topic' | 'global';
  topicTitle?: string | null;
  topicLearnerTitle?: string | null;
  formRole?: 'mid_topic' | 'end_of_topic' | string | null;
  /** 1-based position among tests in the same Topic. */
  testNumber?: number | null;
  totalTestsInTopic?: number | null;
}

export function formatTopicTestName(input: FormatTopicTestNameInput): string {
  const rawTotal =
    typeof input.totalTestsInTopic === 'number' &&
    Number.isFinite(input.totalTestsInTopic) &&
    input.totalTestsInTopic > 0
      ? Math.floor(input.totalTestsInTopic)
      : input.formRole === 'mid_topic'
        ? 2
        : 1;
  const total = Math.max(1, rawTotal);

  const num =
    typeof input.testNumber === 'number' &&
    Number.isFinite(input.testNumber) &&
    input.testNumber >= 1 &&
    input.testNumber <= total
      ? Math.floor(input.testNumber)
      : input.formRole === 'mid_topic'
        ? 1
        : total;

  const base = total > 1 ? `Topic test ${num} of ${total}` : 'Topic test';
  if (input.scope === 'topic') {
    return base;
  }

  const cleanTopic = formatLearnerTitle(input.topicTitle ?? '', input.topicLearnerTitle);
  return cleanTopic ? `${base}: ${cleanTopic}` : base;
}

export interface FormatMockExamNameInput {
  displayOrder?: number | null;
  stableFormId?: string | null;
  formId?: string | null;
  rawTitle?: string | null;
}

const MOCK_EXAM_ID_NUMBER_RE = /(?:^|[-_])mock(?:[-_]?exam)?[-_]?(\d+)$/i;
const MOCK_EXAM_TITLE_NUMBER_RE = /\bmock\s+exam\s+(\d+)\b/i;

function extractPositiveIntFromPattern(
  value: string | null | undefined,
  pattern: RegExp
): number | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const match = pattern.exec(trimmed);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

export function formatMockExamName(input: FormatMockExamNameInput): string {
  const num =
    typeof input.displayOrder === 'number' &&
    Number.isInteger(input.displayOrder) &&
    input.displayOrder >= 1
      ? input.displayOrder
      : extractPositiveIntFromPattern(input.stableFormId, MOCK_EXAM_ID_NUMBER_RE) ??
        extractPositiveIntFromPattern(input.formId, MOCK_EXAM_ID_NUMBER_RE) ??
        extractPositiveIntFromPattern(input.rawTitle, MOCK_EXAM_TITLE_NUMBER_RE);

  return num ? `Mock exam ${num}` : 'Mock exam';
}

export interface FormatAssessmentNameInput {
  formKind: 'topic_test' | 'mock_exam';
  scope?: 'topic' | 'global';
  formId?: string | null;
  stableFormId?: string | null;
  displayOrder?: number | null;
  formRole?: 'mid_topic' | 'end_of_topic' | 'mock' | string | null;
  testNumber?: number | null;
  totalTestsInTopic?: number | null;
  topicTitle?: string | null;
  topicLearnerTitle?: string | null;
  rawTitle?: string | null;
}

export function formatAssessmentName(input: FormatAssessmentNameInput): string {
  if (input.formKind === 'mock_exam') {
    return formatMockExamName({
      displayOrder: input.displayOrder,
      stableFormId: input.stableFormId,
      formId: input.formId,
      rawTitle: input.rawTitle,
    });
  }

  return formatTopicTestName({
    scope: input.scope ?? 'global',
    topicTitle: input.topicTitle,
    topicLearnerTitle: input.topicLearnerTitle,
    formRole: input.formRole,
    testNumber: input.testNumber,
    totalTestsInTopic: input.totalTestsInTopic,
  });
}

export interface TopicTestDisplayOrderComparable {
  formRole?: 'mid_topic' | 'end_of_topic' | string | null;
  displayOrder?: number | null;
  formId?: string | null;
}

function getTopicTestRoleRank(formRole: string | null | undefined): number {
  if (formRole === 'mid_topic') return 0;
  if (formRole === 'end_of_topic') return 1;
  return 2;
}

export function compareTopicTestsForDisplay(
  a: TopicTestDisplayOrderComparable,
  b: TopicTestDisplayOrderComparable
): number {
  const roleDiff = getTopicTestRoleRank(a.formRole) - getTopicTestRoleRank(b.formRole);
  if (roleDiff !== 0) return roleDiff;

  const orderA =
    typeof a.displayOrder === 'number' && Number.isFinite(a.displayOrder)
      ? a.displayOrder
      : Number.POSITIVE_INFINITY;
  const orderB =
    typeof b.displayOrder === 'number' && Number.isFinite(b.displayOrder)
      ? b.displayOrder
      : Number.POSITIVE_INFINITY;
  if (orderA !== orderB) return orderA - orderB;

  return (a.formId ?? '').localeCompare(b.formId ?? '');
}

export interface SanitizeHumanTitleOptions {
  learnerTitle?: string | null;
  forbiddenIds?: ReadonlyArray<string | null | undefined>;
}

const RAW_SLUG_ID_RE = /^(?:[a-z0-9]+(?:[-_][a-z0-9]+)+|[a-z]{1,2}\d+)$/;
const PLAIN_MOCK_EXAM_NAME_RE = /^Mock exam [1-9]\d*$/;
const PLAIN_TOPIC_TEST_NAME_RE =
  /^(Topic test(?:\s+([1-9]\d*)\s+of\s+([1-9]\d*))?)(?::\s*(.+))?$/;

export function isRawSlugId(
  value: string | null | undefined,
  forbiddenIds?: ReadonlyArray<string | null | undefined>
): boolean {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return true;
  if (forbiddenIds) {
    const lower = trimmed.toLowerCase();
    for (const id of forbiddenIds) {
      if (id && id.trim().toLowerCase() === lower) {
        return true;
      }
    }
  }
  return RAW_SLUG_ID_RE.test(trimmed);
}

/**
 * Cleans a candidate human-facing title and rejects raw slug/entity IDs
 * (such as `topic-1-1`, `d1`, `ts-1-1`, `topic-1-1-mid`) in favor of `fallback`.
 */
export function sanitizeHumanTitle(
  raw: string | null | undefined,
  fallback: string,
  options?: SanitizeHumanTitleOptions
): string {
  const authored = options?.learnerTitle?.trim();
  if (authored && !isRawSlugId(authored, options?.forbiddenIds)) {
    return authored;
  }

  const cleaned = formatLearnerTitle(raw ?? '').trim();
  if (!cleaned || isRawSlugId(cleaned, options?.forbiddenIds)) {
    return fallback;
  }
  return cleaned;
}

export interface ActiveAttemptTitleSource {
  formId: string;
  formKind: 'topic_test' | 'mock_exam';
  topicId?: string | null;
  title: string;
}

export interface ActiveAttemptOutlineLike {
  examDomains?: ReadonlyArray<{
    topics: ReadonlyArray<{
      topicId: string;
      title: string;
      learnerTitle?: string | null;
      topicTests: ReadonlyArray<{
        formId: string;
        stableFormId: string;
        formRole: string;
        displayOrder: number;
      }>;
    }>;
  }>;
  mockExams?: ReadonlyArray<{
    formId: string;
    stableFormId: string;
    displayOrder: number;
    title?: string | null;
  }>;
}

/**
 * Formats an active assessment attempt's global display title while preserving ADR-0004
 * pinned-release titles:
 * 1. If `activeAttempt.title` is already a valid sanitized plain assessment name
 *    (e.g. from `getActiveAssessmentAttempt` joined against `pinned_content_release_id`),
 *    preserve it directly so active-release outline changes never overwrite it.
 * 2. Otherwise fall back to the active outline / plain-name formatter and sanitize any fallback
 *    so raw slugs or author titles never reach the learner.
 */
export function formatActiveAttemptPlainTitle(
  activeAttempt: ActiveAttemptTitleSource,
  outline?: ActiveAttemptOutlineLike | null
): string {
  const trimmed = activeAttempt.title.trim();

  if (activeAttempt.formKind === 'mock_exam') {
    if (PLAIN_MOCK_EXAM_NAME_RE.test(trimmed)) {
      return trimmed;
    }

    const matchedMock = outline?.mockExams?.find(
      (m) => m.formId === activeAttempt.formId || m.stableFormId === activeAttempt.formId
    );
    return formatMockExamName({
      displayOrder: matchedMock?.displayOrder,
      stableFormId: matchedMock?.stableFormId,
      formId: activeAttempt.formId,
      rawTitle: activeAttempt.title,
    });
  }

  const plainTopicMatch = PLAIN_TOPIC_TEST_NAME_RE.exec(trimmed);
  const hasValidTopicTestNumbering =
    plainTopicMatch !== null &&
    (plainTopicMatch[2] === undefined ||
      (Number(plainTopicMatch[3]) > 1 &&
        Number(plainTopicMatch[2]) <= Number(plainTopicMatch[3])));

  if (plainTopicMatch && hasValidTopicTestNumbering) {
    const prefix = plainTopicMatch[1];
    const suffix = plainTopicMatch[4]?.trim() ?? '';
    if (!suffix) {
      return prefix;
    }
    const safeSuffix = sanitizeHumanTitle(suffix, '', {
      forbiddenIds: [activeAttempt.formId, activeAttempt.topicId],
    });
    if (safeSuffix && safeSuffix === suffix) {
      return `${prefix}: ${safeSuffix}`;
    }
  }

  if (outline?.examDomains) {
    for (const domain of outline.examDomains) {
      for (const topic of domain.topics) {
        const sortedTests = [...topic.topicTests].sort(compareTopicTestsForDisplay);
        const idx = sortedTests.findIndex(
          (tt) => tt.formId === activeAttempt.formId || tt.stableFormId === activeAttempt.formId
        );
        if (idx !== -1) {
          const matchedTest = sortedTests[idx];
          const safeTopicTitle = sanitizeHumanTitle(topic.title, '', {
            learnerTitle: topic.learnerTitle,
            forbiddenIds: [topic.topicId],
          });
          return formatAssessmentName({
            formKind: 'topic_test',
            scope: 'global',
            topicTitle: safeTopicTitle || null,
            formRole: matchedTest.formRole,
            testNumber: idx + 1,
            totalTestsInTopic: sortedTests.length,
          });
        }
      }
    }

    if (activeAttempt.topicId) {
      for (const domain of outline.examDomains) {
        const matchedTopic = domain.topics.find((t) => t.topicId === activeAttempt.topicId);
        if (matchedTopic) {
          const safeTopicTitle = sanitizeHumanTitle(matchedTopic.title, '', {
            learnerTitle: matchedTopic.learnerTitle,
            forbiddenIds: [matchedTopic.topicId],
          });
          return formatAssessmentName({
            formKind: 'topic_test',
            scope: 'global',
            topicTitle: safeTopicTitle || null,
          });
        }
      }
    }
  }

  if (plainTopicMatch && hasValidTopicTestNumbering) {
    const prefix = plainTopicMatch[1];
    const suffix = plainTopicMatch[4]?.trim() ?? '';
    if (suffix) {
      const safeSuffix = sanitizeHumanTitle(suffix, '', {
        forbiddenIds: [activeAttempt.formId, activeAttempt.topicId],
      });
      if (safeSuffix) {
        return `${prefix}: ${safeSuffix}`;
      }
    }
    return prefix;
  }

  return 'Topic test';
}

export function formatExamDomainWeight(weightPercent: number): string {
  return `${weightPercent}% of the exam`;
}

export function formatExamObjectiveLabel(taskStatementId: string): string {
  return `Exam objective ${taskStatementId}`;
}

export function normalizeMasterySummary(summary: MasterySummaryDTO): MasterySummaryDTO {
  return {
    ...summary,
    bandLabel: MASTERY_BAND_LABELS[summary.band] ?? summary.bandLabel,
  };
}

function normalizeDeltaEntry(entry: MasteryDeltaEntryDTO): MasteryDeltaEntryDTO {
  return {
    ...entry,
    title: formatLearnerTitle(entry.title),
    before: normalizeMasterySummary(entry.before),
    after: normalizeMasterySummary(entry.after),
  };
}

export function normalizeAttemptMasteryDelta(
  delta: AttemptMasteryDeltaDTO
): AttemptMasteryDeltaDTO {
  return {
    appliesToMastery: delta.appliesToMastery,
    topic: delta.topic ? normalizeDeltaEntry(delta.topic) : null,
    examDomain: delta.examDomain ? normalizeDeltaEntry(delta.examDomain) : null,
    ...(delta.examDomains ? { examDomains: delta.examDomains.map(normalizeDeltaEntry) } : {}),
  };
}
