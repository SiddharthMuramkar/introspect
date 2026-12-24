import Link from 'next/link';

export function Heading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 text-center">
      <h1 className="text-title">{title}</h1>
      {children && <p className="text-ui text-ink-muted">{children}</p>}
    </div>
  );
}

/** A plain anchor: the route redirects away, so it must not be prefetched. */
export function GoogleButton({ returnTo }: { returnTo: string }) {
  return (
    <>
      <div className="flex items-center gap-3 text-note text-ink-faint">
        <span aria-hidden="true" className="h-px flex-1 bg-line" />
        or
        <span aria-hidden="true" className="h-px flex-1 bg-line" />
      </div>
      <a
        href={`/sign-in/google?returnTo=${encodeURIComponent(returnTo)}`}
        className="btn-secondary w-full"
      >
        Continue with Google
      </a>
    </>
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
    <p className="text-center text-ui text-ink-muted">
      {prompt && `${prompt} `}
      <Link href={href} className="text-ink underline underline-offset-4 hover:text-accent">
        {children}
      </Link>
    </p>
  );
}
