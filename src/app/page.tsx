import { getCurrentLearner } from '@/lib/auth/session';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { getDbPool } from '@/lib/db/pool';
import { CourseHomeView } from '@/components/course/CourseHomeView';
import { LandingPage } from '@/components/landing/LandingPage';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const learner = await getCurrentLearner();

  if (!learner) {
    return <LandingPage />;
  }

  const pool = await getDbPool();
  const data = await getCourseHomeForLearner(pool, learner.learnerId);

  return <CourseHomeView data={data} learnerEmail={learner.email} />;
}
