'use client';

import dynamic from 'next/dynamic';
import type { A2uiSurfaceHostProps } from './A2uiSurfaceHost';

export const DynamicA2uiSurface = dynamic<A2uiSurfaceHostProps>(
  () => import('./A2uiSurfaceHost').then((m) => m.A2uiSurfaceHost),
  {
    ssr: false,
    loading: () => (
      <p role="status" className="text-ui text-ink-faint">
        Loading the exercise…
      </p>
    ),
  },
);
