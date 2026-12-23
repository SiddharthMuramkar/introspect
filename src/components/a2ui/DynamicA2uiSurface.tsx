'use client';

import dynamic from 'next/dynamic';
import type { A2uiSurfaceHostProps } from './A2uiSurfaceHost';

export const DynamicA2uiSurface = dynamic<A2uiSurfaceHostProps>(
  () => import('./A2uiSurfaceHost').then((m) => m.A2uiSurfaceHost),
  {
    ssr: false,
    loading: () => (
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-xs text-slate-400">
        Loading Interactive Widget...
      </div>
    ),
  },
);
