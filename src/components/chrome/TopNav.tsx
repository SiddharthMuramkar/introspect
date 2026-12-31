'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Check, User } from 'lucide-react';
import { signOutAndPurgeDrafts } from '@/lib/auth/client-storage';
import type { ExamCode } from '@/lib/content/exam-registry';
import {
  courseHomeHref,
  courseOverviewHref,
  mocksIndexHref,
} from '@/lib/course/exam-urls';
import { AppearanceControl } from './AppearanceControl';
import { Logo } from './Logo';
import type { TopNavExamOption } from './top-nav-exam-options';

export type { TopNavExamOption } from './top-nav-exam-options';

export interface TopNavProps {
  learnerEmail: string | null;
  examCode?: ExamCode | null;
  showExamParam?: boolean;
  openExams?: readonly TopNavExamOption[];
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
  openExams,
}: TopNavProps) {
  const pathname = usePathname();
  const [signingOut, setSigningOut] = useState(false);
  const [switchingExam, setSwitchingExam] = useState<ExamCode | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const rawMenuId = useId();
  const menuId = `account-menu-${rawMenuId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const effectiveExam = showExamParam && examCode ? examCode : null;
  const showExamSwitcher = Boolean(openExams && openExams.length >= 2);
  const activeExamCode = effectiveExam;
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

  const handleSelectExam = async (targetExam: ExamCode) => {
    if (switchingExam !== null || signingOut) return;
    setSwitchingExam(targetExam);
    setMenuError(null);
    const fallbackHref = courseHomeHref({ exam: targetExam, showExamParam: true });
    try {
      const res = await fetch('/api/exam-choice', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ exam: targetExam, source: 'account_menu' }),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        redirectTo?: string;
        error?: string;
      } | null;
      if (!res.ok || !payload?.ok) {
        setSwitchingExam(null);
        setMenuError(payload?.error ?? 'Could not switch exam. Please try again.');
        try {
          menuRef.current?.showPopover?.();
        } catch {
          // Ignore if popover is already open or unsupported
        }
        return;
      }
      const redirectTo =
        typeof payload.redirectTo === 'string' && payload.redirectTo.startsWith('/')
          ? payload.redirectTo
          : fallbackHref;
      safeHidePopover(menuRef.current);
      setSwitchingExam(null);
      if (typeof window !== 'undefined' && typeof window.location?.assign === 'function') {
        window.location.assign(redirectTo);
      }
    } catch {
      setSwitchingExam(null);
      setMenuError('Could not switch exam. Please try again.');
      try {
        menuRef.current?.showPopover?.();
      } catch {
        // Ignore if popover is already open or unsupported
      }
    }
  };

  const handleSignOut = async () => {
    if (signingOut || switchingExam !== null) return;
    setSigningOut(true);
    setMenuError(null);
    const result = await signOutAndPurgeDrafts({ redirectTo: '/' });
    if (!result.ok) {
      setSigningOut(false);
      setMenuError(result.error ?? 'Could not sign out. Please try again.');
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

        <nav aria-label="Primary" className="flex min-w-0 flex-nowrap items-center gap-x-1 sm:gap-x-2">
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
          className="account-trigger ml-auto"
        >
          <span className="inline-flex size-8 items-center justify-center rounded-full border border-line bg-raised text-ui font-semibold uppercase text-ink">
            {avatarInitial ?? <User aria-hidden="true" className="size-4 text-ink-muted" />}
          </span>
        </button>

        <div
          id={menuId}
          ref={menuRef}
          data-testid="account-menu"
          popover="auto"
          className="account-menu"
        >
          {trimmedEmail && (
            <p className="border-b border-line px-3 pt-1.5 pb-2.5 text-note break-words text-ink-muted">
              {trimmedEmail}
            </p>
          )}
          {showExamSwitcher && openExams && (
            <div
              role="group"
              aria-label="Your exam"
              className="mb-1 border-b border-line pb-1"
            >
              {openExams.map((item) => {
                const isActive = activeExamCode === item.examCode;
                return (
                  <button
                    key={item.examCode}
                    type="button"
                    aria-current={isActive ? 'true' : undefined}
                    disabled={signingOut || switchingExam !== null}
                    onClick={() => void handleSelectExam(item.examCode)}
                    className="lesson-menu-item justify-between"
                  >
                    <span
                      className={
                        isActive
                          ? 'min-w-0 truncate font-medium text-ink'
                          : 'min-w-0 truncate text-ink-body'
                      }
                    >
                      {item.shortName}
                    </span>
                    {isActive && (
                      <Check
                        aria-hidden="true"
                        className="size-4 shrink-0 text-accent"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <div className="mb-1 border-b border-line px-3 py-2.5">
            <p className="mb-1.5 text-note font-medium text-ink-muted">Appearance</p>
            <AppearanceControl />
          </div>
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
            disabled={signingOut || switchingExam !== null}
            onClick={() => void handleSignOut()}
            className="lesson-menu-item"
          >
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
          <p
            role="alert"
            className={menuError ? 'px-3 py-1.5 text-note text-bad' : 'sr-only'}
          >
            {menuError ?? ''}
          </p>
        </div>
      </div>
    </header>
  );
}
