'use client';

import { BrandHeader } from '@/components/chrome/BrandHeader';
import { ErrorRecovery, type ErrorRecoveryProps } from '@/components/chrome/ErrorRecovery';
import { SiteFooter } from '@/components/chrome/SiteFooter';

export default function ErrorPage(props: ErrorRecoveryProps) {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <BrandHeader />
      <ErrorRecovery {...props} />
      <SiteFooter />
    </div>
  );
}
