import Link from 'next/link';
import { PRODUCT_NAME } from '@/lib/brand';

/** Same drawing as src/app/icon.svg. */
export function LogoMark({ className = 'size-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={`shrink-0 ${className}`}>
      <rect
        x="0.5"
        y="0.5"
        width="31"
        height="31"
        rx="7.5"
        className="fill-raised stroke-line"
      />
      <path
        className="fill-accent"
        d="M16 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM10.5 13.5H18v9.5h4v4H10v-4h4v-5.5h-3.5Z"
      />
    </svg>
  );
}

/** Mark and name, linked to the home page. The name drops out on very narrow screens. */
export function Logo() {
  return (
    <Link href="/" aria-label={`${PRODUCT_NAME} home`} className="flex shrink-0 items-center gap-2.5">
      <LogoMark />
      <span className="text-body font-semibold tracking-[-0.015em] text-accent max-[22.5rem]:hidden">
        {PRODUCT_NAME}
      </span>
    </Link>
  );
}
