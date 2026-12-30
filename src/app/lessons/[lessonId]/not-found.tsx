import type { Metadata } from 'next';
import Link from 'next/link';
import { RecoveryContent } from '@/components/chrome/RecoveryContent';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { VisitorHeader } from '@/components/chrome/VisitorHeader';
import { getCurrentLearner } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Lesson not found' };

export default async function LessonNotFoundPage() {
  const learner = await getCurrentLearner().catch(() => null);

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      {learner ? <TopNav learnerEmail={learner.email} /> : <VisitorHeader />}
      <RecoveryContent
        eyebrow="Lesson unavailable"
        title="We can't find this lesson."
        testId="lesson-not-found"
        actions={
          <Link href="/course" className="btn-primary">
            Back to course
          </Link>
        }
      >
        This lesson is not in the current course. Go back to the course to pick any topic or lesson.
      </RecoveryContent>
      <SiteFooter />
    </div>
  );
}
