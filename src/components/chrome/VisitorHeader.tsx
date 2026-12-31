import Link from 'next/link';
import type { ExamCode } from '@/lib/content/exam-registry';
import { visitorHeaderHrefs } from '@/lib/course/exam-urls';
import { Logo } from './Logo';

export interface VisitorHeaderProps {
  currentPath?: string;
  openExam?: ExamCode | null;
  showExamParam?: boolean;
}

export function VisitorHeader({
  currentPath,
  openExam = null,
  showExamParam = false,
}: VisitorHeaderProps) {
  const isOverviewActive = currentPath === '/course/overview';
  const { overviewHref, signInHref } = visitorHeaderHrefs({
    currentPath,
    openExam,
    showExamParam,
  });

  return (
    <header className="site-header glass-chrome">
      <div className="page gap-x-3 sm:gap-x-6">
        <Logo />

        <nav aria-label="Primary" className="ml-auto flex flex-wrap items-center gap-x-3 sm:gap-x-6">
          <Link
            href={overviewHref}
            aria-current={isOverviewActive ? 'page' : undefined}
            className="site-nav-link inline-flex"
          >
            About the exam
          </Link>
          <Link
            href={signInHref}
            className="btn-secondary px-3.5 sm:px-5"
          >
            Sign in
          </Link>
        </nav>
      </div>
    </header>
  );
}
