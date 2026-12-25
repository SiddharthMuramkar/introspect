import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { canonicalUrl } from '@/lib/auth/request-context';
import { getCurrentLearner } from '@/lib/auth/session';
import { LandingPage } from '@/components/landing/LandingPage';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const target = canonicalUrl(await headers(), '/', { skipPreviewVercelHost: true });
  if (target) redirect(target);

  let learner: { email: string | null } | null = null;
  try {
    const current = await getCurrentLearner();
    if (current) {
      learner = { email: current.email };
    }
  } catch {
    learner = null;
  }

  return <LandingPage learner={learner} />;
}
