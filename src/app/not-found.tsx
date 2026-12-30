import type { Metadata } from 'next';
import Link from 'next/link';
import { BrandHeader } from '@/components/chrome/BrandHeader';
import { RecoveryContent } from '@/components/chrome/RecoveryContent';
import { SiteFooter } from '@/components/chrome/SiteFooter';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <BrandHeader />
      <RecoveryContent
        eyebrow="Page unavailable"
        title="Page not found"
        actions={(
          <>
            <Link href="/" className="btn-primary">
              Go to home page
            </Link>
            <Link href="/course" className="btn-quiet">
              Go to Course
            </Link>
          </>
        )}
      >
        The address may be mistyped, or the page may have moved.
      </RecoveryContent>
      <SiteFooter />
    </div>
  );
}
