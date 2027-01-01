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

export interface CrossExamActiveAttemptSource extends ActiveAttemptTitleSource {
  examId?: string | null;
  examShortName?: string | null;
}

export interface CrossExamContextInput {
  activeAttempt:
    | {
        examId?: string | null;
        examShortName?: string | null;
      }
    | null
    | undefined;
  targetExamCode: string | null | undefined;
  openCourseCount: number | null | undefined;
}

/**
 * Returns true ONLY when the viewer can open 2+ Courses AND the active running attempt
 * belongs to a different exam than the current page/request.
 */
export function isCrossExamActiveAttempt(input: CrossExamContextInput): boolean {
  const { activeAttempt, targetExamCode, openCourseCount } = input;
  if (typeof openCourseCount !== 'number' || openCourseCount < 2) {
    return false;
  }
  const attemptExamId = activeAttempt?.examId?.trim().toLowerCase();
  const attemptShortName = activeAttempt?.examShortName?.trim();
  const pageExamId = targetExamCode?.trim().toLowerCase();
  if (!attemptExamId || !attemptShortName || !pageExamId) {
    return false;
  }
  return attemptExamId !== pageExamId;
}

/**
 * Appends ` (<short name>)` to a cleaned assessment title without double-suffixing.
 */
export function appendCrossExamShortName(cleanName: string, shortName: string): string {
  const trimmedName = cleanName.trim();
  const trimmedShort = shortName.trim();
  if (!trimmedShort) return trimmedName;
  const suffix = ` (${trimmedShort})`;
  if (trimmedName.endsWith(suffix)) {
    return trimmedName;
  }
  return `${trimmedName}${suffix}`;
}

function stripTrailingShortNameSuffix(rawTitle: string, shortName?: string | null): string {
  const trimmedTitle = rawTitle.trim();
  const trimmedShort = shortName?.trim();
  if (!trimmedShort) return trimmedTitle;
  const suffix = ` (${trimmedShort})`;
  if (trimmedTitle.endsWith(suffix)) {
    return trimmedTitle.slice(0, -suffix.length).trim();
  }
  return trimmedTitle;
}

/**
 * Formats an active attempt's display name for banners, headlines, and conflict notices.
 * - Cross-exam with 2+ open Courses: runs `formatActiveAttemptPlainTitle` first, then appends ` (<short name>)`.
 * - Same exam or 1 open Course: keeps the plain title unchanged (byte-for-byte parity).
 */
export function formatActiveAttemptDisplayName(params: {
  activeAttempt: CrossExamActiveAttemptSource;
  outline?: ActiveAttemptOutlineLike | null;
  targetExamCode?: string | null;
  openCourseCount?: number | null;
  /** When true, always clean via `formatActiveAttemptPlainTitle` even when same-exam. */
  alwaysCleanTitle?: boolean;
}): string {
  const { activeAttempt, outline, targetExamCode, openCourseCount, alwaysCleanTitle } = params;
  const crossExam = isCrossExamActiveAttempt({
    activeAttempt,
    targetExamCode,
    openCourseCount,
  });
  if (!crossExam) {
    return alwaysCleanTitle
      ? formatActiveAttemptPlainTitle(activeAttempt, outline)
      : activeAttempt.title;
  }
  const unsuffixedTitle = stripTrailingShortNameSuffix(
    activeAttempt.title,
    activeAttempt.examShortName
  );
  const cleanTitle = formatActiveAttemptPlainTitle(
    { ...activeAttempt, title: unsuffixedTitle },
    outline
  );
  return appendCrossExamShortName(cleanTitle, activeAttempt.examShortName!);
}

const CLEAN_MOCK_EXAM_NUMBER_RE = /^Mock exam ([1-9]\d*)$/;

/**
 * Row 2: Main resume button label on Mock exams page and Topic page.
 * - Cross-exam with 2+ open Courses: `Resume mock exam <N> (<short name>)` (or
 *   `Resume mock exam (<short name>)` if unnumbered) / `Resume topic test (<short name>)`.
 * - Same exam or 1 open Course: `Resume mock exam` / `Resume topic test`.
 */
