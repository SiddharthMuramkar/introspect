import Link from 'next/link';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { CourseHomeAbandonControl } from '@/components/assessments/CourseHomeAbandonControl';
import { ActiveMockCountdown } from '@/components/course/ActiveMockCountdown';
import { TopicContentList } from '@/components/course/TopicContentList';
import type {
  CourseHomeDTO,
  CourseHomeExamDomainDTO,
  CourseHomePrimaryActionDTO,
} from '@/lib/course/home-service';
import {
  formatAccuracyPct,
  MASTERY_BAND_LABELS,
  type MasteryBand,
} from '@/lib/mastery/types';
import type { OpenReviewFlagDTO } from '@/lib/mocks/types';

export interface CourseHomeViewProps {
  data: CourseHomeDTO;
  learnerEmail: string | null;
}

export interface ExamDomainRowStatus {
  kind: 'review_suggested' | 'mastery' | 'lesson_progress' | 'lesson_count' | 'coming_soon';
  label: string;
  className: string;
}

function getMasteryTextClass(band: MasteryBand): string {
  switch (band) {
    case 'mastered':
      return 'text-ok';
    case 'developing':
      return 'text-accent';
    case 'needs_review':
      return 'text-bad';
    case 'not_started':
    default:
      return 'text-ink-faint';
  }
}

function getDomainReviewFlagCount(domain: CourseHomeExamDomainDTO): number {
  const topicFlagTotal = domain.topics.reduce(
    (sum, topic) => sum + topic.openReviewFlags.length,
    0
  );
  return Math.max(domain.openReviewFlagCount, domain.openReviewFlags.length, topicFlagTotal);
}

/**
 * Picks the ONE single right-side status string for an Exam Domain row by exact priority:
 * 1. Any open Mock Exam review flag in this Exam Domain -> "Review suggested"
 * 2. Any Topic Test taken in this Exam Domain (Mastery != not_started) -> Mastery label
 * 3. Any Lesson finished in this Exam Domain -> "X of Y done"
 * 4. Otherwise -> "Y lessons" (or "Coming soon" when unpublished)
 * Never emits "Not started".
 */
