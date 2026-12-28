import type { SurfaceProjection } from '@/lib/contracts';
import { indexToDisplayLetter, readOptionIds } from './surface-lines';
import {
  SPOOFED_SERVER_MARKER_RE,
  escapeClosingTag,
  sanitizeSummarySnippet,
  sanitizeSurfaceIdForPrompt,
} from './text-safety';

/** The Learner's wrong first try at a check that still has one try left. */
export function firstTryLines(projections: readonly SurfaceProjection[]): string[] {
  const betweenTriesLines: string[] = [];
  for (const p of projections) {
    if (p.widgetKind === 'concept_check' && p.summary && typeof p.summary === 'object') {
      const summaryObj = p.summary as Record<string, unknown>;
      const rawFirst = summaryObj.firstAttempt;
      const hasGrading = Boolean(
        summaryObj.grading &&
          typeof summaryObj.grading === 'object' &&
          !Array.isArray(summaryObj.grading)
      );
      if (
        !hasGrading &&
        rawFirst &&
        typeof rawFirst === 'object' &&
        !Array.isArray(rawFirst)
      ) {
        const safeId = sanitizeSurfaceIdForPrompt(p.surfaceId);
        const firstObj = rawFirst as Record<string, unknown>;
        const selectedIds = readOptionIds(
          firstObj.selectedOptionIds,
          firstObj.selectedOptionId
        );
        const optionsArr = Array.isArray(summaryObj.options) ? summaryObj.options : [];
        const metaById = new Map<string, { letter: string; label: string }>();
        let optPos = 0;
        for (const opt of optionsArr) {
          if (opt && typeof opt === 'object') {
            const o = opt as Record<string, unknown>;
            if (typeof o.id === 'string' && typeof o.label === 'string') {
              metaById.set(o.id, { letter: indexToDisplayLetter(optPos), label: o.label });
              optPos += 1;
            }
          }
        }
        const formattedSelections = selectedIds
          .map((id) => {
            const meta = metaById.get(id);
            return meta
              ? `${meta.letter} ("${sanitizeSummarySnippet(meta.label)}")`
              : id;
          })
          .join(', ');
        const rawFeedback =
          typeof firstObj.feedback === 'string'
            ? escapeClosingTag(
                firstObj.feedback.replace(SPOOFED_SERVER_MARKER_RE, '').slice(0, 320),
                'widget_state'
              )
            : '';
        const checkKindLabel =
          typeof firstObj.checkKind === 'string'
            ? firstObj.checkKind
            : typeof summaryObj.checkKind === 'string'
              ? summaryObj.checkKind
              : 'single_choice';
        betweenTriesLines.push(
          `- surface_id=${safeId} | check_kind=${checkKindLabel} | attempts_remaining=1 | first_answer=${formattedSelections || '(recorded)'}${rawFeedback ? ` | first_feedback="${rawFeedback}"` : ''}`
        );
      }
    }
  }
  if (betweenTriesLines.length === 0) return [];
  return [
    'concept_check_between_tries (Learner has 1 try left — acknowledge their first answer and give a brief hint, NEVER the solution or correct option):',
    ...betweenTriesLines,
  ];
}
