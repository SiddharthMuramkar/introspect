'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronDown, ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import {
  TopicContentList,
  type TopicContentLessonItem,
  type TopicContentTestItem,
} from '@/components/course/TopicContentList';
import { getDomainTheme } from '@/lib/course/domain-theme';
import { formatExamDomainWeight } from '@/lib/course/learner-copy';
import type { MasteryBand } from '@/lib/mastery/types';

export interface CurriculumDomainRowStatus {
  kind: 'review_suggested' | 'mastery' | 'lesson_progress' | 'lesson_count' | 'coming_soon';
  label: string;
  className: string;
}

export interface CurriculumTopicItem {
  topicId: string;
  title: string;
  href: string;
  masteryBand: Exclude<MasteryBand, 'not_started'> | null;
  masteryLabel: string | null;
  reviewFlagStatus: string | null;
  lessons: readonly TopicContentLessonItem[];
  topicTests: readonly TopicContentTestItem[];
}

export interface CurriculumDomainItem {
  domainId: string;
  title: string;
  plainLine: string;
  weightPercent: number;
  displayOrder: number;
  hasPublishedContent: boolean;
  totalLessons: number;
  completedLessons: number;
  masteryBand: Exclude<MasteryBand, 'not_started'> | null;
  reviewFlagCount: number;
  status: CurriculumDomainRowStatus;
  topics: readonly CurriculumTopicItem[];
}

export interface CourseCurriculumNavigatorProps {
  examDomains: readonly CurriculumDomainItem[];
  defaultOpenDomainId: string | null;
  totalLessons: number;
  completedLessons: number;
  nextStepTarget?: { kind: 'lesson' | 'topic_test'; id: string } | null;
  activeAttemptFormId?: string | null;
}

function getMasteryTextClass(band: Exclude<MasteryBand, 'not_started'> | null): string {
  switch (band) {
    case 'mastered':
      return 'text-ok';
    case 'developing':
      return 'text-accent';
    case 'needs_review':
      return 'text-bad';
    default:
      return 'text-ink-faint';
  }
}

function getStatusPillClass(
  status: CurriculumDomainRowStatus,
  band: Exclude<MasteryBand, 'not_started'> | null
): string {
  if (status.kind === 'review_suggested') {
    return 'rounded-md border border-warn/30 bg-warn/10 px-2 py-0.5 text-warn';
  }
  if (status.kind === 'mastery') {
    if (band === 'mastered') {
      return 'rounded-md border border-ok/30 bg-ok/10 px-2 py-0.5 text-ok';
    }
    if (band === 'developing') {
      return 'rounded-md border border-accent/30 bg-accent/10 px-2 py-0.5 text-accent';
    }
    if (band === 'needs_review') {
      return 'rounded-md border border-bad/30 bg-bad/10 px-2 py-0.5 text-bad';
    }
  }
  if (status.kind === 'lesson_progress') {
    return 'text-ink-muted';
  }
  return 'text-ink-faint';
}

function formatTopicCountsLine(lessonCount: number, testCount: number): string {
  const parts: string[] = [];
  if (lessonCount > 0) {
    parts.push(lessonCount === 1 ? '1 lesson' : `${lessonCount} lessons`);
  }
  if (testCount > 0) {
    parts.push(testCount === 1 ? '1 test' : `${testCount} tests`);
  }
  return parts.join(' · ');
}

