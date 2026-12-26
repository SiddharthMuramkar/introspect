import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { VisitorHeader } from '@/components/chrome/VisitorHeader';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import { PRODUCT_NAME } from '@/lib/brand';
import {
  ANTHROPIC_CERTIFICATION_LINKS,
  CANONICAL_EXAM_DOMAINS,
  CANONICAL_EXAM_TOPICS,
  CCAR_F_EXAM_FORMAT,
  CCAR_F_SECTION_17_EXCLUSIONS,
  CPN_AND_PEARSON_VUE_LOGISTICS,
  type CanonicalExamDomainBlueprint,
} from '@/lib/course/blueprint';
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
  'flex min-h-12 items-center justify-between gap-4 py-3 text-ui sm:text-body font-medium text-ink select-none list-none [&::-webkit-details-marker]:hidden';

export function CourseOverviewView({
  learnerEmail = null,
  isAuthenticated,
  primaryAction = null,
  domains = CANONICAL_EXAM_DOMAINS,
  domainObjectives,
  domainTopics,
  courseCounts,
}: CourseOverviewViewProps) {
  const isSignedIn = isAuthenticated ?? Boolean(learnerEmail);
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

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      {isSignedIn ? (
        <TopNav learnerEmail={learnerEmail} />
      ) : (
        <VisitorHeader currentPath="/course/overview" />
      )}

      <main id="main-content" tabIndex={-1} className="page py-8 sm:py-10 focus:outline-none">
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
            className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2"
          >
            {EXAM_QA.map((item) => (
              <div key={item.question} className="panel px-4 py-3.5">
                <dt className="text-note font-medium text-ink-faint">{item.question}</dt>
                <dd className="mt-1 text-ui font-medium text-ink">{item.answer}</dd>
              </div>
            ))}
          </dl>

          <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2">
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
          className="mt-8 max-w-3xl divide-y divide-line border-y border-line"
        >
          <details className="group" data-testid="overview-section-areas">
            <summary className={SUMMARY_CLASS}>
              <span>The five areas and how much each counts</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="pt-1 pb-5" data-testid="overview-exam-format">
              <p className="mb-3 text-note text-ink-muted">
                Each exam draws {CCAR_F_EXAM_FORMAT.scenariosPerExam} of{' '}
                {CCAR_F_EXAM_FORMAT.totalScenarioArchetypes} enterprise scenarios across these five
                exam areas. This course includes {lessonCountLabel}, {topicTestCountLabel}, and{' '}
                {mockExamCountLabel}.
              </p>
              <ul className="divide-y divide-line border-t border-line">
                {domains.map((domain) => {
                  const topics =
                    domainTopics?.[domain.domainId] ??
                    CANONICAL_EXAM_TOPICS.filter((t) => t.domainId === domain.domainId).map(
                      (t) => ({
                        topicId: t.topicId,
                        title: t.title,
                        href: `/topics/${t.topicId}`,
                      })
                    );
                  return (
                    <li key={domain.domainId} className="py-3.5 first:pt-3 last:pb-0">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                        <div className="min-w-0">
                          <p className="text-ui font-medium text-ink">{domain.plainLine}</p>
                          <p className="text-note text-ink-muted">{domain.title}</p>
                        </div>
                        <span
                          data-testid={`overview-domain-weight-${domain.domainId}`}
                          className="shrink-0 text-note font-medium text-accent tabular-nums"
                        >
                          {formatExamDomainWeight(domain.weightPercent)}
                        </span>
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

          <details className="group" data-testid="overview-section-objectives">
            <summary className={SUMMARY_CLASS}>
              <span>All 30 exam objectives</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="space-y-5 pt-1 pb-5">
              {domains.map((domain) => {
                const objectives = domainObjectives?.[domain.domainId] ?? [];
                return (
                  <div key={domain.domainId}>
                    <h2 className="text-ui font-medium text-ink">
                      {domain.title}{' '}
                      <span className="font-normal text-ink-faint">
                        ({formatExamDomainWeight(domain.weightPercent)})
                      </span>
                    </h2>
                    {objectives.length > 0 ? (
                      <ul className="mt-2 space-y-1.5 border-l border-line pl-4">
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
                      <p className="mt-1 text-note text-ink-muted">
                        Exam objectives {domain.taskStatementRange}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </details>

          <details className="group" data-testid="overview-section-exclusions">
            <summary className={SUMMARY_CLASS}>
              <span>What isn&apos;t on the exam</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="pt-1 pb-5" data-testid="overview-exclusions">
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

          <details className="group" data-testid="overview-section-scoring">
            <summary className={SUMMARY_CLASS}>
              <span>How we score your practice</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div
              className="space-y-4 pt-1 pb-5 text-ui text-ink-muted"
              data-testid="overview-scoring-vs-mastery"
            >
              <p>
                {PRODUCT_NAME}’s 80% practice target is separate from Anthropic’s confidential
                scaled passing score. Never equate raw practice percentages directly with official
                scaled certification outcomes.
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="panel p-4">
                  <p className="text-note text-accent">Official exam passing score</p>
                  <h2 className="mt-1 text-ui font-medium text-ink">
                    720 out of 1000 (scaled 100–1,000)
                  </h2>
                  <p className="mt-1.5 text-note text-ink-muted">
                    Anthropic sets the official pass mark at 720/1000 on a confidential psychometric
                    scale calibrated across exam forms. Official item weights and scaling curves are
                    maintained privately by Anthropic.
                  </p>
                </div>

                <div className="panel p-4">
                  <p className="text-note text-ok">{PRODUCT_NAME} practice bar</p>
                  <h2 className="mt-1 text-ui font-medium text-ink">
                    {PRODUCT_NAME}’s 80% target on topic tests
                  </h2>
                  <p className="mt-1.5 text-note text-ink-muted">
                    Your topic status comes only from your latest topic test answers taken without
                    the Tutor: Needs review (&lt; 65%), Almost there (65%–79%), and Mastered (≥ 80%
                    once all topic test questions are answered).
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

          <details className="group" data-testid="overview-section-logistics">
            <summary className={SUMMARY_CLASS}>
              <span>Booking, fees and retakes</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="space-y-4 pt-1 pb-5" data-testid="overview-cpn-pearson">
              <dl className="divide-y divide-line border-t border-line">
                {LOGISTICS_ITEMS.map((item) => (
                  <div key={item.heading} className="py-3 last:pb-0">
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
              </div>
            </div>
          </details>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
