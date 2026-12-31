'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronDown } from 'lucide-react';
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
  studyPosition?: number;
  studyTotal?: number;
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
  shortLabel?: string;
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
  heading?: string;
  nextStepTarget?: { kind: 'lesson' | 'topic_test'; id: string } | null;
  activeAttemptFormId?: string | null;
}

function normalizeMasteryBandKey(
  band: Exclude<MasteryBand, 'not_started'> | null
): 'strong' | 'developing' | 'needs_review' | null {
  if (!band) return null;
  return band === 'mastered' ? 'strong' : band;
}

function getTopicMasteryPillClass(band: Exclude<MasteryBand, 'not_started'> | null): string {
  const key = normalizeMasteryBandKey(band);
  switch (key) {
    case 'strong':
      return 'bg-ok-soft text-ok';
    case 'developing':
      return 'bg-warn-soft text-warn';
    case 'needs_review':
      return 'bg-bad-soft text-bad';
    default:
      return 'bg-raised text-ink-faint';
  }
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
  heading = 'Your course',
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

  function syncDomainOpen(domainId: string, nextOpen: boolean) {
    const currentlyOpen = openDomainIds.has(domainId);
    if (currentlyOpen === nextOpen) return;

    setOpenDomainIds((prev) => {
      if (prev.has(domainId) === nextOpen) return prev;
      const next = new Set(prev);
      if (nextOpen) {
        next.add(domainId);
      } else {
        next.delete(domainId);
      }
      return next;
    });

    if (nextOpen) {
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
      className="mt-4 sm:mt-9"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id="exam-domains-heading" className="text-title text-ink">
            {heading}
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
            aria-expanded={allOpen}
            onClick={toggleAllDomains}
            data-testid="course-toggle-all-domains"
            className="btn-quiet min-h-11 sm:min-h-10"
          >
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
        )}
      </div>

      {totalLessons > 0 && (
        <div
          role="progressbar"
          aria-label="Course lessons completed"
          aria-valuemin={0}
          aria-valuenow={completedLessons}
          aria-valuemax={totalLessons}
          aria-valuetext={courseProgressLabel ?? undefined}
          data-testid="course-progress-bar"
          className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-raised sm:mt-3"
        >
          <div
            className={`h-full rounded-full transition-[width] ${
              progressPct >= 100 ? 'bg-ok' : 'bg-accent-fill'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}

      {examDomains.length > 0 && (
        <div
          className="mt-2.5 overflow-hidden rounded-xl border border-line bg-surface shadow-card sm:mt-4"
          data-testid="course-weight-jump-strip"
        >
          <div className="flex items-center justify-between gap-3 border-b border-line px-3 py-1.5 sm:px-4 sm:py-2.5">
            <p className="text-note font-medium text-ink-muted">Exam weight</p>
            <p className="text-note text-ink-faint">Jump to an area</p>
          </div>

          {/* Mobile (< sm): proportional domain-role stripe + hairline-divided jump strip */}
          <div className="sm:hidden">
            <div aria-hidden="true" className="flex h-1 w-full gap-px bg-canvas">
              {examDomains.map((domain, index) => {
                const meta = getDomainTheme(domain.domainId, domain.displayOrder, index);
                const widthPct = (Math.max(0, domain.weightPercent) / totalWeight) * 100;
                return (
                  <div
                    key={domain.domainId}
                    className={`h-full ${meta.barBg}`}
                    style={{ width: `${widthPct}%` }}
                  />
                );
              })}
            </div>

            <div className="w-full min-w-0 overflow-x-auto">
              <div className="flex w-max min-w-full divide-x divide-line">
                {examDomains.map((domain, index) => {
                  const meta = getDomainTheme(
                    domain.domainId,
                    domain.displayOrder,
                    index,
                    domain.shortLabel
                  );
                  const isFocused = focusedDomainId === domain.domainId;

                  return (
                    <button
                      key={domain.domainId}
                      type="button"
                      aria-pressed={isFocused}
                      aria-label={`${domain.plainLine} — ${formatExamDomainWeight(domain.weightPercent)}`}
                      onClick={() => jumpToDomain(domain.domainId)}
                      data-testid={`exam-domain-jump-mobile-${domain.domainId}`}
                      className={`inline-flex min-h-11 shrink-0 items-center gap-2 px-3.5 py-2 text-note whitespace-nowrap tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent ${
                        isFocused
                          ? 'bg-raised text-ink'
                          : 'bg-surface text-ink-muted hover:bg-raised hover:text-ink'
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

          {/* Desktop (sm+): proportional hairline-divided area columns with crisp 4px role top stripe */}
          <div
            className="hidden divide-x divide-line sm:grid"
            style={{ gridTemplateColumns: proportionalColumns }}
          >
            {examDomains.map((domain, index) => {
              const meta = getDomainTheme(
                domain.domainId,
                domain.displayOrder,
                index,
                domain.shortLabel
              );
              const isFocused = focusedDomainId === domain.domainId;

              return (
                <button
                  key={domain.domainId}
                  type="button"
                  aria-pressed={isFocused}
                  aria-label={`${domain.plainLine} — ${formatExamDomainWeight(domain.weightPercent)}`}
                  onClick={() => jumpToDomain(domain.domainId)}
                  data-testid={`exam-domain-jump-${domain.domainId}`}
                  className={`group/area flex min-h-10 min-w-0 flex-col text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent ${
                    isFocused
                      ? 'bg-raised'
                      : 'bg-surface hover:bg-raised'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`block h-1 w-full shrink-0 ${meta.barBg}`}
                  />
                  <span className="flex w-full flex-1 flex-col justify-between px-3 py-2.5 md:px-3.5 md:py-3 lg:px-4">
                    <span className="flex w-full items-baseline justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className={`size-1.5 shrink-0 rounded-full ${meta.dotBg}`}
                        />
                        <span
                          className={`text-ui font-semibold tracking-tight tabular-nums transition-colors lg:text-body ${
                            isFocused
                              ? 'text-ink'
                              : 'text-ink-body group-hover/area:text-ink'
                          }`}
                        >
                          {domain.weightPercent}%
                        </span>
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
                      className={`mt-1 block w-full break-words text-note transition-colors ${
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
          const meta = getDomainTheme(
            domain.domainId,
            domain.displayOrder,
            index,
            domain.shortLabel
          );
          const { status } = domain;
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
              onToggle={(e) => syncDomainOpen(domain.domainId, e.currentTarget.open)}
              data-testid={`exam-domain-${domain.domainId}`}
              data-mastery-band={domain.masteryBand ?? 'not_started'}
              data-review-flag-count={domain.reviewFlagCount}
              className="group scroll-mt-20 overflow-hidden rounded-xl border border-line bg-surface shadow-card"
            >
              <summary
                id={`exam-domain-summary-${domain.domainId}`}
                data-testid={`exam-domain-summary-${domain.domainId}`}
                className="grid min-h-11 list-none grid-cols-[minmax(0,1fr)_minmax(0,5.5rem)_auto] items-center gap-2 px-3 py-1.5 transition-colors hover:bg-raised focus-visible:outline-offset-[-2px] sm:min-h-10 sm:grid-cols-[minmax(0,1fr)_minmax(0,10rem)_auto] sm:gap-4 sm:px-5 sm:py-3.5 [&::-webkit-details-marker]:hidden"
              >
                <span className="flex min-w-0 items-start gap-2.5 sm:gap-3.5">
                  <span className="mt-[3px] flex shrink-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={`size-1.5 shrink-0 rounded-full ${meta.dotBg}`}
                    />
                    <span
                      className={`w-5 text-note font-medium tabular-nums ${
                        isOpen ? 'text-ink-muted' : 'text-ink-faint'
                      }`}
                    >
                      {meta.number}
                    </span>
                  </span>

                  <span className="min-w-0 break-words">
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
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-note leading-tight text-ink-faint tabular-nums sm:mt-1 sm:gap-y-1 sm:leading-snug">
                      <span>{formatExamDomainWeight(domain.weightPercent)}</span>
                      {topicCountLabel && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{topicCountLabel}</span>
                        </>
                      )}
                    </span>
                  </span>
                </span>
                <span
                  data-testid={`exam-domain-status-${domain.domainId}`}
                  data-status-kind={status.kind}
                  data-mastery-band={domain.masteryBand ?? 'not_started'}
                  className={`text-right text-note font-medium tabular-nums ${status.className}`}
                >
                  {status.label}
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
                />
              </summary>

              {domain.hasPublishedContent ? (
                <div
                  className={`grid grid-cols-1 gap-1.5 border-t border-line p-1.5 sm:p-5 ${
                    domain.topics.length > 1 ? 'md:grid-cols-2 md:gap-4' : ''
                  }`}
                >
                  {domain.topics.map((topic) => {
                    const baseCounts = formatTopicCountsLine(
                      topic.lessons.length,
                      topic.topicTests.length
                    );
                    const hasStudyPosition =
                      typeof topic.studyPosition === 'number' &&
                      topic.studyPosition > 0 &&
                      typeof topic.studyTotal === 'number' &&
                      topic.studyTotal > 0;
                    const topicCounts = hasStudyPosition
                      ? baseCounts
                        ? `Topic ${topic.studyPosition} of ${topic.studyTotal} · ${baseCounts}`
                        : `Topic ${topic.studyPosition} of ${topic.studyTotal}`
                      : baseCounts;
                    const masteryPillClass = getTopicMasteryPillClass(topic.masteryBand);

                    return (
                      <div
                        key={topic.topicId}
                        data-testid={`course-topic-${topic.topicId}`}
                        className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-canvas"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-2.5 py-0 sm:px-3.5 sm:py-2">
                          <div className="min-w-0">
                            <h3 className="min-w-0 text-ui font-semibold leading-snug text-ink">
                              <Link
                                href={topic.href}
                                data-testid={`topic-link-${topic.topicId}`}
                                className="group/topic inline-flex min-h-11 items-center gap-1.5 py-0.5 transition-colors hover:text-accent sm:min-h-10"
                              >
                                <span className="group-hover/topic:underline underline-offset-4">
                                  {topic.title}
                                </span>
                                <ArrowRight
                                  aria-hidden="true"
                                  className="size-3.5 shrink-0 text-ink-faint group-hover/topic:text-accent"
                                />
                              </Link>
                            </h3>
                            {topicCounts && (
                              <p className="hidden text-note text-ink-faint tabular-nums sm:block">
                                {topicCounts}
                              </p>
                            )}
                          </div>

                          {(topic.reviewFlagStatus || topic.masteryLabel) && (
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-note tabular-nums">
                              {topic.reviewFlagStatus && (
                                <span
                                  data-testid={`topic-review-flag-${topic.topicId}`}
                                  className="inline-flex items-center rounded-full bg-warn-soft px-2 py-0.5 font-medium text-warn"
                                >
                                  {topic.reviewFlagStatus}
                                </span>
                              )}
                              {topic.masteryLabel && (
                                <span
                                  data-testid={`topic-mastery-${topic.topicId}`}
                                  data-mastery-band={topic.masteryBand ?? 'not_started'}
                                  className={`inline-flex items-center rounded-full px-2 py-0.5 font-medium ${masteryPillClass}`}
                                >
                                  {topic.masteryLabel}
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="bg-surface">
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
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="border-t border-line px-5 py-4">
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
