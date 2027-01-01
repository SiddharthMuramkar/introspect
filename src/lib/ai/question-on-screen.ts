import { makeInlineSurfaceId, makeStageSurfaceId } from '@/lib/a2ui/ccaf-catalog-shared';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import { sortDisplayLetters } from '@/lib/assessments/multi-response';
import type { LessonViewMode, PersistedSurfaceDTO, SurfaceProjection } from '@/lib/contracts';
import type { LoadedDebriefSessionContext } from '@/lib/debrief';
import { namedQuestionNumbers } from '@/lib/debrief/question-numbers';
import { toDebriefPreloadedItem, type DebriefPreloadedItemDTO } from '@/lib/debrief/types';
import type { LoadedTutorSessionContext } from '@/lib/lesson/session-service';
import { indexToDisplayLetter, readOptionIds } from './prompt/surface-lines';

export interface QuestionOption {
  letter: string;
  optionId: string;
  text: string;
  isPicked: boolean;
  /** Part of a first try that was wrong, while one try is left. */
  isWrongFirstTry: boolean;
  /** Why this option is right or wrong. Null while the question is open. */
  rationale: string | null;
}

/** The question the Learner is looking at, as the server knows it. */
export interface QuestionOnScreen {
  place:
    | 'step_check'
    | 'new_view_check'
    | 'lesson_quiz'
    | 'extra_practice'
    | 'debrief_question'
    | 'recall_question';
  surfaceId: string | null;
  /** The number the Learner sees, from 1. */
  questionNumber: number | null;
  /** Position in the submitted attempt, from 0. */
  itemPosition: number | null;
  text: string;
  options: QuestionOption[];
  hasSeveralAnswers: boolean;
  /** Answered: solved, no try left, the Learner chose "Show the answer", or the test was submitted. */
  status: 'open' | 'answered';
  firstTryWrong: boolean;
  /** Null while the question is open. */
  correctLetters: string[] | null;
  /** Null while the question is open. */
  explanation: string | null;
  /** Other questions on the same page. An open one is protected like the main one. */
  alsoOnScreen: QuestionOnScreen[];
}

interface TurnPlace {
  lessonContext: LoadedTutorSessionContext | null;
  debriefContext: LoadedDebriefSessionContext | null;
  beatIndex: number;
  lessonView: LessonViewMode;
  quizQuestionIndex: number;
}

type CheckPlace = Extract<
  QuestionOnScreen['place'],
  'step_check' | 'new_view_check' | 'lesson_quiz' | 'extra_practice' | 'recall_question'
>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** The result of a check that takes no more answers. "Show the answer" also leaves one. */
function readGrading(summary: Record<string, unknown>): Record<string, unknown> | null {
  const grading = summary.grading ?? summary.result ?? summary.lastResult;
  return isRecord(grading) && typeof grading.isCorrect === 'boolean' ? grading : null;
}

/** The question itself is in the widget's component, not in its state. */
function readCheckText(message: Record<string, unknown> | undefined, code: unknown): string {
  const created = message?.createSurface;
  const components = isRecord(created) && Array.isArray(created.components) ? created.components : [];
  const check = components.find((c) => isRecord(c) && c.component === 'ConceptCheck');
  return [isRecord(check) ? textOrNull(check.prompt) : null, textOrNull(code)]
    .filter(Boolean)
    .join('\n');
}

function questionFromCheck(
  projection: Pick<SurfaceProjection, 'surfaceId' | 'summary'>,
  createSurfaceMessage: Record<string, unknown> | undefined,
  place: CheckPlace,
  questionNumber: number | null
): QuestionOnScreen {
  const { summary } = projection;
  const grading = readGrading(summary);
  const firstTry = !grading && isRecord(summary.firstAttempt) ? summary.firstAttempt : null;
  const picked = readOptionIds(
    grading?.selectedOptionIds ?? summary.selectedOptionIds,
    grading?.selectedOptionId ?? summary.selectedOptionId
  );
  const wrongFirst = firstTry
    ? readOptionIds(firstTry.selectedOptionIds, firstTry.selectedOptionId)
    : [];
  const correct = grading
    ? readOptionIds(grading.correctOptionIds, grading.correctOptionId)
    : [];
  const rationales = isRecord(grading?.perOptionRationales) ? grading.perOptionRationales : {};

  const options = (Array.isArray(summary.options) ? summary.options : [])
    .filter(
      (o): o is { id: string; label: string } =>
        isRecord(o) && typeof o.id === 'string' && typeof o.label === 'string'
    )
    .map((o, index) => ({
      letter: indexToDisplayLetter(index),
      optionId: o.id,
      text: o.label,
      isPicked: picked.includes(o.id),
      isWrongFirstTry: wrongFirst.includes(o.id),
      rationale: grading ? textOrNull(rationales[o.id]) : null,
    }));

  return {
    place,
    surfaceId: projection.surfaceId,
    questionNumber,
    itemPosition: null,
    text: readCheckText(createSurfaceMessage, summary.codeSnippet),
    options,
    hasSeveralAnswers: summary.checkKind === 'multi_select',
    status: grading ? 'answered' : 'open',
    firstTryWrong: firstTry !== null,
    correctLetters: grading
      ? options.filter((o) => correct.includes(o.optionId)).map((o) => o.letter)
      : null,
    explanation: grading ? textOrNull(grading.rationale) : null,
    alsoOnScreen: [],
  };
}

