'use client';

import { BookOpen, ExternalLink } from 'lucide-react';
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
      <div className="border-b border-line pb-2.5">
        <p className="inline-flex items-center gap-1.5 text-note font-medium text-ink-muted">
          <BookOpen aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span>Verified source</span>
        </p>
        <p id="source-card-title" className="mt-1 font-semibold text-ink">
          {name ? name.page : 'Source not available'}
        </p>
        {name?.section && <p className="mt-0.5 text-note text-ink-faint">{name.section}</p>}
      </div>
      {citation && (
        <>
          {cleanedExcerpt.length > 0 && (
            <div
              role="region"
              aria-label="Source excerpt"
              className="mt-3 max-h-56 overflow-y-auto rounded-r-md border-l-2 border-line-strong bg-surface py-2 pr-2.5 pl-3 text-ui leading-relaxed text-ink-muted whitespace-pre-wrap break-words"
              tabIndex={0}
              data-testid="source-card-excerpt"
            >
              {cleanedExcerpt}
            </div>
          )}
          {verifiedUrl && (
            <p
              className="mt-2.5 truncate text-note text-ink-faint"
              data-testid="source-card-url"
            >
              {verifiedUrl}
            </p>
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
        </>
      )}
      <div className="mt-3 flex items-center justify-between gap-5 border-t border-line pt-2.5">
        {verifiedUrl ? (
          <a
            href={verifiedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 font-medium text-accent underline underline-offset-4 transition-colors hover:text-accent-hover sm:min-h-0"
          >
            <span>Read official docs</span>
            <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          </a>
        ) : (
          <span className="text-note text-ink-faint">Unverified URL withheld</span>
        )}
        <button
          type="button"
          popoverTarget={SOURCE_CARD_ID}
          popoverTargetAction="hide"
          className="btn-quiet"
        >
          Close
        </button>
      </div>
    </dialog>
  );
}