export function getExamDomainRowStatus(domain: CourseHomeExamDomainDTO): ExamDomainRowStatus {
  if (getDomainReviewFlagCount(domain) > 0) {
    return {
      kind: 'review_suggested',
      label: 'Review suggested',
      className: 'text-warn',
    };
  }

  if (domain.mastery.band !== 'not_started') {
    return {
      kind: 'mastery',
      label: MASTERY_BAND_LABELS[domain.mastery.band] ?? domain.mastery.bandLabel,
      className: getMasteryTextClass(domain.mastery.band),
    };
  }

  if (domain.completedLessons > 0) {
    return {
      kind: 'lesson_progress',
      label: `${domain.completedLessons} of ${domain.totalLessons} done`,
      className: 'text-ink-muted',
    };
  }

  if (!domain.hasPublishedContent || domain.totalLessons === 0) {
    return {
      kind: 'coming_soon',
      label: 'Coming soon',
      className: 'text-ink-faint',
    };
  }

  return {
    kind: 'lesson_count',
    label: domain.totalLessons === 1 ? '1 lesson' : `${domain.totalLessons} lessons`,
    className: 'text-ink-faint',
  };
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
 * Resolves which single Exam Domain row starts open on `/course`.
 * Returns `null` (all five closed) when the next step does not belong to a Topic
 * (e.g. a Mock Exam next step, an active Mock Exam, or an empty release).
 */
export function resolveOpenExamDomainId(
  data: Pick<CourseHomeDTO, 'examDomains' | 'primaryAction' | 'activeAttempt'>
): string | null {
  const { examDomains, primaryAction, activeAttempt } = data;

  if (primaryAction.kind === 'take_mock_exam') {
    return null;
  }

  if (
    primaryAction.kind === 'resume_attempt' &&
    (activeAttempt?.formKind === 'mock_exam' ||
      (Boolean(primaryAction.mockFormId) && !primaryAction.topicId))
  ) {
    return null;
  }

  if (primaryAction.lessonId) {
    const matchedByLesson = examDomains.find((domain) =>
      domain.topics.some((topic) =>
        topic.lessons.some((lesson) => lesson.lessonId === primaryAction.lessonId)
      )
    );
    if (matchedByLesson) return matchedByLesson.domainId;
  }

  const targetTopicId =
    primaryAction.topicId ??
    (activeAttempt?.formKind === 'topic_test' ? activeAttempt.topicId : null);
  if (targetTopicId) {
    const matchedByTopic = examDomains.find((domain) =>
      domain.topics.some((topic) => topic.topicId === targetTopicId)
    );
    if (matchedByTopic) return matchedByTopic.domainId;
  }

  const targetFormId =
    primaryAction.formId ??
    (activeAttempt?.formKind === 'topic_test' ? activeAttempt.formId : null) ??
    extractTopicTestFormIdFromHref(primaryAction.ctaHref);
  if (targetFormId) {
    const matchedByForm = examDomains.find((domain) =>
      domain.topics.some((topic) =>
        topic.topicTests.some(
          (test) => test.formId === targetFormId || test.stableFormId === targetFormId
        )
      )
    );
    if (matchedByForm) return matchedByForm.domainId;
  }

  return null;
}

function formatTopicReviewFlagStatus(flags: readonly OpenReviewFlagDTO[]): string {
  const top = flags[0];
  if (!top) return 'Review suggested';
  const hasCounts =
    Number.isFinite(top.lastCorrect) &&
    Number.isFinite(top.lastTotal) &&
    top.lastTotal > 0;
  const scorePart = hasCounts
    ? `${top.lastCorrect} of ${top.lastTotal} right`
    : Number.isFinite(top.lastAccuracyPct)
      ? formatAccuracyPct(top.lastAccuracyPct)
      : null;
  const suffix = flags.length > 1 ? ` (+${flags.length - 1} more)` : '';
  return scorePart ? `Review suggested · ${scorePart}${suffix}` : `Review suggested${suffix}`;
}

function getDefaultPrimaryActionLabel(action: CourseHomePrimaryActionDTO): string {
  switch (action.kind) {
    case 'start_lesson':
      return 'Start here';
    case 'continue_lesson':
      return 'Continue';
    case 'next_lesson':
      return 'Next lesson';
    case 'resume_attempt':
      return 'In progress';
    case 'review_topic':
    case 'review_suggestion':
    case 'post_mocks_polish':
      return 'Worth another look';
    case 'all_lessons_completed':
      return 'Next';
    case 'take_mock_exam':
      return "You're ready";
    default:
      return 'Next';
  }
}

export function CourseHomeView({ data, learnerEmail }: CourseHomeViewProps) {
  const { primaryAction, examDomains, totals, activeAttempt } = data;
  const heroLabel = primaryAction.label?.trim() || getDefaultPrimaryActionLabel(primaryAction);
  const showActiveMockCountdown =
    primaryAction.kind === 'resume_attempt' &&
    activeAttempt?.formKind === 'mock_exam' &&
    Boolean(activeAttempt.expiresAt);

  const openDomainId = resolveOpenExamDomainId(data);

  const nextLessonId =
    primaryAction.kind === 'start_lesson' ||
    primaryAction.kind === 'continue_lesson' ||
    primaryAction.kind === 'next_lesson' ||
    primaryAction.kind === 'all_lessons_completed'
      ? primaryAction.lessonId
      : null;

  const activeTopicTestFormId =
    activeAttempt?.formKind === 'topic_test'
      ? activeAttempt.formId
      : primaryAction.kind === 'resume_attempt' && !primaryAction.mockFormId
        ? (primaryAction.formId ?? null)
        : null;

  const nextTopicTestFormId =
    primaryAction.kind === 'all_lessons_completed' && !nextLessonId
      ? (primaryAction.formId ?? extractTopicTestFormIdFromHref(primaryAction.ctaHref))
      : null;

  const hasFinishedLessons = totals.publishedLessons > 0 && totals.completedLessons > 0;
  const progressPct = hasFinishedLessons
    ? Math.min(100, Math.max(0, Math.round((totals.completedLessons / totals.publishedLessons) * 100)))
    : 0;
  const courseProgressLabel =
    totals.publishedLessons === 0
      ? null
      : hasFinishedLessons
        ? `${totals.completedLessons} of ${totals.publishedLessons} ${
            totals.publishedLessons === 1 ? 'lesson' : 'lessons'
          } done`
        : totals.publishedLessons === 1
          ? '1 lesson'
          : `${totals.publishedLessons} lessons`;

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main id="main-content" tabIndex={-1} className="page py-7 sm:py-10 focus:outline-none">
        <section
          aria-labelledby="course-home-headline"
          data-testid="course-home-primary-action"
          data-priority-kind={primaryAction.kind}
          className="max-w-3xl"
        >
          <p
            data-testid="course-home-primary-label"
            className="text-note font-medium text-ink-faint"
          >
            {heroLabel}
          </p>
          <h1
            id="course-home-headline"
            className="mt-1.5 font-display text-display text-balance break-words text-ink"
          >
            {primaryAction.headline}
          </h1>
          <p
            data-testid="course-home-primary-description"
            className="mt-2.5 max-w-[58ch] text-lead text-ink-muted"
          >
            {showActiveMockCountdown && activeAttempt?.expiresAt ? (
              <ActiveMockCountdown
                expiresAt={activeAttempt.expiresAt}
                serverNow={data.serverNow}
              />
            ) : (
              primaryAction.description
            )}
          </p>

          <div className="mt-5">
            <Link
              href={primaryAction.ctaHref}
              data-testid="primary-action-cta"
              className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
            >
              {primaryAction.ctaLabel}
            </Link>
          </div>

          {primaryAction.kind === 'resume_attempt' && primaryAction.attemptId && (
            <div className="mt-3.5">
              <CourseHomeAbandonControl
                attemptId={primaryAction.attemptId}
                learnerId={data.learnerId}
              />
            </div>
          )}
        </section>

        <section
          aria-labelledby="exam-domains-heading"
          data-testid="exam-domains-section"
          className="mt-8 max-w-3xl border-t border-line pt-7"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1.5">
            <h2 id="exam-domains-heading" className="text-title text-ink">
              Your course
            </h2>
            {courseProgressLabel && (
              <p
                data-testid="course-lesson-totals"
                className="text-note text-ink-muted tabular-nums"
              >
                {courseProgressLabel}
              </p>
            )}
          </div>

          {hasFinishedLessons && (
            <div
              role="progressbar"
              aria-label="Course lessons completed"
              aria-valuemin={0}
              aria-valuenow={totals.completedLessons}
              aria-valuemax={totals.publishedLessons}
              aria-valuetext={courseProgressLabel ?? undefined}
              data-testid="course-progress-bar"
              className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-raised"
            >
              <div
                className="h-full rounded-full bg-accent transition-[width]"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}

          <div className="mt-4 divide-y divide-line border-y border-line">
            {examDomains.map((domain) => {
              const isOpen = domain.domainId === openDomainId;
              const status = getExamDomainRowStatus(domain);
              const reviewFlagCount = getDomainReviewFlagCount(domain);

              return (
                <details
                  key={domain.domainId}
                  open={isOpen}
                  data-testid={`exam-domain-${domain.domainId}`}
                  data-mastery-band={domain.mastery.band}
                  data-review-flag-count={reviewFlagCount}
                  className="group"
                >
                  <summary
                    data-testid={`exam-domain-summary-${domain.domainId}`}
                    className="flex min-h-14 items-center justify-between gap-4 py-3 select-none list-none [&::-webkit-details-marker]:hidden"
                  >
                    <span className="min-w-0">
                      <span
                        data-testid={`exam-domain-plain-line-${domain.domainId}`}
                        className="block text-body font-medium leading-snug text-ink"
                      >
                        {domain.plainLine}
                      </span>
                      {domain.title !== domain.plainLine && (
                        <span
                          data-testid={`exam-domain-official-title-${domain.domainId}`}
                          className="mt-0.5 block text-note text-ink-faint"
                        >
                          {domain.title}
                        </span>
                      )}
                    </span>

                    <span className="flex shrink-0 items-center gap-2.5">
                      <span
                        data-testid={`exam-domain-status-${domain.domainId}`}
                        data-status-kind={status.kind}
                        data-mastery-band={domain.mastery.band}
                        className={`text-note font-medium tabular-nums ${status.className}`}
                      >
                        {status.label}
                      </span>
                      <ChevronDown
                        aria-hidden="true"
                        className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
                      />
                    </span>
                  </summary>

                  {domain.hasPublishedContent ? (
                    <div className="space-y-3 pb-4 pt-1">
                      {domain.topics.map((topic) => {
                        const hasTopicMastery = topic.mastery.band !== 'not_started';
                        const hasTopicReviewFlag = topic.openReviewFlags.length > 0;
                        const topicMasteryLabel =
                          MASTERY_BAND_LABELS[topic.mastery.band] ?? topic.mastery.bandLabel;

                        return (
                          <div
                            key={topic.topicId}
                            data-testid={`course-topic-${topic.topicId}`}
                            className="border-l border-line pl-3.5"
                          >
                            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                              <h3 className="min-w-0 text-ui font-semibold text-ink">
                                <Link
                                  href={topic.href}
                                  data-testid={`topic-link-${topic.topicId}`}
                                  className="inline-flex items-center py-0.5 hover:text-accent hover:underline underline-offset-4"
                                >
                                  {topic.title}
                                </Link>
                              </h3>

                              {(hasTopicReviewFlag || hasTopicMastery) && (
                                <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-note tabular-nums">
                                  {hasTopicReviewFlag && (
                                    <span
                                      data-testid={`topic-review-flag-${topic.topicId}`}
                                      className="font-medium text-warn"
                                    >
                                      {formatTopicReviewFlagStatus(topic.openReviewFlags)}
                                    </span>
                                  )}
                                  {hasTopicMastery && (
                                    <span
                                      data-testid={`topic-mastery-${topic.topicId}`}
                                      data-mastery-band={topic.mastery.band}
                                      className={`font-medium ${getMasteryTextClass(
                                        topic.mastery.band
                                      )}`}
                                    >
                                      {topicMasteryLabel}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>

                            <TopicContentList
                              topicId={topic.topicId}
                              topicTitle={topic.title}
                              lessons={topic.lessons}
                              topicTests={topic.topicTests}
                              nextLessonId={nextLessonId}
                              nextTopicTestFormId={nextTopicTestFormId}
                              activeTopicTestFormId={activeTopicTestFormId}
                              density="compact"
                            />
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="pb-4 pt-1">
                      <p className="text-note text-ink-faint">
                        Topics for this area are not yet available.
                      </p>
                    </div>
                  )}
                </details>
              );
            })}
          </div>
        </section>

        <section
          aria-label="Mock exams"
          data-testid="mock-exams-summary"
          className="mt-6 max-w-3xl"
        >
          <Link
            href="/mocks"
            data-testid="course-home-all-mocks-link"
            className="panel flex min-h-14 items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-raised"
          >
            <span className="min-w-0">
              <span className="block text-body font-medium leading-snug text-ink">
                Mock exams
              </span>
              <span className="mt-0.5 block text-note text-ink-faint">
                Four full-length practice exams, for when you&apos;ve done the lessons
              </span>
            </span>
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-ink-faint" />
          </Link>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
