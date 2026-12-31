import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { VisitorHeader } from '@/components/chrome/VisitorHeader';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import type { ExamCode } from '@/lib/content/exam-registry';
import { CANONICAL_EXAM_DOMAINS } from '@/lib/course/blueprint';
import {
  courseHomeHref,
  courseOverviewHref,
  lessonHref,
} from '@/lib/course/exam-urls';
import type { HomeExamOption } from './home-exam-options';
import { LandingExamList } from './LandingExamList';
import { LandingLessonPreview } from './LandingLessonPreview';

export type { HomeExamOption } from './home-exam-options';

export interface LandingPageProps {
  learner: { email: string | null } | null;
  examCode?: ExamCode | null;
  openCookieExam?: ExamCode | null;
  showExamParam?: boolean;
  guestLessonId?: string;
  openExams?: readonly HomeExamOption[];
}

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

export function LandingPage({
  learner,
  examCode = null,
  openCookieExam = null,
  showExamParam = false,
  guestLessonId = GUEST_LESSON_ID,
  openExams = [],
}: LandingPageProps) {
  const isMultiExam = openExams.length >= 2;
  const effectiveShowExamParam = Boolean(showExamParam || isMultiExam);
  const resolvedSignedInExam =
    examCode ?? (isMultiExam ? (openExams[0]?.examCode ?? null) : null);
  const activeMultiExam: HomeExamOption | null = isMultiExam
    ? learner
      ? (openExams.find((item) => item.examCode === resolvedSignedInExam) ?? openExams[0] ?? null)
      : openCookieExam
        ? (openExams.find((item) => item.examCode === openCookieExam) ?? null)
        : null
    : null;
  const hasPrerequisiteCourse = isMultiExam && openExams.some((item) => item.hasPrerequisite);

  const firstLessonHref = openCookieExam
    ? lessonHref(guestLessonId, {
        exam: openCookieExam,
        showExamParam: effectiveShowExamParam,
        isVisitorFirstLesson: true,
      })
    : lessonHref(guestLessonId);
  const cta = learner
    ? {
        href: resolvedSignedInExam
          ? courseHomeHref({ exam: resolvedSignedInExam, showExamParam: effectiveShowExamParam })
          : '/course',
        label: 'Go to Course',
      }
    : { href: firstLessonHref, label: 'Try the first lesson' };
  const overviewHref = learner
    ? resolvedSignedInExam
      ? courseOverviewHref({ exam: resolvedSignedInExam, showExamParam: effectiveShowExamParam })
      : '/course/overview'
    : openCookieExam
      ? courseOverviewHref({ exam: openCookieExam, showExamParam: effectiveShowExamParam })
      : '/course/overview';

  const heroHeading = isMultiExam
    ? 'Get ready for your Claude certification exam'
    : 'Get ready for the Claude Certified Architect exam';
  const heroSubtitle = hasPrerequisiteCourse
    ? "Short lessons with an AI Tutor beside you. Read a little, try it, and ask about anything that isn't clear. Foundations courses start from zero; Professional builds on them."
    : "Short lessons with an AI Tutor beside you. Read a little, try it, and ask about anything that isn't clear. No experience with Claude is needed.";
  const listHeading = isMultiExam ? 'Pick your exam' : "What you'll learn";
  const listSubline = !isMultiExam
    ? 'Five parts, written in plain English.'
    : learner && activeMultiExam
      ? `You're on ${activeMultiExam.shortName}. Pick another one to switch.`
      : 'Each has its own course. Pick yours before you start. You can change it later in your account menu.';
  const examSectionBody = !isMultiExam
    ? 'Claude Certified Architect – Foundations (CCAR-F v1.2): 60 questions in 120 minutes, and 720 out of 1000 to pass. For now, only people at companies in the Claude Partner Network can book it. Anyone can take this course.'
    : activeMultiExam
      ? `${activeMultiExam.fullName} (${activeMultiExam.blueprintLabel}): ${activeMultiExam.questionsPerMock} questions in ${activeMultiExam.timeLimitMinutes} minutes, and ${activeMultiExam.passMark} out of ${activeMultiExam.maxScaledScore} to pass. For now, only people at companies in the Claude Partner Network can book it. Anyone can take this course.`
      : 'Every exam takes 120 minutes, and you need 720 out of 1000 to pass. For now, only people at companies in the Claude Partner Network can book one. Anyone can take these courses.';

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      {learner ? (
        <TopNav
          learnerEmail={learner.email}
          examCode={resolvedSignedInExam}
          showExamParam={effectiveShowExamParam}
          openExams={openExams}
        />
      ) : (
        <VisitorHeader
          currentPath="/"
          openExam={openCookieExam}
          showExamParam={effectiveShowExamParam}
        />
      )}

      <main
        id="main-content"
        tabIndex={-1}
        className="focus:outline-none focus-visible:outline-2 focus-visible:outline-accent focus-visible:-outline-offset-2"
      >
        <section className="page pt-6 pb-6 sm:pt-10 sm:pb-10">
          <div className="max-w-3xl">
            <h1 className="font-display text-display text-balance text-ink">
              {heroHeading}
            </h1>
            <p className="mt-3 max-w-[58ch] text-body leading-relaxed text-pretty text-ink-body sm:mt-4 sm:text-lead">
              {heroSubtitle}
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
            <ol
              role="list"
              className="mt-4 grid divide-y divide-line border-t border-line sm:mt-5 sm:grid-cols-3 sm:divide-x sm:divide-y-0"
            >
              {HOW_IT_WORKS_STEPS.map((step, index) => (
                <li
                  key={step.title}
                  className="flex flex-col gap-1.5 py-3 sm:px-5 sm:py-4 sm:first:pl-0 sm:last:pr-0"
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
                {listHeading}
              </h2>
              <p className="mt-1 text-note text-ink-muted sm:mt-1.5">
                {listSubline}
              </p>
            </div>
            {isMultiExam ? (
              <LandingExamList exams={openExams} isSignedIn={Boolean(learner)} />
            ) : (
              <ol role="list" className="divide-y divide-line">
                {CANONICAL_EXAM_DOMAINS.map((domain, index) => (
                  <li
                    key={domain.domainId}
                    className="flex items-start gap-3 py-3 first:pt-0 last:pb-0 sm:gap-4"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-0.5 w-4 shrink-0 text-note font-semibold text-ink-muted tabular-nums"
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
            )}
          </div>
        </section>

        <section aria-labelledby="exam-heading" className="page">
          <div className="grid gap-x-10 gap-y-3 border-t border-line py-6 sm:gap-y-4 sm:py-9 lg:grid-cols-[14rem_1fr]">
            <h2 id="exam-heading" className="text-title text-balance text-ink">
              The exam
            </h2>
            <div>
              <p className="max-w-[62ch] text-ui leading-relaxed text-pretty text-ink-body tabular-nums">
                {examSectionBody}
              </p>
              <div className="mt-3">
                {isMultiExam && !activeMultiExam ? (
                  <a
                    href="#domains-heading"
                    className="btn-quiet min-h-11 gap-1.5 text-accent underline underline-offset-4 hover:text-accent-hover sm:pointer-fine:min-h-10"
                  >
                    Pick your exam
                    <ArrowRight aria-hidden="true" className="size-3.5 shrink-0" />
                  </a>
                ) : (
                  <Link
                    href={
                      activeMultiExam
                        ? courseOverviewHref({
                            exam: activeMultiExam.examCode,
                            showExamParam: true,
                          })
                        : overviewHref
                    }
                    className="btn-quiet min-h-11 gap-1.5 text-accent underline underline-offset-4 hover:text-accent-hover sm:pointer-fine:min-h-10"
                  >
                    About the exam
                    <ArrowRight aria-hidden="true" className="size-3.5 shrink-0" />
                  </Link>
                )}
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
