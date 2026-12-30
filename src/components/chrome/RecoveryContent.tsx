'use client';

import { useEffect, useRef, type ReactNode } from 'react';

export function RecoveryContent({
  eyebrow,
  title,
  children,
  actions,
  details,
  alert = false,
  focusOn,
  testId,
}: {
  eyebrow: string;
  title: string;
  children: ReactNode;
  actions: ReactNode;
  details?: ReactNode;
  alert?: boolean;
  focusOn?: unknown;
  testId?: string;
}) {
  const mainRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mainRef.current?.focus({ preventScroll: true });
  }, [focusOn, title]);

  return (
    <main
      ref={mainRef}
      id="main-content"
      tabIndex={-1}
      aria-labelledby="recovery-heading"
      data-testid={testId}
      className="page flex-1 py-14 focus-visible:-outline-offset-2 sm:py-20"
    >
      <p className="text-note font-semibold text-ink-muted">{eyebrow}</p>
      <div role={alert ? 'alert' : undefined}>
        <h1 id="recovery-heading" className="mt-2 font-display text-display text-balance text-ink">
          {title}
        </h1>
        <p className="mt-3 max-w-[54ch] text-lead text-pretty text-ink-muted">{children}</p>
      </div>
      {details}
      <div className="action-row mt-6 [&>*]:max-w-full [&>*]:text-center [&_.btn-quiet]:min-h-11 [&_.btn-quiet]:underline sm:pointer-fine:[&_.btn-quiet]:min-h-10">
        {actions}
      </div>
    </main>
  );
}
