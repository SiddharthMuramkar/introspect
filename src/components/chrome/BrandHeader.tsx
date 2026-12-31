import type { ReactNode } from 'react';
import { Logo } from './Logo';

export function BrandHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="border-b border-line bg-surface-pane">
      <div className="page flex min-h-[calc(var(--spacing-site-header)-1px)] items-center">
        {children ?? <Logo alwaysShowWordmark />}
      </div>
    </header>
  );
}
