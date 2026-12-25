import Link from 'next/link';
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

      <main id="main-content" tabIndex={-1} className="focus:outline-none">
        <section className="page pt-6 pb-7 sm:pt-8 sm:pb-9">
          <div className="max-w-3xl">
            <h1 className="font-display text-display text-balance text-ink">
              Get ready for the Claude Certified Architect exam
            </h1>
            <p className="mt-3 max-w-[60ch] text-body text-ink-muted sm:text-lead">
              Short lessons with an AI Tutor beside you. Read a little, try it, and ask about
              anything that isn&apos;t clear. You don&apos;t need any background in agents.
            </p>
            <div className="action-row mt-5">
              <Link href={cta.href} className="btn-primary btn-lg">
                {cta.label}
              </Link>
              {!learner && (
                <p className="text-ui text-ink-muted">
                  Free. No account needed for the first lesson.
                </p>
              )}
            </div>
          </div>

          <div className="mt-6 sm:mt-7">
            <LandingLessonPreview />
          </div>
        </section>

        <section aria-labelledby="how-heading" className="page">
          <div className="border-t border-line py-7 sm:py-8">
            <h2 id="how-heading" className="text-title text-ink">
              How it works
            </h2>
            <ol className="mt-4 grid gap-5 sm:mt-5 sm:grid-cols-3 sm:gap-8">
              {HOW_IT_WORKS_STEPS.map((step) => (
                <li key={step.title} className="text-ui text-ink-muted">
                  <strong className="font-semibold text-ink">{step.title}</strong> {step.body}
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="domains-heading" className="page">
          <div className="grid gap-x-10 gap-y-4 border-t border-line py-7 sm:py-8 lg:grid-cols-[14rem_1fr]">
            <h2 id="domains-heading" className="text-title text-ink">
              What you&apos;ll learn
            </h2>
            <ul className="divide-y divide-line">
              {CANONICAL_EXAM_DOMAINS.map((domain) => (
                <li key={domain.domainId} className="py-2.5 first:pt-0 last:pb-0">
                  <p className="text-ui font-medium text-ink sm:text-body">{domain.plainLine}</p>
                  <p className="text-note text-ink-faint">{domain.title}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section aria-labelledby="exam-heading" className="page">
          <div className="grid gap-x-10 gap-y-3 border-t border-line py-7 sm:py-8 lg:grid-cols-[14rem_1fr]">
            <h2 id="exam-heading" className="text-title text-ink">
              The exam
            </h2>
            <div>
              <p className="max-w-[62ch] text-ui text-ink-muted">
                Claude Certified Architect – Foundations (CCAR-F v1.2): 60 questions in 120
                minutes, and 720 out of 1000 to pass. For now, only people at companies in the
                Claude Partner Network can book it. Anyone can take this course.
              </p>
              <div className="mt-2">
                <Link
                  href="/course/overview"
                  className="btn-quiet underline underline-offset-4"
                >
                  About the exam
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
