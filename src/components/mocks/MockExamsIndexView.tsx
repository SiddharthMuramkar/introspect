import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { ScoreMeter } from '@/components/assessments/ScoreMeter';
import {
  assessmentDisclosureChevron,
  assessmentDisclosureSummary,
  assessmentQuietAction,
} from '@/components/assessments/assessment-presentation';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav, type TopNavExamOption } from '@/components/chrome/TopNav';
import type { ExamCode } from '@/lib/content/exam-registry';
import {
  attemptHref,
  attemptResultsHref,
  firstMockOrCourseHref,
  topicHref,
} from '@/lib/course/exam-urls';
import {
  formatCrossExamResumeButtonLabel,
  formatLearnerTitle,
  formatMockExamName,
  formatTaskStatementPairedLine,
  getExamDomainPlainLine,
} from '@/lib/course/learner-copy';
import { numberToWord } from '@/lib/course/number-words';
import { formatAccuracyPct } from '@/lib/mastery/types';
import { formatRemainingTime } from '@/lib/mocks/format-remaining';
import {
  analyzeMockExamScenarios,
  formatMockExamScenarioLine,
  formatMockIndexReassuranceNote,
} from '@/lib/mocks/scenarios';
import type { MockExamIndexDTO } from '@/lib/mocks/types';
import { getScoreTextClass } from '@/lib/ui/score-bands';

export interface MockExamsIndexViewProps {
  data: MockExamIndexDTO;
  learnerEmail: string | null;
  examCode?: ExamCode | null;
  showExamParam?: boolean;
  openExams?: readonly TopNavExamOption[];
}

