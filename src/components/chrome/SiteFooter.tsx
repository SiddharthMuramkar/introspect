import { PRODUCT_NAME } from '@/lib/brand';

const SUPPORT_EMAIL = 'support@introclaude.online';

export function SiteFooter() {
  return (
    <footer className="page">
      <div className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2 border-t border-line py-8 text-note text-ink-faint">
        <p className="font-medium text-ink-muted">{PRODUCT_NAME}</p>
        <p>Independent study course. Not made or endorsed by Anthropic.</p>
        <p className="max-w-full">
          Write to us at{' '}
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className="break-words text-ink-muted underline underline-offset-4 transition-colors hover:text-ink focus-visible:text-ink"
          >
            {SUPPORT_EMAIL}
          </a>
        </p>
      </div>
    </footer>
  );
}
