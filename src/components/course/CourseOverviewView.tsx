import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav, type TopNavExamOption } from '@/components/chrome/TopNav';
import { VisitorHeader } from '@/components/chrome/VisitorHeader';
import { OverviewLookupRestoration } from '@/components/course/OverviewLookupRestoration';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import { PRODUCT_NAME } from '@/lib/brand';
import type { ExamCode } from '@/lib/content/exam-registry';
import type { ExamWordDTO, GuideDifferenceDTO } from '@/lib/content/projections';
import {
  ANTHROPIC_CERTIFICATION_LINKS,
  ANTHROPIC_LOGISTICS_CHECKED_ON,
  CANONICAL_EXAM_DOMAINS,
  CANONICAL_EXAM_TOPICS,
  CCAR_F_EXAM_FORMAT,
  CCAR_F_SECTION_17_EXCLUSIONS,
  CPN_AND_PEARSON_VUE_LOGISTICS,
  type CanonicalExamDomainBlueprint,
} from '@/lib/course/blueprint';
import { getDomainTheme } from '@/lib/course/domain-theme';
import {
  courseHomeHref,
  lessonHref,
  topicHref,
} from '@/lib/course/exam-urls';
import { formatExamDomainWeight, formatExamObjectiveLabel } from '@/lib/course/learner-copy';

export interface CourseOverviewObjective {
  taskStatementId: string;
  title: string;
}

export interface CourseOverviewTopic {
  topicId: string;
  title: string;
  href?: string;
}

export interface CourseOverviewPrimaryAction {
  href: string;
  ctaLabel: string;
  headline?: string | null;
}

export interface CourseOverviewCounts {
  lessons: number;
  topicTests: number;
  mockExams: number;
}

export interface CourseOverviewViewProps {
  learnerEmail?: string | null;
  isAuthenticated?: boolean;
  primaryAction?: CourseOverviewPrimaryAction | null;
  domains?: readonly CanonicalExamDomainBlueprint[];
  domainObjectives?: Record<string, CourseOverviewObjective[]>;
  domainTopics?: Record<string, CourseOverviewTopic[]>;
  courseCounts?: CourseOverviewCounts;
  examWords?: readonly ExamWordDTO[];
  guideDifferences?: readonly GuideDifferenceDTO[];
  examCode?: ExamCode | null;
  showExamParam?: boolean;
  openExams?: readonly TopNavExamOption[];
  guestLessonId?: string;
  sharedLessonIds?: readonly string[];
}

export function formatGuideDifferencesCheckedDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return isoDate;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

export function getOldestGuideDifferenceCheckedDate(
  guideDifferences: readonly GuideDifferenceDTO[]
): string {
  if (guideDifferences.length === 0) {
    return ANTHROPIC_LOGISTICS_CHECKED_ON;
  }
  const oldestIso = [...guideDifferences]
    .map((d) => d.checkedDate)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0];
  return formatGuideDifferencesCheckedDate(oldestIso);
}

function buildLookupLessonHref(
  lessonId: string,
  beatId: string,
  options: {
    exam: ExamCode;
    showExamParam: boolean;
    isSharedLesson: boolean;
    isVisitorFirstLesson: boolean;
  }
): string {
  return lessonHref(lessonId, {
    exam: options.exam,
    showExamParam: options.showExamParam,
    isSharedLesson: options.isSharedLesson,
    isVisitorFirstLesson: options.isVisitorFirstLesson,
    beatId,
    from: 'lookup',
  });
}

const EXAM_QA = [
  {
    question: "What's in it?",
    answer: '60 multiple-choice questions across four scenarios',
  },
  {
    question: 'How long is it?',
    answer: '120 minutes',
  },
  {
    question: 'What score passes?',
    answer: '720 out of 1000',
  },
  {
    question: 'Who can take it?',
    answer:
      'People who work at a company in the Claude Partner Network, using their work email. Anyone can take this course.',
  },
] as const;

