import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, X } from 'lucide-react';
import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
import { formatScenarioHeading } from '@/lib/assessments/scenario-labels';
import { formatTaskStatementHeadingLabel } from '@/lib/course/learner-copy';
import type { DebriefFocusedScenarioDTO, DebriefPreloadedItemDTO } from '@/lib/debrief/types';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { FocusedItemPicks } from './FocusedItemPicks';
import { FocusedItemStepLinks } from './FocusedItemStepLinks';

const CONTROL_CLASS =
  'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-raised hover:text-ink lg:min-h-10 lg:min-w-10';

export function FocusedQuestion({
  item,
  scenario,
  collapsed,
  onToggle,
  onClear,
  examId = null,
  fallbackSkillTitle = null,
  hideScenario = false,
}: {
  item: DebriefPreloadedItemDTO;
  scenario: DebriefFocusedScenarioDTO | null;
  collapsed: boolean;
  onToggle: () => void;
  onClear: () => void;
  examId?: string | null;
  fallbackSkillTitle?: string | null;
  hideScenario?: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [canScrollDown, setCanScrollDown] = useState(false);

  function syncScrollCue() {
    const el = scrollRef.current;
    setCanScrollDown(Boolean(el && el.scrollHeight - el.scrollTop - el.clientHeight > 1));
  }

  useEffect(() => {
    const scrollArea = scrollRef.current;
    const content = contentRef.current;
    if (!scrollArea || !content) return;
    const observer = new ResizeObserver(syncScrollCue);
    observer.observe(scrollArea);
    observer.observe(content);
    return () => observer.disconnect();
  }, [collapsed]);

  const verifiedRefs = item.sourceRefs.filter((ref) => isAllowedOfficialUrl(ref.url));
  const skillLabel = formatTaskStatementHeadingLabel({
    examId,
    taskStatementId: item.primaryTaskStatementId,
    title: item.primaryTaskStatementTitle ?? fallbackSkillTitle,
  });

  return (
    <div
      data-testid="debrief-focused-item-card"
      data-focus-position={item.itemPosition}
      className="min-w-0 rounded-2xl border border-line bg-surface px-3.5 py-1"
    >
      <div className="flex items-center justify-between gap-1.5">
        <p className="min-w-0 py-1 text-note font-medium text-ink-muted tabular-nums">
          <span className="text-ink">Question {item.questionNumber}</span>
          {!hideScenario && item.scenarioNumber ? ` · Scenario ${item.scenarioNumber}` : ''}
          {' · '}
          {skillLabel}
        </p>
        <div className="flex shrink-0">
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={collapsed ? undefined : 'debrief-focused-item-details'}
            aria-label={collapsed ? 'Expand focused question' : 'Collapse focused question'}
            data-testid="toggle-focused-item-collapse"
            onClick={onToggle}
            className={CONTROL_CLASS}
          >
            <ChevronDown
              aria-hidden="true"
              className={`size-4 motion-safe:transition-transform ${collapsed ? '' : 'rotate-180'}`}
            />
          </button>
          <button
            type="button"
            aria-label="Clear focused question"
            data-testid="clear-focused-item"
            onClick={onClear}
            className={CONTROL_CLASS}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          <div
            id="debrief-focused-item-details"
            ref={scrollRef}
            onScroll={syncScrollCue}
            tabIndex={0}
            role="region"
            aria-label={`Focused Question ${item.questionNumber}`}
            className="debrief-focused-details max-h-[min(26dvh,15rem)] overflow-y-auto overscroll-contain border-t border-line bg-surface [scrollbar-gutter:stable] [&_.prose-code]:border-0 [&_.prose-code]:bg-raised"
          >
            <div ref={contentRef} className="space-y-2.5 pt-2.5 pb-10 pr-1">
              <PlainMarkdown text={item.stemMarkdown} className="space-y-1.5 text-ui text-ink" />
              <FocusedItemPicks item={item} />

              {item.explanationSummary && (
                <div data-testid="debrief-focused-item-rationale" className="space-y-1">
                  <p className="text-note font-medium text-ink-faint">Explanation</p>
                  <PlainMarkdown
                    text={item.explanationSummary}
                    className="space-y-1.5 text-ui text-ink-body"
                  />
                </div>
              )}

              <FocusedItemStepLinks item={item} />

              {!hideScenario && scenario && (
                <details data-testid="debrief-focused-scenario-context" className="group border-t border-line">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 py-1.5 text-ui font-medium text-ink [&::-webkit-details-marker]:hidden lg:min-h-10">
                    <span>{formatScenarioHeading(scenario.scenarioNumber, scenario.title)}</span>
                    <ChevronDown
                      aria-hidden="true"
                      className="size-4 shrink-0 text-ink-faint motion-safe:transition-transform group-open:rotate-180"
                    />
                  </summary>
                  <div role="region" aria-label="Scenario text" className="text-ui text-ink-body">
                    <PlainMarkdown text={scenario.bodyMarkdown} className="space-y-1.5" />
                  </div>
                </details>
              )}

              {verifiedRefs.length > 0 && (
                <div
                  data-testid="debrief-focused-item-sources"
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-1 text-note"
                >
                  <span className="text-ink-faint">Official sources:</span>
                  {verifiedRefs.map((ref) => (
                    <a
                      key={ref.url}
                      href={ref.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 max-w-full items-center gap-1 font-medium text-accent underline underline-offset-4 transition-colors hover:text-accent-hover [overflow-wrap:anywhere] lg:min-h-10"
                    >
                      <span>{ref.label}</span>
                      <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>
          {canScrollDown && (
            <p aria-hidden="true" className="flex items-center gap-1 py-0.5 text-note text-ink-faint">
              <ChevronDown className="size-3.5 shrink-0" />
              Scroll for more
            </p>
          )}
        </>
      )}
    </div>
  );
}
