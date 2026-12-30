'use client';

import { useEffect } from 'react';
import { RecoveryContent } from './RecoveryContent';

export type ErrorRecoveryProps = {
  error: unknown;
  retry?: () => void;
  reset?: () => void;
};

export function ErrorRecovery({ error, retry, reset }: ErrorRecoveryProps) {
  const digest = error instanceof Error && 'digest' in error && typeof error.digest === 'string'
    ? error.digest.trim()
    : null;

  useEffect(() => {
    console.error(error);
  }, [error]);

  function handleRetry() {
    const recover = retry ?? reset;
    if (recover) {
      recover();
    } else {
      window.location.reload();
    }
  }

  return (
    <RecoveryContent
      eyebrow="Page unavailable"
      title="Something went wrong"
      alert
      focusOn={error}
      details={digest && (
        <p className="mt-3 text-note wrap-anywhere text-ink-faint tabular-nums">
          Error reference: {digest}
        </p>
      )}
      actions={(
        <>
          <button type="button" onClick={handleRetry} className="btn-primary">
            Try again
          </button>
          <a href="/" className="btn-quiet">
            Go to home page
          </a>
        </>
      )}
    >
      This page couldn&apos;t load. Try again in a moment.
    </RecoveryContent>
  );
}