/** A check as it is saved right now. Null for any other widget. */
export function questionOfSurface(
  row: Pick<ProductionSurfaceRowInternal, 'surfaceId' | 'widgetKind' | 'state' | 'publicSnapshot'>,
  place: 'new_view_check' | 'extra_practice' | 'recall_question' = 'new_view_check',
  questionNumber: number | null = null
): QuestionOnScreen | null {
  return row.widgetKind === 'concept_check'
    ? questionFromCheck(
        { surfaceId: row.surfaceId, summary: row.state },
        row.publicSnapshot,
        place,
        questionNumber
      )
    : null;
}

/** The questions on the page after the Tutor opened a check. The new one comes first. */
export function withOpenedCheck(
  question: QuestionOnScreen | null,
  opened: PersistedSurfaceDTO,
  place: 'new_view_check' | 'extra_practice'
): QuestionOnScreen | null {
  const check = questionOfSurface(
    {
      surfaceId: opened.surfaceId,
      widgetKind: opened.widgetKind,
      state: opened.state ?? {},
      publicSnapshot: opened.createSurfaceMessage,
    },
    place
  );
  if (!check) return question;
  return { ...check, alsoOnScreen: question ? [question, ...question.alsoOnScreen] : [] };
}

/** A test that was handed in has no open question: a blank counts as answered too. */
export function questionFromAttempt(item: DebriefPreloadedItemDTO): QuestionOnScreen {
  const isMultiResponse = typeof item.pickCount === 'number' && item.pickCount > 1;
  const derivedCorrectLetters =
    Array.isArray(item.correctDisplayLetters) && item.correctDisplayLetters.length > 0
      ? sortDisplayLetters(item.correctDisplayLetters)
      : isMultiResponse
        ? sortDisplayLetters(
            item.options.filter((o) => o.isCorrect).map((o) => o.displayLetter)
          )
        : [item.correctDisplayLetter];

  return {
    place: 'debrief_question',
    surfaceId: null,
    questionNumber: item.questionNumber,
    itemPosition: item.itemPosition,
    text: item.stemMarkdown,
    options: item.options.map((o) => ({
      letter: o.displayLetter,
      optionId: o.optionId,
      text: o.textMarkdown,
      isPicked: o.isSelected,
      isWrongFirstTry: false,
      rationale: textOrNull(o.rationale),
    })),
    hasSeveralAnswers: isMultiResponse,
    status: 'answered',
    firstTryWrong: false,
    correctLetters:
      derivedCorrectLetters.length > 0 ? derivedCorrectLetters : [item.correctDisplayLetter],
    explanation: textOrNull(item.explanationSummary),
    alsoOnScreen: [],
  };
}

const isAuthoredAs = (surface: PersistedSurfaceDTO, assetId: string): boolean =>
  surface.assetId === assetId ||
  surface.surfaceId === makeInlineSurfaceId(assetId) ||
  surface.surfaceId === makeStageSurfaceId(assetId);

/** The place of a check on the Step the Learner is on. Null when it is not shown there. */
function placeOnStep(
  surface: PersistedSurfaceDTO,
  context: LoadedTutorSessionContext,
  beatIndex: number
): 'step_check' | 'new_view_check' | null {
  const beat = context.beats[beatIndex];
  if (beat?.assetIds.some((id) => isAuthoredAs(surface, id))) return 'step_check';
  const isAuthoredElsewhere =
    context.beats.some((b) => b.assetIds.some((id) => isAuthoredAs(surface, id))) ||
    context.quizQuestions.some((q) => isAuthoredAs(surface, q.assetId));
  if (isAuthoredElsewhere) return null;
  if (surface.beatId != null) return surface.beatId === beat?.beatId ? 'new_view_check' : null;
  if (surface.beatIndex != null) return surface.beatIndex === beatIndex ? 'new_view_check' : null;
  return 'new_view_check';
}

