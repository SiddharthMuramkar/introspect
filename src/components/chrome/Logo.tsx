import Link from 'next/link';
import { PRODUCT_NAME } from '@/lib/brand';

/** Arch Lens geometric brand mark shared across header chrome and app icons. */
export function LogoMark({ className = 'size-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={`shrink-0 ${className}`}>
      <path
        fill="none"
        className="stroke-ink"
        strokeWidth="3.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M27 13V21.5Q27 27 21.5 27H10.5Q5 27 5 21.5V10.5Q5 5 10.5 5H19"
      />
      <rect x="12" y="12" width="8" height="8" rx="2.5" className="fill-accent" />
    </svg>
  );
}

/** Bare Arch Lens mark paired with the Introclaude wordmark. */
export function LogoLockup({
  alwaysShowWordmark = false,
  markClassName = 'size-7',
}: {
  alwaysShowWordmark?: boolean;
  markClassName?: string;
}) {
  return (
    <>
      <LogoMark className={markClassName} />
      <span
        className={`font-display text-lead leading-none font-semibold tracking-tight text-ink ${
          alwaysShowWordmark ? '' : 'max-[27rem]:hidden'
        }`}
      >
        {PRODUCT_NAME}
      </span>
    </>
  );
}

/** Mark and name, linked to the home page. The name drops out on narrow mobile navbars. */
export function Logo({ alwaysShowWordmark = false }: { alwaysShowWordmark?: boolean }) {
  return (
    <Link
      href="/"
      aria-label={`${PRODUCT_NAME} home`}
      className={`inline-flex min-h-11 shrink-0 items-center gap-2.5 rounded-md py-1.5 ${
        alwaysShowWordmark
          ? ''
          : 'max-[27rem]:-ml-2 max-[27rem]:min-w-11 max-[27rem]:justify-center'
      }`}
    >
      <LogoLockup alwaysShowWordmark={alwaysShowWordmark} />
    </Link>
  );
}
