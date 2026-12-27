import Link from 'next/link';
import { TopNav } from '@/components/chrome/TopNav';

export default function LessonNotFoundPage() {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={null} />
      <main
        id="main-content"
        tabIndex={-1}
        data-testid="lesson-not-found"
        className="page py-14 sm:py-20 focus:outline-none"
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
          <Link href="/course" className="btn-primary btn-lg">
            Back to course
          </Link>
        </div>
      </main>
    </div>
  );
}
