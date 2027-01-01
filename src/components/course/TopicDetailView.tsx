import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav, type TopNavExamOption } from '@/components/chrome/TopNav';
import { TopicContentList } from '@/components/course/TopicContentList';
import type { ExamCode } from '@/lib/content/exam-registry';
import { getDomainTheme } from '@/lib/course/domain-theme';
import { attemptResultsHref, courseHomeHref } from '@/lib/course/exam-urls';
import type { TopicDetailDTO } from '@/lib/course/home-service';
import {
  formatCrossExamResumeButtonLabel,
  formatExamObjectiveLabel,
} from '@/lib/course/learner-copy';
import {
  formatAccuracyPct,
  MASTERY_BAND_LABELS,
  type MasteryBand,
} from '@/lib/mastery/types';

export interface TopicDetailViewProps {
  detail: TopicDetailDTO;
  learnerEmail: string | null;
  examCode?: ExamCode | null;
  showExamParam?: boolean;
  openExams?: readonly TopNavExamOption[];
}

function getTopicMasteryPillClass(band: MasteryBand): string {
  switch (band) {
    case 'mastered':
      return 'bg-ok-soft text-ok';
    case 'developing':
      return 'bg-warn-soft text-warn';
    case 'needs_review':
      return 'bg-bad-soft text-bad';
    default:
      return 'bg-raised text-ink-faint';
  }
}

function getScorePillClass(pct: number): string {
  if (pct >= 80) return 'bg-ok-soft text-ok';
  if (pct >= 65) return 'bg-warn-soft text-warn';
  return 'bg-bad-soft text-bad';
}

