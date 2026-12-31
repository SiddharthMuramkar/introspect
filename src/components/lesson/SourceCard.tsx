'use client';

import { ExternalLink } from 'lucide-react';
import type { CitationRecord } from '@/lib/contracts';
import {
  getExternalSourceAttribution,
  isAllowedOfficialUrl,
} from '@/lib/lesson/official-urls';
import { formatSourceCardExcerpt } from '@/lib/lesson/source-card-excerpt';
import { sourceName } from '@/lib/lesson/source-names';

export const SOURCE_CARD_ID = 'source-card';

/**
 * Verified source inspector popover for official documentation sources.
 * Renders all retrieved metadata & excerpts strictly as untrusted React text,
 * and exposes an external link ONLY when the URL passes the official allowlist.
 */
export function SourceCard({
  citation,
  excerpt,
}: {
  citation: CitationRecord | undefined;
  /** Plain text that starts at the fact of the pressed mark. Without it, the card shows its usual text. */
  excerpt?: string;
}) {
  const verifiedUrl =
    citation && isAllowedOfficialUrl(citation.citationUrl) ? citation.citationUrl : null;
  const externalAttribution = verifiedUrl ? getExternalSourceAttribution(verifiedUrl) : null;
  const name = citation ? sourceName(citation) : null;
  const cleanedExcerpt = citation
    ? (excerpt ?? formatSourceCardExcerpt(citation.excerpt, citation.headingPath))
    : '';

  return (
    <dialog
      id={SOURCE_CARD_ID}
      popover="auto"
      aria-labelledby="source-card-title"
      className="source-card max-sm:bottom-20 backdrop:bg-canvas/60 sm:backdrop:bg-transparent"
    >
      <div>
        {verifiedUrl && <p className="text-note font-medium text-ink-muted">Verified source</p>}
        <p
          id="source-card-title"
          className={
            verifiedUrl
              ? 'mt-1 text-ui font-semibold text-balance text-ink'
              : 'text-ui font-semibold text-balance text-ink'
          }
        >
          {name ? name.page : 'Source not available'}
        </p>
        {name?.section && <p className="mt-0.5 text-note text-ink-muted">{name.section}</p>}
      </div>
      {cleanedExcerpt.length > 0 && (
        <div
          role="region"
          aria-label="Source excerpt"
          className="mt-3 max-h-56 overflow-y-auto overscroll-contain border-s-2 border-line-strong ps-3 text-ui leading-relaxed text-ink-body whitespace-pre-wrap break-words"
          tabIndex={0}
          data-testid="source-card-excerpt"
        >
          {cleanedExcerpt}
        </div>
      )}
      {externalAttribution && (
        <p
          className="mt-1.5 text-note text-ink-faint"
          data-testid="source-card-attribution"
        >
          Credit: {externalAttribution.credit} ·{' '}
          {externalAttribution.licenseUrl ? (
            <a
              href={externalAttribution.licenseUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4 transition-colors hover:text-ink-muted"
            >
              {externalAttribution.license}
            </a>
          ) : (
            externalAttribution.license
          )}
        </p>
      )}
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line pt-2">
        {verifiedUrl ? (
          <a
            href={verifiedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 text-ui font-medium text-accent underline underline-offset-4 transition-colors hover:text-accent-hover lg:min-h-10"
          >
            <span>Read official docs</span>
            <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          </a>
        ) : (
          <span className="text-note text-ink-muted">Source link unavailable</span>
        )}
        <button
          type="button"
          popoverTarget={SOURCE_CARD_ID}
          popoverTargetAction="hide"
          className="btn-quiet min-h-11 min-w-11 justify-center rounded-lg px-3 transition-colors hover:bg-raised-hover hover:no-underline lg:min-h-10 lg:min-w-10"
        >
          Close
        </button>
      </div>
    </dialog>
  );
}