const LOGISTICS_ITEMS = [
  CPN_AND_PEARSON_VUE_LOGISTICS.cpnEligibility,
  CPN_AND_PEARSON_VUE_LOGISTICS.registrationAndSso,
  CPN_AND_PEARSON_VUE_LOGISTICS.feesAndDiscounts,
  CPN_AND_PEARSON_VUE_LOGISTICS.pearsonVueDelivery,
  CPN_AND_PEARSON_VUE_LOGISTICS.registrationAndRetakes,
] as const;

const SUMMARY_CLASS =
  'flex min-h-11 list-none items-center justify-between gap-4 px-2 py-2 text-ui font-medium text-ink transition-colors hover:bg-raised group-open:bg-surface focus-visible:outline-offset-[-2px] sm:min-h-10 sm:px-3 sm:text-body [&::-webkit-details-marker]:hidden';

const INLINE_LINK_CLASS =
  'inline-flex min-h-11 min-w-11 items-center py-1 text-accent underline underline-offset-4 transition-colors hover:text-accent-hover sm:min-h-10 sm:min-w-10';

export function CourseOverviewView({
  learnerEmail = null,
  isAuthenticated,
  primaryAction = null,
  domains = CANONICAL_EXAM_DOMAINS,
  domainObjectives,
  domainTopics,
  courseCounts,
  examWords = [],
  guideDifferences = [],
  examCode = null,
  showExamParam = false,
  openExams,
  guestLessonId = GUEST_LESSON_ID,
  sharedLessonIds = [],
}: CourseOverviewViewProps) {
  const isSignedIn = isAuthenticated ?? Boolean(learnerEmail);
  const resolvedExam: ExamCode = examCode ?? 'ccar-f';
  const effectiveShowExamParam = Boolean(showExamParam);
  const effectiveGuestLessonId = guestLessonId || GUEST_LESSON_ID;
  const sharedLessonIdSet = new Set(sharedLessonIds);
  const oldestDifferenceDateLabel = getOldestGuideDifferenceCheckedDate(guideDifferences);
  const differencesByDomain = new Map<string, GuideDifferenceDTO[]>();
  for (const diff of guideDifferences) {
    const list = differencesByDomain.get(diff.domainId) ?? [];
    list.push(diff);
    differencesByDomain.set(diff.domainId, list);
  }
  const domainsWithDifferences = domains
    .map((domain, index) => ({
      domain,
      index,
      entries: differencesByDomain.get(domain.domainId) ?? [],
    }))
    .filter((group) => group.entries.length > 0);
  const cta: CourseOverviewPrimaryAction = isSignedIn
    ? primaryAction ?? {
        href: courseHomeHref({ exam: resolvedExam, showExamParam: effectiveShowExamParam }),
        ctaLabel: 'Go to course',
      }
    : {
        href: lessonHref(effectiveGuestLessonId, {
          exam: resolvedExam,
          showExamParam: effectiveShowExamParam,
          isVisitorFirstLesson: true,
        }),
        ctaLabel: 'Try the first lesson',
      };
  const nextStepHeadline = isSignedIn ? primaryAction?.headline?.trim() || null : null;

  const lessonCount =
    courseCounts && courseCounts.lessons > 0
      ? courseCounts.lessons
      : CCAR_F_EXAM_FORMAT.totalLessons;
  const topicTestCount =
    courseCounts && courseCounts.topicTests > 0
      ? courseCounts.topicTests
      : CCAR_F_EXAM_FORMAT.totalTopicTests;
  const mockExamCount =
    courseCounts && courseCounts.mockExams > 0
      ? courseCounts.mockExams
      : CCAR_F_EXAM_FORMAT.totalMockExams;
  const lessonCountLabel = lessonCount === 1 ? '1 lesson' : `${lessonCount} lessons`;
  const topicTestCountLabel =
    topicTestCount === 1 ? '1 topic test' : `${topicTestCount} topic tests`;
  const mockExamCountLabel = mockExamCount === 1 ? '1 mock exam' : `${mockExamCount} mock exams`;

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      {isSignedIn ? (
        <TopNav
          learnerEmail={learnerEmail}
          examCode={resolvedExam}
          showExamParam={effectiveShowExamParam}
          openExams={openExams}
        />
      ) : (
        <VisitorHeader
          currentPath="/course/overview"
          openExam={resolvedExam}
          showExamParam={effectiveShowExamParam}
        />
      )}

      <main id="main-content" tabIndex={-1} className="page flex-1 py-5 sm:py-8 focus:outline-none">
        <section
          aria-labelledby="course-overview-headline"
          data-testid="course-overview-hero"
          className="max-w-3xl"
        >
          <h1
            id="course-overview-headline"
            className="font-display text-display text-balance text-ink"
          >
            About the exam
          </h1>
          <p className="mt-2 max-w-[62ch] text-ui sm:text-lead text-ink-muted">
            The official {CCAR_F_EXAM_FORMAT.examName} ({CCAR_F_EXAM_FORMAT.examReferenceCode} v
            {CCAR_F_EXAM_FORMAT.examGuideVersion}) certification exam.
          </p>

          <dl
            data-testid="overview-exam-qa"
            className="mt-5 grid grid-cols-2 border-y border-line"
          >
            {EXAM_QA.map((item) => (
              <div key={item.question} className="min-w-0 border-line px-2 py-2.5 odd:border-r nth-[-n+2]:border-b sm:px-3 sm:py-3">
                <dt className="text-note font-medium text-ink-faint">{item.question}</dt>
                <dd className="mt-1 break-words text-ui font-medium tabular-nums text-ink">{item.answer}</dd>
              </div>
            ))}
          </dl>

          <div className="action-row mt-5">
            <Link
              href={cta.href}
              data-testid="overview-primary-cta"
              className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
            >
              {cta.ctaLabel}
            </Link>
            {nextStepHeadline && (
              <p
                data-testid="overview-primary-headline"
                className="min-w-0 text-ui text-ink-muted break-words"
              >
                Next: <span className="font-medium text-ink">{nextStepHeadline}</span>
              </p>
            )}
          </div>
        </section>

        <section
          aria-labelledby="overview-details-heading"
          data-testid="overview-details-list"
          className="mt-7 max-w-3xl divide-y divide-line border-y border-line"
        >
          <h2 id="overview-details-heading" className="sr-only">
            Exam details
          </h2>

          <details
            className="group"
            data-testid="overview-section-areas"
          >
            <summary className={SUMMARY_CLASS}>
              <span>The five areas and how much each counts</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
              />
            </summary>
            <div
              className="border-t border-line px-2 pt-3 pb-4 sm:px-3"
              data-testid="overview-exam-format"
            >
              <p className="text-ui text-ink-muted">
                Each exam draws {CCAR_F_EXAM_FORMAT.scenariosPerExam} of{' '}
                {CCAR_F_EXAM_FORMAT.totalScenarioArchetypes} enterprise scenarios across these five
                exam areas. This course includes {lessonCountLabel}, {topicTestCountLabel}, and{' '}
                {mockExamCountLabel}.
              </p>

              <ul className="mt-4 divide-y divide-line border-t border-line">
                {domains.map((domain, index) => {
                  const accent = getDomainTheme(domain.domainId, domain.displayOrder, index);
                  const topics =
                    domainTopics?.[domain.domainId] ??
                    CANONICAL_EXAM_TOPICS.filter((t) => t.domainId === domain.domainId).map(
                      (t) => ({
                        topicId: t.topicId,
                        title: t.title,
                        href: topicHref(t.topicId),
                      })
                    );
                  return (
                    <li key={domain.domainId} className="py-3.5 last:pb-0">
                      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span className="mt-1 flex shrink-0 items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className={`size-1.5 shrink-0 rounded-full ${accent.dotBg}`}
                            />
                            <span className="w-5 text-note font-medium text-ink-faint tabular-nums">
                              {accent.number}
                            </span>
                          </span>
                          <div className="min-w-0">
                            <h3 className="text-ui font-semibold text-ink">{domain.plainLine}</h3>
                            <p className="mt-0.5 text-note text-ink-muted">{domain.title}</p>
                          </div>
                        </div>
                        <span
                          data-testid={`overview-domain-weight-${domain.domainId}`}
                          className="text-note font-medium tabular-nums text-ink-muted"
                        >
                          {formatExamDomainWeight(domain.weightPercent)}
                        </span>
                      </div>

                      {topics.length > 0 && (
                        <ul className="mt-2 flex flex-wrap gap-x-4 pl-9 text-note text-ink-muted">
                          {topics.map((topic) => (
                            <li key={topic.topicId}>
                              {isSignedIn ? (
                                <Link
                                  href={topic.href ?? topicHref(topic.topicId)}
                                  className={INLINE_LINK_CLASS}
                                >
                                  {topic.title}
                                </Link>
                              ) : (
                                <span>{topic.title}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </details>

          <details
            className="group"
            data-testid="overview-section-objectives"
          >
            <summary className={SUMMARY_CLASS}>
              <span>All 30 exam objectives</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
              />
            </summary>
            <div className="space-y-5 border-t border-line px-2 pt-3 pb-4 sm:px-3">
              {domains.map((domain, index) => {
                const accent = getDomainTheme(domain.domainId, domain.displayOrder, index);
                const objectives = domainObjectives?.[domain.domainId] ?? [];
                return (
                  <div key={domain.domainId}>
                    <h3 className="flex flex-wrap items-baseline gap-2 text-ui font-semibold text-ink">
                      <span className="text-note font-medium text-ink-faint tabular-nums">
                        {accent.number}
                      </span>
                      <span>
                        {domain.title}{' '}
                        <span className="font-normal text-ink-faint">
                          ({formatExamDomainWeight(domain.weightPercent)})
                        </span>
                      </span>
                    </h3>
                    {objectives.length > 0 ? (
                      <ul className="mt-2.5 space-y-2 border-l border-line pl-4">
                        {objectives.map((obj) => (
                          <li key={obj.taskStatementId} className="text-ui text-ink-body">
                            <span className="font-medium text-ink tabular-nums">
                              {formatExamObjectiveLabel(obj.taskStatementId)}
                            </span>{' '}
                            — {obj.title}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1.5 text-ui text-ink-muted">
                        Exam objectives {domain.taskStatementRange}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </details>

          <details
            className="group"
            data-testid="overview-section-exclusions"
          >
            <summary className={SUMMARY_CLASS}>
              <span>What isn&apos;t on the exam</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
              />
            </summary>
            <div
              className="border-t border-line px-2 pt-3 pb-4 sm:px-3"
              data-testid="overview-exclusions"
            >
              <p className="text-ui text-ink-muted">
                These subjects are outside the exam scope. If you ask the Tutor about them during a
                lesson, it notes the boundary and points you to the closest exam concept.
              </p>
              <ul className="mt-3 divide-y divide-line border-t border-line">
                {CCAR_F_SECTION_17_EXCLUSIONS.map((item) => (
                  <li key={item.id} className="py-3 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-x-4">
                      <h3 className="text-ui font-medium text-ink">{item.title}</h3>
                      <span className="text-note text-ink-faint">{item.reference}</span>
                    </div>
                    <p className="mt-1 text-ui text-ink-muted">{item.summary}</p>
                  </li>
                ))}
              </ul>
            </div>
          </details>

          <details
            className="group"
            data-testid="overview-section-scoring"
          >
            <summary className={SUMMARY_CLASS}>
              <span>How we score your practice</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
              />
            </summary>
            <div
              className="space-y-4 border-t border-line px-4 pt-3.5 pb-5 text-ui text-ink-muted sm:px-5"
              data-testid="overview-scoring-vs-mastery"
            >
              <p>
                {PRODUCT_NAME}’s 80% practice target is separate from Anthropic’s official scaled
                passing score (720/1000). Never equate raw practice percentages directly with
                official scaled certification outcomes.
              </p>

              <div className="grid grid-cols-1 gap-5 border-t border-line pt-4 sm:grid-cols-2 sm:gap-8">
                <div>
                  <p className="text-note font-medium text-ink-muted">
                    Official exam passing score
                  </p>
                  <h3 className="mt-1 text-ui font-semibold text-ink">
                    720 out of 1000 (scaled 100–1,000)
                  </h3>
                  <p className="mt-1.5 text-ui text-ink-muted">
                    Anthropic sets the official pass mark at 720/1000 on a 100–1,000 scaled score
                    calibrated across exam forms; raw-to-scaled equating formulas are maintained
                    privately by Anthropic.
                  </p>
                </div>

                <div className="border-t border-line pt-4 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-8">
                  <p className="text-note font-medium text-ink-muted">
                    {PRODUCT_NAME} practice bar
                  </p>
                  <h3 className="mt-1 text-ui font-semibold text-ink">
                    {PRODUCT_NAME}’s 80% target on topic tests
                  </h3>
                  <p className="mt-1.5 text-ui text-ink-muted">
                    Your topic status comes only from your latest topic test answers taken without
                    the Tutor: Needs review (&lt; 65%), Almost there (65%–79%), and Mastered (≥ 80%
                    once all topic test questions are answered). If you take a topic test again on
                    the same day, that run is practice and doesn&apos;t change your status.
                  </p>
                </div>
              </div>

              <p className="border-t border-line pt-4 text-ui text-ink-muted">
                Mock exam scores stay separate from topic status and flag weak exam objectives for
                review. The Tutor stays off during topic tests and mock exams and never changes your
                score—it only helps you study and go over mistakes afterwards.
              </p>
            </div>
          </details>

          <details
            className="group"
            data-testid="overview-section-logistics"
          >
            <summary className={SUMMARY_CLASS}>
              <span>Booking, fees and retakes</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
              />
            </summary>
            <div
              className="space-y-4 border-t border-line px-2 pt-3 pb-4 sm:px-3"
              data-testid="overview-cpn-pearson"
            >
              <dl className="divide-y divide-line">
                {LOGISTICS_ITEMS.map((item) => (
                  <div key={item.heading} className="py-3 first:pt-0 last:pb-0">
                    <dt className="text-ui font-medium text-ink">{item.heading}</dt>
                    <dd className="mt-1 text-ui text-ink-muted">{item.details}</dd>
                  </div>
                ))}
              </dl>

              <div className="border-t border-line pt-3 text-note text-ink-muted">
                <span className="text-ink-faint">Official Anthropic &amp; Pearson VUE pages: </span>
                {ANTHROPIC_CERTIFICATION_LINKS.map((link, index) => (
                  <span key={link.href}>
                    {index > 0 ? ' · ' : ''}
                    <a
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={INLINE_LINK_CLASS}
                    >
                      {link.label}
                    </a>
                  </span>
                ))}
                {' · '}
                <span data-testid="overview-logistics-checked-on" className="text-ink-faint">
                  Checked on {ANTHROPIC_LOGISTICS_CHECKED_ON}
                </span>
              </div>
            </div>
          </details>

          <details
            className="group"
            data-testid="overview-section-words"
          >
            <summary className={SUMMARY_CLASS}>
              <span>Exam words</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
              />
            </summary>
            <div
              className="border-t border-line px-2 pt-3 pb-4 sm:px-3"
              data-testid="overview-exam-words"
            >
              <ul className="divide-y divide-line">
                {examWords.map((entry) => {
                  const canLink = isSignedIn || entry.lessonId === effectiveGuestLessonId;
                  const stepLabel = `Explained in ${entry.lessonTitle}, Step ${entry.stepNumber}`;
                  return (
                    <li key={entry.wordId} className="py-3 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-x-4">
                        <span className="text-ui font-medium text-ink">{entry.word}</span>
                        <span className="text-note text-ink-muted">
                          {canLink ? (
                            <Link
                              href={buildLookupLessonHref(entry.lessonId, entry.beatId, {
                                exam: resolvedExam,
                                showExamParam: effectiveShowExamParam,
                                isSharedLesson: sharedLessonIdSet.has(entry.lessonId),
                                isVisitorFirstLesson:
                                  !isSignedIn && entry.lessonId === effectiveGuestLessonId,
                              })}
                              data-overview-lookup-link="words"
                              className={INLINE_LINK_CLASS}
                            >
                              {stepLabel}
                            </Link>
                          ) : (
                            <span className="text-ink-faint">{stepLabel}</span>
                          )}
                        </span>
                      </div>
                      <p className="mt-1 text-ui text-ink-muted">
                        {entry.plainSentence}
                        {entry.webDevComparison ? ` ${entry.webDevComparison}` : ''}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </div>
          </details>

          <details
            className="group"
            data-testid="overview-section-differences"
          >
            <summary className={SUMMARY_CLASS}>
              <span>Where the exam guide and today&apos;s docs differ</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
              />
            </summary>
            <div
              className="border-t border-line px-2 pt-3 pb-4 sm:px-3"
              data-testid="overview-guide-differences"
            >
              <p className="text-ui text-ink-muted">
                We compared exam guide v1.2 with the official docs, last checked on{' '}
                {oldestDifferenceDateLabel}. The exam guide describes what the exam tests, so know
                its answer. At work, follow the docs.
              </p>

              {domainsWithDifferences.length > 0 && (
                <div className="mt-4 space-y-5">
                  {domainsWithDifferences.map(({ domain, index, entries }) => {
                    const accent = getDomainTheme(domain.domainId, domain.displayOrder, index);
                    return (
                      <div key={domain.domainId} data-testid={`guide-diff-domain-${domain.domainId}`}>
                        <h3 className="flex flex-wrap items-baseline gap-2 text-ui font-semibold text-ink">
                          <span className="text-note font-medium text-ink-faint tabular-nums">
                            {accent.number}
                          </span>
                          <span>{domain.title}</span>
                        </h3>
                        <div className="mt-2 divide-y divide-line border-y border-line">
                          {entries.map((diff) => {
                            const canLink = isSignedIn || diff.lessonId === effectiveGuestLessonId;
                            const learnLabel = `Learn it in ${diff.lessonTitle}, Step ${diff.stepNumber}`;
                            return (
                              <details
                                key={diff.diffId}
                                className="group/diff"
                                data-testid={`guide-diff-item-${diff.diffId}`}
                              >
                                <summary className="flex min-h-11 list-none items-center justify-between gap-4 px-2 py-2 text-ui text-ink transition-colors hover:bg-raised focus-visible:outline-offset-[-2px] sm:min-h-10 [&::-webkit-details-marker]:hidden">
                                  <span>{diff.situation}</span>
                                  <ChevronDown
                                    aria-hidden="true"
                                    className="size-3.5 shrink-0 text-ink-faint group-open/diff:rotate-180 motion-safe:transition-transform"
                                  />
                                </summary>
                                <div className="space-y-2 px-2 pt-1 pb-2 text-ui text-ink-muted">
                                  <p>
                                    <span className="font-medium text-ink">Exam guide:</span>{' '}
                                    {diff.examGuideSays}
                                  </p>
                                  <p>
                                    <span className="font-medium text-ink">Today:</span>{' '}
                                    {diff.todaySays}
                                  </p>
                                  <p className="flex flex-wrap items-center gap-x-3 text-note tabular-nums">
                                    {canLink ? (
                                      <Link
                                        href={buildLookupLessonHref(diff.lessonId, diff.beatId, {
                                          exam: resolvedExam,
                                          showExamParam: effectiveShowExamParam,
                                          isSharedLesson: sharedLessonIdSet.has(diff.lessonId),
                                          isVisitorFirstLesson:
                                            !isSignedIn &&
                                            diff.lessonId === effectiveGuestLessonId,
                                        })}
                                        data-overview-lookup-link="differences"
                                        data-lookup-diff-id={diff.diffId}
                                        className={INLINE_LINK_CLASS}
                                      >
                                        {learnLabel}
                                      </Link>
                                    ) : (
                                      <span>{learnLabel}</span>
                                    )}
                                    <a
                                      href={diff.docUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className={INLINE_LINK_CLASS}
                                    >
                                      {diff.docTitle}
                                    </a>
                                  </p>
                                </div>
                              </details>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </details>
        </section>
      </main>
      <OverviewLookupRestoration examCode={resolvedExam} />
      <SiteFooter />
    </div>
  );
}
