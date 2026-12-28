import type { SurfaceProjection } from '@/lib/contracts';
import { indexToDisplayLetter, readOptionIds } from './surface-lines';
import {
  SPOOFED_SERVER_MARKER_RE,
  escapeClosingTag,
  sanitizeSummarySnippet,
  sanitizeSurfaceIdForPrompt,
} from './text-safety';

export interface WrongFirstTrySummary {
  surfaceId: string;
  checkKind: string;
  prompt: string;
  pickedLabels: string[];
  feedback: string;
  stillOpen: boolean;
}

function readOptionMeta(
  summaryObj: Record<string, unknown>
): Map<string, { letter: string; label: string }> {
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
  return metaById;
}

function cleanFirstAttemptFeedback(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return escapeClosingTag(
    raw.replace(SPOOFED_SERVER_MARKER_RE, '').slice(0, 320),
    'widget_state'
  );
}

/**
 * Finds the Learner's wrong first try on a Quick check in the current Step so "Show me another way"
 * can focus its new view on that mistake (#167).
 *
 * When `stepAssetOrSurfaceIds` is provided, surfaces outside that current-Step set (such as Quick
 * checks from earlier Steps or Quiz) are strictly excluded so mistakes never bleed across Steps.
 */
export function extractWrongFirstTry(
  projections: readonly SurfaceProjection[],
  stepAssetOrSurfaceIds?: readonly string[],
  promptBySurfaceId?: ReadonlyMap<string, string>
): WrongFirstTrySummary | null {
  let candidates: readonly SurfaceProjection[] = projections;
  if (stepAssetOrSurfaceIds !== undefined) {
    const allowedIds = new Set(
      stepAssetOrSurfaceIds.flatMap((id) =>
        id.startsWith('inline_') || id.startsWith('stage_')
          ? [id]
          : [id, `inline_${id}`, `stage_${id}`]
      )
    );
    if (allowedIds.size === 0) return null;
    candidates = projections.filter((p) => allowedIds.has(p.surfaceId));
    if (candidates.length === 0) return null;
    const rank = new Map(
      stepAssetOrSurfaceIds.flatMap((id, idx) =>
        id.startsWith('inline_') || id.startsWith('stage_')
          ? ([[id, idx]] as const)
          : ([
              [id, idx],
              [`inline_${id}`, idx],
              [`stage_${id}`, idx],
            ] as const)
      )
    );
    candidates = [...candidates].sort(
      (a, b) => (rank.get(a.surfaceId) ?? 999) - (rank.get(b.surfaceId) ?? 999)
    );
  }

  for (const p of candidates) {
    if (p.widgetKind !== 'concept_check' || !p.summary || typeof p.summary !== 'object') continue;
    const summaryObj = p.summary as Record<string, unknown>;
    const rawFirst = summaryObj.firstAttempt;
    if (!rawFirst || typeof rawFirst !== 'object' || Array.isArray(rawFirst)) continue;
    const firstObj = rawFirst as Record<string, unknown>;
    if (firstObj.isCorrect === true) continue;

    const hasGrading = Boolean(
      summaryObj.grading &&
        typeof summaryObj.grading === 'object' &&
        !Array.isArray(summaryObj.grading)
    );
    const selectedIds = readOptionIds(firstObj.selectedOptionIds, firstObj.selectedOptionId);
    const metaById = readOptionMeta(summaryObj);
    const pickedLabels = selectedIds.map((id) => {
      const meta = metaById.get(id);
      return meta ? sanitizeSummarySnippet(meta.label) : id;
    });
    const rawPrompt =
      promptBySurfaceId?.get(p.surfaceId) ||
      (typeof summaryObj.prompt === 'string' ? summaryObj.prompt : '');
    const prompt = rawPrompt ? sanitizeSummarySnippet(rawPrompt) : '';
    const checkKind =
      typeof firstObj.checkKind === 'string'
        ? firstObj.checkKind
        : typeof summaryObj.checkKind === 'string'
          ? summaryObj.checkKind
          : 'single_choice';

    return {
      surfaceId: sanitizeSurfaceIdForPrompt(p.surfaceId),
      checkKind,
      prompt,
      pickedLabels,
      feedback: cleanFirstAttemptFeedback(firstObj.feedback),
      stillOpen: !hasGrading,
    };
  }
  return null;
}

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
        const metaById = readOptionMeta(summaryObj);
        const formattedSelections = selectedIds
          .map((id) => {
            const meta = metaById.get(id);
            return meta
              ? `${meta.letter} ("${sanitizeSummarySnippet(meta.label)}")`
              : id;
          })
          .join(', ');
        const rawFeedback = cleanFirstAttemptFeedback(firstObj.feedback);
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
    'concept_check_between_tries (Learner has 1 try left — acknowledge their first answer and give a brief hint, or if building a new view focus it on the mistake behind their first answer, NEVER revealing the solution or correct option):',
    ...betweenTriesLines,
  ];
}
