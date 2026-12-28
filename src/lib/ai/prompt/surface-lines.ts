import type { SurfaceProjection } from '@/lib/contracts';
import { summarizeLabForTutor } from '@/lib/labs/engine';
import { isLabWidgetKind } from '@/lib/labs/kinds';
import { escapeClosingTag, sanitizeSurfaceIdForPrompt } from './text-safety';

export function indexToDisplayLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

/** New widgets start with an empty id list, so an empty list falls back to the single id. */
export function readOptionIds(many: unknown, one: unknown): string[] {
  const ids = Array.isArray(many) ? many.filter((id): id is string => typeof id === 'string') : [];
  if (ids.length > 0) return ids;
  return typeof one === 'string' && one ? [one] : [];
}

/** Longest consequence text kept per walkthrough outcome; tried in order until the summary fits. */
const OUTCOME_TEXT_BUDGETS = [120, 80, 40, 0] as const;

/** Walkthrough fields replaced by `decisions`, or of no use to the Tutor. */
const OMITTED_WALKTHROUGH_KEYS = new Set([
  'stages',
  'history',
  'committedHistory',
  'choiceOutcomes',
  'sessionId',
  'submissionId',
  'committedAt',
]);

function shortenOutcomeText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string' || maxChars <= 0) return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

/** One compact entry per committed decision: stage, chosen letter, and what each letter led to. */
function buildCommittedDecisions(
  raw: Record<string, unknown>,
  outcomeTextChars: number
): Array<Record<string, unknown>> {
  const history =
    Array.isArray(raw.history) && raw.history.length > 0
      ? raw.history
      : Array.isArray(raw.committedHistory)
        ? raw.committedHistory
        : [];
  return history
    .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object' && !Array.isArray(e))
    .map((entry) => {
      const stage = typeof entry.stageTitle === 'string' ? entry.stageTitle : entry.stageId;
      const outcomes = (Array.isArray(entry.choiceOutcomes) ? entry.choiceOutcomes : []).filter(
        (o): o is Record<string, unknown> => Boolean(o) && typeof o === 'object' && !Array.isArray(o)
      );
      if (outcomes.length === 0) {
        // Saved before every option's outcome was shown: only the Learner's own choice is known.
        const led = shortenOutcomeText(entry.consequence, outcomeTextChars);
        return { stage, chosen: entry.choiceLabel, ...(led ? { led_to: led } : {}) };
      }
      const lettered = outcomes.map((o, idx) => ({
        letter: typeof o.displayLetter === 'string' ? o.displayLetter : indexToDisplayLetter(idx),
        isChosen: o.isSelected === true || o.choiceId === entry.choiceId,
        text: shortenOutcomeText(o.consequence, outcomeTextChars),
      }));
      return {
        stage,
        chosenLetter: lettered.find((o) => o.isChosen)?.letter,
        outcomes: Object.fromEntries(lettered.map((o) => [o.letter, o.text])),
      };
    });
}

