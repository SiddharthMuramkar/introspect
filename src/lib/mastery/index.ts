export {
  MASTERY_BAND_LABELS,
  createNotStartedMastery,
  formatAccuracyPct,
  roundAccuracyPct,
  type AttemptMasteryDeltaDTO,
  type DomainMasteryDTO,
  type LearnerMasterySnapshot,
  type MasteryBand,
  type MasteryDeltaEntryDTO,
  type MasterySummaryDTO,
  type SlotEvidenceDTO,
  type SupersedesReason,
  type TopicMasteryDTO,
} from './types';

export {
  buildItemLineageIndex,
  resolveEligibleItemIdsForSlot,
  type ItemLineageRecord,
  type ResolvedSlotCarryForward,
} from './supersession';

export {
  areAllExamDomainsMastered,
  computeDomainMasteryBand,
  computeLearnerMastery,
  computeLearnerMasteryWithContext,
  computeTopicMasteryBand,
  loadReleaseMasteryContext,
  type DomainContributingTopicSlice,
  type ReleaseMasteryContext,
  type ReleaseMasterySlotContext,
} from './engine';