export function formatCrossExamResumeButtonLabel(params: {
  activeAttempt: CrossExamActiveAttemptSource;
  outline?: ActiveAttemptOutlineLike | null;
  targetExamCode?: string | null;
  openCourseCount?: number | null;
}): string {
  const { activeAttempt, outline, targetExamCode, openCourseCount } = params;
  const isMock = activeAttempt.formKind === 'mock_exam';
  if (
    !isCrossExamActiveAttempt({
      activeAttempt,
      targetExamCode,
      openCourseCount,
    })
  ) {
    return isMock ? 'Resume mock exam' : 'Resume topic test';
  }
  const shortName = activeAttempt.examShortName!.trim();
  if (!isMock) {
    return `Resume topic test (${shortName})`;
  }
  const unsuffixedTitle = stripTrailingShortNameSuffix(activeAttempt.title, shortName);
  const cleanMockTitle = formatActiveAttemptPlainTitle(
    { ...activeAttempt, title: unsuffixedTitle },
    outline
  );
  const match = CLEAN_MOCK_EXAM_NUMBER_RE.exec(cleanMockTitle);
  return match
    ? `Resume mock exam ${match[1]} (${shortName})`
    : `Resume mock exam (${shortName})`;
}

/** Row 3: Notice heading above locked Lesson, Debrief, or Daily Questions workspace. */
export function formatAssessmentLockBannerHeading(params: {
  activeAttempt: CrossExamActiveAttemptSource;
  targetExamCode?: string | null;
  openCourseCount?: number | null;
}): string {
  const displayName = formatActiveAttemptDisplayName({
    activeAttempt: params.activeAttempt,
    targetExamCode: params.targetExamCode,
    openCourseCount: params.openCourseCount,
  });
  return `In progress: ${displayName}`;
}

/** Row 6: HTTP 403 `assessment_lock_active` payload message. */
export function formatAssessmentLockErrorMessage(params: {
  activeAttempt: CrossExamActiveAttemptSource;
  targetExamCode?: string | null;
  openCourseCount?: number | null;
}): string {
  const displayName = formatActiveAttemptDisplayName({
    activeAttempt: params.activeAttempt,
    targetExamCode: params.targetExamCode,
    openCourseCount: params.openCourseCount,
  });
  return `${displayName} is currently in progress. Finish or abandon it before using the Tutor or saving changes.`;
}

/** Abandon dialog 1: Course page abandon confirmation body. */
export function formatCourseAbandonConfirmMessage(params: {
  activeAttempt?: CrossExamActiveAttemptSource | null;
  targetExamCode?: string | null;
  openCourseCount?: number | null;
}): string {
  const { activeAttempt, targetExamCode, openCourseCount } = params;
  if (
    activeAttempt &&
    isCrossExamActiveAttempt({ activeAttempt, targetExamCode, openCourseCount })
  ) {
    const displayName = formatActiveAttemptDisplayName({
      activeAttempt,
      targetExamCode,
      openCourseCount,
    });
    return `Abandoning ends ${displayName} immediately and unlocks the Tutor. No answers, history, or progress will be saved.`;
  }
  return 'Abandoning ends this attempt immediately and unlocks the Tutor. No answers, history, or progress will be saved.';
}

/** Abandon dialog 2: Mock Exam start page abandon confirmation body. */
export function formatMockBriefingAbandonConfirmMessage(params: {
  activeAttempt?: CrossExamActiveAttemptSource | null;
  targetExamCode?: string | null;
  openCourseCount?: number | null;
}): string {
  const { activeAttempt, targetExamCode, openCourseCount } = params;
  if (
    activeAttempt &&
    isCrossExamActiveAttempt({ activeAttempt, targetExamCode, openCourseCount })
  ) {
    const displayName = formatActiveAttemptDisplayName({
      activeAttempt,
      targetExamCode,
      openCourseCount,
    });
    return `Abandoning ends ${displayName} now and discards it. You get no answer key or explanations, it stays out of your history, and it does not affect your progress.`;
  }
  return 'Abandoning ends that attempt now and discards it. You get no answer key or explanations, it stays out of your history, and it does not affect your progress.';
}

