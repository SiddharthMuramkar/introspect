'use client';

import type { CitationRecord } from '@/lib/contracts';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';

export const SOURCE_CARD_ID = 'source-card';

/**
 * Verified source inspector popover for clickable [n] citation pills.
 * Renders all retrieved metadata & excerpts strictly as untrusted React text,
 * and exposes an external link ONLY when the URL passes the official allowlist.
 */
export function SourceCard({ citation }: { citation: CitationRecord | undefined }) {
  const verifiedUrl =
    citation && isAllowedOfficialUrl(citation.citationUrl) ? citation.citationUrl : null;

  return (
    <dialog
      id={SOURCE_CARD_ID}
      popover="auto"
      aria-labelledby="source-card-title"
      className="source-card"
    >
      <div className="flex items-start justify-between gap-3">
        <p id="source-card-title" className="font-medium text-ink">
          {citation ? `[${citation.index}] ${citation.docTitle}` : 'Source not available'}
        </p>
      </div>
      {citation && (
        <>
          <p className="mt-1 text-note text-ink-faint">{citation.headingPath}</p>
          {citation.corpusVersion && (
            <p className="mt-1 text-note text-ink-faint" data-testid="source-card-corpus-version">
              Corpus version: {citation.corpusVersion}
            </p>
          )}
          <p
            className="mt-3 max-h-56 overflow-y-auto text-ink-muted whitespace-pre-wrap break-words"
            tabIndex={0}
            data-testid="source-card-excerpt"
          >
            {citation.excerpt}
          </p>
          {verifiedUrl && (
            <p
              className="mt-2 truncate font-mono text-note text-ink-faint"
              data-testid="source-card-url"
            >
              {verifiedUrl}
            </p>
          )}
        </>
      )}
      <div className="mt-3 flex items-center justify-between gap-5">
        {verifiedUrl ? (
          <a
            href={verifiedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-accent underline underline-offset-4 hover:text-accent-hover"
          >
            Read official docs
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