function formatElapsedShort(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatAttemptDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function extractLessonIdFromHref(href: string | null | undefined): string | null {
  if (!href) return null;
  const match = /^\/lessons\/([^/?#]+)/.exec(href.trim());
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function extractTopicTestFormIdFromHref(href: string | null | undefined): string | null {
  if (!href) return null;
  const match = /^\/topics\/[^/]+\/tests\/([^/?#]+)/.exec(href.trim());
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Formats the plain summary line under the Topic title:
 * - When `completedLessons === 0`:
 *   - 1 lesson, 1 test -> "1 lesson and a test"
 *   - N lessons, 1 test -> "N lessons and a test"
 *   - 1 lesson, M tests -> "1 lesson and M tests"
 *   - N lessons, M tests -> "N lessons and M tests"
 *   - N lessons, 0 tests -> "1 lesson" / "N lessons"
 * - When `completedLessons > 0`:
 *   - "X of Y lesson(s) done"
 */
export function formatTopicSummaryLine(params: {
  totalLessons: number;
  completedLessons: number;
  totalTests: number;
}): string {
  const { totalLessons, completedLessons, totalTests } = params;

  if (completedLessons > 0 && totalLessons > 0) {
    return `${completedLessons} of ${totalLessons} ${
      totalLessons === 1 ? 'lesson' : 'lessons'
    } done`;
  }

  if (totalLessons > 0) {
    const lessonPart = totalLessons === 1 ? '1 lesson' : `${totalLessons} lessons`;
    if (totalTests === 0) return lessonPart;
    if (totalTests === 1) return `${lessonPart} and a test`;
    return `${lessonPart} and ${totalTests} tests`;
  }

  if (totalTests === 1) return '1 test';
  if (totalTests > 1) return `${totalTests} tests`;
  return '';
}

export function TopicDetailView({
  detail,
  learnerEmail,
  examCode = null,
  showExamParam = false,
  openExams,
}: TopicDetailViewProps) {
  const effectiveShowExamParam = Boolean(showExamParam && examCode);
  const courseHref = examCode
    ? courseHomeHref({ exam: examCode, showExamParam: effectiveShowExamParam })
    : '/course';
  const {
    examDomain,
    topic,
    mastery,
    openReviewFlags,
    taskStatements,
    progressSummary,
    primaryAction,
    lessons,
    topicTests,
    pastAttempts,
    activeAttempt,
  } = detail;

  const openCourseCount = openExams?.length ?? 1;
  const isArchitectFoundations = !examCode || examCode === 'ccar-f';
  const domainTheme = getDomainTheme(
    examDomain.domainId,
    examDomain.displayOrder,
    0,
    examDomain.shortLabel
  );
  const areaLabel =
    domainTheme.shortLabel !== `Area ${domainTheme.areaIndex}`
      ? `Area ${domainTheme.areaIndex} · ${domainTheme.shortLabel}`
      : `Area ${domainTheme.areaIndex}`;
  const primaryCtaLabel =
    primaryAction.kind === 'resume_attempt' && activeAttempt
      ? formatCrossExamResumeButtonLabel({
          activeAttempt,
          targetExamCode: examCode ?? 'ccar-f',
          openCourseCount,
        })
      : primaryAction.ctaLabel;

  const summaryBase = formatTopicSummaryLine({
    totalLessons: progressSummary.totalLessons,
    completedLessons: progressSummary.completedLessons,
    totalTests: topicTests.length,
  });

  const hasMasteryResult = mastery.band !== 'not_started';
  const masteryLabel = MASTERY_BAND_LABELS[mastery.band] ?? mastery.bandLabel;
  const hasSlotCoverage = mastery.coveredSlots > 0 && mastery.requiredSlots > 0;

  const nextLessonId =
    primaryAction.kind === 'continue_lesson' || primaryAction.kind === 'start_lesson'
      ? (primaryAction.lessonId ?? extractLessonIdFromHref(primaryAction.ctaHref))
      : null;

  const targetLesson =
    (primaryAction.kind === 'continue_lesson' || primaryAction.kind === 'start_lesson') &&
    primaryAction.lessonId
      ? lessons.find((lesson) => lesson.lessonId === primaryAction.lessonId) ?? null
      : null;

  const targetTopicTest =
    !primaryAction.secondaryAction &&
    topicTests.length > 1 &&
    (primaryAction.kind === 'take_topic_test' || primaryAction.kind === 'retake_topic_test') &&
    primaryAction.formId
      ? topicTests.find(
          (test) =>
            test.formId === primaryAction.formId ||
            test.stableFormId === primaryAction.formId
        ) ?? null
      : null;

  const activeTopicTestFormId =
    activeAttempt?.formKind === 'topic_test' &&
    topicTests.some(
      (tt) =>
        tt.formId === activeAttempt.formId ||
        tt.stableFormId === activeAttempt.formId
    )
      ? activeAttempt.formId
      : primaryAction.kind === 'resume_attempt'
        ? (primaryAction.formId ?? null)
        : null;

  const nextTopicTestFormId =
    !activeTopicTestFormId &&
    (primaryAction.kind === 'take_topic_test' ||
      primaryAction.kind === 'retake_topic_test')
      ? (primaryAction.formId ?? extractTopicTestFormIdFromHref(primaryAction.ctaHref))
      : null;

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <TopNav
        learnerEmail={learnerEmail}
        examCode={examCode}
        showExamParam={effectiveShowExamParam}
        openExams={openExams}
      />

      <main id="main-content" tabIndex={-1} className="page flex-1 py-5 sm:py-8 focus:outline-none">
        {/* 1. Breadcrumb: Course / <Topic title> */}
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center justify-between gap-x-4 text-note text-ink-faint">
          <ol className="flex flex-wrap items-center gap-2">
            <li>
              <Link
                href={courseHref}
                className="inline-flex min-h-11 min-w-11 items-center py-1 text-ink-muted transition-colors hover:text-ink hover:underline underline-offset-4 sm:min-h-10 sm:min-w-10"
              >
                Course
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-ink">
              {topic.title}
            </li>
          </ol>
          <p className="inline-flex items-center gap-2 py-1 tabular-nums">
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full ${domainTheme.dotBg}`}
            />
            <span>{areaLabel}</span>
          </p>
        </nav>

        <section
          aria-labelledby="topic-detail-headline"
          data-testid="topic-detail-hero"
          className="mt-3 rounded-2xl border border-line bg-surface p-6 shadow-card sm:p-7"
        >
          <h1
            id="topic-detail-headline"
            className="font-display text-display text-balance break-words text-ink"
          >
            {topic.title}
          </h1>

          {(summaryBase || hasMasteryResult || hasSlotCoverage) && (
            <p
              data-testid="topic-detail-summary"
              className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-body tabular-nums text-ink-muted"
            >
              {summaryBase && <span>{summaryBase}</span>}
              {hasMasteryResult && (
                <>
                  {summaryBase && (
                    <span aria-hidden="true" className="text-ink-faint">
                      ·
                    </span>
                  )}
                  <span
                    data-testid="topic-detail-mastery"
                    data-mastery-band={mastery.band}
                    className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-note font-medium ${getTopicMasteryPillClass(mastery.band)}`}
                  >
                    {masteryLabel}
                  </span>
                </>
              )}
              {hasSlotCoverage && (
                <>
                  {(summaryBase || hasMasteryResult) && (
                    <span aria-hidden="true" className="text-ink-faint">
                      ·
                    </span>
                  )}
                  <span data-testid="topic-detail-slot-coverage" className="text-ink-faint">
                    {mastery.coveredSlots} of {mastery.requiredSlots} test{' '}
                    {mastery.requiredSlots === 1 ? 'question' : 'questions'} answered
                  </span>
                </>
              )}
            </p>
          )}

          <div className="action-row mt-5">
            <Link
              href={primaryAction.ctaHref}
              data-testid="topic-primary-cta"
              className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
            >
              {primaryCtaLabel}
            </Link>
            {primaryAction.secondaryAction ? (
              <Link
                href={primaryAction.secondaryAction.href}
                data-testid="topic-secondary-retake-cta"
                className="btn-quiet min-h-11 sm:min-h-10"
              >
                {primaryAction.secondaryAction.label}
              </Link>
            ) : (
              <>
                {targetLesson && (
                  <p
                    data-testid="topic-primary-lesson-title"
                    className="min-w-0 text-ui text-ink-muted break-words"
                  >
                    {targetLesson.title}
                  </p>
                )}
                {targetTopicTest && (
                  <p
                    data-testid="topic-primary-test-title"
                    className="min-w-0 text-ui text-ink-muted break-words"
                  >
                    {targetTopicTest.title}
                  </p>
                )}
              </>
            )}
          </div>
        </section>

        {/* 4. Review suggestions from a mock exam — rendered ONLY when open */}
        {openReviewFlags.length > 0 && (
          <section
            aria-labelledby="topic-review-suggestions-heading"
            data-testid="topic-review-suggestions"
            className="mt-6 overflow-hidden rounded-xl border border-line bg-surface shadow-card"
          >
            <div className="border-b border-line px-4 py-3 sm:px-5">
              <h2
                id="topic-review-suggestions-heading"
                className="text-ui font-semibold text-warn"
              >
                Review {openReviewFlags.length === 1 ? 'suggestion' : 'suggestions'} from a mock
                exam
              </h2>
            </div>
            <ul className="divide-y divide-line">
              {openReviewFlags.map((flag) => {
                const hasCounts =
                  Number.isFinite(flag.lastCorrect) &&
                  Number.isFinite(flag.lastTotal) &&
                  flag.lastTotal > 0;
                const scoreLabel = hasCounts
                  ? `${flag.lastCorrect} of ${flag.lastTotal} right`
                  : Number.isFinite(flag.lastAccuracyPct)
                    ? formatAccuracyPct(flag.lastAccuracyPct)
                    : null;
                const flagAccuracyPct = Number.isFinite(flag.lastAccuracyPct)
                  ? flag.lastAccuracyPct
                  : hasCounts
                    ? (flag.lastCorrect / flag.lastTotal) * 100
                    : 0;

                return (
                  <li
                    key={flag.taskStatementId}
                    data-testid={`topic-review-flag-row-${flag.taskStatementId}`}
                    className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5"
                  >
                    {!isArchitectFoundations ? (
                      <p className="min-w-0 text-ui text-ink-body break-words">
                        <span className="font-medium text-ink">
                          {flag.taskStatementTitle}
                        </span>
                        {flag.learnerLabel?.trim()
                          ? ` — ${flag.learnerLabel.trim()}`
                          : null}
                      </p>
                    ) : (
                      <p className="min-w-0 text-ui text-ink break-words">
                        {flag.taskStatementTitle}
                      </p>
                    )}
                    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-note tabular-nums">
                      {scoreLabel && (
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 font-semibold ${getScorePillClass(flagAccuracyPct)}`}
                        >
                          {scoreLabel}
                        </span>
                      )}
                      {flag.sourceAttemptId && (
                        <Link
                          href={attemptResultsHref(flag.sourceAttemptId)}
                          aria-label={`Mock exam results for ${flag.taskStatementTitle}`}
                          className="btn-quiet min-h-11 text-note sm:min-h-10"
                        >
                          Mock exam results
                        </Link>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* 5. One list: Lessons, then Topic Test(s) using shared TopicContentList */}
        {(lessons.length > 0 || topicTests.length > 0) && (
          <section
            aria-label="Lessons and topic tests"
            data-testid="topic-content-section"
            className="mt-6 overflow-hidden rounded-xl border border-line bg-surface shadow-card"
          >
            <TopicContentList
              topicId={topic.topicId}
              topicTitle={topic.title}
              lessons={lessons}
              topicTests={topicTests}
              nextLessonId={nextLessonId}
              nextTopicTestFormId={nextTopicTestFormId}
              activeTopicTestFormId={activeTopicTestFormId}
              lessonLinkTestIdPrefix="topic-lesson-link-"
              testLinkTestIdPrefix="topic-test-link-"
              density="comfortable"
            />
          </section>
        )}

        {/* 6. "Your results" — rendered ONLY once a test has been submitted */}
        {pastAttempts.length > 0 && (
          <section
            aria-labelledby="topic-past-attempts-heading"
            data-testid="topic-past-attempts-section"
            className="mt-8"
          >
            <h2 id="topic-past-attempts-heading" className="text-body font-semibold text-ink">
              Your results
            </h2>

            <ul className="mt-3 overflow-hidden rounded-xl border border-line bg-surface shadow-card divide-y divide-line">
              {pastAttempts.map((attempt) => {
                const scorePillClass = getScorePillClass(attempt.accuracyPct);
                const attemptDate = formatAttemptDate(attempt.submittedAt);
                return (
                  <li
                    key={attempt.attemptId}
                    data-testid={`topic-past-attempt-${attempt.attemptId}`}
                    className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5"
                  >
                    <div className="min-w-0">
                      <p className="text-ui font-medium text-ink break-words">
                        {attempt.formTitle}
                      </p>
                      <p className="mt-0.5 text-note text-ink-faint tabular-nums">
                        {attemptDate} · {formatElapsedShort(attempt.elapsedSeconds)}
                        {attempt.isPractice && (
                          <span
                            data-testid={`topic-practice-tag-${attempt.attemptId}`}
                            className="ml-2 font-medium text-ink-muted"
                          >
                            Practice
                          </span>
                        )}
                      </p>
                    </div>

                    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                      <span
                        data-testid={`topic-past-attempt-score-${attempt.attemptId}`}
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-note tabular-nums font-semibold ${scorePillClass}`}
                      >
                        {formatAccuracyPct(attempt.accuracyPct)} ({attempt.correctCount} /{' '}
                        {attempt.totalItems})
                      </span>
                      {attempt.hasDebriefSession && (
                        <Link
                          href={attempt.debriefUrl}
                          aria-label={`Continue going over mistakes for ${attempt.formTitle} (${attemptDate})`}
                          data-testid={`topic-past-attempt-debrief-${attempt.attemptId}`}
                          className="btn-quiet min-h-11 text-note sm:min-h-10"
                        >
                          Continue going over mistakes
                        </Link>
                      )}
                      <Link
                        href={attempt.resultsUrl}
                        aria-label={`Results for ${attempt.formTitle} (${attemptDate})`}
                        data-testid={`topic-past-attempt-link-${attempt.attemptId}`}
                        className="btn-quiet min-h-11 min-w-11 text-note sm:min-h-10 sm:min-w-10"
                      >
                        Results
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* 7. "What the exam expects" — closed native <details> with exact Anthropic objective titles only */}
        {taskStatements.length > 0 && (
          <section
            aria-label="What the exam expects"
            data-testid="topic-task-statements"
            className="mt-6"
          >
            <details
              data-testid="topic-exam-expects"
              className="group overflow-hidden rounded-xl border border-line bg-surface shadow-card"
            >
              <summary
                data-testid="topic-exam-expects-summary"
                className="flex min-h-11 list-none items-center justify-between gap-4 px-5 py-4 text-ui font-medium text-ink transition-colors hover:bg-raised focus-visible:outline-offset-[-2px] sm:min-h-10 [&::-webkit-details-marker]:hidden"
              >
                <span>What the exam expects</span>
                <ChevronDown
                  aria-hidden="true"
                  className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
                />
              </summary>
              <ul className="space-y-2.5 border-t border-line px-5 py-4">
                {taskStatements.map((ts) => {
                  const plainLine = ts.learnerLabel?.trim();
                  if (!isArchitectFoundations || plainLine) {
                    return (
                      <li key={ts.taskStatementId} className="text-ui text-ink-body">
                        <span className="font-medium text-ink">{ts.title}</span>
                        {plainLine ? ` — ${plainLine}` : null}
                      </li>
                    );
                  }
                  return (
                    <li key={ts.taskStatementId} className="text-ui text-ink-body">
                      <span className="font-medium text-ink tabular-nums">
                        {formatExamObjectiveLabel(ts.taskStatementId)}
                      </span>{' '}
                      — {ts.title}
                    </li>
                  );
                })}
              </ul>
            </details>
          </section>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
