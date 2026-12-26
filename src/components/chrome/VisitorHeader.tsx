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

        <nav aria-label="Primary" className="ml-auto flex h-full items-center gap-4 sm:gap-6">
          <Link
            href="/course/overview"
            aria-current={isOverviewActive ? 'page' : undefined}
            className={`inline-flex h-full items-center border-b-2 text-ui font-medium whitespace-nowrap transition-colors ${
              isOverviewActive
                ? 'border-accent text-ink'
                : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            About the exam
          </Link>
          <Link
            href="/sign-in"
            className="btn-secondary whitespace-nowrap px-3.5 transition-colors sm:px-5"
          >
            Sign in
          </Link>
        </nav>
      </div>
    </header>
  );
}
