import type { ExamCode } from '@/lib/content/exam-registry';
import type { AttemptMasteryDeltaDTO } from '@/lib/mastery/types';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';

export type AssessmentFormKind = 'topic_test' | 'mock_exam';

export type AttemptStatus = 'in_progress' | 'submitted' | 'abandoned' | 'expired';

export type DisplayLetter = 'A' | 'B' | 'C' | 'D';

export type ResultsFilterTab = 'missed' | 'all' | 'flagged';

export interface ActiveAssessmentAttemptSummary {
  attemptId: string;
  formId: string;
  stableFormId?: string | null;
  formKind: AssessmentFormKind;
  topicId: string | null;
  examId?: ExamCode;
  examShortName?: string;
  unscoredQuestions?: number;
  title: string;
  resumeUrl: string;
  startedAt: string;
  expiresAt: string | null;
  remainingSeconds: number | null;
}

export interface AssessmentLockErrorPayload {
  error: 'assessment_lock_active';
  message: string;
  attemptId: string;
  formId: string;
  formKind: AssessmentFormKind;
  topicId: string | null;
  examId?: ExamCode;
  examShortName?: string;
  unscoredQuestions?: number;
  title: string;
  resumeUrl: string;
}

export interface ActiveTutorTurnHint {
  turnId: string;
  sessionId: string;
  lessonId: string | null;
  startedAt: string;
}

export interface SubmittedAttemptHistoryItem {
  attemptId: string;
  status: 'submitted' | 'expired';
  isPractice?: boolean;
  startedAt: string;
  submittedAt: string | null;
  answeredCount: number;
  questionCount: number;
  correctCount: number | null;
  accuracyPct: number | null;
  elapsedSeconds: number | null;
  resultsUrl: string;
}

export interface AssessmentBriefingDTO {
  formId: string;
  stableFormId: string;
  formKind: AssessmentFormKind;
  formRole: 'mid_topic' | 'end_of_topic' | 'mock';
  topicId: string | null;
  topicTitle: string | null;
  title: string;
  description: string;
  questionCount: number;
  timeLimitMinutes: number | null;
  timingPolicy: 'untimed' | 'timed';
  unassistedPolicySummary: string;
  /** Latest submitted/expired/abandoned end timestamp of this exact Topic Test (null if none or Mock Exam). */
  lastEndedAt?: string | null;
  /** Authoritative server timestamp when this briefing was loaded. */
  serverNow?: string;
  pastAttempts: SubmittedAttemptHistoryItem[];
  activeAttempt: ActiveAssessmentAttemptSummary | null;
  activeTutorTurn: ActiveTutorTurnHint | null;
}

export interface AssessmentGateStatusDTO {
  hasActiveTutorTurn: boolean;
  activeTutorTurn: ActiveTutorTurnHint | null;
  activeAttempt: ActiveAssessmentAttemptSummary | null;
}

export interface AttemptOptionDTO {
  displayLetter: DisplayLetter;
  optionId: string;
  textMarkdown: string;
  displayOrder: number;
}

export interface AttemptResponseStateDTO {
  selectedOptionId: string | null;
  selectedOptionIds?: string[] | null;
  flagged: boolean;
  sequenceRev: number;
  updatedAt: string | null;
  answerUpdatedAtMs?: number | null;
  flagUpdatedAtMs?: number | null;
}

export interface AttemptItemDTO {
  itemPosition: number;
  itemId: string;
  itemRevisionId: string;
  slotId: string | null;
  scenarioId: string | null;
  pickCount?: 2 | 3 | null;
  stemMarkdown: string;
  options: AttemptOptionDTO[];
  response: AttemptResponseStateDTO;
}

export interface AttemptScenarioDTO {
  scenarioId: string;
  archetype: string;
  title: string;
  bodyMarkdown: string;
  artifacts: Array<Record<string, unknown>>;
  displayOrder: number;
}

export interface ActiveAttemptDetailDTO {
  attemptId: string;
  learnerId: string;
  formId: string;
  formKind: AssessmentFormKind;
  topicId: string | null;
  title: string;
  description: string;
  pinnedContentReleaseId: string;
  status: AttemptStatus;
  isPractice?: boolean;
  startedAt: string;
  expiresAt: string | null;
  submittedAt: string | null;
  abandonedAt: string | null;
  serverNow?: string;
  questionCount: number;
  answeredCount: number;
  flaggedCount: number;
  returnUrl: string;
  resultsUrl: string;
  scenarios?: AttemptScenarioDTO[];
  items: AttemptItemDTO[];
}

export interface SaveResponseResultDTO {
  ok: true;
  stale: boolean;
  itemPosition: number;
  selectedOptionId: string | null;
  selectedOptionIds: string[] | null;
  flagged: boolean;
  sequenceRev: number;
  savedAt: string;
  answerUpdatedAtMs?: number | null;
  flagUpdatedAtMs?: number | null;
  serverNow?: string;
}

export interface ResultsVerifiedSourceRefDTO {
  refType: 'section_key' | 'doc_slug';
  refValue: string;
  label: string;
  docTitle: string;
  url: string;
  scopeConstraint: 'standard' | 'conceptual_only';
}

