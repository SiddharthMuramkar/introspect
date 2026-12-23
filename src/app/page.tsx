import { getCurrentLearner } from '@/lib/auth/session';
import { CourseHomeShell } from '@/components/chrome/CourseHomeShell';
import { LandingPage } from '@/components/landing/LandingPage';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const learner = await getCurrentLearner();

  if (!learner) {
    return <LandingPage />;
  }

  return <CourseHomeShell learnerEmail={learner.email} />;
}
