import crypto from 'node:crypto';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { RefreshOnBackNavigation } from '@/components/chrome/RefreshOnBackNavigation';
import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import { getCurrentLearner } from '@/lib/auth/session';
import { getDbPool } from '@/lib/db/pool';
import { getMockExamsIndexForLearner } from '@/lib/mocks/service';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Mock exams' };

export default async function MockExamsIndexPage() {
  const learner = await getCurrentLearner();
  if (!learner) {
    redirect('/sign-in?returnTo=/mocks');
  }

  const pool = await getDbPool();
  const data = await getMockExamsIndexForLearner(pool, learner.learnerId);

  const renderId = crypto.randomUUID();
  return (
    <>
      <RefreshOnBackNavigation renderId={renderId} />
      <MockExamsIndexView data={data} learnerEmail={learner.email} />
    </>
  );
}
