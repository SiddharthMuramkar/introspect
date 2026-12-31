/**
 * What a view that the Tutor wrote must pass before a Learner sees it (#167).
 *
 * The checks read the Tutor's own words, before anything is repaired or compiled, so a missing or
 * invented tag is a problem to report and not something to guess. Problem messages go back to the
 * Tutor for its one retry. They never say which choice is right.
 */

import type { ExamContract } from '@/lib/content/exam-contracts';
import type {
  ScanSection17Options,
  SyllabusOutOfScopeRuleLike,
} from '@/lib/content/qa/section17-scanner';
import { WIDGET_MAX_DEFAULT_HEIGHT_PX } from '@/lib/widget-heights/check';
import {
  checkLikeAuthoredWidget,
  checkScope,
  checkTextScope,
  type NewConceptCheck,
  type NewConfigExercise,
} from './view-authored-checks';
import {
  checkViewText,
  describeFinishedView,
  givesAnswerAwayToQuestions,
  type OpenQuestion,
} from './view-controls';
import { checkDiagram, drawnParts, type NewDiagram } from './view-diagram-checks';
import { estimateOpeningHeight, HEIGHT_MARGIN_PX } from './view-height';

export interface ViewProblem {
  code: string;
  message: string;
}

export interface NewWalkthroughChoice {
  choiceId: string;
  label: string;
  summary?: string;
  consequence?: string;
  consequenceMarkdown?: string;
  tradeoffNote?: string;
  riskLevel?: string;
  nextStageId?: string | null;
}

export interface NewWalkthroughStage {
  stageId: string;
  title?: string;
  prompt?: string;
  promptMarkdown?: string;
  contextNote?: string;
  /** Which choice does the job. Only the server may know: see `view-right-choice.ts`. */
  rightChoiceId?: string;
  choices: NewWalkthroughChoice[];
}

/** The texts of the box "From your tutor". */
export interface TutorNoteTexts {
  tutorAnnotation?: string;
  explanationNote?: string;
  hint?: string;
}

export interface NewWalkthrough extends TutorNoteTexts {
  title: string;
  subtitle?: string;
  stages: NewWalkthroughStage[];
}

export type NewView =
  | { kind: 'scenario_walkthrough'; input: NewWalkthrough }
  | { kind: 'architecture_diagram'; input: NewDiagram }
  | { kind: 'config_inspector'; input: NewConfigExercise }
  | { kind: 'concept_check'; input: NewConceptCheck };

export interface NewViewContext {
  /** Topics that the published syllabus leaves out, next to the ones built into the scanner. */
  syllabusRules?: readonly SyllabusOutOfScopeRuleLike[];
  /**
   * Active Exam contract driving off-limits scope checks (#212).
   * - Omitted/`undefined`: defaults to the canonical `ccar-f` contract.
   * - Provided `ExamContract`: enforces that exam's `offLimitsPolicy` (empty contracts run zero
   *   `ccar-f` §17 rules).
   * - Explicit `null`: enforces zero exam-scoped rules (only `syllabusRules` + site-wide rules).
   */
  contract?: ExamContract | null;
  /** Optional scanner overrides (e.g. explicit `builtinRules` or `excludedUrlSubtreeRules`). */
  scanOptions?: ScanSection17Options;
  /** Checks on the page that the Learner hasn't answered yet. No text of the view may answer them. */
  openQuestions?: readonly OpenQuestion[];
}

export const MAX_NEW_WALKTHROUGH_DECISIONS = 2;

const RISK_RANK: Readonly<Record<string, number>> = { low: 0, medium: 1, high: 2 };

/** Ids reach the browser, so an id like `choice_correct` gives the answer away. */
const TELLING_ID_RE =
  /(?:^|[_-])(?:correct|right|best|answer|good|safe|wrong|incorrect|bad|trap|distractor)(?:$|[_-]|\d)/i;

export function isTellingId(id: string): boolean {
  return TELLING_ID_RE.test(id);
}

function nameOf(stage: NewWalkthroughStage, index: number): string {
  return `decision ${index + 1} ("${stage.title?.trim() || stage.stageId}")`;
}