function lessonChecksOnScreen(
  place: TurnPlace & { lessonContext: LoadedTutorSessionContext },
  projections: readonly SurfaceProjection[]
): QuestionOnScreen[] {
  const { lessonContext, lessonView, beatIndex, quizQuestionIndex } = place;
  const checks = projections.filter((p) => p.widgetKind === 'concept_check');
  const surfaceById = new Map(lessonContext.surfaces.map((s) => [s.surfaceId, s]));
  if (lessonView === 'quiz') {
    const quizSurfaceId = lessonContext.quizQuestions[quizQuestionIndex]?.surfaceId;
    return checks
      .filter((p) => p.surfaceId === quizSurfaceId)
      .map((p) => questionFromCheck(p, surfaceById.get(p.surfaceId)?.createSurfaceMessage, 'lesson_quiz', quizQuestionIndex + 1));
  }
  if (lessonView !== 'step') return [];
  return checks.flatMap((p) => {
    const surface = surfaceById.get(p.surfaceId);
    const where = surface ? placeOnStep(surface, lessonContext, beatIndex) : null;
    return where ? [questionFromCheck(p, surface?.createSurfaceMessage, where, null)] : [];
  });
}

/** The newest open question comes first, otherwise the newest one. */
function newestOpenFirst(questions: readonly QuestionOnScreen[]): QuestionOnScreen[] {
  const newestFirst = [...questions].reverse();
  return [
    ...newestFirst.filter((q) => q.status === 'open'),
    ...newestFirst.filter((q) => q.status === 'answered'),
  ];
}

const withOthers = ([main, ...others]: readonly QuestionOnScreen[]): QuestionOnScreen | null =>
  main ? { ...main, alsoOnScreen: others } : null;

/**
 * Leaves out the checks the Learner does not see, so that the Tutor cannot take one for the
 * question they mean: earlier checks during the Lesson Quiz, and open checks of other Steps.
 */
export function onlyChecksOnScreen(
  place: TurnPlace,
  projections: readonly SurfaceProjection[]
): SurfaceProjection[] {
  const { lessonContext } = place;
  if (!lessonContext) return [...projections];
  const shown = new Set(
    lessonChecksOnScreen({ ...place, lessonContext }, projections).map((q) => q.surfaceId)
  );
  return projections.filter(
    (p) =>
      p.widgetKind !== 'concept_check' ||
      shown.has(p.surfaceId) ||
      (place.lessonView !== 'quiz' && readGrading(p.summary) !== null)
  );
}

export async function resolveQuestionOnScreen(
  input: TurnPlace & {
    learnerText: string;
    surfaceProjections: readonly SurfaceProjection[];
  }
): Promise<QuestionOnScreen | null> {
  const { lessonContext, debriefContext, surfaceProjections } = input;
  if (lessonContext) {
    return withOthers(
      newestOpenFirst(lessonChecksOnScreen({ ...input, lessonContext }, surfaceProjections))
    );
  }
  return debriefContext ? resolveInDebrief(debriefContext, input) : null;
}

function resolveInDebrief(
  context: LoadedDebriefSessionContext,
  input: { learnerText: string; surfaceProjections: readonly SurfaceProjection[] }
): QuestionOnScreen | null {
  const checks = input.surfaceProjections.filter((p) => p.widgetKind === 'concept_check');
  const surfaceById = new Map(context.surfaces.map((s) => [s.surfaceId, s]));
  const practice = newestOpenFirst(
    checks.map((p) =>
      questionFromCheck(p, surfaceById.get(p.surfaceId)?.createSurfaceMessage, 'extra_practice', null)
    )
  );
  const lastReplyAt = context.messages.findLast((m) => m.role === 'assistant')?.createdAt ?? '';
  const isJustAnswered = checks.some((p) => {
    const scoredAt = readGrading(p.summary)?.scoredAt;
    return typeof scoredAt === 'string' && Date.parse(scoredAt) > Date.parse(lastReplyAt);
  });

  const { focusedItem, results } = context;
  const named = namedQuestionNumbers(input.learnerText, results.totalItems).map((n) => n - 1);
  const alsoNamed = results.items.filter(
    (i) => named.includes(i.itemPosition) && i.itemPosition !== focusedItem?.itemPosition
  );
  const ofTheTest = [
    ...(focusedItem ? [focusedItem] : []),
    ...alsoNamed.slice(0, 2).map((i) => toDebriefPreloadedItem(i)),
  ].map(questionFromAttempt);

  const isAboutPractice = named.length === 0 && (practice[0]?.status === 'open' || isJustAnswered);
  return withOthers(
    isAboutPractice ? [...practice, ...ofTheTest] : [...ofTheTest, ...practice]
  );
}
