export type AssessmentFormKind = 'topic_test' | 'mock_exam';

export type AttemptStatus = 'in_progress' | 'submitted' | 'abandoned' | 'expired';

export type DisplayLetter = 'A' | 'B' | 'C' | 'D';

export interface ActiveAssessmentAttemptSummary {
  attemptId: string;
  formId: string;
  formKind: AssessmentFormKind;
  topicId: string | null;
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
  startedAt: string;
  submittedAt: string | null;
  answeredCount: number;
  questionCount: number;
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
  flagged: boolean;
  sequenceRev: number;
  updatedAt: string | null;
}

export interface AttemptItemDTO {
  itemPosition: number;
  itemId: string;
  itemRevisionId: string;
  slotId: string | null;
  scenarioId: string | null;
  stemMarkdown: string;
  options: AttemptOptionDTO[];
  response: AttemptResponseStateDTO;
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
  startedAt: string;
  expiresAt: string | null;
  submittedAt: string | null;
  abandonedAt: string | null;
  questionCount: number;
  answeredCount: number;
  flaggedCount: number;
  returnUrl: string;
  resultsUrl: string;
  items: AttemptItemDTO[];
}

export interface SaveResponseResultDTO {
  ok: true;
  stale: boolean;
  itemPosition: number;
  selectedOptionId: string | null;
  flagged: boolean;
  sequenceRev: number;
  savedAt: string;
}
