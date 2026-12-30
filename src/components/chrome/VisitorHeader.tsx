import Link from 'next/link';
import { Logo } from './Logo';

export interface VisitorHeaderProps {
  currentPath?: string;
}

export function VisitorHeader({ currentPath }: VisitorHeaderProps) {
  const isOverviewActive = currentPath === '/course/overview';

  return (
    <header className="site-header glass-chrome">
      <div className="page gap-x-3 sm:gap-x-6">
        <Logo />

        <nav aria-label="Primary" className="ml-auto flex flex-wrap items-center gap-x-3 sm:gap-x-6">
          <Link
            href="/course/overview"
            aria-current={isOverviewActive ? 'page' : undefined}
            className="site-nav-link inline-flex"
          >
            About the exam
          </Link>
          <Link
            href="/sign-in"
            className="btn-secondary px-3.5 sm:px-5"
          >
            Sign in
          </Link>
        </nav>
      </div>
    </header>
  );
}
