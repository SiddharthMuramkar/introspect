'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronDown, User } from 'lucide-react';
import { signOutAndPurgeDrafts } from '@/lib/auth/client-storage';
import type { ExamCode } from '@/lib/content/exam-registry';
import {
  courseHomeHref,
  courseOverviewHref,
  mocksIndexHref,
} from '@/lib/course/exam-urls';
import { Logo } from './Logo';

export interface TopNavProps {
  learnerEmail: string | null;
  examCode?: ExamCode | null;
  showExamParam?: boolean;
}

const LINKS = [
  {
    basePath: '/course',
    label: 'Course',
    sections: ['/topics', '/lessons', '/questions'],
    onPhone: true,
  },
  { basePath: '/mocks', label: 'Mock exams', sections: ['/mocks'], onPhone: true },
  { basePath: '/course/overview', label: 'About the exam', sections: [], onPhone: false },
] as const;

function safeHidePopover(el: HTMLDivElement | null) {
  try {
    el?.hidePopover?.();
  } catch {
    // Ignore if popover is already closed or unsupported
  }
}

export function TopNav({
  learnerEmail,
  examCode = null,
  showExamParam = false,
}: TopNavProps) {
  const pathname = usePathname();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const rawMenuId = useId();
  const menuId = `account-menu-${rawMenuId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const effectiveExam = showExamParam && examCode ? examCode : null;
  const hrefByBasePath: Record<(typeof LINKS)[number]['basePath'], string> = {
    '/course': effectiveExam
      ? courseHomeHref({ exam: effectiveExam, showExamParam: true })
      : '/course',
    '/mocks': effectiveExam
      ? mocksIndexHref({ exam: effectiveExam, showExamParam: true })
      : '/mocks',
    '/course/overview': effectiveExam
      ? courseOverviewHref({ exam: effectiveExam, showExamParam: true })
      : '/course/overview',
  };

  useEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const onToggle = (event: Event) => {
      const next = (event as ToggleEvent).newState;
      setMenuOpen(next === 'open');
    };
    el.addEventListener('toggle', onToggle);
    return () => el.removeEventListener('toggle', onToggle);
  }, []);

  const trimmedEmail = learnerEmail?.trim() || null;
  const avatarInitial = trimmedEmail?.[0] ?? null;
  const isOverviewActive = pathname === '/course/overview';

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    const result = await signOutAndPurgeDrafts({ redirectTo: '/' });
    if (!result.ok) {
      setSigningOut(false);
      setSignOutError(result.error ?? 'Could not sign out. Please try again.');
      try {
        menuRef.current?.showPopover?.();
      } catch {
        // Ignore if popover is already open or unsupported
      }
      return;
    }
    safeHidePopover(menuRef.current);
  };

  return (
    <header className="site-header glass-chrome">
      <div className="page gap-x-3 sm:gap-x-8">
        <Logo />

        <nav aria-label="Primary" className="flex min-w-0 flex-wrap items-center gap-x-3 sm:gap-x-6">
          {LINKS.map(({ basePath, label, sections, onPhone }) => {
            const active =
              pathname === basePath || sections.some((section) => pathname.startsWith(section));
            return (
              <Link
                key={basePath}
                href={hrefByBasePath[basePath]}
                aria-current={active ? 'page' : undefined}
                className={`site-nav-link ${
                  onPhone ? 'inline-flex' : 'hidden sm:inline-flex'
                }`}
              >
                {label}
              </Link>
            );
          })}
        </nav>

        <button
          type="button"
          popoverTarget={menuId}
          aria-label="Account menu"
          aria-expanded={menuOpen}
          aria-controls={menuId}
          title={trimmedEmail ?? undefined}
          className="account-trigger btn-secondary ml-auto gap-1.5 px-3 uppercase sm:px-2.5"
        >
          {avatarInitial ?? <User aria-hidden="true" className="size-4 text-ink-muted" />}
          <ChevronDown
            aria-hidden="true"
            className="size-3.5 text-ink-muted"
          />
        </button>

        <div
          id={menuId}
          ref={menuRef}
          data-testid="account-menu"
          popover="auto"
          className="account-menu"
        >
          {trimmedEmail && (
            <p className="mb-1 border-b border-line px-3 pt-1.5 pb-2.5 text-note break-words text-ink-muted">
              {trimmedEmail}
            </p>
          )}
          <Link
            href={hrefByBasePath['/course/overview']}
            aria-current={isOverviewActive ? 'page' : undefined}
            onClick={() => safeHidePopover(menuRef.current)}
            className="lesson-menu-item sm:hidden"
          >
            About the exam
          </Link>
          <button
            type="button"
            disabled={signingOut}
            onClick={() => void handleSignOut()}
            className="lesson-menu-item"
          >
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
          <p
            role="alert"
            className={signOutError ? 'px-3 py-1.5 text-note text-bad' : 'sr-only'}
          >
            {signOutError ?? ''}
          </p>
        </div>
      </div>
    </header>
  );
}
