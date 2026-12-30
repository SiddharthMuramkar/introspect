import { BrandHeader } from '@/components/chrome/BrandHeader';
import { SiteFooter } from '@/components/chrome/SiteFooter';

export default function AuthLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <BrandHeader />
      <main id="main-content" tabIndex={-1} className="page flex-1 py-9 sm:py-16">
        <div className="mx-auto flex w-full max-w-[23rem] flex-col gap-6">{children}</div>
      </main>
      <SiteFooter />
    </div>
  );
}
