'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { Logo } from '@/components/chrome/Logo';
import { SiteFooter } from '@/components/chrome/SiteFooter';

function getErrorDigest(error: unknown): string | null {
  if (error instanceof Error && 'digest' in error && typeof error.digest === 'string') {
    const trimmed = error.digest.trim();
    return trimmed || null;
  }
  return null;
}

export default function ErrorPage({
  error,
  retry,
  reset,
}: {
  error: unknown;
  retry?: () => void;
  reset?: () => void;
}) {
  const mainRef = useRef<HTMLElement | null>(null);
  const digest = getErrorDigest(error);

  useEffect(() => {
    console.error(error);
    mainRef.current?.focus();
  }, [error]);

  const handleRetry = () => {
    const recover = retry ?? reset;
    if (recover) {
      recover();
    } else {
      window.location.reload();
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <header className="page flex h-14 items-center">
        <Logo alwaysShowWordmark />
      </header>
      <main ref={mainRef} id="main-content" tabIndex={-1} className="page flex-1 py-14 sm:py-20">
        <div role="alert">
          <h1 className="font-display text-display text-balance text-ink">Something went wrong</h1>
          <p className="mt-4 max-w-[54ch] text-lead text-ink-muted">
            This page could not be loaded. Trying again often fixes it.
          </p>
        </div>
        {digest && (
          <p className="mt-3 text-note tabular-nums text-ink-faint">Error reference: {digest}</p>
        )}
        <div className="action-row mt-8">
          <button type="button" onClick={handleRetry} className="btn-primary">
            Try again
          </button>
          <Link href="/" className="btn-quiet sm:min-h-6">
            Go to home page
          </Link>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
