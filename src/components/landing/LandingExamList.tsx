'use client';

import { useEffect, useState, type MouseEvent } from 'react';
import { ArrowRight } from 'lucide-react';
import type { ExamCode } from '@/lib/content/exam-registry';
import { courseHomeHref, courseOverviewHref } from '@/lib/course/exam-urls';
import type { HomeExamOption } from './home-exam-options';

export interface LandingExamListProps {
  exams: readonly HomeExamOption[];
  isSignedIn: boolean;
}

function isUnmodifiedPrimaryClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export function LandingExamList({ exams, isSignedIn }: LandingExamListProps) {
  const [pendingExam, setPendingExam] = useState<ExamCode | null>(null);

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setPendingExam(null);
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  const handleRowClick = async (
    event: MouseEvent<HTMLAnchorElement>,
    examCode: ExamCode,
    fallbackHref: string
  ) => {
    if (!isUnmodifiedPrimaryClick(event)) return;
    event.preventDefault();
    if (pendingExam !== null) return;
    setPendingExam(examCode);

    let targetHref = fallbackHref;
    try {
      const res = await fetch('/api/exam-choice', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ exam: examCode, source: 'home' }),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        redirectTo?: string;
      } | null;
      if (
        res.ok &&
        payload?.ok &&
        typeof payload.redirectTo === 'string' &&
        payload.redirectTo.startsWith('/')
      ) {
        targetHref = payload.redirectTo;
      }
    } catch {
      // Fall back to the anchor href if the network request fails.
    }

    setPendingExam(null);
    if (typeof window !== 'undefined' && typeof window.location?.assign === 'function') {
      window.location.assign(targetHref);
    }
  };

  return (
    <ol role="list" className="divide-y divide-line">
      {exams.map((exam, index) => {
        const href = isSignedIn
          ? courseHomeHref({ exam: exam.examCode, showExamParam: true })
          : courseOverviewHref({ exam: exam.examCode, showExamParam: true });
        return (
          <li
            key={exam.examCode}
            className="flex items-start gap-3 py-3 first:pt-0 last:pb-0 sm:gap-4"
          >
            <span
              aria-hidden="true"
              className="mt-0.5 w-4 shrink-0 text-note font-semibold text-ink-muted tabular-nums"
            >
              {index + 1}
            </span>
            <div className="min-w-0">
              <a
                href={href}
                data-testid={`home-exam-link-${exam.examCode}`}
                aria-disabled={pendingExam !== null ? 'true' : undefined}
                onClick={(event) => void handleRowClick(event, exam.examCode, href)}
                className="group flex w-fit max-w-full items-center gap-1.5 text-ui font-semibold text-ink transition-colors hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:text-body"
              >
                <span className="group-hover:underline underline-offset-4">
                  {exam.fullName}
                </span>
                <ArrowRight
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5 group-hover:text-accent"
                />
              </a>
              <p className="mt-0.5 text-note text-ink-muted">{exam.homeDescription}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