/** Abandon dialog 3: Topic Test start page abandon confirmation body. */
export function formatTopicTestBriefingAbandonConfirmMessage(params: {
  activeAttempt?: CrossExamActiveAttemptSource | null;
  targetExamCode?: string | null;
  openCourseCount?: number | null;
}): string {
  const { activeAttempt, targetExamCode, openCourseCount } = params;
  if (
    activeAttempt &&
    isCrossExamActiveAttempt({ activeAttempt, targetExamCode, openCourseCount })
  ) {
    const displayName = formatActiveAttemptDisplayName({
      activeAttempt,
      targetExamCode,
      openCourseCount,
    });
    return `Abandoning ends ${displayName} now and unlocks the Tutor. No answers, explanations, history, or progress will be saved.`;
  }
  return 'Abandoning ends this attempt now and unlocks the Tutor. No answers, explanations, history, or progress will be saved.';
}

export function formatExamDomainWeight(weightPercent: number): string {
  return `${weightPercent}% of the exam`;
}

export function formatExamObjectiveLabel(taskStatementId: string): string {
  return `Exam objective ${taskStatementId}`;
}

export const UNAVAILABLE_EXAM_SKILL_LABEL = 'Exam skill unavailable' as const;

export function isArchitectFoundationsExam(examId: string | null | undefined): boolean {
  const normalized = examId?.trim().toLowerCase();
  return !normalized || normalized === 'ccar-f';
}

/**
 * Resolves the primary skill heading label for a Task Statement on non-AF Exams,
 * falling back to `UNAVAILABLE_EXAM_SKILL_LABEL` when missing or raw slug/ID.
 */
export function resolveNonAfSkillLabel(
  title: string | null | undefined,
  taskStatementId?: string | null
): string {
  const cleaned = title?.trim() ?? '';
  if (!cleaned || isRawSlugId(cleaned, [taskStatementId])) {
    return UNAVAILABLE_EXAM_SKILL_LABEL;
  }
  return cleaned;
}

/**
 * Single-label slot (question cards, Debrief chips, focused headers, clusters, Tutor prompts):
 * - AF: `Exam objective <id>`
 * - Other exams: `<guide skill name>` (or `Exam skill unavailable`, never a raw ID).
 */
export function formatTaskStatementHeadingLabel(params: {
  examId?: string | null;
  taskStatementId: string;
  title?: string | null;
}): string {
  if (isArchitectFoundationsExam(params.examId)) {
    return formatExamObjectiveLabel(params.taskStatementId);
  }
  return resolveNonAfSkillLabel(params.title, params.taskStatementId);
}

/**
 * Paired label + description slots (review suggestions, breakdown rows, readiness gaps, Debrief rows):
 * - AF: `{ label: 'Exam objective <id>', description: title || null }`
 * - Other exams: `{ label: '<guide skill name>', description: learnerLabel || null }`
 *   (omits description when missing or when guide skill name is unavailable).
 */
export function formatTaskStatementPairedParts(params: {
  examId?: string | null;
  taskStatementId: string;
  title?: string | null;
  learnerLabel?: string | null;
}): { label: string; description: string | null } {
  if (isArchitectFoundationsExam(params.examId)) {
    const desc = params.title?.trim() || null;
    return {
      label: formatExamObjectiveLabel(params.taskStatementId),
      description: desc,
    };
  }
  const label = resolveNonAfSkillLabel(params.title, params.taskStatementId);
  const rawDesc = params.learnerLabel?.trim() ?? '';
  const description =
    label !== UNAVAILABLE_EXAM_SKILL_LABEL &&
    rawDesc.length > 0 &&
    !isRawSlugId(rawDesc, [params.taskStatementId])
      ? rawDesc
      : null;
  return { label, description };
}

/** Dot-separated single-line format: `<label> · <description>` (or `<label>` if description omitted). */
export function formatTaskStatementPairedLine(params: {
  examId?: string | null;
  taskStatementId: string;
  title?: string | null;
  learnerLabel?: string | null;
  separator?: string;
}): string {
  const { label, description } = formatTaskStatementPairedParts(params);
  if (!description) return label;
  return `${label}${params.separator ?? ' · '}${description}`;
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
