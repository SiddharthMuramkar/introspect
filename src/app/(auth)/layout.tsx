import { Logo } from '@/components/chrome/Logo';

export default function AuthLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="mx-auto flex w-full max-w-[26rem] flex-col gap-8 px-5 pt-8 pb-16 sm:pt-20">
      <header className="flex justify-center">
        <Logo />
      </header>
      <main className="flex flex-col gap-6">{children}</main>
    </div>
  );
}
