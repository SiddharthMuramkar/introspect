import Link from 'next/link';
import { ArrowRight, Check } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { VisitorHeader } from '@/components/chrome/VisitorHeader';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import { CANONICAL_EXAM_DOMAINS } from '@/lib/course/blueprint';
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
        <section className="page pt-6 pb-6 sm:pt-10 sm:pb-10">
          <div className="max-w-3xl">
            <h1 className="font-display text-display text-balance text-ink">
              Get ready for the Claude Certified Architect exam
            </h1>
            <p className="mt-3 max-w-[58ch] text-body leading-relaxed text-pretty text-ink-body sm:mt-4 sm:text-lead">
              Short lessons with an AI Tutor beside you. Read a little, try it, and ask about
              anything that isn&apos;t clear. No experience with Claude is needed.
            </p>
            <div className="action-row mt-5 sm:mt-6">
              <Link href={cta.href} className="btn-primary btn-lg group gap-2">
                {cta.label}
                <ArrowRight
                  aria-hidden="true"
                  className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5"
                />
              </Link>
              {!learner && (
                <p className="inline-flex items-center gap-2 text-ui text-ink-muted">
                  <Check aria-hidden="true" className="size-4 shrink-0 text-ink-faint" />
                  <span>Free. No account needed for the first lesson.</span>
                </p>
              )}
            </div>
          </div>

          <div className="mt-6 sm:mt-8">
            <LandingLessonPreview />
          </div>
        </section>

        <section aria-labelledby="how-heading" className="page">
          <div className="border-t border-line py-6 sm:py-9">
            <h2 id="how-heading" className="text-title text-balance text-ink">
              How it works
            </h2>
            <ol className="mt-4 grid gap-3 sm:mt-5 sm:grid-cols-3 sm:gap-4">
              {HOW_IT_WORKS_STEPS.map((step, index) => (
                <li
                  key={step.title}
                  className="panel flex flex-col gap-2 px-4 py-4 sm:p-5"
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
          <div className="grid gap-x-10 gap-y-3 border-t border-line py-6 sm:gap-y-4 sm:py-9 lg:grid-cols-[14rem_1fr]">
            <div>
              <h2 id="domains-heading" className="text-title text-balance text-ink">
                What you&apos;ll learn
              </h2>
              <p className="mt-1 text-note text-ink-muted sm:mt-1.5">
                Five parts, written in plain English.
              </p>
            </div>
            <ol className="divide-y divide-line">
              {CANONICAL_EXAM_DOMAINS.map((domain, index) => (
                <li
                  key={domain.domainId}
                  className="flex items-start gap-3 py-3 first:pt-0 last:pb-0 sm:gap-4"
                >
                  <span
                    aria-hidden="true"
                    className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-note font-semibold text-ink-muted tabular-nums"
                  >
                    {index + 1}
                  </span>
                  <div className="min-w-0">
                    <p className="text-ui font-semibold text-ink sm:text-body">
                      {domain.plainLine}
                    </p>
                    <p className="mt-0.5 text-note text-ink-muted">{domain.title}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="exam-heading" className="page">
          <div className="grid gap-x-10 gap-y-3 border-t border-line py-6 sm:gap-y-4 sm:py-9 lg:grid-cols-[14rem_1fr]">
            <h2 id="exam-heading" className="text-title text-balance text-ink">
              The exam
            </h2>
            <div className="panel p-4 sm:p-5">
              <p className="max-w-[62ch] text-ui leading-relaxed text-pretty text-ink-body">
                Claude Certified Architect – Foundations (CCAR-F v1.2): 60 questions in 120
                minutes, and 720 out of 1000 to pass. For now, only people at companies in the
                Claude Partner Network can book it. Anyone can take this course.
              </p>
              <div className="mt-3">
                <Link
                  href="/course/overview"
                  className="btn-quiet gap-1.5 text-accent underline underline-offset-4 hover:text-accent-hover"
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
