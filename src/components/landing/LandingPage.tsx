import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { VisitorHeader } from '@/components/chrome/VisitorHeader';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import { CANONICAL_EXAM_DOMAINS, CCAR_F_EXAM_FORMAT } from '@/lib/course/blueprint';
import { getDomainTheme } from '@/lib/course/domain-theme';
import { LandingLessonPreview } from './LandingLessonPreview';

export interface LandingPageProps {
  learner: { email: string | null } | null;
}

const FIRST_LESSON_HREF = `/lessons/${GUEST_LESSON_ID}`;

const HOW_IT_WORKS_STEPS = [
  {
    title: 'Learn.',
    body: 'Every lesson is four small steps, each with something to try.',
  },
  {
    title: 'Ask.',
    body: 'The Tutor sits beside every lesson and points you to the official docs.',
  },
  {
    title: 'Check.',
    body: "Each lesson ends with a three-question quiz. When you're ready, take a full mock exam.",
  },
] as const;

const EXAM_STATS = [
  { value: String(CCAR_F_EXAM_FORMAT.scoredQuestions), label: 'Questions' },
  { value: `${CCAR_F_EXAM_FORMAT.timeLimitMinutes} min`, label: 'Time limit' },
  { value: '720 / 1000', label: 'Passing score' },
] as const;

export function LandingPage({ learner }: LandingPageProps) {
  const cta = learner
    ? { href: '/course', label: 'Go to Course' }
    : { href: FIRST_LESSON_HREF, label: 'Try the first lesson' };

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      {learner ? (
        <TopNav learnerEmail={learner.email} />
      ) : (
        <VisitorHeader currentPath="/" />
      )}

      <main
        id="main-content"
        tabIndex={-1}
        className="focus:outline-none focus-visible:outline-2 focus-visible:outline-accent focus-visible:-outline-offset-2"
      >
        <section className="page pt-3 pb-4 sm:pt-10 sm:pb-10">
          <div className="max-w-3xl">
            <h1 className="font-display text-hero text-balance break-words text-ink">
              Get ready for the Claude Certified Architect exam
            </h1>
            <p className="mt-3 max-w-[58ch] text-body leading-relaxed text-pretty text-ink-body sm:mt-4 sm:text-lead">
              Short lessons with an AI Tutor beside you. Read a little, try it, and ask about
              anything that isn&apos;t clear. No experience with Claude is needed.
            </p>
            <div className="action-row mt-5 sm:mt-6">
              <Link href={cta.href} className="btn-primary btn-lg max-w-full gap-2 text-center">
                {cta.label}
                <ArrowRight
                  aria-hidden="true"
                  className="size-4 shrink-0"
                />
              </Link>
              {!learner && (
                <p className="text-ui text-pretty text-ink-muted">
                  Free. No account needed for the first lesson.
                </p>
              )}
            </div>
            <p className="mt-3 text-note text-ink-faint tabular-nums">
              {CCAR_F_EXAM_FORMAT.totalDomains} exam domains · {CCAR_F_EXAM_FORMAT.totalLessons}{' '}
              lessons · {CCAR_F_EXAM_FORMAT.totalMockExams} mock exams
            </p>
          </div>

          <div className="mt-4 sm:mt-8">
            <LandingLessonPreview />
          </div>
        </section>

        <section aria-labelledby="how-heading" className="page">
          <div className="border-t border-line py-4 sm:py-9 lg:py-8">
            <h2 id="how-heading" className="text-title text-balance text-ink">
              How it works
            </h2>
            <ol
              role="list"
              className="mt-3 grid divide-y divide-line sm:mt-6 sm:grid-cols-3 sm:divide-x sm:divide-y-0"
            >
              {HOW_IT_WORKS_STEPS.map((step, index) => (
                <li
                  key={step.title}
                  className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0 sm:gap-1.5 sm:px-6 sm:py-1 sm:first:ps-0 sm:last:pe-0"
                >
                  <div className="flex items-baseline gap-2.5">
                    <span
                      aria-hidden="true"
                      className="text-note font-semibold text-ink-faint tabular-nums"
                    >
                      0{index + 1}
                    </span>
                    <h3 className="text-body font-semibold text-ink">{step.title}</h3>
                  </div>
                  <p className="text-ui leading-relaxed text-pretty text-ink-body">
                    {step.body}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="domains-heading" className="page">
          <div className="grid gap-x-10 gap-y-2.5 border-t border-line py-4 sm:gap-y-4 sm:py-9 lg:grid-cols-[14rem_1fr] lg:py-8">
            <div>
              <h2 id="domains-heading" className="text-title text-balance text-ink">
                What you&apos;ll learn
              </h2>
              <p className="mt-1 text-note text-ink-muted sm:mt-1.5">
                Five parts, written in plain English.
              </p>
            </div>
            <ol
              role="list"
              className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-xs"
            >
              {CANONICAL_EXAM_DOMAINS.map((domain, index) => {
                const theme = getDomainTheme(domain.domainId, domain.displayOrder, index);
                return (
                  <li
                    key={domain.domainId}
                    className="flex flex-col gap-0.5 px-3.5 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5 sm:py-3.5"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <span
                        aria-hidden="true"
                        className={`mt-2 size-1.5 shrink-0 rounded-full ${theme.dotBg}`}
                      />
                      <div className="min-w-0">
                        <p className="text-ui font-semibold text-pretty text-ink sm:text-body">
                          {domain.plainLine}
                        </p>
                        <p className="mt-0.5 text-note text-pretty text-ink-muted">
                          {domain.title}
                        </p>
                      </div>
                    </div>
                    <span className="ps-4.5 text-note font-medium text-ink-muted tabular-nums sm:shrink-0 sm:ps-0">
                      {domain.weightPercent}% of the exam
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>

        <section aria-labelledby="exam-heading" className="page">
          <div className="grid gap-x-10 gap-y-2.5 border-t border-line py-4 sm:gap-y-4 sm:py-9 lg:grid-cols-[14rem_1fr] lg:py-8">
            <h2 id="exam-heading" className="text-title text-balance text-ink">
              The exam
            </h2>
            <div className="space-y-2.5 sm:space-y-4">
              <dl className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-xs">
                {EXAM_STATS.map((stat) => (
                  <div key={stat.label} className="flex min-w-0 flex-col-reverse px-3 py-2 sm:px-5 sm:py-3.5">
                    <dt className="mt-0.5 text-note text-ink-muted">{stat.label}</dt>
                    <dd className="text-ui font-semibold text-ink tabular-nums sm:text-title">{stat.value}</dd>
                  </div>
                ))}
              </dl>
              <p className="max-w-[62ch] text-ui leading-relaxed text-pretty text-ink-body">
                Claude Certified Architect – Foundations (CCAR-F v1.2): 60 questions in 120
                minutes, and 720 out of 1000 to pass. For now, only people at companies in the
                Claude Partner Network can book it. Anyone can take this course.
              </p>
              <div>
                <Link
                  href="/course/overview"
                  className="btn-quiet min-h-11 gap-1.5 text-accent underline underline-offset-4 hover:text-accent-hover sm:pointer-fine:min-h-10"
                >
                  About the exam
                  <ArrowRight aria-hidden="true" className="size-3.5 shrink-0" />
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
