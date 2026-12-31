import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { DebriefWorkspace } from '@/components/debrief/DebriefWorkspace';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import { getAttemptForLearner } from '@/lib/assessments/service';
import { getCurrentLearner } from '@/lib/auth/session';
import {
  activeReleaseForExam,
  examOfAttempt,
  withExamVisibilityCache,
} from '@/lib/content/exam-visibility';
import { ensureOverdueAttemptsFinalized } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';

export const metadata: Metadata = { title: 'Go over your mistakes' };
export const dynamic = 'force-dynamic';

const PRODUCTION_STILL_WORKING_DELAY_MS = 10_000;

/**
 * Opt-in 1-to-1 Resumable Assessment Debrief route (`/attempts/[attemptId]/debrief`).
 * - Redirects signed-out visitors to `/sign-in?returnTo=...` (preserving `?focusItem=N`).
 * - Redirects `in_progress` attempts back to the unassisted runner (`/attempts/[attemptId]`).
 * - Withholds Debrief for `abandoned` attempts (zero keys/rationales).
 * - Returns `404` for unknown or cross-learner attempts.
 */
export default async function AttemptDebriefPage(props: {
  params: Promise<{ attemptId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ attemptId }, sp] = await Promise.all([
    props.params,
    props.searchParams
      ? props.searchParams
      : Promise.resolve({} as Record<string, string | string[] | undefined>),
  ]);

  const rawFocus = Array.isArray(sp.focusItem) ? sp.focusItem[0] : sp.focusItem;
  let focusItemPosition: number | null = null;
  if (typeof rawFocus === 'string' && rawFocus.trim() !== '') {
    const parsed = Number(rawFocus);
    if (Number.isInteger(parsed) && parsed >= 0) {
      focusItemPosition = parsed;
    }
  }

  const learner = await getCurrentLearner();
  if (!learner) {
    const qs = focusItemPosition !== null ? `?focusItem=${focusItemPosition}` : '';
    const returnTo = `/attempts/${encodeURIComponent(attemptId)}/debrief${qs}`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  }

  await ensureOverdueAttemptsFinalized(learner.learnerId);

  const pool = await getDbPool();
  const pageState = await withExamVisibilityCache(async () => {
    const resolution = await examOfAttempt(learner, attemptId, pool);
    if (!resolution) {
      return { kind: 'not_found' as const };
    }

    const { isCourseOpen } = resolution;
    const activeRelease = await activeReleaseForExam(resolution.exam.examCode, pool);
    const outcome = await getAttemptResultsForLearner(learner.learnerId, attemptId, pool, {
      activeReleaseId: activeRelease?.releaseId ?? null,
      isCourseOpen,
    });

    if (outcome.ok) {
      return { kind: 'ready' as const };
    }

    if (outcome.error === 'attempt_in_progress') {
      return { kind: 'in_progress' as const };
    }

    if (outcome.error === 'attempt_abandoned') {
      const abandoned = await getAttemptForLearner(learner.learnerId, attemptId, {
        isCourseOpen,
      });
      const returnUrl = isCourseOpen ? (abandoned?.returnUrl ?? '/course') : '/course';
      return {
        kind: 'abandoned' as const,
        isCourseOpen,
        formKind: abandoned?.formKind ?? resolution.attempt.formKind,
        returnUrl,
      };
    }

    return { kind: 'not_found' as const };
  });

  if (pageState.kind === 'in_progress') {
    redirect(`/attempts/${encodeURIComponent(attemptId)}`);
  }

  if (pageState.kind === 'abandoned') {
    const primaryLabel = !pageState.isCourseOpen
      ? 'Back to course'
      : pageState.formKind === 'mock_exam'
        ? 'Back to mock exams'
        : 'Back to topic test';

    return (
      <div className="flex min-h-dvh flex-col bg-canvas text-ink">
        <TopNav learnerEmail={learner.email} />
        <main
          id="main-content"
          tabIndex={-1}
          className="page flex-1 py-12 sm:py-16"
        >
          <div className="max-w-[62ch]">
            <p className="text-note text-ink-faint">Abandoned attempt</p>
            <h1 className="mt-3 font-display text-display text-ink">No review available</h1>
            <p className="mt-4 text-lead text-ink-muted">
              Abandoned attempts do not produce results, answers, or a Tutor review.
            </p>
            <div className="action-row mt-8">
              <Link href={pageState.returnUrl} className="btn-primary">
                {primaryLabel}
              </Link>
              {pageState.isCourseOpen && (
                <Link href="/course" className="btn-quiet">
                  Course
                </Link>
              )}
            </div>
          </div>
        </main>
        <SiteFooter />
      </div>
    );
  }

  if (pageState.kind !== 'ready') {
    notFound();
  }

  let stillWorkingDelayMs = PRODUCTION_STILL_WORKING_DELAY_MS;
  if (isTestAdaptersEnabled()) {
    const rawDelay = Array.isArray(sp.stillWorkingMs) ? sp.stillWorkingMs[0] : sp.stillWorkingMs;
    const parsedDelay = rawDelay ? Number(rawDelay) : Number.NaN;
    if (Number.isInteger(parsedDelay) && parsedDelay >= 50 && parsedDelay <= 60_000) {
      stillWorkingDelayMs = parsedDelay;
    }
  }

  return (
    <DebriefWorkspace
      attemptId={attemptId}
      learnerEmail={learner.email}
      initialFocusItemPosition={focusItemPosition}
      stillWorkingDelayMs={stillWorkingDelayMs}
    />
  );
}
