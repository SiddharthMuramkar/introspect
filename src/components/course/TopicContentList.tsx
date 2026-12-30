import Link from 'next/link';
import { BookOpen, Check, CheckCircle2, ClipboardCheck, FlaskConical } from 'lucide-react';
import type { LessonCompletionStatus } from '@/lib/course/home-service';
import { buildTopicContentSequence } from '@/lib/course/topic-order';
import { formatAccuracyPct } from '@/lib/mastery/types';
import { getScoreTextClass } from '@/lib/ui/score-bands';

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

  const rowLayoutClass = density === 'compact'
    ? 'flex flex-wrap items-center justify-between gap-x-2 gap-y-1'
    : 'flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-2.5';
  const rowClass = `group/row ${rowLayoutClass} min-h-11 border-l-2 px-2 py-1.5 text-ui leading-snug transition-colors sm:min-h-10 sm:px-3`;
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
                    ? 'border-accent bg-raised text-ink font-medium'
                    : 'border-transparent text-ink-muted hover:bg-raised hover:text-ink'
                }`}
              >
                <span className="flex min-w-0 flex-1 items-start gap-2">
                  {isLab ? (
                    <FlaskConical
                      aria-hidden="true"
                      className={`mt-[3px] size-3.5 shrink-0 ${
                        isNext ? 'text-ink' : isCompleted ? 'text-ok' : 'text-ink-muted'
                      }`}
                    />
                  ) : (
                    <BookOpen
                      aria-hidden="true"
                      className={`mt-[3px] size-3.5 shrink-0 ${
                        isNext ? 'text-ink' : isCompleted ? 'text-ok' : 'text-ink-faint'
                      }`}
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
                        <span className="text-note font-medium text-ink-muted">Lab</span>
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
                          {isInProgress && <span className="font-medium text-warn">In progress</span>}
                          {hasReviewFlag && (
                            <span
                              data-testid={`lesson-review-flag-${lesson.lessonId}`}
                              className="font-medium text-warn"
                            >
                              Review
                            </span>
                          )}
                          {isCompleted && (
                            <span className="inline-flex items-center text-ok">
                              <CheckCircle2 aria-hidden="true" className="size-4" />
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
                  ? 'border-warn bg-raised text-ink font-medium'
                  : isNext
                    ? 'border-accent bg-raised text-ink font-medium'
                    : 'border-transparent text-ink-muted hover:bg-raised hover:text-ink'
              }`}
            >
              <span className="flex min-w-0 flex-1 items-start gap-2">
                <ClipboardCheck
                  aria-hidden="true"
                  className={`mt-[3px] size-3.5 shrink-0 ${
                    isActive
                      ? 'text-warn'
                      : isNext
                        ? 'text-ink'
                        : isCompleted
                          ? 'text-ok'
                          : 'text-ink-faint'
                  }`}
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
                        {isActive && <span className="font-medium text-warn">In progress</span>}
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
                            className={`inline-flex items-center font-medium tabular-nums ${getScoreTextClass(
                              test.latestAccuracyPct!
                            )}`}
                          >
                            <span className="sr-only">Completed, </span>
                            {formatAccuracyPct(test.latestAccuracyPct)}
                          </span>
                        )}
                        {!isActive && !isNext && isCompleted && !hasScore && (
                          <span className="inline-flex items-center text-ok">
                            <Check aria-hidden="true" className="size-4" />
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
