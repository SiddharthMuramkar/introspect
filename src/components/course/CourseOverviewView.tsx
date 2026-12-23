import Link from 'next/link';
import { TopNav } from '@/components/chrome/TopNav';
import {
  CANONICAL_EXAM_DOMAINS,
  CCAR_F_EXAM_FORMAT,
  CCAR_F_SECTION_17_EXCLUSIONS,
  CPN_AND_PEARSON_VUE_LOGISTICS,
} from '@/lib/course/blueprint';

export interface CourseOverviewViewProps {
  learnerEmail: string | null;
  starterLessonHref: string;
  starterLessonLabel: string;
}

export function CourseOverviewView({
  learnerEmail,
  starterLessonHref,
  starterLessonLabel,
}: CourseOverviewViewProps) {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main className="mx-auto w-full max-w-5xl px-5 py-10 sm:px-8 sm:py-14">
        <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
          <ol className="flex flex-wrap items-center gap-2">
            <li>
              <Link href="/" className="hover:text-ink hover:underline underline-offset-4">
                Course Home
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-ink-muted">
              Course overview
            </li>
          </ol>
        </nav>

        <section
          aria-labelledby="course-overview-headline"
          data-testid="course-overview-hero"
          className="mt-6 max-w-3xl"
        >
          <p className="text-note text-ink-faint">
            Non-graded orientation · {CCAR_F_EXAM_FORMAT.examCode} ({CCAR_F_EXAM_FORMAT.examReferenceCode}{' '}
            v{CCAR_F_EXAM_FORMAT.examGuideVersion})
          </p>
          <h1
            id="course-overview-headline"
            className="mt-3 font-display text-display text-balance text-ink"
          >
            CCAR-F v1.2 Course Overview
          </h1>
          <p className="mt-4 max-w-[60ch] text-lead text-ink-muted">
            Everything you need to orient around the {CCAR_F_EXAM_FORMAT.examName} exam format,
            official scoring vs. Introspect Mastery, CPN eligibility, Pearson VUE logistics, and §17
            out-of-scope boundaries. This page is strictly non-graded.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-3">
            <Link href="/" data-testid="overview-primary-cta" className="btn-primary btn-lg">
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
          <h2 id="exam-format-heading" className="text-body font-medium text-ink">
            CCAR-F v1.2 Exam Format &amp; Blueprint
          </h2>
          <p className="mt-2 max-w-[65ch] text-ui text-ink-muted">
            The official {CCAR_F_EXAM_FORMAT.examReferenceCode} v
            {CCAR_F_EXAM_FORMAT.examGuideVersion} exam evaluates practical architecture judgment
            across {CCAR_F_EXAM_FORMAT.scoredQuestions} scored single-best-answer (A–D) questions
            drawn from {CCAR_F_EXAM_FORMAT.scenariosPerExam} of{' '}
            {CCAR_F_EXAM_FORMAT.totalScenarioArchetypes} enterprise Scenarios within a{' '}
            {CCAR_F_EXAM_FORMAT.timeLimitMinutes}-minute timed, unassisted sitting.
          </p>

          <dl className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="panel p-5">
              <dt className="text-note text-ink-faint">Scored questions</dt>
              <dd className="mt-1.5 font-mono text-lead font-medium text-ink tabular-nums">
                {CCAR_F_EXAM_FORMAT.scoredQuestions} A–D items
              </dd>
              <p className="mt-1 text-note text-ink-muted">
                {CCAR_F_EXAM_FORMAT.scenariosPerExam} of {CCAR_F_EXAM_FORMAT.totalScenarioArchetypes}{' '}
                enterprise Scenarios
              </p>
            </div>

            <div className="panel p-5">
              <dt className="text-note text-ink-faint">Time limit</dt>
              <dd className="mt-1.5 font-mono text-lead font-medium text-ink tabular-nums">
                {CCAR_F_EXAM_FORMAT.timeLimitMinutes} minutes
              </dd>
              <p className="mt-1 text-note text-ink-muted">Strictly unassisted exam delivery</p>
            </div>

            <div className="panel p-5">
              <dt className="text-note text-ink-faint">Course structure</dt>
              <dd className="mt-1.5 font-mono text-lead font-medium text-ink tabular-nums">
                {CCAR_F_EXAM_FORMAT.totalTopics} Topics · {CCAR_F_EXAM_FORMAT.totalLessons} Lessons
              </dd>
              <p className="mt-1 text-note text-ink-muted">
                {CCAR_F_EXAM_FORMAT.totalTaskStatements} Task Statements across 5 Exam Domains
              </p>
            </div>

            <div className="panel p-5">
              <dt className="text-note text-ink-faint">Unassisted assessments</dt>
              <dd className="mt-1.5 font-mono text-lead font-medium text-ink tabular-nums">
                {CCAR_F_EXAM_FORMAT.totalTopicTests} Topic Tests · {CCAR_F_EXAM_FORMAT.totalMockExams}{' '}
                Mocks
              </dd>
              <p className="mt-1 text-note text-ink-muted">
                Mid/End split Topic Tests on Topics 1.2, 3.1, and 4.2
              </p>
            </div>
          </dl>

          <div className="mt-6 panel overflow-hidden">
            <div className="border-b border-line px-5 py-3.5 sm:px-6">
              <h3 className="text-ui font-medium text-ink">
                Five Weighted Exam Domains (100% total)
              </h3>
            </div>
            <ul className="divide-y divide-line">
              {CANONICAL_EXAM_DOMAINS.map((domain) => (
                <li
                  key={domain.domainId}
                  className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1.5 px-5 py-3.5 sm:px-6"
                >
                  <div className="min-w-0">
                    <span className="font-mono text-note text-ink-faint">{domain.code}</span>{' '}
                    <span className="text-ui font-medium text-ink">{domain.title}</span>
                    <span className="ml-2 text-note text-ink-faint">
                      (Task Statements {domain.taskStatementRange}
                      {domain.v12Additions.length > 0
                        ? `; v1.2 additions: ${domain.v12Additions.join(', ')}`
                        : ''}
                      )
                    </span>
                  </div>
                  <div className="flex items-center gap-5 font-mono text-note tabular-nums">
                    <span className="text-ink-muted">{domain.mockItemTarget} Mock items</span>
                    <span className="font-medium text-accent">{domain.weightPercent}%</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section
          aria-labelledby="scoring-mastery-heading"
          data-testid="overview-scoring-vs-mastery"
          className="mt-14 border-t border-line pt-10"
        >
          <h2 id="scoring-mastery-heading" className="text-body font-medium text-ink">
            Anthropic’s 720/1000 Scaled Passing Score vs. Introspect’s 80% Mastery Bar
          </h2>
          <p className="mt-2 max-w-[68ch] text-ui text-ink-muted">
            Introspect’s unscaled 80% Mastery practice bar is strictly separate from Anthropic’s
            confidential scaled passing score. Never equate raw practice percentages directly with
            official scaled certification outcomes.
          </p>

          <div className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="panel p-6">
              <p className="font-mono text-note text-accent">Official Exam Passing Score</p>
              <h3 className="mt-2 text-body font-medium text-ink">
                720/1000 confidential scaled score
              </h3>
              <p className="mt-2.5 text-ui text-ink-muted">
                Anthropic sets the official CCAR-F passing score at 720/1000 on a confidential
                psychometric scale calibrated across exam forms. Official item weights and scaling
                curves are maintained privately by Anthropic.
              </p>
            </div>

            <div className="panel p-6">
              <p className="font-mono text-note text-ok">Introspect Practice Metric</p>
              <h3 className="mt-2 text-body font-medium text-ink">
                80% unscaled Mastery (Topic Tests only)
              </h3>
              <p className="mt-2.5 text-ui text-ink-muted">
                Introspect’s 80% Mastery threshold is separate from Anthropic’s confidential scaled
                passing score. Mastery is computed solely from your latest valid unassisted Topic
                Test answers (Needs Review &lt; 65%, Developing 65%–79%, Mastered ≥ 80% with full
                Topic Test coverage). Mock Exam scores stay separate and flag weak Task Statements
                without altering Mastery or locking any Topic.
              </p>
            </div>
          </div>
        </section>

        <section
          aria-labelledby="logistics-heading"
          data-testid="overview-cpn-pearson"
          className="mt-14 border-t border-line pt-10"
        >
          <h2 id="logistics-heading" className="text-body font-medium text-ink">
            CPN Eligibility &amp; Pearson VUE Testing Logistics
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
          <h2 id="exclusions-heading" className="text-body font-medium text-ink">
            CCAR-F v1.2 §17 Out-of-Scope Exclusions
          </h2>
          <p className="mt-2 max-w-[68ch] text-ui text-ink-muted">
            To keep study focused on scored CCAR-F v1.2 Task Statements, the following official §17
            subjects and Introspect v1 non-goals are intentionally excluded. If you ask the Tutor
            about any §17 topic during a Lesson, it will note the boundary and redirect you to the
            nearest in-scope concept.
          </p>

          <ul className="mt-6 divide-y divide-line border-y border-line">
            {CCAR_F_SECTION_17_EXCLUSIONS.map((item) => (
              <li key={item.id} className="py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <h3 className="text-ui font-medium text-ink">{item.title}</h3>
                  <span className="font-mono text-note text-ink-faint">{item.reference}</span>
                </div>
                <p className="mt-1.5 max-w-[72ch] text-ui text-ink-muted">{item.summary}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
