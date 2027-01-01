import type {
  ActiveAssessmentAttemptSummary,
  ActiveTutorTurnHint,
  AttemptScenarioDTO,
  SubmittedAttemptHistoryItem,
} from '@/lib/assessments/types';

export type MockAttemptKind = 'first_attempt' | 'practice';

export interface MockDomainBreakdownRowDTO {
  domainId: string;
  code: string;
  title: string;
  plainLine?: string | null;
  weightPercent: number;
  correct: number;
  total: number;
  accuracyPct: number;
  belowThreshold: boolean;
}

export interface MockScenarioBreakdownRowDTO {
  scenarioId: string;
  title: string;
  archetype: string;
  displayOrder: number;
  correct: number;
  total: number;
  accuracyPct: number;
}

export interface MockReviewSuggestionEventDTO {
  taskStatementId: string;
  title: string;
  learnerLabel?: string | null;
  topicId: string;
  topicTitle: string;
  domainId: string;
  correct: number;
  total: number;
  accuracyPct: number;
  action: 'raised' | 'refreshed' | 'cleared';
}

export interface OpenReviewFlagDTO {
  taskStatementId: string;
  taskStatementTitle: string;
  learnerLabel?: string | null;
  topicId: string;
  topicTitle: string;
  domainId: string;
  domainCode: string;
  domainTitle: string;
  lastCorrect: number;
  lastTotal: number;
  lastAccuracyPct: number;
  sourceAttemptId: string;
  sourceStableFormId: string;
  raisedAt: string;
  topicHref: string;
}

export interface MockResultMetadataDTO {
  attemptId: string;
  stableFormId: string;
  attemptKind: MockAttemptKind;
  isFirstAttempt: boolean;
  isPractice: boolean;
  autoSubmittedOnExpiry: boolean;
  unscoredQuestions?: number;
  questionsPerMock?: number;
  examDomainCount?: number;
  domainBreakdown: MockDomainBreakdownRowDTO[];
  scenarioBreakdown: MockScenarioBreakdownRowDTO[];
  scenarios: AttemptScenarioDTO[];
  itemScenarioByPosition: Record<number, string | null>;
  reviewSuggestionsRaised: MockReviewSuggestionEventDTO[];
  reviewSuggestionsCleared: MockReviewSuggestionEventDTO[];
  recordedAt: string;
}

export interface MockReadinessGapDTO {
  kind: 'domain_below_mastered' | 'open_review_flag';
  id: string;
  label: string;
  detail: string;
  href: string;
  domainId: string;
  topicId: string | null;
  taskStatementId: string | null;
}

export interface MockFirstAttemptSummaryDTO {
  attemptId: string;
  overallCorrect: number;
  overallTotal: number;
  overallAccuracyPct: number;
  autoSubmittedOnExpiry: boolean;
  domainBreakdown: MockDomainBreakdownRowDTO[];
  recordedAt: string;
  resultsUrl: string;
}

export interface MockPracticeSummaryDTO {
  attemptId: string;
  overallCorrect: number;
  overallTotal: number;
  overallAccuracyPct: number;
  autoSubmittedOnExpiry: boolean;
  recordedAt: string;
  resultsUrl: string;
}

export interface MockExamScenarioSummaryDTO {
  scenarioId: string;
  archetype: string;
  displayOrder: number;
}

export interface MockExamSummaryDTO {
  formId: string;
  stableFormId: string;
  title: string;
  description: string;
  displayOrder: number;
  timeLimitSeconds: number;
  timeLimitMinutes: number;
  scenarioCount: number;
  itemCount: number;
  scenarios?: MockExamScenarioSummaryDTO[];
  isPublished: boolean;
  isColdBaselineForm: boolean;
  href: string;
  unlocked: true;
  firstAttempt: MockFirstAttemptSummaryDTO | null;
  practiceCount: number;
  latestPracticeAttempt: MockPracticeSummaryDTO | null;
  activeAttempt: ActiveAssessmentAttemptSummary | null;
}

export interface MockExamIndexExamDisplayDTO {
  examCode: string;
  shortName: string;
  questionsPerMock: number;
  timeLimitMinutes: number;
  unscoredQuestions: number;
  contractMockCount: number;
  domainPlainLines: Record<string, string>;
  domainShortLabels: Record<string, string>;
}

export interface MockExamIndexDTO {
  learnerId: string;
  contentReleaseId: string | null;
  activeAttempt: ActiveAssessmentAttemptSummary | null;
  allDomainsMastered: boolean;
  readinessGaps: MockReadinessGapDTO[];
  openReviewFlags: OpenReviewFlagDTO[];
  practicedScenarioArchetypes?: string[];
  examDisplay?: MockExamIndexExamDisplayDTO;
  mocks: MockExamSummaryDTO[];
}

export interface MockBriefingHistoryItemDTO extends SubmittedAttemptHistoryItem {
  attemptKind: MockAttemptKind;
  autoSubmittedOnExpiry: boolean;
}

export interface MockExamBriefingDTO {
  formId: string;
  stableFormId: string;
  title: string;
  description: string;
  displayOrder: number;
  questionCount: number;
  scenarioCount: number;
  timeLimitMinutes: number;
  timeLimitSeconds: number;
  timingPolicy: 'timed';
  unassistedPolicySummary: string;
  isPublished: boolean;
  isColdBaselineForm: boolean;
  nextAttemptKind: MockAttemptKind;
  firstAttemptScore: MockFirstAttemptSummaryDTO | null;
  practiceCount: number;
  showReadinessWarning: boolean;
  readinessGaps: MockReadinessGapDTO[];
  pastAttempts: MockBriefingHistoryItemDTO[];
  activeAttempt: ActiveAssessmentAttemptSummary | null;
  activeTutorTurn: ActiveTutorTurnHint | null;
  serverNow?: string;
}
