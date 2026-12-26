import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { parseLessonDeepLinkSearchParams } from '@/lib/assessments/teaching-steps';
import { isGuestAllowedLessonId } from '@/lib/auth/guest';
import { getCurrentLearner } from '@/lib/auth/session';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';
import { ProductionLessonWorkspace } from '@/components/lesson/ProductionLessonWorkspace';

export const metadata: Metadata = { title: 'Lesson' };
export const dynamic = 'force-dynamic';

const PRODUCTION_STILL_WORKING_DELAY_MS = 10_000;

export default async function LessonPage(props: {
  params: Promise<{ lessonId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ lessonId }, sp] = await Promise.all([props.params, props.searchParams]);
  const { initialBeatId, initialStepNumber } = parseLessonDeepLinkSearchParams(sp);
  const learner = await getCurrentLearner();
  const isGuest = !learner && isGuestAllowedLessonId(lessonId);

  if (!learner && !isGuest) {
    const returnParams = new URLSearchParams();
    if (initialBeatId) {
      returnParams.set('beat', initialBeatId);
    } else if (initialStepNumber !== null) {
      returnParams.set('step', String(initialStepNumber));
    }
    const qs = returnParams.toString();
    const returnTo = `/lessons/${encodeURIComponent(lessonId)}${qs ? `?${qs}` : ''}`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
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
    <ProductionLessonWorkspace
      lessonId={lessonId}
      learnerEmail={learner?.email ?? null}
      isGuest={isGuest}
      stillWorkingDelayMs={stillWorkingDelayMs}
      initialBeatId={initialBeatId}
      initialStepNumber={initialStepNumber}
    />
  );
}
