import Link from 'next/link';
import { Award, ChevronDown, Clock, FileText, Users } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { VisitorHeader } from '@/components/chrome/VisitorHeader';
import { OverviewLookupRestoration } from '@/components/course/OverviewLookupRestoration';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import { PRODUCT_NAME } from '@/lib/brand';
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

function buildLookupLessonHref(lessonId: string, beatId: string): string {
  return `/lessons/${encodeURIComponent(lessonId)}?beat=${encodeURIComponent(beatId)}&from=lookup`;
}

const EXAM_QA = [
  {
    question: "What's in it?",
    answer: '60 multiple-choice questions across four scenarios',
    icon: FileText,
  },
  {
    question: 'How long is it?',
    answer: '120 minutes',
    icon: Clock,
  },
  {
    question: 'What score passes?',
    answer: '720 out of 1000',
    icon: Award,
  },
  {
    question: 'Who can take it?',
    answer:
      'People who work at a company in the Claude Partner Network, using their work email. Anyone can take this course.',
    icon: Users,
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
  'flex min-h-12 items-center justify-between gap-4 rounded-xl px-4 py-3 sm:px-5 text-ui sm:text-body font-medium text-ink select-none list-none transition-colors hover:bg-raised/60 group-open:rounded-b-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent [&::-webkit-details-marker]:hidden';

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
}: CourseOverviewViewProps) {
  const isSignedIn = isAuthenticated ?? Boolean(learnerEmail);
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
    ? primaryAction ?? { href: '/course', ctaLabel: 'Go to course' }
    : { href: `/lessons/${GUEST_LESSON_ID}`, ctaLabel: 'Try the first lesson' };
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
  const totalWeight = domains.reduce((sum, d) => sum + Math.max(0, d.weightPercent), 0) || 100;

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      {isSignedIn ? (
        <TopNav learnerEmail={learnerEmail} />
      ) : (
        <VisitorHeader currentPath="/course/overview" />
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
            className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2"
          >
            {EXAM_QA.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.question}
                  className="panel flex items-start gap-3 px-4 py-3.5 transition-colors hover:border-ink-faint/35"
                >
                  <span
                    aria-hidden="true"
                    className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-accent/[0.08] text-accent"
                  >
                    <Icon className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <dt className="text-note font-medium text-ink-faint">{item.question}</dt>
                    <dd className="mt-0.5 text-ui font-medium text-ink">{item.answer}</dd>
                  </div>
                </div>
              );
            })}
          </dl>

          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link
              href={cta.href}
              data-testid="overview-primary-cta"
              className="btn-primary btn-lg shrink-0"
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
          aria-label="Exam details"
          data-testid="overview-details-list"
          className="mt-7 max-w-3xl space-y-2.5"
        >
          <details
            className="group panel overflow-hidden transition-colors hover:border-ink-faint/35"
            data-testid="overview-section-areas"
          >
            <summary className={SUMMARY_CLASS}>
              <span>The five areas and how much each counts</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="border-t border-line/70 px-4 pt-3.5 pb-5 sm:px-5" data-testid="overview-exam-format">
              <p className="text-note text-ink-muted">
                Each exam draws {CCAR_F_EXAM_FORMAT.scenariosPerExam} of{' '}
                {CCAR_F_EXAM_FORMAT.totalScenarioArchetypes} enterprise scenarios across these five
                exam areas. This course includes {lessonCountLabel}, {topicTestCountLabel}, and{' '}
                {mockExamCountLabel}.
              </p>

              <div
                aria-hidden="true"
                className="mt-3.5 flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-raised"
              >
                {domains.map((domain, index) => {
                  const accent = getDomainTheme(domain.domainId, domain.displayOrder, index);
                  const widthPct = (Math.max(0, domain.weightPercent) / totalWeight) * 100;
                  return (
                    <div
                      key={domain.domainId}
                      className={`h-full ${accent.barBg} opacity-85`}
                      style={{ width: `${widthPct}%` }}
                    />
                  );
                })}
              </div>

              <ul className="mt-3.5 space-y-2.5">
                {domains.map((domain, index) => {
                  const accent = getDomainTheme(domain.domainId, domain.displayOrder, index);
                  const topics =
                    domainTopics?.[domain.domainId] ??
                    CANONICAL_EXAM_TOPICS.filter((t) => t.domainId === domain.domainId).map(
                      (t) => ({
                        topicId: t.topicId,
                        title: t.title,
                        href: `/topics/${t.topicId}`,
                      })
                    );
                  const widthPct = (Math.max(0, domain.weightPercent) / totalWeight) * 100;
                  return (
                    <li
                      key={domain.domainId}
                      className={`relative overflow-hidden rounded-lg border border-line/80 bg-canvas/55 p-3.5 pl-4 before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-[3px] ${accent.railBg}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span
                            className={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded border text-note font-semibold tabular-nums ${accent.badgeClass}`}
                          >
                            {accent.number}
                          </span>
                          <div className="min-w-0">
                            <p className="text-ui font-medium text-ink">{domain.plainLine}</p>
                            <p className="text-note text-ink-muted">{domain.title}</p>
                          </div>
                        </div>
                        <span
                          data-testid={`overview-domain-weight-${domain.domainId}`}
                          className={`inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-note font-medium tabular-nums ${accent.pillClass}`}
                        >
                          {formatExamDomainWeight(domain.weightPercent)}
                        </span>
                      </div>

                      <div
                        aria-hidden="true"
                        className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-raised"
                      >
                        <div
                          className={`h-full rounded-full ${accent.barBg} opacity-75`}
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>

                      {topics.length > 0 && (
                        <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 text-note text-ink-muted">
                          {topics.map((topic) => (
                            <li key={topic.topicId}>
                              {isSignedIn ? (
                                <Link
                                  href={topic.href ?? `/topics/${encodeURIComponent(topic.topicId)}`}
                                  className="underline decoration-line underline-offset-4 hover:text-ink hover:decoration-ink-faint"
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
            className="group panel overflow-hidden transition-colors hover:border-ink-faint/35"
            data-testid="overview-section-objectives"
          >
            <summary className={SUMMARY_CLASS}>
              <span>All 30 exam objectives</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="space-y-5 border-t border-line/70 px-4 pt-3.5 pb-5 sm:px-5">
              {domains.map((domain, index) => {
                const accent = getDomainTheme(domain.domainId, domain.displayOrder, index);
                const objectives = domainObjectives?.[domain.domainId] ?? [];
                return (
                  <div key={domain.domainId}>
                    <h2 className="flex flex-wrap items-center gap-2 text-ui font-medium text-ink">
                      <span
                        className={`inline-flex size-6 shrink-0 items-center justify-center rounded border text-note font-semibold tabular-nums ${accent.badgeClass}`}
                      >
                        {accent.number}
                      </span>
                      <span>
                        {domain.title}{' '}
                        <span className="font-normal text-ink-faint">
                          ({formatExamDomainWeight(domain.weightPercent)})
                        </span>
                      </span>
                    </h2>
                    {objectives.length > 0 ? (
                      <ul
                        className={`mt-2.5 space-y-1.5 border-l-2 pl-4 ${accent.borderLeftClass}`}
                      >
                        {objectives.map((obj) => (
                          <li key={obj.taskStatementId} className="text-note text-ink-muted">
                            <span className="font-medium text-ink tabular-nums">
                              {formatExamObjectiveLabel(obj.taskStatementId)}
                            </span>{' '}
                            — {obj.title}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1.5 text-note text-ink-muted">
                        Exam objectives {domain.taskStatementRange}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </details>

          <details
            className="group panel overflow-hidden transition-colors hover:border-ink-faint/35"
            data-testid="overview-section-exclusions"
          >
            <summary className={SUMMARY_CLASS}>
              <span>What isn&apos;t on the exam</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="border-t border-line/70 px-4 pt-3.5 pb-5 sm:px-5" data-testid="overview-exclusions">
              <p className="text-note text-ink-muted">
                These subjects are outside the exam scope. If you ask the Tutor about them during a
                lesson, it notes the boundary and points you to the closest exam concept.
              </p>
              <ul className="mt-3 divide-y divide-line border-t border-line">
                {CCAR_F_SECTION_17_EXCLUSIONS.map((item) => (
                  <li key={item.id} className="py-3 last:pb-0">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <h2 className="text-ui font-medium text-ink">{item.title}</h2>
                      <span className="text-note text-ink-faint">{item.reference}</span>
                    </div>
                    <p className="mt-1 text-note text-ink-muted">{item.summary}</p>
                  </li>
                ))}
              </ul>
            </div>
          </details>

          <details
            className="group panel overflow-hidden transition-colors hover:border-ink-faint/35"
            data-testid="overview-section-scoring"
          >
            <summary className={SUMMARY_CLASS}>
              <span>How we score your practice</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div
              className="space-y-4 border-t border-line/70 px-4 pt-3.5 pb-5 text-ui text-ink-muted sm:px-5"
              data-testid="overview-scoring-vs-mastery"
            >
              <p>
                {PRODUCT_NAME}’s 80% practice target is separate from Anthropic’s official scaled
                passing score (720/1000). Never equate raw practice percentages directly with
                official scaled certification outcomes.
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-line/80 bg-canvas/55 p-4">
                  <p className="text-note font-medium text-accent">Official exam passing score</p>
                  <h2 className="mt-1 text-ui font-medium text-ink">
                    720 out of 1000 (scaled 100–1,000)
                  </h2>
                  <p className="mt-1.5 text-note text-ink-muted">
                    Anthropic sets the official pass mark at 720/1000 on a 100–1,000 scaled score
                    calibrated across exam forms; raw-to-scaled equating formulas are maintained
                    privately by Anthropic.
                  </p>
                </div>

                <div className="rounded-lg border border-line/80 bg-canvas/55 p-4">
                  <p className="text-note font-medium text-ok">{PRODUCT_NAME} practice bar</p>
                  <h2 className="mt-1 text-ui font-medium text-ink">
                    {PRODUCT_NAME}’s 80% target on topic tests
                  </h2>
                  <p className="mt-1.5 text-note text-ink-muted">
                    Your topic status comes only from your latest topic test answers taken without
                    the Tutor: Needs review (&lt; 65%), Almost there (65%–79%), and Mastered (≥ 80%
                    once all topic test questions are answered). If you take a topic test again on
                    the same day, that run is practice and doesn&apos;t change your status.
                  </p>
                </div>
              </div>

              <p className="text-note text-ink-muted">
                Mock exam scores stay separate from topic status and flag weak exam objectives for
                review. The Tutor stays off during topic tests and mock exams and never changes your
                score—it only helps you study and go over mistakes afterwards.
              </p>
            </div>
          </details>

          <details
            className="group panel overflow-hidden transition-colors hover:border-ink-faint/35"
            data-testid="overview-section-logistics"
          >
            <summary className={SUMMARY_CLASS}>
              <span>Booking, fees and retakes</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div
              className="space-y-4 border-t border-line/70 px-4 pt-3.5 pb-5 sm:px-5"
              data-testid="overview-cpn-pearson"
            >
              <dl className="divide-y divide-line">
                {LOGISTICS_ITEMS.map((item) => (
                  <div key={item.heading} className="py-3 first:pt-0 last:pb-0">
                    <dt className="text-ui font-medium text-ink">{item.heading}</dt>
                    <dd className="mt-1 text-note text-ink-muted">{item.details}</dd>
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
                      className="text-accent underline underline-offset-4 hover:text-accent-hover"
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
            className="group panel overflow-hidden transition-colors hover:border-ink-faint/35"
            data-testid="overview-section-words"
          >
            <summary className={SUMMARY_CLASS}>
              <span>Exam words</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="border-t border-line/70 px-4 pt-3.5 pb-5 sm:px-5" data-testid="overview-exam-words">
              <ul className="divide-y divide-line">
                {examWords.map((entry) => {
                  const canLink = isSignedIn || entry.lessonId === GUEST_LESSON_ID;
                  const stepLabel = `Explained in ${entry.lessonTitle}, Step ${entry.stepNumber}`;
                  return (
                    <li key={entry.wordId} className="py-3 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                        <span className="text-ui font-medium text-ink">{entry.word}</span>
                        <span className="text-note text-ink-muted">
                          {canLink ? (
                            <Link
                              href={buildLookupLessonHref(entry.lessonId, entry.beatId)}
                              data-overview-lookup-link="words"
                              className="underline decoration-line underline-offset-4 hover:text-ink hover:decoration-ink-faint"
                            >
                              {stepLabel}
                            </Link>
                          ) : (
                            <span className="text-ink-faint">{stepLabel}</span>
                          )}
                        </span>
                      </div>
                      <p className="mt-1 text-note text-ink-muted">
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
            className="group panel overflow-hidden transition-colors hover:border-ink-faint/35"
            data-testid="overview-section-differences"
          >
            <summary className={SUMMARY_CLASS}>
              <span>Where the exam guide and today&apos;s docs differ</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div
              className="border-t border-line/70 px-4 pt-3.5 pb-5 sm:px-5"
              data-testid="overview-guide-differences"
            >
              <p className="text-note text-ink-muted">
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
                        <h2 className="flex flex-wrap items-center gap-2 text-ui font-medium text-ink">
                          <span
                            className={`inline-flex size-6 shrink-0 items-center justify-center rounded border text-note font-semibold tabular-nums ${accent.badgeClass}`}
                          >
                            {accent.number}
                          </span>
                          <span>{domain.title}</span>
                        </h2>
                        <div className={`mt-2.5 space-y-1 border-l-2 pl-4 ${accent.borderLeftClass}`}>
                          {entries.map((diff) => {
                            const canLink = isSignedIn || diff.lessonId === GUEST_LESSON_ID;
                            const learnLabel = `Learn it in ${diff.lessonTitle}, Step ${diff.stepNumber}`;
                            return (
                              <details
                                key={diff.diffId}
                                className="group/diff"
                                data-testid={`guide-diff-item-${diff.diffId}`}
                              >
                                <summary className="flex cursor-pointer list-none items-baseline justify-between gap-4 py-1 text-note text-ink select-none transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
                                  <span>{diff.situation}</span>
                                  <ChevronDown
                                    aria-hidden="true"
                                    className="size-3.5 shrink-0 translate-y-0.5 text-ink-faint transition-transform group-open/diff:rotate-180"
                                  />
                                </summary>
                                <div className="space-y-1 pb-2 pt-0.5 text-note text-ink-muted">
                                  <p>
                                    <span className="font-medium text-ink">Exam guide:</span>{' '}
                                    {diff.examGuideSays}
                                  </p>
                                  <p>
                                    <span className="font-medium text-ink">Today:</span>{' '}
                                    {diff.todaySays}
                                  </p>
                                  <p className="pt-0.5">
                                    {canLink ? (
                                      <Link
                                        href={buildLookupLessonHref(diff.lessonId, diff.beatId)}
                                        data-overview-lookup-link="differences"
                                        data-lookup-diff-id={diff.diffId}
                                        className="text-accent underline underline-offset-4 hover:text-accent-hover"
                                      >
                                        {learnLabel}
                                      </Link>
                                    ) : (
                                      <span>{learnLabel}</span>
                                    )}
                                    {' · '}
                                    <a
                                      href={diff.docUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-accent underline underline-offset-4 hover:text-accent-hover"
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
      <OverviewLookupRestoration />
      <SiteFooter />
    </div>
  );
}
