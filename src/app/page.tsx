import { getCurrentLearner } from '@/lib/auth/session';
import { LandingPage } from '@/components/landing/LandingPage';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const learner = await getCurrentLearner();
  return <LandingPage learner={learner} />;
}
