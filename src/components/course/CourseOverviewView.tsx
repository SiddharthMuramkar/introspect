import Link from 'next/link';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { PRODUCT_NAME } from '@/lib/brand';
import {
  CANONICAL_EXAM_DOMAINS,
  CCAR_F_EXAM_FORMAT,
  CCAR_F_SECTION_17_EXCLUSIONS,
  CPN_AND_PEARSON_VUE_LOGISTICS,
} from '@/lib/course/blueprint';
import { formatExamDomainWeight, formatExamObjectiveLabel } from '@/lib/course/learner-copy';

export interface CourseOverviewObjective {
  taskStatementId: string;
  title: string;
}

export interface CourseOverviewViewProps {
  learnerEmail: string | null;
  starterLessonHref: string;
  starterLessonLabel: string;
  domainObjectives?: Record<string, CourseOverviewObjective[]>;
}

export function CourseOverviewView({
  learnerEmail,
  starterLessonHref,
  starterLessonLabel,
  domainObjectives,
}: CourseOverviewViewProps) {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main id="main-content" tabIndex={-1} className="page py-10 sm:py-14 focus:outline-none">
        <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
          <ol className="flex flex-wrap items-center gap-2">
            <li>
              <Link href="/course" className="hover:text-ink hover:underline underline-offset-4">
                Course Home
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-ink-muted">
              About the exam
            </li>
          </ol>
        </nav>

        <section
          aria-labelledby="course-overview-headline"
          data-testid="course-overview-hero"
          className="mt-6 max-w-3xl"
        >
          <p className="text-note text-ink-faint">
            Not graded · {CCAR_F_EXAM_FORMAT.examCode} ({CCAR_F_EXAM_FORMAT.examReferenceCode} v
            {CCAR_F_EXAM_FORMAT.examGuideVersion})
          </p>
          <h1
            id="course-overview-headline"
            className="mt-3 font-display text-display text-balance text-ink"
          >
            About the exam
          </h1>
          <p className="mt-4 max-w-[60ch] text-lead text-ink-muted">
            Everything you need to know about the {CCAR_F_EXAM_FORMAT.examName} exam format, domain
            weights, exam objectives, scoring, CPN eligibility, Pearson VUE logistics, and §17
            out-of-scope topics.
          </p>

          <div className="action-row mt-8">
            <Link href="/course" data-testid="overview-primary-cta" className="btn-primary btn-lg">
              Back to Course Home
            </Link>
            <Link href={starterLessonHref} className="btn-quiet">
              {starterLessonLabel}
            </Link>
            <Link href="/mocks/mock-exam-1" className="btn-quiet">
              Take Mock Exam 1
            </Link>
          </div>
        </section>

        <section
          aria-labelledby="exam-format-heading"
          data-testid="overview-exam-format"
          className="mt-14 border-t border-line pt-10"
        >
          <h2 id="exam-format-heading" className="text-title text-ink">
            Exam format, weights and objectives
          </h2>
          <p className="mt-2 max-w-[65ch] text-ui text-ink-muted">
            The official exam tests practical architecture judgment across{' '}
            {CCAR_F_EXAM_FORMAT.scoredQuestions} scored multiple-choice (A–D) questions drawn from{' '}
            {CCAR_F_EXAM_FORMAT.scenariosPerExam} of {CCAR_F_EXAM_FORMAT.totalScenarioArchetypes}{' '}
            enterprise scenarios in a {CCAR_F_EXAM_FORMAT.timeLimitMinutes}-minute timed sitting
            without the Tutor.
          </p>

          <dl className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="panel p-5">
              <dt className="text-note text-ink-faint">Scored questions</dt>
              <dd className="mt-1.5 text-lead font-medium text-ink tabular-nums">
                {CCAR_F_EXAM_FORMAT.scoredQuestions} questions
              </dd>
              <p className="mt-1 text-note text-ink-muted">
                {CCAR_F_EXAM_FORMAT.scenariosPerExam} of{' '}
                {CCAR_F_EXAM_FORMAT.totalScenarioArchetypes} enterprise scenarios
              </p>
            </div>

            <div className="panel p-5">
              <dt className="text-note text-ink-faint">Time limit</dt>
              <dd className="mt-1.5 text-lead font-medium text-ink tabular-nums">
                {CCAR_F_EXAM_FORMAT.timeLimitMinutes} minutes
              </dd>
              <p className="mt-1 text-note text-ink-muted">Taken without the Tutor</p>
            </div>

            <div className="panel p-5">
              <dt className="text-note text-ink-faint">Course structure</dt>
              <dd className="mt-1.5 text-lead font-medium text-ink tabular-nums">
                {CCAR_F_EXAM_FORMAT.totalTopics} topics · {CCAR_F_EXAM_FORMAT.totalLessons} lessons
              </dd>
              <p className="mt-1 text-note text-ink-muted">
                {CCAR_F_EXAM_FORMAT.totalTaskStatements} exam objectives across 5 exam areas
              </p>
            </div>

            <div className="panel p-5">
              <dt className="text-note text-ink-faint">Practice tests</dt>
              <dd className="mt-1.5 text-lead font-medium text-ink tabular-nums">
                {CCAR_F_EXAM_FORMAT.totalTopicTests} topic tests ·{' '}
                {CCAR_F_EXAM_FORMAT.totalMockExams} mock exams
              </dd>
              <p className="mt-1 text-note text-ink-muted">
                All taken without the Tutor
              </p>
            </div>
          </dl>

          <div className="mt-6 panel overflow-hidden">
            <div className="border-b border-line px-5 py-3.5 sm:px-6">
              <h3 className="text-ui font-medium text-ink">
                Exam areas, weights and objectives (100% total)
              </h3>
            </div>
            <ul className="divide-y divide-line">
              {CANONICAL_EXAM_DOMAINS.map((domain) => {
                const objectives = domainObjectives?.[domain.domainId] ?? [];
                return (
                  <li key={domain.domainId} className="px-5 py-4 sm:px-6">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1.5">
                      <div className="min-w-0">
                        <span className="text-ui font-medium text-ink">{domain.title}</span>
                        <span className="ml-2 text-note text-ink-faint">
                          Exam objectives {domain.taskStatementRange}
                        </span>
                      </div>
                      <div className="flex items-center gap-5 text-note tabular-nums">
                        <span className="text-ink-muted">
                          {domain.mockItemTarget} mock exam questions
                        </span>
                        <span
                          data-testid={`overview-domain-weight-${domain.domainId}`}
                          className="font-medium text-accent"
                        >
                          {formatExamDomainWeight(domain.weightPercent)}
                        </span>
                      </div>
                    </div>

                    {objectives.length > 0 && (
                      <ul className="mt-3 space-y-1.5 border-l border-line pl-4">
                        {objectives.map((obj) => (
                          <li key={obj.taskStatementId} className="text-note text-ink-muted">
                            <span className="font-medium text-ink tabular-nums">
                              {formatExamObjectiveLabel(obj.taskStatementId)}
                            </span>{' '}
                            — {obj.title}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>

        <section
          aria-labelledby="scoring-mastery-heading"
          data-testid="overview-scoring-vs-mastery"
          className="mt-14 border-t border-line pt-10"
        >
          <h2 id="scoring-mastery-heading" className="text-title text-ink">
            Anthropic’s 720/1000 passing score vs. {PRODUCT_NAME}’s 80% target
          </h2>
          <p className="mt-2 max-w-[68ch] text-ui text-ink-muted">
            {PRODUCT_NAME}’s 80% practice target is separate from Anthropic’s confidential scaled
            passing score. Never equate raw practice percentages directly with official scaled
            certification outcomes.
          </p>

          <div className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="panel p-6">
              <p className="text-note text-accent">Official exam passing score</p>
              <h3 className="mt-2 text-body font-medium text-ink">
                720/1000 confidential scaled score
              </h3>
              <p className="mt-2.5 text-ui text-ink-muted">
                Anthropic sets the official passing score at 720/1000 on a confidential psychometric
                scale calibrated across exam forms. Official item weights and scaling curves are
                maintained privately by Anthropic.
              </p>
            </div>

            <div className="panel p-6">
              <p className="text-note text-ok">{PRODUCT_NAME} practice bar</p>
              <h3 className="mt-2 text-body font-medium text-ink">
                80% on topic tests
              </h3>
              <p className="mt-2.5 text-ui text-ink-muted">
                {PRODUCT_NAME}’s 80% target is separate from Anthropic’s confidential scaled passing
                score. Your topic status comes only from your latest topic test answers taken
                without the Tutor (Needs review &lt; 65%, Almost there 65%–79%, Mastered ≥ 80% once
                all topic test questions are answered). Mock exam scores stay separate and flag weak
                exam objectives for review.
              </p>
            </div>
          </div>
        </section>

        <section
          aria-labelledby="logistics-heading"
          data-testid="overview-cpn-pearson"
          className="mt-14 border-t border-line pt-10"
        >
          <h2 id="logistics-heading" className="text-title text-ink">
            CPN eligibility &amp; Pearson VUE testing logistics
          </h2>
          <div className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-3">
            <div className="panel p-6">
              <h3 className="text-ui font-medium text-ink">
                {CPN_AND_PEARSON_VUE_LOGISTICS.cpnEligibility.heading}
              </h3>
              <p className="mt-2.5 text-ui text-ink-muted">
                {CPN_AND_PEARSON_VUE_LOGISTICS.cpnEligibility.details}
              </p>
            </div>

            <div className="panel p-6">
              <h3 className="text-ui font-medium text-ink">
                {CPN_AND_PEARSON_VUE_LOGISTICS.pearsonVueDelivery.heading}
              </h3>
              <p className="mt-2.5 text-ui text-ink-muted">
                {CPN_AND_PEARSON_VUE_LOGISTICS.pearsonVueDelivery.details}
              </p>
            </div>

            <div className="panel p-6">
              <h3 className="text-ui font-medium text-ink">
                {CPN_AND_PEARSON_VUE_LOGISTICS.registrationAndRetakes.heading}
              </h3>
              <p className="mt-2.5 text-ui text-ink-muted">
                {CPN_AND_PEARSON_VUE_LOGISTICS.registrationAndRetakes.details}
              </p>
            </div>
          </div>
        </section>

        <section
          aria-labelledby="exclusions-heading"
          data-testid="overview-section-17-exclusions"
          className="mt-14 border-t border-line pt-10"
        >
          <h2 id="exclusions-heading" className="text-title text-ink">
            §17 out-of-scope topics
          </h2>
          <p className="mt-2 max-w-[68ch] text-ui text-ink-muted">
            To keep study focused on scored exam objectives, these §17 subjects are intentionally
            excluded. If you ask the Tutor about any §17 topic during a lesson, it will note the
            boundary and point you to the closest exam concept.
          </p>

          <ul className="mt-6 divide-y divide-line border-y border-line">
            {CCAR_F_SECTION_17_EXCLUSIONS.map((item) => (
              <li key={item.id} className="py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <h3 className="text-ui font-medium text-ink">{item.title}</h3>
                  <span className="text-note text-ink-faint">{item.reference}</span>
                </div>
                <p className="mt-1.5 max-w-[72ch] text-ui text-ink-muted">{item.summary}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