export interface ResultsTeachingStepDTO {
  lessonId: string;
  lessonTitle: string;
  beatId: string;
  beatIndex: number;
  stepNumber: number;
  stepTitle: string;
  href: string;
  domainWeightPercent?: number;
  lessonDisplayOrder?: number;
}

export interface FixRoundCandidateStepDTO {
  lessonId: string;
  beatId: string;
  stepTitle: string;
  lessonTitle: string;
  href: string;
  missedCount: number;
  domainWeightPercent: number;
  curriculumOrder: number;
  beatIndex: number;
}

export interface FixRoundStepDTO {
  lessonId: string;
  beatId: string;
  stepTitle: string;
  lessonTitle: string;
  href: string;
  reviewedAt: string | null;
}

export interface ActiveFixRoundDTO {
  roundId: string;
  sourceAttemptId: string;
  sourceKind: 'mock_exam' | 'topic_test';
  currentIndex: number;
  totalSteps: number;
  currentStep: FixRoundStepDTO;
  steps: FixRoundStepDTO[];
}

export interface AttemptFixRoundStateDTO {
  roundId: string;
  status: 'open' | 'completed' | 'stopped';
  currentIndex: number;
  totalSteps: number;
  currentStep: FixRoundStepDTO | null;
  steps: FixRoundStepDTO[];
}

export interface SuggestedNextMockDTO {
  kind: 'mock_exam' | 'course';
  label: string;
  href: string;
}

export interface MockFixRoundSummaryDTO {
  steps: FixRoundCandidateStepDTO[];
  coveredMistakeCount: number;
  totalMistakeCount: number;
  round: AttemptFixRoundStateDTO | null;
  suggestedNextAction: SuggestedNextMockDTO;
}

export interface TopicTestFixRoundSummaryDTO {
  eligible: boolean;
  steps: FixRoundCandidateStepDTO[];
  round: AttemptFixRoundStateDTO | null;
}

export interface ResultsOptionDTO {
  displayLetter: DisplayLetter;
  optionId: string;
  textMarkdown: string;
  rationale: string;
  isCorrect: boolean;
  isSelected: boolean;
}

export interface ResultsGuideDifferenceDTO {
  examGuideSays: string;
  todaySays: string;
}

export interface ResultsItemDTO {
  itemPosition: number;
  itemId: string;
  itemRevisionId: string;
  slotId: string | null;
  domainId: string;
  topicId: string | null;
  primaryTaskStatementId: string;
  primaryTaskStatementTitle?: string | null;
  primaryTaskStatementLearnerLabel?: string | null;
  pickCount?: 2 | 3 | null;
  selectedOptionId: string | null;
  selectedOptionIds?: string[] | null;
  selectedDisplayLetter: DisplayLetter | null;
  selectedDisplayLetters?: DisplayLetter[];
  correctOptionId: string;
  correctOptionIds?: string[] | null;
  correctDisplayLetter: DisplayLetter;
  correctDisplayLetters?: DisplayLetter[];
  isCorrect: boolean;
  isUnanswered: boolean;
  flagged: boolean;
  stemMarkdown: string;
  options: ResultsOptionDTO[];
  explanationSummary: string;
  sourceRefs: ResultsVerifiedSourceRefDTO[];
  teachingSteps?: ResultsTeachingStepDTO[];
  guideDifference?: ResultsGuideDifferenceDTO | null;
}

export interface TopicBreakdownRowDTO {
  topicId: string;
  title: string;
  domainId: string;
  correct: number;
  total: number;
  accuracyPct: number;
  belowThreshold: boolean;
}

export interface TaskStatementBreakdownRowDTO {
  taskStatementId: string;
  title: string;
  learnerLabel?: string | null;
  topicId: string | null;
  domainId: string;
  correct: number;
  total: number;
  accuracyPct: number;
  belowThreshold: boolean;
}

export interface AttemptResultsDTO {
  attemptId: string;
  learnerId: string;
  formId: string;
  formKind: AssessmentFormKind;
  topicId: string | null;
  topicTitle: string | null;
  examId?: ExamCode;
  examShortName?: string;
  unscoredQuestions?: number;
  title: string;
  pinnedContentReleaseId: string;
  status: 'submitted' | 'expired';
  isPractice?: boolean;
  startedAt: string;
  submittedAt: string | null;
  gradedAt: string;
  totalItems: number;
  answeredCount: number;
  correctCount: number;
  missedCount: number;
  unansweredCount: number;
  flaggedCount: number;
  accuracyPct: number;
  elapsedSeconds: number;
  defaultFilter: 'missed' | 'all';
  deterministicCostLabel: 'Instant score';
  returnUrl: string;
  topicUrl: string | null;
  debriefUrl: string;
  /** Whether the attempt's Course is currently open to the viewer (defaults to `true` when omitted). */
  isCourseOpen?: boolean;
  /** Release curriculum order (`displayOrder`) per `lessonId` for Topic Test primary-Step tie-breaking (#207/#208). */
  lessonOrderById?: Record<string, number>;
  topicBreakdown: TopicBreakdownRowDTO[];
  taskStatementBreakdown: TaskStatementBreakdownRowDTO[];
  masteryDelta: AttemptMasteryDeltaDTO;
  mockMeta?: MockResultMetadataDTO | null;
  items: ResultsItemDTO[];
}
