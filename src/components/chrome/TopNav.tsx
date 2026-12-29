'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronDown, User } from 'lucide-react';
import { signOutAndPurgeDrafts } from '@/lib/auth/client-storage';
import { Logo } from './Logo';

export interface TopNavProps {
  learnerEmail: string | null;
}

const LINKS = [
  { href: '/course', label: 'Course', sections: ['/topics', '/lessons', '/questions'], onPhone: true },
  { href: '/mocks', label: 'Mock exams', sections: ['/mocks'], onPhone: true },
  { href: '/course/overview', label: 'About the exam', sections: [], onPhone: false },
];

function safeHidePopover(el: HTMLDivElement | null) {
  try {
    el?.hidePopover?.();
  } catch {
    // Ignore if popover is already closed or unsupported
  }
}

export function TopNav({ learnerEmail }: TopNavProps) {
  const pathname = usePathname();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const rawMenuId = useId();
  const menuId = `account-menu-${rawMenuId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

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
    <header className="sticky top-0 z-30 h-14 border-b border-line bg-canvas">
      <div className="page flex h-full items-center gap-3 sm:gap-8">
        <Logo />

        <nav aria-label="Primary" className="flex h-full items-center gap-3 sm:gap-6">
          {LINKS.map(({ href, label, sections, onPhone }) => {
            const active =
              pathname === href || sections.some((section) => pathname.startsWith(section));
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? 'page' : undefined}
                className={`relative min-h-11 items-center rounded-sm py-2 text-ui font-medium whitespace-nowrap transition-colors ${
                  onPhone ? 'inline-flex' : 'hidden sm:inline-flex'
                } ${
                  active
                    ? 'text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-accent'
                    : 'text-ink-muted hover:text-ink'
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
          className="ml-auto inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-raised px-3 text-ui font-semibold text-ink uppercase transition-colors hover:bg-raised-hover aria-expanded:border-accent aria-expanded:bg-raised-hover sm:min-h-10 sm:px-2.5"
        >
          {avatarInitial ?? <User aria-hidden="true" className="size-4 text-ink-muted" />}
          <ChevronDown
            aria-hidden="true"
            className={`size-3.5 transition-transform ${
              menuOpen ? 'rotate-180 text-ink' : 'text-ink-faint'
            }`}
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
            href="/course/overview"
            aria-current={isOverviewActive ? 'page' : undefined}
            onClick={() => safeHidePopover(menuRef.current)}
            className={`lesson-menu-item sm:hidden ${
              isOverviewActive
                ? 'relative bg-raised font-semibold text-ink before:absolute before:inset-y-2 before:left-1 before:w-0.5 before:rounded-full before:bg-accent'
                : ''
            }`}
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
