import type { ReactNode } from 'react';
import Link from 'next/link';
import type { ExamCode } from '@/lib/content/exam-registry';
import { visitorHeaderHrefs } from '@/lib/course/exam-urls';
import { Logo } from './Logo';

export interface VisitorHeaderProps {
  currentPath?: string;
  openExam?: ExamCode | null;
  showExamParam?: boolean;
  actions?: ReactNode;
  showSignIn?: boolean;
  showOverviewLink?: boolean;
}

export function VisitorHeader({
  currentPath,
  openExam = null,
  showExamParam = false,
  actions,
  showSignIn = true,
  showOverviewLink = true,
}: VisitorHeaderProps) {
  const isOverviewActive = currentPath === '/course/overview';
  const { overviewHref, signInHref } = visitorHeaderHrefs({
    currentPath,
    openExam,
    showExamParam,
  });

  return (
    <header className="site-header glass-chrome">
      <div className="page gap-x-3 sm:gap-x-8">
        <Logo />

        {showOverviewLink && (
          <nav aria-label="Primary" className="flex min-w-0 flex-nowrap items-center gap-x-2 sm:gap-x-4">
            <Link
              href={overviewHref}
              aria-current={isOverviewActive ? 'page' : undefined}
              className="site-nav-link inline-flex"
            >
              About the exam
            </Link>
          </nav>
        )}

        {(actions || showSignIn) && (
          <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
            {actions}
            {showSignIn && (
              <Link href={signInHref} className="btn-secondary px-3.5 sm:px-4">
                Sign in
              </Link>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
