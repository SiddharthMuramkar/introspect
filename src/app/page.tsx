import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { canonicalUrl } from '@/lib/auth/request-context';
import { getCurrentLearner } from '@/lib/auth/session';
import { LandingPage } from '@/components/landing/LandingPage';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const target = canonicalUrl(await headers(), '/', { skipPreviewVercelHost: true });
  if (target) redirect(target);

  const learner = await getCurrentLearner();
  return <LandingPage learner={learner} />;
}
