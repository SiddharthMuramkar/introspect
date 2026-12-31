import Link from 'next/link';
import { BookOpen, Check, ClipboardCheck, FlaskConical, RotateCcw } from 'lucide-react';
import type { LessonCompletionStatus } from '@/lib/course/home-service';
import { buildTopicContentSequence } from '@/lib/course/topic-order';
import { formatAccuracyPct } from '@/lib/mastery/types';
import { getScoreTextClass } from '@/lib/ui/score-bands';

function getScorePillClass(pct: number): string {
  if (pct >= 80) return 'bg-ok-soft text-ok';
  if (pct >= 65) return 'bg-warn-soft text-warn';
  return 'bg-bad-soft text-bad';
}

export interface TopicContentLessonItem {
  lessonId: string;
  title: string;
  status: LessonCompletionStatus | 'upcoming';
  quizNeedsReview?: boolean;
  href?: string;
  isLab?: boolean;
}

export interface TopicContentTestItem {
  formId: string;
  stableFormId?: string;
  title: string;
  afterLessonId?: string | null;
  href?: string;
  completed?: boolean;
  latestAccuracyPct?: number | null;
  itemCount?: number;
}

export interface TopicContentListProps {
  topicId: string;
  topicTitle?: string;
  lessons: readonly TopicContentLessonItem[];
  topicTests: readonly TopicContentTestItem[];
  nextLessonId?: string | null;
  nextTopicTestFormId?: string | null;
  activeTopicTestFormId?: string | null;
  lessonLinkTestIdPrefix?: string;
  testLinkTestIdPrefix?: string;
  density?: 'compact' | 'comfortable';
}

