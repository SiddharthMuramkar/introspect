import crypto from 'node:crypto';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { RefreshOnBackNavigation } from '@/components/chrome/RefreshOnBackNavigation';
import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import { getCurrentLearner } from '@/lib/auth/session';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { getDbPool } from '@/lib/db/pool';
import { getMockExamsIndexForLearner } from '@/lib/mocks/service';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Mock exams' };

function readExamQueryParam(
  sp: Record<string, string | string[] | undefined> | undefined
): string | null {
  const raw = sp?.exam;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export default async function MockExamsIndexPage(props?: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const learner = await getCurrentLearner();
  if (!learner) {
    redirect('/sign-in?returnTo=/mocks');
  }

  const sp = props?.searchParams ? await props.searchParams : undefined;
  const requestedExam = readExamQueryParam(sp);
  const pool = await getDbPool();
  const data = await withExamVisibilityCache(async () => {
    const requestedCtx = requestedExam
      ? await requireExam(learner, { exam: requestedExam }, pool)
      : null;
    const examCtx = requestedCtx ?? (await requireExam(learner, { exam: 'ccar-f' }, pool));
    return getMockExamsIndexForLearner(
      pool,
      learner.learnerId,
      examCtx ? { releaseId: examCtx.releaseId, examCode: examCtx.examCode } : undefined
    );
  });

  const renderId = crypto.randomUUID();
  return (
    <>
      <RefreshOnBackNavigation renderId={renderId} />
      <MockExamsIndexView data={data} learnerEmail={learner.email} />
    </>
  );
}
