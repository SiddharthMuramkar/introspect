import Link from 'next/link';
import { Check } from 'lucide-react';
import type { LessonCompletionStatus } from '@/lib/course/home-service';
import { formatAccuracyPct } from '@/lib/mastery/types';

export interface TopicContentLessonItem {
  lessonId: string;
  title: string;
  status: LessonCompletionStatus;
  href?: string;
}

export interface TopicContentTestItem {
  formId: string;
  stableFormId?: string;
  title: string;
  href?: string;
  completed?: boolean;
  latestAccuracyPct?: number | null;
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

function getTestScoreClass(pct: number): string {
  if (pct >= 80) return 'text-ok';
  if (pct >= 65) return 'text-accent';
  return 'text-bad';
}

/**
 * Shared plain list of a Topic's Lessons followed by its Topic Test(s).
 * Reused inside open Exam Domain rows on `/course` (#82) and on `/topics/[topicId]` (#83).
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

  const rowSpacingClass =
    density === 'comfortable'
      ? 'min-h-11 py-2.5 sm:py-2.5'
      : 'min-h-10 py-1.5 sm:min-h-0 sm:py-1.5';

  const listLabel = topicTitle ? `${topicTitle} lessons and topic tests` : 'Lessons and topic tests';

  return (
    <ul
      aria-label={listLabel}
      data-testid={`topic-content-list-${topicId}`}
      className="mt-1.5 space-y-0.5"
    >
      {lessons.map((lesson) => {
        const href = lesson.href ?? `/lessons/${encodeURIComponent(lesson.lessonId)}`;
        const isNext = Boolean(nextLessonId && lesson.lessonId === nextLessonId);
        const isInProgress = lesson.status === 'in_progress';
        const isCompleted = lesson.status === 'completed';
        const hasStatus = isNext || isInProgress || isCompleted;

        return (
          <li
            key={lesson.lessonId}
            data-testid={`topic-content-lesson-${lesson.lessonId}`}
            data-next-step={isNext ? 'true' : undefined}
          >
            <Link
              href={href}
              data-testid={`${lessonLinkTestIdPrefix}${lesson.lessonId}`}
              aria-current={isNext ? 'step' : undefined}
              className={`group/row flex items-center justify-between gap-3 rounded-md px-2.5 ${rowSpacingClass} text-ui transition-colors ${
                isNext
                  ? 'border-l-2 border-accent bg-raised text-ink font-medium'
                  : 'text-ink-muted hover:bg-raised hover:text-ink'
              }`}
            >
              <span className="min-w-0 flex-1 break-words group-hover/row:underline underline-offset-4">
                {lesson.title}
              </span>
              {hasStatus && (
                <>
                  {' '}
                  <span
                    data-testid={`lesson-status-${lesson.lessonId}`}
                    className="inline-flex shrink-0 items-center gap-1.5 text-note"
                  >
                    {isNext && <span className="font-medium text-accent">Next</span>}
                    {isNext && isInProgress && (
                      <>
                        {' '}
                        <span aria-hidden="true" className="text-ink-faint">
                          ·
                        </span>{' '}
                      </>
                    )}
                    {isInProgress && <span className="font-medium text-warn">In progress</span>}
                    {isCompleted && (
                      <span className="inline-flex items-center text-ok">
                        <Check aria-hidden="true" className="size-4" />
                        <span className="sr-only">Completed</span>
                      </span>
                    )}
                  </span>
                </>
              )}
            </Link>
          </li>
        );
      })}

      {topicTests.map((test) => {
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

        return (
          <li
            key={test.formId}
            data-testid={`topic-content-test-${test.formId}`}
            data-next-step={isHighlighted ? 'true' : undefined}
          >
            <Link
              href={href}
              data-testid={`${testLinkTestIdPrefix}${test.formId}`}
              aria-current={isHighlighted ? 'step' : undefined}
              className={`group/row flex items-center justify-between gap-3 rounded-md px-2.5 ${rowSpacingClass} text-ui transition-colors ${
                isHighlighted
                  ? 'border-l-2 border-accent bg-raised text-ink font-medium'
                  : 'text-ink-muted hover:bg-raised hover:text-ink'
              }`}
            >
              <span className="min-w-0 flex-1 break-words group-hover/row:underline underline-offset-4">
                {test.title}
              </span>
              {hasStatus && (
                <>
                  {' '}
                  <span
                    data-testid={`topic-test-status-${test.formId}`}
                    className="inline-flex shrink-0 items-center gap-1.5 text-note"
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
                        className={`inline-flex items-center font-medium tabular-nums ${getTestScoreClass(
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
                </>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
