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
  };
}