function buildPromptSurfaceSummary(
  projection: SurfaceProjection,
  outcomeTextChars: number
): Record<string, unknown> {
  const raw =
    projection.summary && typeof projection.summary === 'object' && !Array.isArray(projection.summary)
      ? projection.summary
      : {};

  if (projection.widgetKind === 'concept_check') {
    const rawOptions = Array.isArray(raw.options) ? raw.options : [];
    const onScreenOptions: Array<{ letter: string; id: string; label: string }> = [];
    const letterByOptionId = new Map<string, string>();
    for (let i = 0; i < rawOptions.length; i++) {
      const opt = rawOptions[i];
      if (!opt || typeof opt !== 'object' || Array.isArray(opt)) continue;
      const o = opt as Record<string, unknown>;
      if (typeof o.id !== 'string' || typeof o.label !== 'string') continue;
      const letter = indexToDisplayLetter(onScreenOptions.length);
      onScreenOptions.push({ letter, id: o.id, label: o.label });
      letterByOptionId.set(o.id, letter);
    }

    const selectedIds = readOptionIds(raw.selectedOptionIds, raw.selectedOptionId);
    const selectedLetters = selectedIds
      .map((id) => letterByOptionId.get(id))
      .filter((letter): letter is string => Boolean(letter));

    const out: Record<string, unknown> = {};
    if (onScreenOptions.length > 0) {
      out.onScreenOptions = onScreenOptions;
    }
    if (selectedLetters.length > 0) {
      out.selectedLetters = selectedLetters;
    }

    const grading =
      raw.grading && typeof raw.grading === 'object' && !Array.isArray(raw.grading)
        ? (raw.grading as Record<string, unknown>)
        : null;
    if (grading && typeof grading.isCorrect === 'boolean') {
      const correctIds = readOptionIds(grading.correctOptionIds, grading.correctOptionId);
      const correctLetters = correctIds
        .map((id) => letterByOptionId.get(id))
        .filter((letter): letter is string => Boolean(letter));
      if (correctLetters.length > 0) {
        out.correctLetters = correctLetters;
      }
    }

    for (const [k, v] of Object.entries(raw)) {
      if (k === 'options' && onScreenOptions.length > 0) continue;
      out[k] = v;
    }
    return out;
  }

  if (projection.widgetKind === 'scenario_walkthrough') {
    const currentStage =
      raw.currentStage && typeof raw.currentStage === 'object' && !Array.isArray(raw.currentStage)
        ? (raw.currentStage as Record<string, unknown>)
        : null;
    const legacyStages = Array.isArray(raw.stages) ? raw.stages : [];
    const currentStageId = typeof raw.currentStageId === 'string' ? raw.currentStageId : '';
    // A finished walkthrough has no choices left on screen.
    const activeStage =
      raw.completed === true
        ? null
        : (currentStage ??
          (legacyStages.find(
            (s) =>
              s &&
              typeof s === 'object' &&
              !Array.isArray(s) &&
              ((s as Record<string, unknown>).stageId === currentStageId ||
                (s as Record<string, unknown>).stage_id === currentStageId)
          ) as Record<string, unknown> | undefined) ??
          (legacyStages[0] && typeof legacyStages[0] === 'object' && !Array.isArray(legacyStages[0])
            ? (legacyStages[0] as Record<string, unknown>)
            : null));

    const rawChoices = Array.isArray(activeStage?.choices) ? activeStage.choices : [];
    const onScreenChoices: Array<{ letter: string; choiceId: string; label: string }> = [];
    const letterByChoiceId = new Map<string, string>();
    for (let i = 0; i < rawChoices.length; i++) {
      const choice = rawChoices[i];
      if (!choice || typeof choice !== 'object' || Array.isArray(choice)) continue;
      const c = choice as Record<string, unknown>;
      const choiceId =
        typeof c.choiceId === 'string'
          ? c.choiceId
          : typeof c.choice_id === 'string'
            ? c.choice_id
            : '';
      const label = typeof c.label === 'string' ? c.label : '';
      if (!choiceId || !label) continue;
      const letter = indexToDisplayLetter(onScreenChoices.length);
      onScreenChoices.push({ letter, choiceId, label });
      letterByChoiceId.set(choiceId, letter);
    }

    const selectedChoiceId =
      typeof raw.selectedChoiceId === 'string' ? raw.selectedChoiceId : null;
    const selectedLetter = selectedChoiceId ? letterByChoiceId.get(selectedChoiceId) : undefined;

    const out: Record<string, unknown> = {};
    if (onScreenChoices.length > 0) {
      out.onScreenChoices = onScreenChoices;
    }
    if (selectedLetter) {
      out.selectedLetter = selectedLetter;
    }
    if (raw.completed === true) {
      out.completed = true;
    }
    const decisions = buildCommittedDecisions(raw, outcomeTextChars);
    if (decisions.length > 0) {
      out.decisions = decisions;
    }
    for (const [k, v] of Object.entries(raw)) {
      if (OMITTED_WALKTHROUGH_KEYS.has(k)) continue;
      if (k === 'currentStage') {
        if (!activeStage) continue;
        out.currentStage = {
          ...(typeof activeStage.stageId === 'string' ? { stageId: activeStage.stageId } : {}),
          ...(typeof activeStage.title === 'string' ? { title: activeStage.title } : {}),
          ...(typeof activeStage.prompt === 'string' ? { prompt: activeStage.prompt } : {}),
          ...(typeof activeStage.contextNote === 'string'
            ? { contextNote: activeStage.contextNote }
            : {}),
        };
        continue;
      }
      out[k] = v;
    }
    return out;
  }

  if (isLabWidgetKind(projection.widgetKind)) {
    return summarizeLabForTutor(projection.widgetKind, raw);
  }

  return raw;
}

export function formatSurfaceProjectionLine(projection: SurfaceProjection, maxChars: number): string {
  const safeId = sanitizeSurfaceIdForPrompt(projection.surfaceId);
  // Letters must survive the cut. A walkthrough also carries its past decisions, a lab its request.
  const limit =
    projection.widgetKind === 'scenario_walkthrough' || isLabWidgetKind(projection.widgetKind)
      ? Math.max(maxChars, 3200)
      : projection.widgetKind === 'concept_check'
        ? Math.max(maxChars, 1600)
        : maxChars;
  let serialized = '';
  for (const outcomeTextChars of OUTCOME_TEXT_BUDGETS) {
    serialized = JSON.stringify(buildPromptSurfaceSummary(projection, outcomeTextChars));
    if (projection.widgetKind !== 'scenario_walkthrough' || serialized.length <= limit) break;
  }
  const safeSummary = escapeClosingTag(serialized.slice(0, limit), 'widget_state');
  return `- <widget_state surface_id="${safeId}" widget_kind="${projection.widgetKind}" rev="${projection.revision}">${safeSummary}</widget_state>`;
}