function formatLessonListTitle(title: string, isLab: boolean): string {
  if (!isLab || !/^Lab:\s*/i.test(title)) return title;
  const stripped = title.replace(/^Lab:\s*/i, '').trim();
  if (!stripped) return title;
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

/**
 * Shared list of a Topic's Lessons followed by its Topic Test(s).
 * Reused inside open Exam Area cards on `/course` and on `/topics/[topicId]`.
 */
export function TopicContentList({
  topicId,
  topicTitle,
  lessons,
  topicTests,
  nextLessonId = null,
  nextTopicTestFormId = null,
  activeTopicTestFormId = null,
  lessonLinkTestIdPrefix = 'course-lesson-link-',
  testLinkTestIdPrefix = 'course-topic-test-link-',
  density = 'compact',
}: TopicContentListProps) {
  if (lessons.length === 0 && topicTests.length === 0) {
    return null;
  }

  const rowLayoutClass =
    density === 'compact'
      ? 'flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-2.5 py-1 sm:gap-x-2.5 sm:gap-y-1 sm:px-3.5 sm:py-2'
      : 'flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-5';
  const rowClass = `group/row ${rowLayoutClass} min-h-11 border-l-2 text-ui leading-snug transition-colors sm:min-h-10`;
  const rowMetaClass = 'inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1';
  const rowDividerClass = 'border-t border-line first:border-t-0';

  const listLabel = topicTitle ? `${topicTitle} lessons and topic tests` : 'Lessons and topic tests';
  const sequence = buildTopicContentSequence(lessons, topicTests);

  return (
    <ul
      aria-label={listLabel}
      data-testid={`topic-content-list-${topicId}`}
    >
      {sequence.map((entry) => {
        if (entry.kind === 'lesson') {
          const { lesson } = entry;
          const href = lesson.href ?? `/lessons/${encodeURIComponent(lesson.lessonId)}`;
          const isNext = Boolean(nextLessonId && lesson.lessonId === nextLessonId);
          const isInProgress = lesson.status === 'in_progress';
          const isCompleted = lesson.status === 'completed';
          const isLab = Boolean(lesson.isLab);
          const hasReviewFlag = isCompleted && Boolean(lesson.quizNeedsReview);
          const hasStatus = isNext || isInProgress || isCompleted;
          const displayTitle = formatLessonListTitle(lesson.title, isLab);
          const iconColorClass = isNext
            ? 'text-accent'
            : hasReviewFlag
              ? 'text-warn'
              : isCompleted
                ? 'text-ok'
                : isLab
                  ? 'text-ink-muted'
                  : 'text-ink-faint';

          return (
            <li
              key={`lesson:${lesson.lessonId}`}
              data-testid={`topic-content-lesson-${lesson.lessonId}`}
              data-next-step={isNext ? 'true' : undefined}
              className={rowDividerClass}
            >
              <Link
                href={href}
                data-testid={`${lessonLinkTestIdPrefix}${lesson.lessonId}`}
                aria-current={isNext ? 'step' : undefined}
                className={`${rowClass} ${
                  isNext
                    ? 'border-accent bg-raised text-ink font-medium hover:bg-raised-hover'
                    : 'border-transparent text-ink-body hover:bg-raised hover:text-ink'
                }`}
              >
                <span className="flex min-w-0 flex-1 items-start gap-2.5">
                  {isLab ? (
                    <FlaskConical
                      aria-hidden="true"
                      className={`mt-[3px] size-3.5 shrink-0 ${iconColorClass}`}
                    />
                  ) : (
                    <BookOpen
                      aria-hidden="true"
                      className={`mt-[3px] size-3.5 shrink-0 ${iconColorClass}`}
                    />
                  )}
                  <span className="min-w-0 break-words group-hover/row:underline underline-offset-4">
                    {displayTitle}
                  </span>
                </span>
                {(isLab || hasStatus) && (
                  <>
                    {' '}
                    <span className={rowMetaClass}>
                      {isLab && (
                        <span className="inline-flex items-center rounded-md border border-line bg-canvas px-1.5 py-0.5 text-note font-medium text-ink-muted">
                          Lab
                        </span>
                      )}
                      {hasStatus && (
                        <span
                          data-testid={`lesson-status-${lesson.lessonId}`}
                          className="inline-flex min-w-0 flex-wrap items-center gap-1.5 text-note"
                        >
                          {isNext && <span className="font-medium text-accent">Next</span>}
                          {isNext && (isInProgress || hasReviewFlag) && (
                            <>
                              {' '}
                              <span aria-hidden="true" className="text-ink-faint">
                                ·
                              </span>{' '}
                            </>
                          )}
                          {isInProgress && (
                            <span className="inline-flex items-center rounded-full bg-warn-soft px-2 py-0.5 font-medium text-warn">
                              In progress
                            </span>
                          )}
                          {hasReviewFlag && (
                            <span
                              data-testid={`lesson-review-flag-${lesson.lessonId}`}
                              className="inline-flex items-center gap-1 rounded-full bg-warn-soft px-2 py-0.5 font-medium text-warn"
                            >
                              <RotateCcw aria-hidden="true" className="size-3 shrink-0" />
                              Review
                            </span>
                          )}
                          {isCompleted && hasReviewFlag && (
                            <span className="sr-only">Completed</span>
                          )}
                          {isCompleted && !hasReviewFlag && (
                            <span className="inline-flex size-5 items-center justify-center rounded-full bg-ok-soft text-ok">
                              <Check aria-hidden="true" className="size-3.5" />
                              <span className="sr-only">Completed</span>
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                  </>
                )}
              </Link>
            </li>
          );
        }

        const { test, isFirstTrailingTest } = entry;
        const href =
          test.href ??
          `/topics/${encodeURIComponent(topicId)}/tests/${encodeURIComponent(test.formId)}`;
        const matchesForm = (targetId: string | null | undefined) =>
          Boolean(targetId && (test.formId === targetId || test.stableFormId === targetId));
        const isActive = matchesForm(activeTopicTestFormId);
        const isNext = !isActive && matchesForm(nextTopicTestFormId);
        const isHighlighted = isActive || isNext;
        const isCompleted = Boolean(test.completed);
        const hasScore =
          isCompleted &&
          typeof test.latestAccuracyPct === 'number' &&
          Number.isFinite(test.latestAccuracyPct);
        const hasStatus = isActive || isNext || isCompleted;
        const hasQuestionCount =
          typeof test.itemCount === 'number' && Number.isFinite(test.itemCount) && test.itemCount > 0;
        const showTopDivider = isFirstTrailingTest && lessons.length > 0;
        const testIconColorClass = isActive
          ? 'text-warn'
          : hasScore
            ? getScoreTextClass(test.latestAccuracyPct!)
            : isNext
              ? 'text-accent'
              : isCompleted
                ? 'text-ok'
                : 'text-ink-faint';

        return (
          <li
            key={`test:${test.formId}`}
            data-testid={`topic-content-test-${test.formId}`}
            data-next-step={isHighlighted ? 'true' : undefined}
            className={`${rowDividerClass}${showTopDivider ? ' border-dashed' : ''}`}
          >
            <Link
              href={href}
              data-testid={`${testLinkTestIdPrefix}${test.formId}`}
              aria-current={isHighlighted ? 'step' : undefined}
              className={`${rowClass} ${
                isActive
                  ? 'border-warn bg-raised text-ink font-medium hover:bg-raised-hover'
                  : isNext
                    ? 'border-accent bg-raised text-ink font-medium hover:bg-raised-hover'
                    : 'border-transparent text-ink-body hover:bg-raised hover:text-ink'
              }`}
            >
              <span className="flex min-w-0 flex-1 items-start gap-2.5">
                <ClipboardCheck
                  aria-hidden="true"
                  className={`mt-[3px] size-3.5 shrink-0 ${testIconColorClass}`}
                />
                <span className="min-w-0 break-words group-hover/row:underline underline-offset-4">
                  {test.title}
                </span>
              </span>
              {(hasQuestionCount || hasStatus) && (
                <>
                  {' '}
                  <span className={rowMetaClass}>
                    {hasQuestionCount && (
                      <span className="shrink-0 text-note text-ink-faint tabular-nums">
                        {test.itemCount} {test.itemCount === 1 ? 'question' : 'questions'}
                      </span>
                    )}
                    {hasStatus && (
                      <span
                        data-testid={`topic-test-status-${test.formId}`}
                        className="inline-flex min-w-0 flex-wrap items-center gap-1.5 text-note"
                      >
                        {isActive && (
                          <span className="inline-flex items-center rounded-full bg-warn-soft px-2 py-0.5 font-medium text-warn">
                            In progress
                          </span>
                        )}
                        {isNext && <span className="font-medium text-accent">Next</span>}
                        {isNext && hasScore && (
                          <>
                            {' '}
                            <span aria-hidden="true" className="text-ink-faint">
                              ·
                            </span>{' '}
                          </>
                        )}
                        {!isActive && hasScore && (
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 font-medium tabular-nums ${getScorePillClass(
                              test.latestAccuracyPct!
                            )}`}
                          >
                            <span className="sr-only">Completed, </span>
                            {formatAccuracyPct(test.latestAccuracyPct)}
                          </span>
                        )}
                        {!isActive && !isNext && isCompleted && !hasScore && (
                          <span className="inline-flex size-5 items-center justify-center rounded-full bg-ok-soft text-ok">
                            <Check aria-hidden="true" className="size-3.5" />
                            <span className="sr-only">Completed</span>
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                </>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
