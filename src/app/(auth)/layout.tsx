import { BrandHeader } from '@/components/chrome/BrandHeader';
import { SiteFooter } from '@/components/chrome/SiteFooter';

export default function AuthLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <BrandHeader />
      <main
        id="main-content"
        tabIndex={-1}
        className="page flex flex-1 items-center justify-center py-10 sm:py-16 focus:outline-none focus-visible:outline-2 focus-visible:outline-accent focus-visible:-outline-offset-2"
      >
        <div className="flex w-full max-w-[26rem] flex-col gap-6 rounded-2xl border border-line bg-surface p-6 shadow-xs sm:p-8">
          {children}
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
