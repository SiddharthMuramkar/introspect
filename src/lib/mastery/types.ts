export type MasteryBand = 'not_started' | 'needs_review' | 'developing' | 'mastered';

export type SupersedesReason = 'equivalent_refresh' | 'objective_changed' | 'invalid_key';

export const MASTERY_BAND_LABELS: Record<MasteryBand, string> = {
  not_started: 'Not started',
  needs_review: 'Needs review',
  developing: 'Almost there',
  mastered: 'Mastered',
};

export interface MasterySummaryDTO {
  band: MasteryBand;
  bandLabel: string;
  /** Percentage 0..100 rounded to 2 decimal places, or null when Not Started (coveredSlots === 0). */
  accuracyPct: number | null;
  coveredSlots: number;
  requiredSlots: number;
  correctSlots: number;
}

export interface TopicMasteryDTO extends MasterySummaryDTO {
  topicId: string;
  domainId: string;
  title: string;
  displayOrder: number;
  domainDisplayOrder: number;
}

export interface DomainMasteryDTO extends MasterySummaryDTO {
  domainId: string;
  title: string;
  displayOrder: number;
  topicCount: number;
  topicsWithRequiredTests: number;
  allTopicsFullyCovered: boolean;
  everyConstituentTopicAtLeast65: boolean;
}

export interface SlotEvidenceDTO {
  slotId: string;
  activeItemId: string;
  topicId: string;
  domainId: string;
  eligibleItemIds: string[];
  hasValidEvidence: boolean;
  latestOutcomeAttemptId: string | null;
  latestOutcomeItemId: string | null;
  latestOutcomeIsCorrect: boolean | null;
  latestOutcomeGradedAt: string | null;
}

export interface LearnerMasterySnapshot {
  learnerId: string;
  contentReleaseId: string | null;
  topicsById: Record<string, TopicMasteryDTO>;
  domainsById: Record<string, DomainMasteryDTO>;
  slots: SlotEvidenceDTO[];
}

export interface MasteryDeltaEntryDTO {
  id: string;
  title: string;
  before: MasterySummaryDTO;
  after: MasterySummaryDTO;
  bandChanged: boolean;
  accuracyChanged: boolean;
}

export interface AttemptMasteryDeltaDTO {
  appliesToMastery: boolean;
  topic: MasteryDeltaEntryDTO | null;
  /** The Topic's own Exam Domain when the attempt tested it, otherwise the first one it did test. */
  examDomain: MasteryDeltaEntryDTO | null;
  /** Every Exam Domain the attempt tested, in guide order; present only when there is more than one. */
  examDomains?: MasteryDeltaEntryDTO[];
}

export function createNotStartedMastery(requiredSlots = 0): MasterySummaryDTO {
  return {
    band: 'not_started',
    bandLabel: MASTERY_BAND_LABELS.not_started,
    accuracyPct: null,
    coveredSlots: 0,
    requiredSlots,
    correctSlots: 0,
  };
}

export function roundAccuracyPct(correct: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((correct / total) * 10000) / 100;
}

export function formatAccuracyPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`;
}