export function CourseCurriculumNavigator({
  examDomains,
  defaultOpenDomainId,
  totalLessons,
  completedLessons,
  nextStepTarget = null,
  activeAttemptFormId = null,
}: CourseCurriculumNavigatorProps) {
  const [openDomainIds, setOpenDomainIds] = useState<Set<string>>(() =>
    defaultOpenDomainId ? new Set([defaultOpenDomainId]) : new Set()
  );
  const [focusedDomainId, setFocusedDomainId] = useState<string | null>(
    () => defaultOpenDomainId ?? null
  );

  const nextLessonId = nextStepTarget?.kind === 'lesson' ? nextStepTarget.id : null;
  const nextTopicTestFormId = nextStepTarget?.kind === 'topic_test' ? nextStepTarget.id : null;

  const hasFinishedLessons = totalLessons > 0 && completedLessons > 0;
  const progressPct = hasFinishedLessons
    ? Math.min(100, Math.max(0, Math.round((completedLessons / totalLessons) * 100)))
    : 0;
  const courseProgressLabel =
    totalLessons === 0
      ? null
      : hasFinishedLessons
        ? `${completedLessons} of ${totalLessons} ${totalLessons === 1 ? 'lesson' : 'lessons'} done`
        : totalLessons === 1
          ? '1 lesson'
          : `${totalLessons} lessons`;

  const allOpen =
    examDomains.length > 0 && examDomains.every((domain) => openDomainIds.has(domain.domainId));

  function toggleDomain(domainId: string) {
    const isCurrentlyOpen = openDomainIds.has(domainId);
    setOpenDomainIds((prev) => {
      const next = new Set(prev);
      if (next.has(domainId)) {
        next.delete(domainId);
      } else {
        next.add(domainId);
      }
      return next;
    });
    if (!isCurrentlyOpen) {
      setFocusedDomainId(domainId);
    } else if (focusedDomainId === domainId) {
      const nextFocused =
        examDomains.find((d) => d.domainId !== domainId && openDomainIds.has(d.domainId))
          ?.domainId ?? null;
      setFocusedDomainId(nextFocused);
    }
  }

  function toggleAllDomains() {
    if (allOpen) {
      setOpenDomainIds(new Set());
      setFocusedDomainId(null);
      return;
    }
    setOpenDomainIds(new Set(examDomains.map((domain) => domain.domainId)));
    setFocusedDomainId((prev) => prev ?? defaultOpenDomainId ?? examDomains[0]?.domainId ?? null);
  }

  function jumpToDomain(domainId: string) {
    setFocusedDomainId(domainId);
    setOpenDomainIds((prev) => {
      if (prev.has(domainId)) return prev;
      const next = new Set(prev);
      next.add(domainId);
      return next;
    });

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const target = document.getElementById(`exam-domain-card-${domainId}`);
      if (target) {
        const prefersReducedMotion =
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        target.scrollIntoView({
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
          block: 'start',
        });
        const summaryEl = document.getElementById(`exam-domain-summary-${domainId}`);
        summaryEl?.focus({ preventScroll: true });
      }
    }
  }

  const totalWeight = examDomains.reduce((sum, d) => sum + Math.max(0, d.weightPercent), 0) || 100;
  const proportionalColumns = examDomains
    .map((d) => `${Math.max(12, d.weightPercent)}fr`)
    .join(' ');

  return (
    <section
      aria-labelledby="exam-domains-heading"
      data-testid="exam-domains-section"
      className="mt-5 border-t border-line/80 pt-4 sm:mt-9 sm:pt-7"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id="exam-domains-heading" className="text-title text-ink">
            Your course
          </h2>
          {courseProgressLabel && (
            <p
              data-testid="course-lesson-totals"
              className="text-note text-ink-faint tabular-nums"
            >
              {courseProgressLabel}
            </p>
          )}
        </div>

        {examDomains.length > 1 && (
          <button
            type="button"
            onClick={toggleAllDomains}
            data-testid="course-toggle-all-domains"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-line/80 bg-surface/40 px-2.5 py-1 text-note font-medium text-ink-muted transition-colors hover:border-ink-faint/40 hover:bg-raised/60 hover:text-ink sm:min-h-0"
          >
            {allOpen ? (
              <>
                <ChevronsDownUp aria-hidden="true" className="size-3.5 shrink-0" />
                Collapse all
              </>
            ) : (
              <>
                <ChevronsUpDown aria-hidden="true" className="size-3.5 shrink-0" />
                Expand all
              </>
            )}
          </button>
        )}
      </div>

      {hasFinishedLessons && (
        <div
          role="progressbar"
          aria-label="Course lessons completed"
          aria-valuemin={0}
          aria-valuenow={completedLessons}
          aria-valuemax={totalLessons}
          aria-valuetext={courseProgressLabel ?? undefined}
          data-testid="course-progress-bar"
          className="mt-3 h-1 w-full overflow-hidden rounded-full bg-line/70"
        >
          <div
            className="h-full rounded-full bg-accent transition-[width]"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}

      {examDomains.length > 0 && (
        <div
          className="mt-2.5 overflow-hidden rounded-xl border border-line bg-surface/40 sm:mt-5"
          data-testid="course-weight-jump-strip"
        >
          <div className="flex items-center justify-between gap-3 border-b border-line/70 px-3.5 py-1.5 sm:px-5 sm:py-2.5">
            <p className="text-note font-medium text-ink-muted">Exam weight</p>
            <p className="text-note text-ink-faint">Jump to an area</p>
          </div>

          {/* Mobile (< sm): unified proportional bar + hairline-divided jump strip inside the same frame */}
          <div className="sm:hidden">
            <div
              aria-hidden="true"
              className="flex h-1.5 w-full gap-px bg-line/40"
            >
              {examDomains.map((domain, index) => {
                const meta = getDomainTheme(domain.domainId, domain.displayOrder, index);
                const isFocused = focusedDomainId === domain.domainId;
                const widthPct = (Math.max(0, domain.weightPercent) / totalWeight) * 100;
                const segmentOpacity =
                  focusedDomainId === null
                    ? 'opacity-65'
                    : isFocused
                      ? 'opacity-95'
                      : 'opacity-35';
                return (
                  <div
                    key={domain.domainId}
                    className={`h-full transition-opacity ${meta.barBg} ${segmentOpacity}`}
                    style={{ width: `${widthPct}%` }}
                  />
                );
              })}
            </div>

            <div className="min-w-0 w-full overflow-x-auto">
              <div className="flex w-max min-w-full divide-x divide-line/65">
                {examDomains.map((domain, index) => {
                  const meta = getDomainTheme(domain.domainId, domain.displayOrder, index);
                  const isFocused = focusedDomainId === domain.domainId;

                  return (
                    <button
                      key={domain.domainId}
                      type="button"
                      onClick={() => jumpToDomain(domain.domainId)}
                      title={domain.plainLine}
                      data-testid={`exam-domain-jump-mobile-${domain.domainId}`}
                      className={`inline-flex min-h-11 shrink-0 items-center gap-2 px-3.5 py-2 text-note whitespace-nowrap tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent ${
                        isFocused
                          ? 'bg-raised/70 text-ink'
                          : 'bg-transparent text-ink-muted hover:bg-raised/40 hover:text-ink'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`size-1.5 shrink-0 rounded-full ${meta.dotBg}`}
                      />
                      <span className={isFocused ? 'font-semibold text-ink' : 'font-medium text-ink-body'}>
                        {meta.shortLabel}
                      </span>
                      <span className={isFocused ? 'font-semibold text-ink' : 'text-ink-faint'}>
                        {domain.weightPercent}%
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Desktop (sm+): proportional ribbon flush above hairline-divided area columns */}
          <div
            className="hidden divide-x divide-line/65 sm:grid"
            style={{ gridTemplateColumns: proportionalColumns }}
          >
            {examDomains.map((domain, index) => {
              const meta = getDomainTheme(domain.domainId, domain.displayOrder, index);
              const isFocused = focusedDomainId === domain.domainId;
              const barOpacity =
                focusedDomainId === null
                  ? 'opacity-65 group-hover/area:opacity-95'
                  : isFocused
                    ? 'opacity-95'
                    : 'opacity-35 group-hover/area:opacity-75';

              return (
                <button
                  key={domain.domainId}
                  type="button"
                  onClick={() => jumpToDomain(domain.domainId)}
                  title={domain.plainLine}
                  data-testid={`exam-domain-jump-${domain.domainId}`}
                  className={`group/area flex min-w-0 flex-col text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent ${
                    isFocused
                      ? 'bg-raised/65'
                      : 'bg-transparent hover:bg-raised/40'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`block h-1.5 w-full shrink-0 transition-opacity ${meta.barBg} ${barOpacity}`}
                  />
                  <span className="flex w-full flex-1 flex-col justify-between px-3 py-3 sm:px-3.5 sm:py-3.5 lg:px-4 lg:py-4">
                    <span className="flex w-full items-baseline justify-between gap-1.5">
                      <span
                        className={`text-ui font-semibold tracking-tight tabular-nums transition-colors lg:text-body ${
                          isFocused
                            ? 'text-ink'
                            : 'text-ink-body group-hover/area:text-ink'
                        }`}
                      >
                        {domain.weightPercent}%
                      </span>
                      <span
                        className={`text-note tabular-nums transition-colors ${
                          isFocused
                            ? 'text-ink-muted'
                            : 'text-ink-faint group-hover/area:text-ink-muted'
                        }`}
                      >
                        {meta.number}
                      </span>
                    </span>
                    <span
                      className={`mt-1 block w-full truncate text-note transition-colors ${
                        isFocused
                          ? 'font-medium text-ink'
                          : 'text-ink-muted group-hover/area:text-ink'
                      }`}
                    >
                      {meta.shortLabel}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="mt-2.5 space-y-1.5 sm:mt-5 sm:space-y-2.5">
        {examDomains.map((domain, index) => {
          const isOpen = openDomainIds.has(domain.domainId);
          const meta = getDomainTheme(domain.domainId, domain.displayOrder, index);
          const { status } = domain;
          const isNonUrgentStatus =
            status.kind === 'lesson_count' ||
            status.kind === 'lesson_progress' ||
            status.kind === 'coming_soon';
          const domainCompletedPct =
            domain.totalLessons > 0 && domain.completedLessons > 0
              ? Math.min(100, Math.round((domain.completedLessons / domain.totalLessons) * 100))
              : 0;
          const topicCountLabel =
            domain.topics.length > 0
              ? domain.topics.length === 1
                ? '1 topic'
                : `${domain.topics.length} topics`
              : null;

          return (
            <details
              key={domain.domainId}
              id={`exam-domain-card-${domain.domainId}`}
              open={isOpen}
              data-testid={`exam-domain-${domain.domainId}`}
              data-mastery-band={domain.masteryBand ?? 'not_started'}
              data-review-flag-count={domain.reviewFlagCount}
              className={`group relative scroll-mt-20 overflow-hidden rounded-xl border transition-colors before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-[2px] ${meta.railBg} ${
                isOpen
                  ? 'border-ink-faint/35 bg-surface/85 before:opacity-100'
                  : 'border-line bg-surface/40 before:opacity-45 hover:border-ink-faint/35 hover:bg-surface/65 hover:before:opacity-80'
              }`}
            >
              <summary
                id={`exam-domain-summary-${domain.domainId}`}
                data-testid={`exam-domain-summary-${domain.domainId}`}
                onClick={(e) => {
                  e.preventDefault();
                  toggleDomain(domain.domainId);
                }}
                className="flex min-h-11 items-center justify-between gap-2 rounded-xl py-2 pr-3 pl-3.5 select-none list-none transition-colors hover:bg-raised/45 group-open:rounded-b-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent sm:min-h-14 sm:gap-3 sm:px-5 sm:py-3.5 [&::-webkit-details-marker]:hidden"
              >
                <span className="flex min-w-0 items-start gap-2 sm:gap-3.5">
                  <span
                    className={`mt-[3px] w-4 shrink-0 text-note font-medium tabular-nums sm:w-6 ${
                      isOpen ? 'text-ink-muted' : 'text-ink-faint'
                    }`}
                  >
                    {meta.number}
                  </span>

                  <span className="min-w-0">
                    <span
                      data-testid={`exam-domain-plain-line-${domain.domainId}`}
                      className="block text-ui font-semibold leading-snug text-ink sm:text-body"
                    >
                      {domain.plainLine}
                    </span>
                    {domain.title !== domain.plainLine && (
                      <span
                        data-testid={`exam-domain-official-title-${domain.domainId}`}
                        className="mt-0.5 block text-note leading-tight text-ink-muted sm:leading-snug"
                      >
                        {domain.title}
                      </span>
                    )}
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-note leading-tight text-ink-faint tabular-nums sm:mt-1 sm:leading-snug">
                      <span>{formatExamDomainWeight(domain.weightPercent)}</span>
                      {topicCountLabel && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{topicCountLabel}</span>
                        </>
                      )}
                      {isNonUrgentStatus && (
                        <span className="inline-flex items-center gap-2 sm:hidden">
                          <span aria-hidden="true">·</span>
                          <span>{status.label}</span>
                        </span>
                      )}
                    </span>
                  </span>
                </span>

                <span className="flex shrink-0 items-center gap-2.5 sm:gap-3">
                  {domain.completedLessons > 0 && domain.totalLessons > 0 && (
                    <span
                      aria-hidden="true"
                      className="hidden h-1 w-14 overflow-hidden rounded-full bg-line/80 sm:inline-block"
                    >
                      <span
                        className={`block h-full rounded-full ${meta.barBg}`}
                        style={{ width: `${domainCompletedPct}%` }}
                      />
                    </span>
                  )}
                  <span
                    data-testid={`exam-domain-status-${domain.domainId}`}
                    data-status-kind={status.kind}
                    data-mastery-band={domain.masteryBand ?? 'not_started'}
                    className={`${
                      isNonUrgentStatus ? 'hidden sm:inline-flex' : 'inline-flex'
                    } items-center text-note font-medium tabular-nums ${getStatusPillClass(
                      status,
                      domain.masteryBand
                    )}`}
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
                <div className="grid grid-cols-1 gap-1.5 border-t border-line/70 p-2 sm:gap-3 sm:p-4 md:grid-cols-2">
                  {domain.topics.map((topic) => {
                    const topicCounts = formatTopicCountsLine(
                      topic.lessons.length,
                      topic.topicTests.length
                    );

                    return (
                      <div
                        key={topic.topicId}
                        data-testid={`course-topic-${topic.topicId}`}
                        className="flex flex-col rounded-lg border border-line/70 bg-canvas/65 p-2 sm:p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                          <h3 className="min-w-0 text-ui font-semibold leading-snug text-ink">
                            <Link
                              href={topic.href}
                              data-testid={`topic-link-${topic.topicId}`}
                              className="group/topic inline-flex min-h-9 items-center gap-1.5 py-0.5 transition-colors hover:text-accent sm:min-h-0"
                            >
                              <span className="group-hover/topic:underline underline-offset-4">
                                {topic.title}
                              </span>
                              <ArrowRight
                                aria-hidden="true"
                                className="size-3.5 shrink-0 text-ink-faint transition-transform group-hover/topic:translate-x-0.5 group-hover/topic:text-accent"
                              />
                            </Link>
                          </h3>

                          {(topic.reviewFlagStatus || topic.masteryLabel) && (
                            <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-note tabular-nums">
                              {topic.reviewFlagStatus && (
                                <span
                                  data-testid={`topic-review-flag-${topic.topicId}`}
                                  className="font-medium text-warn"
                                >
                                  {topic.reviewFlagStatus}
                                </span>
                              )}
                              {topic.masteryLabel && (
                                <span
                                  data-testid={`topic-mastery-${topic.topicId}`}
                                  data-mastery-band={topic.masteryBand ?? 'not_started'}
                                  className={`font-medium ${getMasteryTextClass(
                                    topic.masteryBand
                                  )}`}
                                >
                                  {topic.masteryLabel}
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        {topicCounts && (
                          <p className="mt-0.5 hidden text-note text-ink-faint tabular-nums sm:block">
                            {topicCounts}
                          </p>
                        )}

                        <TopicContentList
                          topicId={topic.topicId}
                          topicTitle={topic.title}
                          lessons={topic.lessons}
                          topicTests={topic.topicTests}
                          nextLessonId={nextLessonId}
                          nextTopicTestFormId={nextTopicTestFormId}
                          activeTopicTestFormId={activeAttemptFormId}
                          density="compact"
                        />
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="border-t border-line/70 px-5 py-4">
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
  );
}
