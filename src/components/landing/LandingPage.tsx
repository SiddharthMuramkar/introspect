import Link from 'next/link';
import { Logo } from '@/components/chrome/Logo';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import { PRODUCT_NAME } from '@/lib/brand';
import { CANONICAL_EXAM_DOMAINS, CCAR_F_EXAM_FORMAT } from '@/lib/course/blueprint';
import { LandingPreviewQuestion } from './LandingPreviewQuestion';

export interface LandingPageProps {
  learner: { email: string | null } | null;
}

const FIRST_LESSON_HREF = `/lessons/${GUEST_LESSON_ID}`;

const STEPS = [
  {
    title: 'Lesson',
    body: `Work through ${CCAR_F_EXAM_FORMAT.totalLessons} lessons with a Tutor that cites official Anthropic and MCP documentation.`,
  },
  {
    title: 'Topic test',
    body: `Answer without the Tutor. ${CCAR_F_EXAM_FORMAT.introspectMasteryPercent}% or better counts as mastered.`,
  },
  {
    title: 'Mock exam',
    body: `Sit ${CCAR_F_EXAM_FORMAT.totalMockExams} original exams at full length, against the clock.`,
  },
  {
    title: 'Go over your mistakes',
    body: 'Walk through every question you missed with the Tutor.',
  },
] as const;

const EXAM_FACTS = [
  { value: String(CCAR_F_EXAM_FORMAT.scoredQuestions), label: 'scored questions' },
  { value: String(CCAR_F_EXAM_FORMAT.scenariosPerExam), label: 'Scenarios in each exam' },
  { value: String(CCAR_F_EXAM_FORMAT.timeLimitMinutes), label: 'minutes to finish' },
  { value: CCAR_F_EXAM_FORMAT.anthropicScaledPassingScore, label: 'scaled score to pass' },
] as const;

function SignedOutHeader() {
  return (
    <header className="sticky top-0 z-30 h-14 border-b border-line bg-canvas">
      <div className="page flex h-full items-center gap-8">
        <Logo />
        <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
          <a href="#how-it-works" className="btn-quiet">
            How it works
          </a>
          <a href="#exam-domains" className="btn-quiet">
            Exam areas
          </a>
          <a href="#the-exam" className="btn-quiet">
            The exam
          </a>
        </nav>
        <Link href="/sign-in" className="btn-secondary ml-auto">
          Sign in
        </Link>
      </div>
    </header>
  );
}

export function LandingPage({ learner }: LandingPageProps) {
  const cta = learner
    ? { href: '/course', label: 'Go to Course' }
    : { href: FIRST_LESSON_HREF, label: 'Try the first lesson' };

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      {learner ? <TopNav learnerEmail={learner.email} /> : <SignedOutHeader />}

      <main id="main-content" tabIndex={-1} className="focus:outline-none">
        <section className="page grid items-center gap-12 py-14 sm:py-20 lg:grid-cols-[1.05fr_1fr] lg:gap-14">
          <div>
            <h1 className="font-display text-display text-balance text-ink">
              Practice for the Claude Certified Architect exam
            </h1>
            <p className="mt-5 max-w-[46ch] text-lead text-ink-muted">
              A free Course for the Foundations exam{' '}
              <span className="whitespace-nowrap">(CCAR-F v1.2)</span>: interactive lessons with a
              live Tutor, topic tests, and full-length timed mock exams.
            </p>
            <div className="action-row mt-8">
              <Link href={cta.href} className="btn-primary btn-lg">
                {cta.label}
              </Link>
              {learner ? (
                <Link href="/mocks" className="btn-quiet">
                  Mock exams
                </Link>
              ) : (
                <Link href="/sign-up" className="btn-quiet">
                  Create a free account
                </Link>
              )}
            </div>
          </div>
          <LandingPreviewQuestion />
        </section>

        <section id="how-it-works" aria-labelledby="how-heading" className="page scroll-mt-14">
          <div className="border-t border-line py-14 sm:py-16">
            <h2 id="how-heading" className="text-title text-ink">
              How it works
            </h2>
            <ol className="mt-8 grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
              {STEPS.map((step, index) => (
                <li key={step.title}>
                  <p className="text-ui font-semibold text-accent tabular-nums">{index + 1}</p>
                  <h3 className="mt-1.5 text-body font-semibold text-ink">{step.title}</h3>
                  <p className="mt-1.5 text-ui text-ink-muted">{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="exam-domains" aria-labelledby="domains-heading" className="page scroll-mt-14">
          <div className="grid gap-x-14 gap-y-8 border-t border-line py-14 sm:py-16 lg:grid-cols-[1fr_2fr]">
            <div>
              <h2 id="domains-heading" className="text-title text-ink">
                What the exam covers
              </h2>
              <p className="mt-3 max-w-[40ch] text-ui text-ink-muted">
                Every Topic is open from the start. The weights show how much of the exam each area
                makes up.
              </p>
            </div>
            <ul className="divide-y divide-line">
              {CANONICAL_EXAM_DOMAINS.map((domain) => (
                <li key={domain.domainId} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex items-baseline justify-between gap-6">
                    <h3 className="text-body font-medium text-ink">{domain.title}</h3>
                    <p className="shrink-0 text-body font-semibold text-accent tabular-nums">
                      {domain.weightPercent}% of the exam
                    </p>
                  </div>
                  <div aria-hidden="true" className="mt-2.5 h-1 rounded-full bg-raised">
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{ width: `${domain.weightPercent}%` }}
                    />
                  </div>
                  <p className="mt-2 text-note text-ink-faint">
                    {domain.plannedTopicCount} Topics, Exam objectives {domain.taskStatementRange}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="the-exam" aria-labelledby="exam-heading" className="page scroll-mt-14">
          <div className="border-t border-line py-14 sm:py-16">
            <h2 id="exam-heading" className="text-title text-ink">
              What the exam looks like
            </h2>
            <dl className="mt-8 grid grid-cols-2 gap-x-8 gap-y-8 lg:grid-cols-4">
              {EXAM_FACTS.map((fact) => (
                <div key={fact.label} className="flex flex-col-reverse justify-end">
                  <dt className="mt-1 text-ui text-ink-muted">{fact.label}</dt>
                  <dd className="text-[1.75rem] leading-tight font-semibold tracking-[-0.02em] text-ink tabular-nums">
                    {fact.value}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-8 max-w-[62ch] text-ui text-ink-muted">
              {PRODUCT_NAME}&apos;s mock exams use the same length and time limit, with original
              questions.{' '}
              <Link
                href={learner ? '/course' : '/sign-up'}
                className="font-medium text-accent underline underline-offset-4 hover:text-accent-hover"
              >
                {learner ? 'Continue your Course' : 'Create a free account'}
              </Link>
            </p>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