function checkWalkthrough(input: NewWalkthrough): ViewProblem[] {
  const problems: ViewProblem[] = [];
  if (input.stages.length > MAX_NEW_WALKTHROUGH_DECISIONS) {
    problems.push({
      code: 'too_many_decisions',
      message: `The walkthrough has ${input.stages.length} decisions. Keep at most ${MAX_NEW_WALKTHROUGH_DECISIONS}.`,
    });
  }

  input.stages.forEach((stage, index) => {
    const name = nameOf(stage, index);
    const rank = (choice: NewWalkthroughChoice) => RISK_RANK[choice.riskLevel ?? ''];

    const untagged = stage.choices.filter((choice) => rank(choice) === undefined);
    if (untagged.length > 0) {
      problems.push({
        code: 'risk_tag_missing',
        message: `In ${name}, ${untagged.map((c) => `"${c.label}"`).join(' and ')} has no risk tag. Give every choice riskLevel low, medium or high.`,
      });
    }

    if (stage.choices.some((choice) => isTellingId(choice.choiceId))) {
      problems.push({
        code: 'telling_id',
        message: `In ${name}, a choiceId says whether its choice is right or wrong. Name each choiceId after what the choice does.`,
      });
    }

    const right = stage.choices.find((choice) => choice.choiceId === stage.rightChoiceId);
    if (!right) {
      problems.push({
        code: 'right_choice_unknown',
        message: `In ${name}, rightChoiceId must be the choiceId of the one choice that does the job.`,
      });
    } else if (
      stage.choices.some((choice) => choice !== right && rank(choice) < rank(right))
    ) {
      problems.push({
        code: 'right_choice_riskier',
        message: `In ${name}, the right choice has a higher risk tag than a wrong one. Pick each tag by its meaning.`,
      });
    }
  });
  return problems;
}

function checkOwnRules(view: NewView): ViewProblem[] {
  switch (view.kind) {
    case 'scenario_walkthrough':
      return checkWalkthrough(view.input);
    case 'architecture_diagram':
      return checkDiagram(view.input);
    case 'config_inspector':
    case 'concept_check':
      return [];
  }
}

const HOW_TO_SHORTEN: Readonly<Record<NewView['kind'], string>> = {
  scenario_walkthrough: 'Shorten the first prompt, the labels of its choices or the note.',
  architecture_diagram: 'Draw fewer boxes or arrows, or shorten the note.',
  config_inspector: 'Show fewer files, or shorten the summary or the note.',
  concept_check: 'Shorten the question, the code or the options.',
};

function checkHeight(view: NewView): ViewProblem[] {
  const heightPx = Math.round(estimateOpeningHeight(view).totalPx);
  if (heightPx + HEIGHT_MARGIN_PX <= WIDGET_MAX_DEFAULT_HEIGHT_PX) return [];
  return [
    {
      code: 'too_tall',
      message: `The view opens about ${heightPx} px tall, and at most ${WIDGET_MAX_DEFAULT_HEIGHT_PX - HEIGHT_MARGIN_PX} px fit. ${HOW_TO_SHORTEN[view.kind]}`,
    },
  ];
}

/**
 * Checks the view's own visible opening fields so a new view never gives away the answer to an
 * open check on the page OR to its own open question(s) (#167 AC 5).
 */
function checkViewBodyAnswers(
  view: NewView,
  openQuestions?: readonly OpenQuestion[]
): ViewProblem[] {
  const pageOpen = openQuestions ?? [];
  const finished = describeFinishedView(view);
  const problems: ViewProblem[] = [];

  const flagIfLeaks = (
    text: string | undefined,
    questions: readonly OpenQuestion[],
    where: string
  ) => {
    if (!text?.trim() || questions.length === 0) return;
    if (givesAnswerAwayToQuestions(text, questions)) {
      problems.push({
        code: 'gives_answer_away',
        message: `${where} gives away the answer to a question that is still open. Use a different case or let the Learner decide without stating the answer.`,
      });
    }
  };

  switch (view.kind) {
    case 'architecture_diagram': {
      if (pageOpen.length === 0) break;
      const { boxes, arrows } = drawnParts(view.input);
      const visibleTexts = [
        view.input.title,
        view.input.subtitle,
        ...boxes.map((b) => b.label),
        ...boxes.map((b) => b.detail),
        ...arrows.map((a) => a.label),
      ].filter((t): t is string => Boolean(t?.trim()));
      const combined = visibleTexts.join('. ');
      const leakedField = visibleTexts.find((t) => givesAnswerAwayToQuestions(t, pageOpen));
      if (leakedField || givesAnswerAwayToQuestions(combined, pageOpen)) {
        problems.push({
          code: 'gives_answer_away',
          message:
            'The diagram itself gives away the answer to a check that is still open on this Step. Show the structure with a different case without stating the open check answer.',
        });
      }
      break;
    }
    case 'scenario_walkthrough': {
      if (pageOpen.length > 0) {
        flagIfLeaks(view.input.title, pageOpen, 'The walkthrough title');
        flagIfLeaks(view.input.subtitle, pageOpen, 'The walkthrough subtitle');
      }
      view.input.stages.forEach((stage, idx) => {
        const ownQuestion = finished.questions[idx] ? [finished.questions[idx]] : [];
        const stageQuestions = [...ownQuestion, ...pageOpen];
        const stageName = `Decision ${idx + 1}`;
        flagIfLeaks(stage.title, stageQuestions, `${stageName} title`);
        flagIfLeaks(stage.contextNote, stageQuestions, `${stageName} contextNote`);
        flagIfLeaks(stage.promptMarkdown ?? stage.prompt, stageQuestions, `${stageName} prompt`);
      });
      break;
    }
    case 'config_inspector': {
      if (pageOpen.length === 0) break;
      const visibleTexts = [
        view.input.title,
        view.input.subtitle,
        ...view.input.tabs.flatMap((t) => [t.summary, t.content]),
      ].filter((t): t is string => Boolean(t?.trim()));
      const combined = visibleTexts.join('\n');
      if (
        visibleTexts.some((t) => givesAnswerAwayToQuestions(t, pageOpen)) ||
        givesAnswerAwayToQuestions(combined, pageOpen)
      ) {
        problems.push({
          code: 'gives_answer_away',
          message:
            'The config exercise gives away the answer to a check that is still open on this Step. Use a different case without stating the open check answer.',
        });
      }
      break;
    }
    case 'concept_check': {
      const ownQuestions = finished.questions;
      const allOpen = [...ownQuestions, ...pageOpen];
      flagIfLeaks(
        `${view.input.prompt} ${view.input.codeSnippet ?? ''}`.trim(),
        allOpen,
        'The check question'
      );
      break;
    }
  }
  return problems;
}

