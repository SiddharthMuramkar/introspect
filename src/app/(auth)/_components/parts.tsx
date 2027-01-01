import Link from 'next/link';
import { googleSignInHref } from '@/lib/course/exam-urls';

export const AUTH_LINK_CLASS =
  'inline-flex min-h-11 items-center text-accent underline decoration-line-strong underline-offset-4 transition-colors hover:text-accent-hover hover:decoration-current sm:pointer-fine:min-h-10';

export function StatusEmblem({
  tone = 'accent',
  children,
}: {
  tone?: 'accent' | 'ok' | 'muted';
  children: React.ReactNode;
}) {
  const toneClass =
    tone === 'ok'
      ? 'bg-ok-soft text-ok'
      : tone === 'muted'
        ? 'bg-raised text-ink-muted'
        : 'bg-selection text-accent';

  return (
    <div
      aria-hidden="true"
      className={`mb-1 inline-flex size-11 items-center justify-center rounded-xl ${toneClass}`}
    >
      {children}
    </div>
  );
}

export function Heading({
  title,
  icon,
  children,
}: {
  title: string;
  icon?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      {icon}
      <h1 className="font-display text-display text-balance break-words text-ink">{title}</h1>
      {children && <p className="text-ui text-pretty break-words text-ink-muted">{children}</p>}
    </div>
  );
}

function GoogleMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      aria-hidden="true"
      className="size-[18px] shrink-0"
    >
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z"
      />
      <path
        fill="#34A853"
        d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 0 0 0 10.76l3.98-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96Z"
      />
    </svg>
  );
}

/** A plain anchor: the route redirects away, so it must not be prefetched. */
export function GoogleButton({ returnTo }: { returnTo: string }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3 text-note text-ink-faint">
        <span aria-hidden="true" className="h-px flex-1 bg-line" />
        or
        <span aria-hidden="true" className="h-px flex-1 bg-line" />
      </div>
      <a
        href={googleSignInHref(returnTo)}
        className="btn-secondary min-h-11 w-full gap-2.5"
      >
        <GoogleMark />
        <span>Continue with Google</span>
      </a>
    </div>
  );
}

export function FooterLink({
  prompt,
  href,
  children,
}: {
  prompt?: string;
  href: string;
  children: React.ReactNode;
}) {
  return (
    <p className="border-t border-line pt-3 text-ui text-pretty text-ink-muted">
      {prompt && `${prompt} `}
      <Link href={href} className={AUTH_LINK_CLASS}>
        {children}
      </Link>
    </p>
  );
}
