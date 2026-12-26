'use client';

import { useEffect } from 'react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { PRODUCT_NAME } from '@/lib/brand';
import './globals.css';

export default function GlobalError({
  error,
  reset,
  retry,
}: {
  error: unknown;
  reset?: () => void;
  retry?: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const handleRetry = () => {
    (retry ?? reset)?.();
  };

  return (
    <html lang="en" className="dark a2ui-dark">
      <body
        className="flex min-h-dvh flex-col bg-canvas text-ink antialiased"
        style={{ backgroundColor: '#0c0f14', color: '#e6eaf2' }}
      >
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-4 focus:py-2 focus:text-ui focus:font-semibold focus:text-canvas"
        >
          Skip to main content
        </a>
        <header className="page flex h-14 items-center">
          <a href="/" className="font-display text-ui font-semibold tracking-tight text-ink">
            {PRODUCT_NAME}
          </a>
        </header>
        <main id="main-content" tabIndex={-1} className="page flex-1 py-14 outline-none sm:py-20">
          <h1 className="font-display text-display text-balance text-ink">Something went wrong</h1>
          <p className="mt-4 max-w-[54ch] text-lead text-ink-muted">
            The application hit an unexpected error. Trying again often fixes it.
          </p>
          <div className="action-row mt-8">
            <button type="button" onClick={handleRetry} className="btn-primary btn-lg">
              Try again
            </button>
            <a href="/" className="btn-quiet">
              Go to home page
            </a>
          </div>
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
