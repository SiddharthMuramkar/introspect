'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Ellipsis } from 'lucide-react';
import { signOutAndPurgeDrafts } from '@/lib/auth/client-storage';

export interface TopNavProps {
  learnerEmail: string | null;
}

export function TopNav({ learnerEmail }: TopNavProps) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const isCourseActive =
    pathname === '/' ||
    pathname.startsWith('/course') ||
    pathname.startsWith('/topics') ||
    pathname.startsWith('/lessons');
  const isMocksActive = pathname.startsWith('/mocks');

  useEffect(() => {
    if (!menuOpen) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };

    const onPointerDown = (event: MouseEvent) => {
      const container = menuContainerRef.current;
      if (container && !container.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [menuOpen]);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setMenuOpen(false);
    await signOutAndPurgeDrafts({ redirectTo: '/' });
  };

  return (
    <header className="sticky top-0 z-30 h-14 border-b border-line bg-canvas">
      <div className="mx-auto flex h-full w-full max-w-5xl items-center gap-6 px-5 sm:px-8">
        <Link href="/" className="text-ui font-semibold text-accent">
          Introspect
        </Link>

        <nav aria-label="Primary" className="flex h-full items-center gap-6">
          <Link
            href="/"
            aria-current={isCourseActive ? 'page' : undefined}
            className={`inline-flex h-full items-center border-b-2 text-ui font-medium ${
              isCourseActive
                ? 'border-accent text-ink'
                : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            Course
          </Link>
          <Link
            href="/mocks"
            aria-current={isMocksActive ? 'page' : undefined}
            className={`inline-flex h-full items-center border-b-2 text-ui font-medium ${
              isMocksActive
                ? 'border-accent text-ink'
                : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            Mock Exams
          </Link>
        </nav>

        <div ref={menuContainerRef} className="relative ml-auto">
          <button
            ref={triggerRef}
            type="button"
            aria-label="More options"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls="top-nav-overflow-menu"
            onClick={() => setMenuOpen((prev) => !prev)}
            className="-mr-2 grid size-10 place-items-center rounded-full text-ink-muted hover:bg-raised hover:text-ink"
          >
            <Ellipsis aria-hidden="true" className="size-5" />
          </button>

          {menuOpen && (
            <div
              id="top-nav-overflow-menu"
              role="menu"
              aria-label="More options"
              className="absolute right-0 mt-1.5 w-60 rounded-xl border border-line bg-surface p-1.5 text-ui text-ink"
            >
              {learnerEmail && (
                <p className="truncate px-3 pt-2 pb-1.5 text-note text-ink-faint">
                  {learnerEmail}
                </p>
              )}
              <Link
                href="/course/overview"
                role="menuitem"
                onClick={() => setMenuOpen(false)}
                className="lesson-menu-item"
              >
                Course overview
              </Link>
              <button
                type="button"
                role="menuitem"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
                className="lesson-menu-item"
              >
                {signingOut ? 'Signing out…' : 'Sign out'}
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
