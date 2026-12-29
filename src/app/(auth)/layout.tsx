import { Logo } from '@/components/chrome/Logo';
import { SiteFooter } from '@/components/chrome/SiteFooter';

export default function AuthLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <div className="mx-auto flex w-full max-w-[26rem] flex-1 flex-col gap-8 px-5 pt-8 pb-16 sm:pt-20">
        <header className="flex justify-center">
          <Logo alwaysShowWordmark />
        </header>
        <main id="main-content" tabIndex={-1} className="flex flex-col gap-6">
          {children}
        </main>
      </div>
      <SiteFooter />
    </div>
  );
}
