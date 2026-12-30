import { PRODUCT_NAME } from '@/lib/brand';

const SUPPORT_EMAIL = 'support@introclaude.online';

export function SiteFooter() {
  return (
    <footer className="page">
      <div className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2 border-t border-line py-6 text-note text-ink-muted">
        <p className="font-medium text-ink-muted">{PRODUCT_NAME}</p>
        <p className="text-pretty">Independent study course. Not made or endorsed by Anthropic.</p>
        <p className="max-w-full">
          Write to us at{' '}
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className="inline-flex min-h-11 min-w-11 max-w-full items-center rounded-sm wrap-anywhere text-accent underline underline-offset-4 transition-colors hover:text-accent-hover focus-visible:text-ink sm:pointer-fine:min-h-6"
          >
            {SUPPORT_EMAIL}
          </a>
        </p>
      </div>
    </footer>
  );
}
