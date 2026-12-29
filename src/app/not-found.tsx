import type { Metadata } from 'next';
import Link from 'next/link';
import { Logo } from '@/components/chrome/Logo';
import { SiteFooter } from '@/components/chrome/SiteFooter';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <header className="page flex h-14 items-center">
        <Logo alwaysShowWordmark />
      </header>
      <main id="main-content" tabIndex={-1} className="page flex-1 py-14 sm:py-20">
        <h1 className="font-display text-display text-balance text-ink">Page not found</h1>
        <p className="mt-4 max-w-[54ch] text-lead text-ink-muted">
          The address may be mistyped, or the page may have moved.
        </p>
        <div className="action-row mt-8">
          <Link href="/" className="btn-primary">
            Go to home page
          </Link>
          <Link href="/course" className="btn-quiet sm:min-h-6">
            Go to Course
          </Link>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