/** The box "From your tutor" stands above the view, so it is read before anything is answered. */
function checkTutorNote(view: NewView, openQuestions?: readonly OpenQuestion[]): ViewProblem[] {
  const { tutorAnnotation, explanationNote, hint } = view.input as TutorNoteTexts;
  const finished = describeFinishedView(view);
  return [
    ...checkViewText(tutorAnnotation, finished, '"tutorAnnotation"', openQuestions),
    ...checkViewText(explanationNote, finished, '"explanationNote"', openQuestions),
    ...checkViewText(hint, finished, '"hint"', openQuestions),
  ];
}

function resolveScopeScanOptions(
  context?: Pick<NewViewContext, 'contract' | 'scanOptions'>
): ScanSection17Options | undefined {
  if (!context) return undefined;
  const hasExplicitContract = context.contract !== undefined;
  if (!hasExplicitContract && !context.scanOptions) return undefined;
  return {
    ...(hasExplicitContract ? { contract: context.contract } : {}),
    ...context.scanOptions,
  };
}

/**
 * Checks a simulator's optional `tutorAnnotation` against the active exam contract and syllabus
 * off-limits rules (#212).
 */
export function checkTutorAnnotationScope(
  tutorAnnotation: string | null | undefined,
  context: Pick<NewViewContext, 'syllabusRules' | 'contract' | 'scanOptions'> = {},
  targetId = 'new_view'
): ViewProblem[] {
  if (!tutorAnnotation?.trim()) return [];
  return checkTextScope(
    [{ field: 'tutorAnnotation', text: tutorAnnotation, targetId }],
    context.syllabusRules,
    resolveScopeScanOptions(context)
  );
}

export function checkNewView(view: NewView, context: NewViewContext = {}): ViewProblem[] {
  return [
    ...checkOwnRules(view),
    ...checkViewBodyAnswers(view, context.openQuestions),
    ...checkTutorNote(view, context.openQuestions),
    ...checkLikeAuthoredWidget(view),
    ...checkScope(view, context.syllabusRules, resolveScopeScanOptions(context)),
    ...checkHeight(view),
  ];
}

const MAX_REASON_CHARS = 1500;

/** What the Tutor has to change, all of it at once, because it gets only one more try. */
export function describeViewProblems(problems: readonly ViewProblem[]): string {
  let reason = 'The Learner has not seen this view. Fix all of this and send the whole view again:';
  let left = problems.length;
  for (const problem of problems) {
    const line = `\n- ${problem.message}`;
    const more = `\n(${left} more)`;
    if (reason.length + line.length + more.length > MAX_REASON_CHARS) return reason + more;
    reason += line;
    left -= 1;
  }
  return reason;
}

/** Its message is the reason for the retry, so it works as the error of a failed tool call. */
export class NewViewRefusedError extends Error {
  readonly problems: readonly ViewProblem[];

  constructor(problems: readonly ViewProblem[]) {
    super(describeViewProblems(problems));
    this.name = 'NewViewRefusedError';
    this.problems = problems;
  }
}

/** Throws when a new view may not be shown. Call it before the view is compiled or saved. */
export function assertNewViewMayBeShown(view: NewView, context?: NewViewContext): void {
  const problems = checkNewView(view, context);
  if (problems.length > 0) throw new NewViewRefusedError(problems);
}
