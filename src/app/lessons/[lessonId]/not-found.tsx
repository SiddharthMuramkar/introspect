import type { Metadata } from 'next';
import Link from 'next/link';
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
      <main
        id="main-content"
        tabIndex={-1}
        data-testid="lesson-not-found"
        className="page flex-1 py-14 sm:py-20"
      >
        <p className="text-note text-ink-faint">Lesson unavailable</p>
        <h1 className="mt-3 font-display text-display text-balance text-ink">
          We can&apos;t find this lesson.
        </h1>
        <p className="mt-4 max-w-[54ch] text-lead text-ink-muted">
          This lesson is not in the current course. Go back to the course to pick any topic or
          lesson.
        </p>
        <div className="action-row mt-8">
          <Link href="/course" className="btn-primary">
            Back to course
          </Link>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
