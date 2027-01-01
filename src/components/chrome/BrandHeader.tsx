import type { ReactNode } from 'react';
import { Logo } from './Logo';

export function BrandHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="site-header glass-chrome">
      <div className="page">
        {children ?? <Logo alwaysShowWordmark />}
      </div>
    </header>
  );
}