export function MockExamsIndexView({
  data,
  learnerEmail,
  examCode = null,
  showExamParam = false,
  openExams,
}: MockExamsIndexViewProps) {
  const { mocks, activeAttempt, openReviewFlags } = data;
  const resolvedExam: ExamCode = examCode ?? 'ccar-f';
  const effectiveShowExamParam = Boolean(showExamParam);
  const openCourseCount = openExams?.length ?? 1;
  const hasMultipleOpenCourses = openCourseCount >= 2;
  const examShortName =
    data.examDisplay?.shortName?.trim() ||
    openExams?.find((e) => e.examCode === resolvedExam)?.shortName?.trim() ||
    'Architect – Foundations';
  const questionsPerMock =
    typeof data.examDisplay?.questionsPerMock === 'number' &&
    data.examDisplay.questionsPerMock > 0
      ? data.examDisplay.questionsPerMock
      : 60;
  const timeLimitMinutes =
    typeof data.examDisplay?.timeLimitMinutes === 'number' &&
    data.examDisplay.timeLimitMinutes > 0
      ? data.examDisplay.timeLimitMinutes
      : 120;
  const unscoredQuestions =
    typeof data.examDisplay?.unscoredQuestions === 'number' &&
    data.examDisplay.unscoredQuestions > 0
      ? data.examDisplay.unscoredQuestions
      : 0;
  const displayMockCount =
    mocks.length > 0
      ? mocks.length
      : typeof data.examDisplay?.contractMockCount === 'number' &&
          data.examDisplay.contractMockCount > 0
        ? data.examDisplay.contractMockCount
        : 4;
  const forCourseSuffix = hasMultipleOpenCourses ? ` for ${examShortName}` : '';
  const baseIntroSentence =
    displayMockCount === 1
      ? `One full-length practice exam${forCourseSuffix}. It is ${questionsPerMock} questions in ${timeLimitMinutes} minutes, without the Tutor.`
      : `${numberToWord(displayMockCount, { capitalize: true })} full-length practice exams${forCourseSuffix}. Each is ${questionsPerMock} questions in ${timeLimitMinutes} minutes, without the Tutor.`;
  const unscoredSentence =
    unscoredQuestions > 0
      ? ` In the real exam ${numberToWord(unscoredQuestions, { capitalize: false })} of the ${questionsPerMock} don't count. Here all of them do.`
      : '';
  const introSentence = `${baseIntroSentence}${unscoredSentence}`;

  const scenarioAnalysis = analyzeMockExamScenarios({
    mocks: mocks.map((m) => ({
      formId: m.formId,
      stableFormId: m.stableFormId,
      displayOrder: m.displayOrder,
      isSubmitted: m.firstAttempt !== null,
      scenarios: m.scenarios,
      mock: m,
    })),
    practicedScenarioArchetypes: data.practicedScenarioArchetypes,
  });

  const suggestedMock = scenarioAnalysis.suggestedMock?.mock ?? null;
  const nextUntakenMock = suggestedMock ?? mocks[0] ?? null;
  const highlightedNextMockId = !activeAttempt ? (suggestedMock?.formId ?? null) : null;
  const nextMockTitle = nextUntakenMock
    ? formatMockExamName({
        displayOrder: nextUntakenMock.displayOrder,
        stableFormId: nextUntakenMock.stableFormId,
        formId: nextUntakenMock.formId,
        rawTitle: nextUntakenMock.title,
      })
    : 'Mock exam 1';

  const reassuranceNote = formatMockIndexReassuranceNote({
    suggestedMockTitle: suggestedMock ? nextMockTitle : null,
    suggestedNewScenarioCount: scenarioAnalysis.suggestedNewScenarioCount,
    hasSubmittedAnyMock: scenarioAnalysis.hasSubmittedAnyMock,
  });

  const primaryCta = activeAttempt
    ? {
        label: formatCrossExamResumeButtonLabel({
          activeAttempt,
          targetExamCode: resolvedExam,
          openCourseCount,
        }),
        href: activeAttempt.resumeUrl || attemptHref(activeAttempt.attemptId),
      }
    : nextUntakenMock
      ? {
          label: `Open ${nextMockTitle.toLowerCase()}`,
          href: nextUntakenMock.href,
        }
      : {
          label: 'Back to course',
          href: firstMockOrCourseHref({
            exam: resolvedExam,
            showExamParam: effectiveShowExamParam,
            firstMockFormId: null,
          }),
        };

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <TopNav
        learnerEmail={learnerEmail}
        examCode={resolvedExam}
        showExamParam={effectiveShowExamParam}
        openExams={openExams}
      />

      <main
        id="main-content"
        tabIndex={-1}
        data-testid="mock-exams-index-view"
        className="page flex-1 py-7 sm:py-8 focus:outline-none"
      >
        <section aria-labelledby="mocks-index-headline" className="max-w-3xl">
          <h1
            id="mocks-index-headline"
            className="font-display text-display text-balance text-ink"
          >
            Mock exams
          </h1>
          <p className="mt-3 max-w-[62ch] text-lead text-ink-muted">
            {introSentence}
          </p>

          <div className="mt-5">
            <Link
              href={primaryCta.href}
              data-testid="mocks-index-primary-cta"
              className="btn-primary btn-lg"
            >
              {primaryCta.label}
            </Link>
            {!activeAttempt && mocks.length > 0 && (
              <p
                data-testid="mocks-index-nothing-starts-note"
                className="mt-2.5 text-note text-ink-faint"
              >
                {reassuranceNote}
              </p>
            )}
          </div>
        </section>

        <section aria-label="Mock exams list" className="mt-6 max-w-3xl">
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
            {mocks.map((mock) => {
              const plainTitle = formatMockExamName({
                displayOrder: mock.displayOrder,
                stableFormId: mock.stableFormId,
                formId: mock.formId,
                rawTitle: mock.title,
              });
              const taken = mock.firstAttempt !== null;
              const rowActiveAttempt =
                mock.activeAttempt ??
                (activeAttempt &&
                activeAttempt.formKind === 'mock_exam' &&
                activeAttempt.formId === mock.formId
                  ? activeAttempt
                  : null);
              const isActiveRow = rowActiveAttempt !== null;
              const isNext = !isActiveRow && highlightedNextMockId === mock.formId;
              const isSingleLinkRow = !taken && !isActiveRow;
              const scenarioLine = formatMockExamScenarioLine(
                scenarioAnalysis.scenariosByFormId.get(mock.formId) ?? []
              );
              const resumeHref = rowActiveAttempt
                ? rowActiveAttempt.resumeUrl || attemptHref(rowActiveAttempt.attemptId)
                : mock.href;

              if (isSingleLinkRow) {
                return (
                  <li
                    key={mock.formId}
                    data-testid={`mock-index-card-${mock.formId}`}
                    data-suggested={isNext ? 'true' : undefined}
                  >
                    <Link
                      href={mock.href}
                      aria-label={`Open ${plainTitle.toLowerCase()}`}
                      className="group block cursor-pointer px-5 py-4 transition-colors hover:bg-raised-hover focus-visible:bg-raised-hover focus-visible:outline-offset-[-2px] sm:px-6"
                    >
                      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                        <span className="text-body font-semibold text-ink tabular-nums group-hover:text-accent group-hover:underline group-focus-visible:underline underline-offset-4">
                          {plainTitle}
                        </span>
                        {isNext && (
                          <span
                            data-testid={`mock-index-up-next-${mock.formId}`}
                            className="inline-flex items-center rounded-full bg-selection px-2.5 py-0.5 text-note font-medium text-accent"
                          >
                            Up next
                          </span>
                        )}
                        <span
                          data-testid={`mock-index-open-${mock.formId}`}
                          className="ms-auto shrink-0 text-ui font-medium text-accent group-hover:underline group-focus-visible:underline underline-offset-4"
                        >
                          Open
                        </span>
                      </span>
                      {scenarioLine && (
                        <span
                          data-testid={`mock-index-scenarios-${mock.formId}`}
                          className="mt-1 block text-note text-ink-faint"
                        >
                          {scenarioLine}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              }

              return (
                <li
                  key={mock.formId}
                  data-testid={`mock-index-card-${mock.formId}`}
                  className="px-5 py-4 sm:px-6"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      <Link
                        href={mock.href}
                        className={`${assessmentQuietAction} text-body font-semibold text-ink tabular-nums`}
                      >
                        {plainTitle}
                      </Link>
                      {rowActiveAttempt && (
                        <>
                          <span
                            data-testid={`mock-index-in-progress-${mock.formId}`}
                            className="text-note font-medium text-warn"
                          >
                            In progress
                          </span>
                          {typeof rowActiveAttempt.remainingSeconds === 'number' && (
                            <span
                              data-testid={`mock-index-remaining-${mock.formId}`}
                              className="text-note text-ink-muted tabular-nums"
                            >
                              {formatRemainingTime(rowActiveAttempt.remainingSeconds)}
                            </span>
                          )}
                        </>
                      )}
                      {mock.firstAttempt && (
                        <span className="inline-flex items-baseline gap-1.5">
                          <span
                            data-testid={`mock-index-first-score-${mock.formId}`}
                            className={`text-ui font-semibold tabular-nums ${getScoreTextClass(
                              mock.firstAttempt.overallAccuracyPct
                            )}`}
                          >
                            {formatAccuracyPct(mock.firstAttempt.overallAccuracyPct)}
                          </span>
                          <span className="text-note text-ink-faint">First attempt</span>
                        </span>
                      )}
                      {taken && mock.practiceCount > 0 && (
                        <span
                          data-testid={`mock-index-practice-count-${mock.formId}`}
                          className="text-note text-ink-faint tabular-nums"
                        >
                          {mock.practiceCount}{' '}
                          {mock.practiceCount === 1 ? 'retake' : 'retakes'}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4">
                      {mock.firstAttempt && (
                        <Link
                          href={mock.firstAttempt.resultsUrl}
                          data-testid={`mock-index-first-results-${mock.formId}`}
                          aria-label={`Results for ${plainTitle.toLowerCase()}`}
                          className={assessmentQuietAction}
                        >
                          Results
                        </Link>
                      )}
                      {rowActiveAttempt ? (
                        <Link
                          href={resumeHref}
                          data-testid={`mock-index-open-${mock.formId}`}
                          aria-label={`Resume ${plainTitle.toLowerCase()}`}
                          className={assessmentQuietAction}
                        >
                          Resume
                        </Link>
                      ) : (
                        <Link
                          href={mock.href}
                          data-testid={`mock-index-open-${mock.formId}`}
                          aria-label={`Open ${plainTitle.toLowerCase()}`}
                          className={assessmentQuietAction}
                        >
                          Open
                        </Link>
                      )}
                    </div>
                  </div>

                  {scenarioLine && (
                    <p
                      data-testid={`mock-index-scenarios-${mock.formId}`}
                      className="mt-1 text-note text-ink-faint"
                    >
                      {scenarioLine}
                    </p>
                  )}

                  {mock.firstAttempt && mock.firstAttempt.domainBreakdown.length > 0 && (
                    <details
                      data-testid={`mock-index-area-scores-${mock.formId}`}
                      className="group mt-1"
                    >
                      <summary className={`${assessmentDisclosureSummary} text-note text-ink-muted`}>
                        <span>Scores by exam area</span>
                        <ChevronDown
                          aria-hidden="true"
                          className={assessmentDisclosureChevron}
                        />
                      </summary>
                      <ul
                        aria-label={`${plainTitle} exam area scores`}
                        className="grid gap-x-8 gap-y-4 border-t border-line py-3 text-note sm:grid-cols-2"
                      >
                        {mock.firstAttempt.domainBreakdown.map((d) => {
                          const plainLine =
                            data.examDisplay?.domainPlainLines?.[d.domainId] ??
                            getExamDomainPlainLine(d.domainId);
                          return (
                            <li key={d.domainId} className="min-w-0">
                              <div className="flex items-baseline justify-between gap-3 tabular-nums">
                                <span className="min-w-0 break-words font-medium text-ink-muted">
                                  {d.title}
                                </span>
                                <span
                                  className={`shrink-0 font-semibold ${getScoreTextClass(
                                    d.accuracyPct
                                  )}`}
                                >
                                  {formatAccuracyPct(d.accuracyPct)}
                                </span>
                              </div>
                              {plainLine && (
                                <p className="mt-0.5 text-note text-ink-faint">{plainLine}</p>
                              )}
                              <ScoreMeter accuracyPct={d.accuracyPct} className="mt-2 w-full" />
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        {openReviewFlags.length > 0 && (
          <section aria-label="What to review" className="mt-6 max-w-3xl">
            <details
              data-testid="mocks-index-open-flags"
              className="group rounded-2xl border border-line bg-surface px-5 py-1.5 sm:px-6"
            >
              <summary className={assessmentDisclosureSummary}>
                <span className="flex flex-wrap items-baseline gap-x-2.5">
                  <span>What to review</span>
                  <span className="text-note text-ink-muted tabular-nums">
                    {openReviewFlags.length}
                  </span>
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className={assessmentDisclosureChevron}
                />
              </summary>
              <ul className="divide-y divide-line border-t border-line pb-1">
                {openReviewFlags.map((flag) => (
                  <li
                    key={flag.taskStatementId}
                    className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                  >
                    <div className="min-w-0">
                      <Link
                        href={flag.topicHref || topicHref(flag.topicId)}
                        className={`${assessmentQuietAction} text-ink`}
                      >
                        {formatLearnerTitle(flag.topicTitle)}
                      </Link>
                      <p className="mt-0.5 text-note text-ink-faint">
                        {formatTaskStatementPairedLine({
                          examId: resolvedExam,
                          taskStatementId: flag.taskStatementId,
                          title: flag.taskStatementTitle,
                          learnerLabel: flag.learnerLabel,
                          separator: ': ',
                        })}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-note tabular-nums">
                      <span className={`font-semibold ${getScoreTextClass(flag.lastAccuracyPct)}`}>
                        {flag.lastCorrect} of {flag.lastTotal} right (
                        {formatAccuracyPct(flag.lastAccuracyPct)})
                      </span>
                      {flag.sourceAttemptId && (
                        <Link
                          href={attemptResultsHref(flag.sourceAttemptId)}
                          className={`${assessmentQuietAction} text-note`}
                        >
                          Results
                        </Link>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          </section>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
