'use client';

import { useEffect, useRef } from 'react';
import { Hanken_Grotesk } from 'next/font/google';
import { LogoMark } from '@/components/chrome/Logo';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { PRODUCT_NAME } from '@/lib/brand';
import './globals.css';

const hankenGrotesk = Hanken_Grotesk({ subsets: ['latin'], variable: '--font-hanken-grotesk' });

function getErrorDigest(error: unknown): string | null {
  if (error instanceof Error && 'digest' in error && typeof error.digest === 'string') {
    const trimmed = error.digest.trim();
    return trimmed || null;
  }
  return null;
}

export default function GlobalError({
  error,
  reset,
  retry,
}: {
  error: unknown;
  reset?: () => void;
  retry?: () => void;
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
    <html lang="en" className={hankenGrotesk.variable}>
      <head>
        <title>{`Something went wrong · ${PRODUCT_NAME}`}</title>
      </head>
      <body className="flex min-h-dvh flex-col bg-canvas text-ink antialiased">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-ink focus:px-4 focus:py-2 focus:text-ui focus:font-semibold focus:text-canvas focus:outline-2 focus:outline-offset-2 focus:outline-accent"
        >
          Skip to main content
        </a>
        <header className="page flex h-14 items-center">
          <a
            href="/"
            aria-label={`${PRODUCT_NAME} home`}
            className="inline-flex min-h-11 shrink-0 items-center gap-2.5 py-1.5"
          >
            <LogoMark />
            <span className="text-body font-semibold tracking-[-0.015em] text-ink">
              {PRODUCT_NAME}
            </span>
          </a>
        </header>
        <main ref={mainRef} id="main-content" tabIndex={-1} className="page flex-1 py-14 sm:py-20">
          <div role="alert">
            <h1 className="font-display text-display text-balance text-ink">
              Something went wrong
            </h1>
            <p className="mt-4 max-w-[54ch] text-lead text-ink-muted">
              The application hit an unexpected error. Trying again often fixes it.
            </p>
          </div>
          {digest && (
            <p className="mt-3 text-note tabular-nums text-ink-faint">Error reference: {digest}</p>
          )}
          <div className="action-row mt-8">
            <button type="button" onClick={handleRetry} className="btn-primary">
              Try again
            </button>
            <a href="/" className="btn-quiet sm:min-h-6">
              Go to home page
            </a>
          </div>
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
