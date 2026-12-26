'use client';

import React, { useId, useState } from 'react';
import type { CitationRecord } from '@/lib/contracts';
import { SOURCE_CARD_ID } from './SourceCard';

export interface LessonSourcesStripProps {
  stepKey: string;
  visibleSources: CitationRecord[];
  foldedSources: CitationRecord[];
  onOpenCitation: (index: number, triggerEl: HTMLElement) => void;
  initialExpanded?: boolean;
}

const SOURCE_LINK_CLASS =
  'inline-flex min-h-11 max-w-full items-center break-words text-left text-ink-muted underline decoration-accent/40 underline-offset-4 transition-colors hover:text-ink hover:decoration-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:inline sm:min-h-0';

const TOGGLE_BUTTON_CLASS =
  'inline-flex min-h-11 max-w-full items-center rounded-md border border-line bg-raised px-3 py-2 text-left text-note font-medium text-ink-muted transition-colors hover:border-ink-faint hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-0 sm:px-2 sm:py-0.5';

export function LessonSourcesStrip({
  stepKey,
  visibleSources,
  foldedSources,
  onOpenCitation,
  initialExpanded,
}: LessonSourcesStripProps) {
  const moreRegionId = useId();
  const [prevStepKey, setPrevStepKey] = useState(stepKey);
  const [expanded, setExpanded] = useState<boolean>(() => Boolean(initialExpanded));

  const isExpanded = prevStepKey === stepKey ? expanded : false;
  if (prevStepKey !== stepKey) {
    setPrevStepKey(stepKey);
    setExpanded(false);
  }

  if (visibleSources.length === 0 && foldedSources.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Step sources"
      data-testid="lesson-sources"
      className="mt-4 flex flex-wrap items-center gap-x-1.5 gap-y-1.5 text-note text-ink-faint"
    >
      <span className="shrink-0">Sources:</span>
      {visibleSources.map((source, idx) => (
        <React.Fragment key={`${source.docSlug}-${source.index}`}>
          {idx > 0 && <span aria-hidden="true">·</span>}
          <button
            type="button"
            popoverTarget={SOURCE_CARD_ID}
            data-testid="lesson-source-link"
            data-citation-index={source.index}
            data-doc-slug={source.docSlug}
            onClick={(e) => onOpenCitation(source.index, e.currentTarget)}
            className={SOURCE_LINK_CLASS}
          >
            {source.docTitle}
          </button>
        </React.Fragment>
      ))}
      {foldedSources.length > 0 && (
        <>
          {isExpanded && (
            <span
              id={moreRegionId}
              data-testid="lesson-sources-more-list"
              className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-1.5"
            >
              {foldedSources.map((source, idx) => (
                <React.Fragment key={`${source.docSlug}-${source.index}`}>
                  {(visibleSources.length > 0 || idx > 0) && (
                    <span aria-hidden="true">·</span>
                  )}
                  <button
                    type="button"
                    popoverTarget={SOURCE_CARD_ID}
                    data-testid="lesson-source-link"
                    data-citation-index={source.index}
                    data-doc-slug={source.docSlug}
                    onClick={(e) => onOpenCitation(source.index, e.currentTarget)}
                    className={SOURCE_LINK_CLASS}
                  >
                    {source.docTitle}
                  </button>
                </React.Fragment>
              ))}
            </span>
          )}
          <button
            type="button"
            data-testid="lesson-sources-more-toggle"
            aria-expanded={isExpanded}
            aria-controls={moreRegionId}
            onClick={() => setExpanded((v) => !v)}
            className={TOGGLE_BUTTON_CLASS}
          >
            {isExpanded ? 'Show fewer' : `${foldedSources.length} more from this lesson`}
          </button>
        </>
      )}
    </section>
  );
}
