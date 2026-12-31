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
  type CourseExclusionItem,
} from '@/lib/course/blueprint';
import { getDomainTheme } from '@/lib/course/domain-theme';
import {
  courseHomeHref,
  lessonHref,
  topicHref,
} from '@/lib/course/exam-urls';
import { formatExamDomainWeight, formatExamObjectiveLabel } from '@/lib/course/learner-copy';
import {
  formatVerifiedLanguagesSentence,
  numberToWord,
} from '@/lib/course/number-words';

export interface CourseOverviewDomain {
  domainId: string;
  code?: string;
  title: string;
  plainLine: string;
  shortLabel?: string;
  weightPercent: number;
  displayOrder: number;
  taskStatementRange?: string;
}

export interface CourseOverviewObjective {
  taskStatementId: string;
  title: string;
  learnerLabel?: string | null;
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

export interface CourseOverviewExamInfo {
  examCode: ExamCode;
  fullName: string;
  shortName: string;
  referenceCode: string;
  guideVersion: string;
  prerequisiteShortName: string | null;
  questionsPerMock: number;
  scoredQuestionsPerMock: number;
  unscoredQuestions: number;
  scenariosEnabled: boolean;
  scenariosPerMock: number | null;
  totalScenarioArchetypes: number | null;
  allowsMultipleResponse: boolean;
  timeLimitMinutes: number;
  feeUsd: number;
  verifiedLanguages: readonly string[];
  exclusions: readonly CourseExclusionItem[];
  defaultCounts: CourseOverviewCounts;
  usesExamObjectives: boolean;
}

export interface CourseOverviewViewProps {
  learnerEmail?: string | null;
  isAuthenticated?: boolean;
  primaryAction?: CourseOverviewPrimaryAction | null;
  domains?: readonly CourseOverviewDomain[];
  domainObjectives?: Record<string, CourseOverviewObjective[]>;
  domainTopics?: Record<string, CourseOverviewTopic[]>;
  courseCounts?: CourseOverviewCounts;
  examInfo?: CourseOverviewExamInfo | null;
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

const DEFAULT_CCAR_F_OVERVIEW_EXAM_INFO: CourseOverviewExamInfo = {
  examCode: 'ccar-f',
  fullName: CCAR_F_EXAM_FORMAT.examName,
  shortName: 'Architect – Foundations',
  referenceCode: CCAR_F_EXAM_FORMAT.examReferenceCode,
  guideVersion: CCAR_F_EXAM_FORMAT.examGuideVersion,
  prerequisiteShortName: null,
  questionsPerMock: CCAR_F_EXAM_FORMAT.scoredQuestions,
  scoredQuestionsPerMock: CCAR_F_EXAM_FORMAT.scoredQuestions,
  unscoredQuestions: 0,
  scenariosEnabled: true,
  scenariosPerMock: CCAR_F_EXAM_FORMAT.scenariosPerExam,
  totalScenarioArchetypes: CCAR_F_EXAM_FORMAT.totalScenarioArchetypes,
  allowsMultipleResponse: false,
  timeLimitMinutes: CCAR_F_EXAM_FORMAT.timeLimitMinutes,
  feeUsd: CCAR_F_EXAM_FORMAT.feeUsd,
  verifiedLanguages: ['English', 'Japanese'],
  exclusions: CCAR_F_SECTION_17_EXCLUSIONS,
  defaultCounts: {
    lessons: CCAR_F_EXAM_FORMAT.totalLessons,
    topicTests: CCAR_F_EXAM_FORMAT.totalTopicTests,
    mockExams: CCAR_F_EXAM_FORMAT.totalMockExams,
  },
  usesExamObjectives: true,
};

function buildWhatsInItDetail(info: CourseOverviewExamInfo): string {
  if (info.scenariosEnabled) {
    const scenarioWord = numberToWord(info.scenariosPerMock ?? 4, { capitalize: false });
    return `multiple-choice questions across ${scenarioWord} scenarios`;
  }
  const unscoredPart =
    info.unscoredQuestions > 0
      ? ` ${numberToWord(info.unscoredQuestions, { capitalize: true })} of them don't count, and nobody tells you which.`
      : '';
  if (info.allowsMultipleResponse) {
    return `questions.${unscoredPart} Some have several right answers and say how many to pick.`;
  }
  return `multiple-choice questions.${unscoredPart}`;
}

function buildLogisticsItems(info: CourseOverviewExamInfo) {
  const feesDetails = `${info.fullName} costs $${info.feeUsd} USD before partner-tier discounts. Select, Preferred, and Global Premier tiers receive 50% off (Global Premier receives 100% off through December 31, 2026). Registered and Certified tiers pay full price.`;

  const deliveryFormatSentence = info.scenariosEnabled
    ? `It has ${info.questionsPerMock} multiple-choice questions across ${info.scenariosPerMock ?? 4} scenarios in ${info.timeLimitMinutes} minutes (plan about 135 minutes total seat time).`
    : `It has ${info.questionsPerMock} questions, ${info.scoredQuestionsPerMock} of them scored, in ${info.timeLimitMinutes} minutes (plan about 135 minutes total seat time).`;

  const verifiedLanguagesSentence = formatVerifiedLanguagesSentence(info.verifiedLanguages);
  const deliveryLanguagesPart = verifiedLanguagesSentence ? ` ${verifiedLanguagesSentence}` : '';

  const deliveryDetails = `Anthropic delivers the exam through Pearson VUE via either online proctoring (OnVUE, requiring a private workspace, webcam, microphone, and pre-exam system test) or an authorized in-person test center. ${deliveryFormatSentence} Scores use a 100–1,000 scale with 720 out of 1000 to pass. Passing issues a Credly digital badge valid for 12 months.${deliveryLanguagesPart} It is closed book: no notes, documentation, translation tools, or AI assistants are allowed. If English is your second language, you can request a time extension through Pearson VUE before scheduling (processing takes 3 to 5 business days; extra time cannot be added to an already-scheduled exam).`;

  return [
    CPN_AND_PEARSON_VUE_LOGISTICS.cpnEligibility,
    CPN_AND_PEARSON_VUE_LOGISTICS.registrationAndSso,
    {
      heading: CPN_AND_PEARSON_VUE_LOGISTICS.feesAndDiscounts.heading,
      details: feesDetails,
    },
    {
      heading: CPN_AND_PEARSON_VUE_LOGISTICS.pearsonVueDelivery.heading,
      details: deliveryDetails,
    },
    CPN_AND_PEARSON_VUE_LOGISTICS.registrationAndRetakes,
  ] as const;
}

const DISCLOSURE_CARD_CLASS =
  'group overflow-hidden rounded-xl border border-line bg-surface shadow-card';

const SUMMARY_CLASS =
  'flex min-h-11 list-none items-center justify-between gap-4 px-5 py-4 text-ui font-medium text-ink transition-colors hover:bg-raised focus-visible:outline-offset-[-2px] sm:min-h-10 sm:text-body [&::-webkit-details-marker]:hidden';

const DISCLOSURE_BODY_CLASS = 'border-t border-line px-5 py-4';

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
  examInfo = null,
  examWords = [],
  guideDifferences = [],
  examCode = null,
  showExamParam = false,
  openExams,
  guestLessonId = GUEST_LESSON_ID,
  sharedLessonIds = [],
}: CourseOverviewViewProps) {
  const isSignedIn = isAuthenticated ?? Boolean(learnerEmail);
  const info: CourseOverviewExamInfo = examInfo ?? DEFAULT_CCAR_F_OVERVIEW_EXAM_INFO;
  const resolvedExam: ExamCode = examCode ?? info.examCode ?? 'ccar-f';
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

  const hasPublishedCounts =
    Boolean(courseCounts) &&
    (courseCounts!.lessons > 0 ||
      courseCounts!.topicTests > 0 ||
      courseCounts!.mockExams > 0);
  const lessonCount = info.usesExamObjectives
    ? courseCounts && courseCounts.lessons > 0
      ? courseCounts.lessons
      : info.defaultCounts.lessons
    : hasPublishedCounts
      ? courseCounts!.lessons
      : info.defaultCounts.lessons;
  const topicTestCount = info.usesExamObjectives
    ? courseCounts && courseCounts.topicTests > 0
      ? courseCounts.topicTests
      : info.defaultCounts.topicTests
    : hasPublishedCounts
      ? courseCounts!.topicTests
      : info.defaultCounts.topicTests;
  const mockExamCount = info.usesExamObjectives
    ? courseCounts && courseCounts.mockExams > 0
      ? courseCounts.mockExams
      : info.defaultCounts.mockExams
    : hasPublishedCounts
      ? courseCounts!.mockExams
      : info.defaultCounts.mockExams;
  const lessonCountLabel = lessonCount === 1 ? '1 lesson' : `${lessonCount} lessons`;
  const topicTestCountLabel =
    topicTestCount === 1 ? '1 topic test' : `${topicTestCount} topic tests`;
  const mockExamCountLabel = mockExamCount === 1 ? '1 mock exam' : `${mockExamCount} mock exams`;

  const examGuideVersion =
    info.guideVersion.trim().replace(/^[vV]/, '') || info.guideVersion.trim();
  const subtitleText = info.prerequisiteShortName
    ? `The official ${info.fullName} (${info.referenceCode} v${examGuideVersion}) certification exam. Assumes ${info.prerequisiteShortName}. You can switch courses anytime in your account menu.`
    : `The official ${info.fullName} (${info.referenceCode} v${examGuideVersion}) certification exam.`;

  const examQa = [
    {
      question: "What's in it?",
      stat: String(info.questionsPerMock),
      detail: buildWhatsInItDetail(info),
      isNumericStat: true,
    },
    {
      question: 'How long is it?',
      stat: String(info.timeLimitMinutes),
      detail: 'minutes',
      isNumericStat: true,
    },
    {
      question: 'What score passes?',
      stat: '720',
      detail: 'out of 1000',
      isNumericStat: true,
    },
    {
      question: 'Who can take it?',
      stat: 'People who work at a company in the Claude Partner Network, using their work email.',
      detail: 'Anyone can take this course.',
      isNumericStat: false,
    },
  ] as const;

  const areaCountWord = numberToWord(domains.length, { capitalize: false });
  const areasAccordionHeading = `The ${areaCountWord} areas and how much each counts`;
  const areasIntroText = info.scenariosEnabled
    ? `Each exam draws ${info.scenariosPerMock ?? 4} of ${info.totalScenarioArchetypes ?? 6} enterprise scenarios across these ${areaCountWord} exam areas. This course includes ${lessonCountLabel}, ${topicTestCountLabel}, and ${mockExamCountLabel}.`
    : `The ${info.questionsPerMock} questions are spread over these ${areaCountWord} exam areas. This course includes ${lessonCountLabel}, ${topicTestCountLabel}, and ${mockExamCountLabel}.`;

  const totalListedSkills = domains.reduce(
    (sum, domain) => sum + (domainObjectives?.[domain.domainId]?.length ?? 0),
    0
  );
  const skillsAccordionHeading = info.usesExamObjectives
    ? `All ${CCAR_F_EXAM_FORMAT.totalTaskStatements} exam objectives`
    : `All ${totalListedSkills} exam skills`;

  const visibleSkillDomains = domains
    .map((domain, index) => ({
      domain,
      index,
      objectives: domainObjectives?.[domain.domainId] ?? [],
    }))
    .filter((entry) => info.usesExamObjectives || entry.objectives.length > 0);

  const scoringClosingParagraph = `Mock exam scores stay separate from topic status and flag weak ${info.usesExamObjectives ? 'exam objectives' : 'exam skills'} for review. The Tutor stays off during topic tests and mock exams and never changes your score—it only helps you study and go over mistakes afterwards.`;
  const guideDifferencesIntro = `We compared exam guide v${examGuideVersion} with the official docs, last checked on ${oldestDifferenceDateLabel}. The exam guide describes what the exam tests, so know its answer. At work, follow the docs.`;
  const logisticsItems = buildLogisticsItems(info);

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
        >
          <h1
            id="course-overview-headline"
            className="font-display text-display text-balance text-ink"
          >
            About the exam
          </h1>
          <p className="mt-2 max-w-[62ch] text-ui sm:text-lead text-ink-muted">
            {subtitleText}
          </p>

          <dl
            data-testid="overview-exam-qa"
            className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4"
          >
            {examQa.map((item) => (
              <div
                key={item.question}
                className="flex min-w-0 flex-col rounded-xl border border-line bg-surface p-4 shadow-card"
              >
                <dt className="text-note font-medium text-ink-faint">{item.question}</dt>
                <dd className="mt-1.5 min-w-0 break-words">
                  <span
                    className={`block tracking-tight text-ink tabular-nums ${
                      item.isNumericStat
                        ? 'font-semibold text-title'
                        : 'text-ui font-medium leading-snug'
                    }`}
                  >
                    {item.stat}
                  </span>{' '}
                  <span className="mt-1 block text-note leading-snug text-ink-muted tabular-nums">
                    {item.detail}
                  </span>
                </dd>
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
          className="mt-7 space-y-2.5"
        >
          <h2 id="overview-details-heading" className="sr-only">
            Exam details
          </h2>

          <details
            className={DISCLOSURE_CARD_CLASS}
            data-testid="overview-section-areas"
          >
            <summary className={SUMMARY_CLASS}>
              <span>{areasAccordionHeading}</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
              />
            </summary>
            <div
              className={DISCLOSURE_BODY_CLASS}
              data-testid="overview-exam-format"
            >
              <p className="text-ui text-ink-muted">
                {areasIntroText}
              </p>

              <ul className="mt-4 divide-y divide-line border-t border-line">
                {domains.map((domain, index) => {
                  const accent = getDomainTheme(
                    domain.domainId,
                    domain.displayOrder,
                    index,
                    domain.shortLabel
                  );
                  const topics =
                    domainTopics?.[domain.domainId] ??
                    (info.usesExamObjectives
                      ? CANONICAL_EXAM_TOPICS.filter((t) => t.domainId === domain.domainId).map(
                          (t) => ({
                            topicId: t.topicId,
                            title: t.title,
                            href: topicHref(t.topicId),
                          })
                        )
                      : []);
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
                            {domain.title !== domain.plainLine && (
                              <p className="mt-0.5 text-note text-ink-muted">{domain.title}</p>
                            )}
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
            className={DISCLOSURE_CARD_CLASS}
            data-testid="overview-section-objectives"
          >
            <summary className={SUMMARY_CLASS}>
              <span>{skillsAccordionHeading}</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-ink-faint group-open:rotate-180 motion-safe:transition-transform"
              />
            </summary>
            <div className={`${DISCLOSURE_BODY_CLASS} space-y-5`}>
              {visibleSkillDomains.map(({ domain, index, objectives }) => {
                const accent = getDomainTheme(
                  domain.domainId,
                  domain.displayOrder,
                  index,
                  domain.shortLabel
                );
                return (
                  <div key={domain.domainId}>
                    <h3 className="flex flex-wrap items-center gap-2 text-ui font-semibold text-ink">
                      <span
                        aria-hidden="true"
                        className={`size-1.5 shrink-0 rounded-full ${accent.dotBg}`}
                      />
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
                        {objectives.map((obj) => {
                          if (!info.usesExamObjectives) {
                            const plainLine = obj.learnerLabel?.trim();
                            return (
                              <li key={obj.taskStatementId} className="text-ui text-ink-body">
                                <span className="font-medium text-ink">{obj.title}</span>
                                {plainLine ? ` — ${plainLine}` : null}
                              </li>
                            );
                          }
                          return (
                            <li key={obj.taskStatementId} className="text-ui text-ink-body">
                              <span className="font-medium text-ink tabular-nums">
                                {formatExamObjectiveLabel(obj.taskStatementId)}
                              </span>{' '}
                              — {obj.title}
                            </li>
                          );
                        })}
                      </ul>
                    ) : info.usesExamObjectives && domain.taskStatementRange ? (
                      <p className="mt-1.5 text-ui text-ink-muted">
                        Exam objectives {domain.taskStatementRange}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </details>

          {info.exclusions.length > 0 && (
            <details
              className={DISCLOSURE_CARD_CLASS}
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
                className={DISCLOSURE_BODY_CLASS}
                data-testid="overview-exclusions"
              >
                <p className="text-ui text-ink-muted">
                  None of these subjects are on the exam. If you ask the Tutor about them during a
                  lesson, it notes the boundary and points you to the closest exam concept.
                </p>
                <ul className="mt-3 divide-y divide-line border-t border-line">
                  {info.exclusions.map((item) => (
                    <li key={item.id} className="py-3 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                        <h3 className="text-ui font-medium text-ink">{item.title}</h3>
                        {item.category !== 'exam_guide_sec17' && (
                          <span className="inline-flex items-center rounded-full bg-raised px-2 py-0.5 text-note text-ink-muted">
                            {item.reference}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-ui text-ink-muted">{item.summary}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </details>
          )}

          <details
            className={DISCLOSURE_CARD_CLASS}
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
              className={`${DISCLOSURE_BODY_CLASS} space-y-4 text-ui text-ink-muted`}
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
                {scoringClosingParagraph}
              </p>
            </div>
          </details>

          <details
            className={DISCLOSURE_CARD_CLASS}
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
              className={`${DISCLOSURE_BODY_CLASS} space-y-4`}
              data-testid="overview-cpn-pearson"
            >
              <dl className="divide-y divide-line">
                {logisticsItems.map((item) => (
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

          {examWords.length > 0 && (
            <details
              className={DISCLOSURE_CARD_CLASS}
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
                className={DISCLOSURE_BODY_CLASS}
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
          )}

          {guideDifferences.length > 0 && (
            <details
              className={DISCLOSURE_CARD_CLASS}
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
                className={DISCLOSURE_BODY_CLASS}
                data-testid="overview-guide-differences"
              >
                <p className="text-ui text-ink-muted">
                  {guideDifferencesIntro}
                </p>

                {domainsWithDifferences.length > 0 && (
                  <div className="mt-4 space-y-5">
                    {domainsWithDifferences.map(({ domain, index, entries }) => {
                      const accent = getDomainTheme(
                        domain.domainId,
                        domain.displayOrder,
                        index,
                        domain.shortLabel
                      );
                      return (
                        <div key={domain.domainId} data-testid={`guide-diff-domain-${domain.domainId}`}>
                          <h3 className="flex flex-wrap items-center gap-2 text-ui font-semibold text-ink">
                            <span
                              aria-hidden="true"
                              className={`size-1.5 shrink-0 rounded-full ${accent.dotBg}`}
                            />
                            <span className="text-note font-medium text-ink-faint tabular-nums">
                              {accent.number}
                            </span>
                            <span>{domain.title}</span>
                          </h3>
                          <div className="mt-2.5 overflow-hidden rounded-lg border border-line bg-canvas divide-y divide-line">
                            {entries.map((diff) => {
                              const canLink = isSignedIn || diff.lessonId === effectiveGuestLessonId;
                              const learnLabel = `Learn it in ${diff.lessonTitle}, Step ${diff.stepNumber}`;
                              return (
                                <details
                                  key={diff.diffId}
                                  className="group/diff"
                                  data-testid={`guide-diff-item-${diff.diffId}`}
                                >
                                  <summary className="flex min-h-11 list-none items-center justify-between gap-4 px-4 py-3 text-ui text-ink transition-colors hover:bg-raised focus-visible:outline-offset-[-2px] sm:min-h-10 [&::-webkit-details-marker]:hidden">
                                    <span>{diff.situation}</span>
                                    <ChevronDown
                                      aria-hidden="true"
                                      className="size-3.5 shrink-0 text-ink-faint group-open/diff:rotate-180 motion-safe:transition-transform"
                                    />
                                  </summary>
                                  <div className="space-y-2 border-t border-line bg-surface px-4 py-3 text-ui text-ink-muted">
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
          )}
        </section>
      </main>
      <OverviewLookupRestoration examCode={resolvedExam} />
      <SiteFooter />
    </div>
  );
}
