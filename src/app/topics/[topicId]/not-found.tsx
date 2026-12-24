import Link from 'next/link';
import { TopNav } from '@/components/chrome/TopNav';

export default function TopicNotFoundPage() {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={null} />
      <main className="mx-auto w-full max-w-5xl px-5 py-14 sm:px-8 sm:py-20">
        <p className="text-note text-ink-faint">Topic unavailable</p>
        <h1 className="mt-3 font-display text-display text-balance text-ink">
          Topic not found in the active Course release.
        </h1>
        <p className="mt-4 max-w-[54ch] text-lead text-ink-muted">
          This Topic does not exist in the currently active Content Release. Return to Course Home
          to pick any unlocked Topic or Lesson.
        </p>
        <div className="mt-8">
          <Link href="/" className="btn-primary btn-lg">
            Back to Course Home
          </Link>
        </div>
      </main>
    </div>
  );
}
