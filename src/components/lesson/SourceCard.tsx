'use client';

import type { CitationRecord } from '@/lib/contracts';

export const SOURCE_CARD_ID = 'source-card';

function isWebUrl(url: string): boolean {
  return url.startsWith('https://') || url.startsWith('http://');
}

/**
 * The one card that shows where a citation comes from. Every .citation-pill points at it with
 * popovertarget, so the browser anchors it to the pill and handles Escape and click-outside.
 */
export function SourceCard({ citation }: { citation: CitationRecord | undefined }) {
  return (
    <dialog
      id={SOURCE_CARD_ID}
      popover="auto"
      aria-labelledby="source-card-title"
      className="source-card"
    >
      <p id="source-card-title" className="font-medium">
        {citation?.docTitle ?? 'Source not available'}
      </p>
      {citation && (
        <>
          <p className="mt-0.5 text-note text-ink-faint">{citation.headingPath}</p>
          <p className="mt-3 max-h-56 overflow-y-auto text-ink-muted" tabIndex={0}>
            {citation.excerpt}
          </p>
        </>
      )}
      <div className="mt-3 flex items-center justify-between gap-5">
        {citation && isWebUrl(citation.citationUrl) ? (
          <a
            href={citation.citationUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-accent underline underline-offset-4 hover:text-accent-hover"
          >
            Read the official docs
          </a>
        ) : (
          <span />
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
