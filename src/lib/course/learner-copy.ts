import {
  MASTERY_BAND_LABELS,
  type AttemptMasteryDeltaDTO,
  type MasteryDeltaEntryDTO,
  type MasterySummaryDTO,
} from '@/lib/mastery/types';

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
