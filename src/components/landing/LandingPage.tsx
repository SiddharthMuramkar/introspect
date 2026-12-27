import Link from 'next/link';
import { ArrowRight, BookOpen, Check, CheckCircle2, MessageSquare } from 'lucide-react';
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
    icon: BookOpen,
  },
  {
    title: 'Ask.',
    body: 'The Tutor sits beside every lesson and points you to the official docs.',
    icon: MessageSquare,
  },
  {
    title: 'Check.',
    body: "Each lesson ends with a three-question quiz. When you're ready, take a full mock exam.",
    icon: CheckCircle2,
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

      <main id="main-content" tabIndex={-1} className="focus:outline-none">
        <div className="bg-[radial-gradient(62%_48%_at_18%_0%,rgb(252_224_177/0.06),transparent_72%)]">
          <section className="page pt-5 pb-6 sm:pt-9 sm:pb-10">
            <div className="max-w-3xl">
              <div
                aria-hidden="true"
                className="mb-2.5 h-0.5 w-10 rounded-full bg-accent/85 sm:mb-3.5"
              />
              <h1 className="font-display text-display text-balance text-[#ff00ff]">
                Get ready for the Claude Certified Architect exam
              </h1>
              <p className="mt-2.5 max-w-[58ch] text-body leading-relaxed text-ink-body sm:mt-3.5 sm:text-lead">
                Short lessons with an AI Tutor beside you. Read a little, try it, and ask about
                anything that isn&apos;t clear. You don&apos;t need any background in agents.
              </p>
              <div className="action-row mt-4 sm:mt-6 sm:pt-0.5">
                <Link
                  href={cta.href}
                  className="btn-primary btn-lg group gap-2 shadow-[0_1px_0_0_rgb(255_255_255/0.35)_inset,0_10px_28px_-12px_rgb(252_224_177/0.5)] transition-all hover:shadow-[0_1px_0_0_rgb(255_255_255/0.45)_inset,0_14px_32px_-10px_rgb(252_224_177/0.65)]"
                >
                  {cta.label}
                  <ArrowRight
                    aria-hidden="true"
                    className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5"
                  />
                </Link>
                {!learner && (
                  <p className="inline-flex items-center gap-2 text-ui text-ink-body">
                    <span
                      aria-hidden="true"
                      className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-accent/35 bg-accent/12 text-accent"
                    >
                      <Check className="size-3" strokeWidth={2.5} />
                    </span>
                    <span>Free. No account needed for the first lesson.</span>
                  </p>
                )}
              </div>
            </div>

            <div className="mt-5 sm:mt-8">
              <LandingLessonPreview />
            </div>
          </section>
        </div>

        <section aria-labelledby="how-heading" className="page">
          <div className="border-t border-line py-5 sm:py-9">
            <h2 id="how-heading" className="text-title text-ink">
              How it works
            </h2>
            <ol className="mt-3 grid gap-2.5 sm:mt-5 sm:grid-cols-3 sm:gap-4">
              {HOW_IT_WORKS_STEPS.map((step, index) => {
                const StepIcon = step.icon;
                return (
                  <li
                    key={step.title}
                    className="grid content-start grid-cols-[auto_1fr_auto] items-center gap-x-2.5 rounded-xl border border-line bg-surface/60 px-3.5 py-3 shadow-[inset_0_1px_0_0_rgb(255_255_255/0.03)] sm:grid-cols-[auto_1fr] sm:p-5"
                  >
                    <span
                      aria-hidden="true"
                      className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-accent/30 bg-accent/10 px-1.5 text-note font-semibold text-accent tabular-nums"
                    >
                      {index + 1}
                    </span>
                    <StepIcon
                      aria-hidden="true"
                      className="col-start-3 row-start-1 size-4 shrink-0 justify-self-end text-accent/80 sm:col-start-2"
                    />
                    <strong className="col-start-2 row-start-1 text-body font-semibold text-ink sm:col-span-2 sm:col-start-1 sm:row-start-2 sm:mt-3 sm:mb-1">
                      {step.title}
                    </strong>
                    <p className="col-span-full mt-1.5 text-ui leading-relaxed text-ink-body sm:mt-0">
                      {step.body}
                    </p>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>

        <section aria-labelledby="domains-heading" className="page">
          <div className="grid gap-x-10 gap-y-3 border-t border-line py-5 sm:gap-y-4 sm:py-9 lg:grid-cols-[14rem_1fr]">
            <div>
              <h2 id="domains-heading" className="text-title text-ink">
                What you&apos;ll learn
              </h2>
              <p className="mt-1 text-note text-ink-muted sm:mt-1.5">
                Five parts, written in plain English.
              </p>
            </div>
            <ul className="divide-y divide-line">
              {CANONICAL_EXAM_DOMAINS.map((domain, index) => (
                <li
                  key={domain.domainId}
                  className="flex items-start gap-2.5 py-2.5 first:pt-0 last:pb-0 sm:gap-3.5 sm:py-3"
                >
                  <span
                    aria-hidden="true"
                    className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-line bg-surface/80 text-[11px] font-semibold text-accent tabular-nums sm:size-6 sm:text-note"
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
            </ul>
          </div>
        </section>

        <section aria-labelledby="exam-heading" className="page">
          <div className="grid gap-x-10 gap-y-3 border-t border-line py-5 sm:gap-y-4 sm:py-9 lg:grid-cols-[14rem_1fr]">
            <h2 id="exam-heading" className="text-title text-ink">
              The exam
            </h2>
            <div className="rounded-xl border border-line bg-surface/60 p-3.5 shadow-[inset_0_1px_0_0_rgb(255_255_255/0.03)] sm:p-5">
              <div className="mb-2.5 flex flex-wrap gap-1.5 sm:mb-3 sm:gap-2" aria-hidden="true">
                <span className="inline-flex items-center rounded-md border border-line bg-canvas/80 px-2 py-0.5 text-xs font-medium text-ink tabular-nums sm:px-2.5 sm:py-1 sm:text-note">
                  60 questions
                </span>
                <span className="inline-flex items-center rounded-md border border-line bg-canvas/80 px-2 py-0.5 text-xs font-medium text-ink tabular-nums sm:px-2.5 sm:py-1 sm:text-note">
                  120 minutes
                </span>
                <span className="inline-flex items-center rounded-md border border-accent/30 bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent tabular-nums sm:px-2.5 sm:py-1 sm:text-note">
                  720 / 1000 to pass
                </span>
              </div>
              <p className="max-w-[62ch] text-ui leading-relaxed text-ink-body">
                Claude Certified Architect – Foundations (CCAR-F v1.2): 60 questions in 120
                minutes, and 720 out of 1000 to pass. For now, only people at companies in the
                Claude Partner Network can book it. Anyone can take this course.
              </p>
              <div className="mt-2 sm:mt-3">
                <Link
                  href="/course/overview"
                  className="btn-quiet gap-1.5 text-accent underline decoration-accent/50 underline-offset-4 hover:text-accent-hover hover:decoration-accent"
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
