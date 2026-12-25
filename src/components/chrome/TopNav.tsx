'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { User } from 'lucide-react';
import { signOutAndPurgeDrafts } from '@/lib/auth/client-storage';
import { Logo } from './Logo';

export interface TopNavProps {
  learnerEmail: string | null;
}

const LINKS = [
  { href: '/course', label: 'Course', sections: ['/topics', '/lessons'], onPhone: true },
  { href: '/mocks', label: 'Mock exams', sections: ['/mocks'], onPhone: true },
  { href: '/course/overview', label: 'About the exam', sections: [], onPhone: false },
];

export function TopNav({ learnerEmail }: TopNavProps) {
  const pathname = usePathname();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    const result = await signOutAndPurgeDrafts({ redirectTo: '/' });
    if (!result.ok) {
      setSigningOut(false);
      setSignOutError(result.error ?? 'Could not sign out. Please try again.');
      try {
        menuRef.current?.showPopover();
      } catch {
        // Ignore if popover is already open or unsupported
      }
      return;
    }
    menuRef.current?.hidePopover();
  };

  return (
    <header className="sticky top-0 z-30 h-14 border-b border-line bg-canvas">
      <div className="page flex h-full items-center gap-5 sm:gap-8">
        <Logo />

        <nav aria-label="Primary" className="flex h-full items-center gap-4 sm:gap-6">
          {LINKS.map(({ href, label, sections, onPhone }) => {
            const active =
              pathname === href || sections.some((section) => pathname.startsWith(section));
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? 'page' : undefined}
                className={`h-full items-center border-b-2 text-ui font-medium whitespace-nowrap ${
                  onPhone ? 'inline-flex' : 'hidden sm:inline-flex'
                } ${
                  active
                    ? 'border-accent text-ink'
                    : 'border-transparent text-ink-muted hover:text-ink'
                }`}
              >
                {label}
              </Link>
            );
          })}
        </nav>

        <button
          type="button"
          popoverTarget="account-menu"
          aria-label="Account"
          className="ml-auto grid size-9 shrink-0 place-items-center rounded-full border border-line bg-raised text-ui font-semibold text-accent uppercase hover:border-ink-faint"
        >
          {learnerEmail?.[0] ?? <User aria-hidden="true" className="size-4" />}
        </button>

        <div id="account-menu" ref={menuRef} popover="auto" className="account-menu">
          {learnerEmail && (
            <p className="mb-1 border-b border-line px-3 pt-1.5 pb-2.5 text-note break-words text-ink-muted">
              {learnerEmail}
            </p>
          )}
          <Link
            href="/course/overview"
            onClick={() => menuRef.current?.hidePopover()}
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
          <p role="alert" className="px-3 py-1.5 text-note text-bad empty:hidden">
            {signOutError}
          </p>
        </div>
      </div>
    </header>
  );
}
