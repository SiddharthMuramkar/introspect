import Link from 'next/link';
import { Logo } from './Logo';

export interface VisitorHeaderProps {
  currentPath?: string;
}

export function VisitorHeader({ currentPath }: VisitorHeaderProps) {
  const isOverviewActive = currentPath === '/course/overview';

  return (
    <header className="sticky top-0 z-30 h-14 border-b border-line bg-canvas">
      <div className="page flex h-full items-center gap-3 sm:gap-6">
        <Logo />

        <nav aria-label="Primary" className="ml-auto flex h-full items-center gap-3 sm:gap-6">
          <Link
            href="/course/overview"
            aria-current={isOverviewActive ? 'page' : undefined}
            className={`relative inline-flex min-h-11 items-center rounded-sm py-2 text-ui font-medium whitespace-nowrap transition-colors ${
              isOverviewActive
                ? 'text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-accent'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            About the exam
          </Link>
          <Link
            href="/sign-in"
            className="btn-secondary whitespace-nowrap px-3.5 sm:px-5"
          >
            Sign in
          </Link>
        </nav>
      </div>
    </header>
  );
}
