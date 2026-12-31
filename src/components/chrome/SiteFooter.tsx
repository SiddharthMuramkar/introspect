import { PRODUCT_NAME, SUPPORT_EMAIL } from '@/lib/brand';

export function SiteFooter() {
  return (
    <footer className="page">
      <div className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2 border-t border-line pt-6 pb-[max(2rem,env(safe-area-inset-bottom,0px))] text-note text-ink-muted">
        <p className="font-display font-semibold text-ink">{PRODUCT_NAME}</p>
        <p className="text-pretty">Independent study course. Not made or endorsed by Anthropic.</p>
        <p className="max-w-full">
          Write to us at{' '}
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className="inline-flex min-h-11 min-w-11 max-w-full items-center rounded-sm wrap-anywhere text-accent underline underline-offset-4 transition-colors hover:text-accent-hover focus-visible:text-ink sm:pointer-fine:min-h-0"
          >
            {SUPPORT_EMAIL}
          </a>
        </p>
      </div>
    </footer>
  );
}
