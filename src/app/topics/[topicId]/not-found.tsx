import type { Metadata } from 'next';
import Link from 'next/link';
import { RecoveryContent } from '@/components/chrome/RecoveryContent';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { VisitorHeader } from '@/components/chrome/VisitorHeader';
import { getCurrentLearner } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Topic not found' };

export default async function TopicNotFoundPage() {
  const learner = await getCurrentLearner().catch(() => null);

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      {learner ? <TopNav learnerEmail={learner.email} /> : <VisitorHeader />}
      <RecoveryContent
        eyebrow="Topic unavailable"
        title="We can't find this topic."
        testId="topic-not-found"
        actions={(
          <>
            <Link href="/course" className="btn-primary">
              Back to Course
            </Link>
            <Link href="/" className="btn-quiet">
              Go to home page
            </Link>
          </>
        )}
      >
        This topic isn&apos;t in the current Course. Go back to Course to choose a topic or lesson.
      </RecoveryContent>
      <SiteFooter />
    </div>
  );
}
