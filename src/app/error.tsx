'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { Logo } from '@/components/chrome/Logo';

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <header className="page flex h-14 items-center">
        <Logo />
      </header>
      <main className="page py-14 sm:py-20">
        <h1 className="font-display text-display text-balance text-ink">Something went wrong</h1>
        <p className="mt-4 max-w-[54ch] text-lead text-ink-muted">
          This page could not be loaded. Trying again often fixes it.
        </p>
        <div className="action-row mt-8">
          <button type="button" onClick={() => retry()} className="btn-primary btn-lg">
            Try again
          </button>
          <Link href="/" className="btn-quiet">
            Go to home page
          </Link>
        </div>
      </main>
    </div>
  );
}
