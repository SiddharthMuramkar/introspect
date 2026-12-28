import { SIMULATION_ARCHETYPE_TABLES } from '@/lib/a2ui/simulations';
import type { SimulatorAsset } from './another-way-simulators';
import { rightOptionIds, solvedFiles } from './view-authored-checks';
import type { NewView, ViewProblem } from './view-checks';
import { drawnParts } from './view-diagram-checks';

/**
 * What stands on the page once a new view is open (#167). The introduction is written from this, and
 * every text that the Tutor puts next to or into the view is checked against it: it may name only
 * what is there, and it may not give away the answer to an open question.
 */

type ControlPart =
  | 'choices'
  | 'decisions'
  | 'options'
  | 'boxes'
  | 'arrows'
  | 'files'
  | 'events'
  | 'setup'
  | 'run'
  | 'limit';

export interface OpenQuestion {
  /** The question and everything that the Learner reads with it. */
  prompt: string;
  right: readonly string[];
  wrong: readonly string[];
}

export interface FinishedView {
  kind: NewView['kind'] | 'simulation_lab';
  title: string;
  parts: ReadonlySet<ControlPart>;
  /** The buttons as they are labelled on the page. */
  buttons: readonly string[];
  /** The other labels that the Learner can press, choose or read. */
  labels: readonly string[];
  decisions: number;
  /** Questions that the view asks. They are open when it opens. */
  questions: readonly OpenQuestion[];
  /** Lines that only the solved files have. */
  solution: readonly string[];
}

export type ShownView = NewView | { kind: 'simulation_lab'; asset: SimulatorAsset };

const NO_ANSWERS = { decisions: 0, questions: [], solution: [] } as const;

export function describeFinishedView(view: ShownView): FinishedView {
  switch (view.kind) {
    case 'scenario_walkthrough': {
      const { title, stages } = view.input;
      return {
        kind: view.kind,
        title,
        parts: new Set(['choices', 'decisions']),
        buttons: ['Choose', 'Discuss trade-offs with Tutor', 'Start over'],
        labels: stages.flatMap((stage) => [
          ...(stage.title ? [stage.title] : []),
          ...stage.choices.map((choice) => choice.label),
        ]),
        decisions: stages.length,
        questions: stages.map((stage) => {
          const labels = (isRight: boolean) =>
            stage.choices
              .filter((choice) => (choice.choiceId === stage.rightChoiceId) === isRight)
              .map((choice) => choice.label);
          return {
            prompt: [stage.title, stage.contextNote, stage.promptMarkdown ?? stage.prompt].join(' '),
            right: labels(true),
            wrong: labels(false),
          };
        }),
        solution: [],
      };
    }
    case 'architecture_diagram': {
      const { boxes, arrows } = drawnParts(view.input);
      return {
        ...NO_ANSWERS,
        kind: view.kind,
        title: view.input.title,
        parts: new Set(['boxes', 'arrows']),
        buttons: ['Ask about this'],
        labels: [...boxes, ...arrows].map((part) => part.label),
      };
    }
    case 'config_inspector': {
      const { title, tabs } = view.input;
      const solved = solvedFiles(view.input);
      const opening = new Set(tabs.flatMap((tab) => tab.content.split('\n').map((l) => l.trim())));
      return {
        ...NO_ANSWERS,
        kind: view.kind,
        title,
        parts: new Set(['files', 'limit']),
        buttons: [
          'Check my work',
          'Copy',
          'Reset',
          'Ask Tutor about this file',
          ...(Object.keys(solved).length > 0 ? ['Reference diff'] : []),
        ],
        labels: tabs.flatMap((tab) => [tab.label, tab.path ?? '', tab.content, 'Notes']),
        solution: Object.values(solved)
          .flatMap((content) => content.split('\n').map((line) => line.trim()))
          .filter((line) => line.length >= 12 && !opening.has(line)),
      };
    }
    case 'concept_check': {
      const { input } = view;
      const right = new Set(rightOptionIds(input));
      const labels = (isRight: boolean) =>
        input.options.filter((o) => right.has(o.id) === isRight).map((option) => option.label);
      return {
        ...NO_ANSWERS,
        kind: view.kind,
        title: '',
        parts: new Set(['options']),
        buttons: ['Check answer', 'Show the answer', 'Discuss with tutor'],
        labels: [...input.options.map((option) => option.label), input.codeSnippet ?? ''],
        questions: [
          {
            prompt: `${input.prompt} ${input.codeSnippet ?? ''}`,
            right: labels(true),
            wrong: labels(false),
          },
        ],
      };
    }
    case 'simulation_lab': {
      const { archetype, title } = view.asset;
      if (archetype === 'hook_lifecycle') {
        return {
          ...NO_ANSWERS,
          kind: view.kind,
          title,
          parts: new Set(['setup', 'run', 'limit']),
          buttons: ['Check rules', 'Reset', 'Review with tutor'],
          labels: HOOK_LAB_LABELS,
        };
      }
      const states = Object.values(SIMULATION_ARCHETYPE_TABLES[archetype].states);
      return {
        ...NO_ANSWERS,
        kind: view.kind,
        title,
        parts: new Set(['events', 'run']),
        buttons: ['Run event', 'Reset', 'Review with tutor'],
        labels: [
          'What happens next?',
          'Notes',
          ...states.flatMap((state) => [state.label, ...state.transitions.map((t) => t.label)]),
        ],
      };
    }
  }
}

/** The hook simulator has a setup instead of events. */
const HOOK_LAB_LABELS = [
  'Verify the customer first',
  'Clean up order data',
  'When a refund is over $',
  'Deny and escalate',
  'Allow with warning',
  'Prompt only',
  'Send with the handoff',
  'Customer ID',
  'Root cause',
  'Refund amount',
  'Recommended action',
  'Refund request',
  'Customer check',
  'Order data',
  'Refund over the limit',
  'Handoff to a person',
  'Notes',
];

// ----------------------------------------------------------------------------
// Names only what is there
// ----------------------------------------------------------------------------

const ALL_BUTTONS = [
  'Choose',
  'Discuss trade-offs with Tutor',
  'Start over',
  'Ask about this',
  'Check my work',
  'Copy',
  'Reset',
  'Reference diff',
  'Ask Tutor about this file',
  'Check answer',
  'Show the answer',
  'Discuss with tutor',
  'Run event',
  'Check rules',
  'Review with tutor',
  'Next',
  'Submit',
  'Play',
  'Pause',
  'Run',
  'Start',
  'Continue',
];

/** Words for a part of a view, and the parts that make them true. No part: nothing in any view has it. */
const PART_WORDS: ReadonlyArray<{ word: RegExp; needs: readonly ControlPart[] }> = [
  { word: /\bDecisions?\s+\d\b|\b(?:first|second|both|two)\s+decisions?\b/i, needs: ['decisions'] },
  {
    word: /\b(?:pick|choose|select|compare|weigh)\b[^.?!]{0,30}\b(?:options?|choices?|answers?)\b/i,
    needs: ['choices', 'options'],
  },
  { word: /(?<!\b(?:text|check)[- ]?)\bbox(?:es)?\b/i, needs: ['boxes'] },
  { word: /\barrows?\b/i, needs: ['arrows'] },
  { word: /\b(?:tabs?|the editor)\b/i, needs: ['files'] },
  { word: /\b(?:edit|fix|repair|rewrite)\s+(?:\w+\s+){0,2}files?\b/i, needs: ['files'] },
  { word: /\b(?:run|pick|choose|step through)\b[^.?!]{0,25}\bevents?\b/i, needs: ['events'] },
  {
    word: /\b(?:run|play|replay|start)\s+(?:it|this|the\s+(?:simulat\w+|loop|lab|demo|view))\b/i,
    needs: ['run'],
  },
  { word: /\b(?:checkbox(?:es)?|switch(?:es)? (?:on|off)|(?:change|finish|touch) the setup)\b/i, needs: ['setup'] },
  {
    word: /\b(?:set|raise|lower|increase|reduce|change|adjust)\s+(?:\w+\s+){0,3}(?:cap|limit|threshold|maximum|max\w*)\b/i,
    needs: ['limit'],
  },
  {
    word: /\b(?:run|try)\b[^.?!]*\b(?:low|high|small|large|different|other|lower|higher|smaller|bigger)\s+(?:\w+\s+)?(?:cap|limit|threshold|maximum)\b/i,
    needs: ['limit'],
  },
  {
    word: /\b(?:sliders?|dials?|knobs?|drop-?downs?|toggles?|drag|zoom|legend|animation|video|flowchart)\b/i,
    needs: [],
  },
];

const KIND_WORDS: ReadonlyArray<{ word: RegExp; kind: FinishedView['kind'] }> = [
  { word: /\bsimulat(?:or|ion)\b|\b(?:the|this) lab\b(?=\s*[.,;:!?]|\s+(?:below|above|here|shows|lets))/i, kind: 'simulation_lab' },
  { word: /\bdiagram\b/i, kind: 'architecture_diagram' },
  { word: /\bwalkthrough\b/i, kind: 'scenario_walkthrough' },
  { word: /\bquick check\b|\bcheck (?:below|above|your answer(?! with))\b/i, kind: 'concept_check' },
];

const PRESS = String.raw`(?:click|press|tap|hit|select|choose|pick|open|run)`;
const PRESSED_NAME_RE = new RegExp(
  String.raw`\b${PRESS}\s+(?:on\s+)?(?:the\s+)?(?:\*\*([^*]+)\*\*|“([^”]+)”|"([^"]+)")`,
  'gi'
);
const PLACE_RE =
  /\b(?:options?|choices?|answers?)\s+(?:[A-F]\b|\d\b)|\b(?:first|second|third|fourth|last|top|bottom)\s+(?:option|choice|answer)\b/;

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[`*_“”"'’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function namesWhatIsNotThere(text: string, view: FinishedView): string[] {
  const missing: string[] = [];
  const known = [...view.buttons, ...view.labels, view.title].map(plain);

  for (const match of text.matchAll(PRESSED_NAME_RE)) {
    const name = match[1] ?? match[2] ?? match[3];
    if (!known.some((label) => label.includes(plain(name).replace(/[.,!?]$/, '')))) missing.push(name);
  }
  // A label of the view may itself hold a word like "limit", so take those out first.
  const own = [...view.labels, view.title, ...view.buttons]
    .filter((label) => label.length >= 4)
    .sort((a, b) => b.length - a.length);
  let rest = text.replace(/[`*]/g, '');
  for (const label of own) rest = rest.replaceAll(label.replace(/[`*]/g, ''), ' … ');

  for (const button of ALL_BUTTONS) {
    if (view.buttons.includes(button)) continue;
    const pattern = button.includes(' ')
      ? String.raw`\b${escaped(button)}\b`
      : String.raw`\b(?:[Cc]lick|[Pp]ress|[Tt]ap|[Hh]it)\s+(?:on\s+)?(?:the\s+)?${button}\b`;
    if (new RegExp(pattern).test(rest)) missing.push(button);
  }
  for (const { word, needs } of PART_WORDS) {
    const found = rest.match(word);
    if (found && !needs.some((part) => view.parts.has(part))) missing.push(found[0]);
  }
  for (const { word, kind } of KIND_WORDS) {
    const found = rest.match(word);
    if (found && kind !== view.kind) missing.push(found[0]);
  }
  for (const [, number] of rest.matchAll(/\bDecision\s+(\d+)\b/g)) {
    if (view.decisions > 0 && Number(number) > view.decisions) missing.push(`Decision ${number}`);
  }
  const second = rest.match(/\b(?:second|both|two)\s+decisions?\b/i);
  if (second && view.decisions === 1) missing.push(second[0]);
  return [...new Set(missing)];
}

// ----------------------------------------------------------------------------
// Gives no answer away
// ----------------------------------------------------------------------------

const COMMON_WORDS = new Set(
  'the and for with that this from into its it are was were has have had not but only each every one two all any can will would should when then than them they their there what which who how why you your use uses used using let lets make makes after before while about over under out off per also still just more most less same other another so if or as at by to of in on is be an a do does'.split(
    ' '
  )
);

/** Words with some meaning, cut to a stem so that "returns" and "return" match. */
const meaningful = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[a-z0-9_]{3,}|\d+/g) ?? [])
      .filter((word) => !COMMON_WORDS.has(word))
      .map((word) => (word.length > 4 ? word.replace(/(?:ing|ed|es|s|e)$/, '') : word))
  );

const VERDICT_RE =
  /\b(?:wrong|avoid|don't|do not|never|fails?|mistake|trap|not enough|won't|doesn't (?:work|help|fix|solve))\b/gi;
const NAMED_ANSWER_RE =
  /\b(?:right|correct|best|safest)\s+(?:choice|answer|option|pick)\s+(?:is|here|would|:)/i;
const RISK_RE = /\b(?:low|moderate|medium|high)(?:er|est)?[- ]risk\b/i;

/** How much of what sets one option apart from the others a text says, from 0 to 1. */
function coverage(text: ReadonlySet<string>, option: string, rest: ReadonlySet<string>): number {
  const own = [...meaningful(option)].filter((word) => !rest.has(word));
  if (own.length < 2) return 0;
  return own.filter((word) => text.has(word)).length / own.length;
}

/** Tuned on the authored Lessons: none of their 304 openers and tasks reaches it for its own widget. */
const SAYS_THE_OPTION = 0.6;
const REPEATS_THE_OPTION = 0.85;

function answersQuestion(text: string, question: OpenQuestion): boolean {
  const said = meaningful(text);
  const spoken = plain(text);
  const options = [...question.right, ...question.wrong];

  /** The share of the option's own words, or 1 when the text quotes it. */
  const states = (option: string) =>
    plain(option).length >= 8 && spoken.includes(plain(option))
      ? 1
      : coverage(
          said,
          option,
          meaningful([question.prompt, ...options.filter((other) => other !== option)].join(' '))
        );
  /** For options that differ in one word: how closely a text repeats all of it. */
  const repeatsIn = (words: ReadonlySet<string>) => (option: string) => {
    const own = [...meaningful(option)];
    return own.length < 3 ? 0 : own.filter((word) => words.has(word)).length / own.length;
  };
  const most = (labels: readonly string[], measure: (option: string) => number) =>
    Math.max(0, ...labels.map(measure));

  // A text that sets the options side by side doesn't tell which one is right.
  const statesRight = most(question.right, states) >= SAYS_THE_OPTION;
  const statesWrong = question.wrong.filter((option) => states(option) >= SAYS_THE_OPTION);
  if (statesRight) return statesWrong.length === 0;
  if (statesWrong.some((option) => hasVerdictOn(text, option))) return true;
  const repeated = most(question.right, repeatsIn(said));
  return (
    repeated >= REPEATS_THE_OPTION &&
    repeated > most(question.wrong, repeatsIn(said)) &&
    // The question itself may already say most of it.
    repeated > most(question.right, repeatsIn(meaningful(question.prompt)))
  );
}

/** Whether the text judges the option in words that aren't part of the option itself. */
function hasVerdictOn(text: string, option: string): boolean {
  const own = option.toLowerCase();
  return [...text.matchAll(VERDICT_RE)].some(([word]) => !own.includes(word.toLowerCase()));
}

/** True when `text` gives away the answer to any open question in `questions`. */
export function givesAnswerAwayToQuestions(
  text: string | undefined,
  questions: readonly OpenQuestion[],
  options?: { checkRiskAndNamedPhrases?: boolean }
): boolean {
  if (!text?.trim() || questions.length === 0) return false;
  if (
    options?.checkRiskAndNamedPhrases !== false &&
    (NAMED_ANSWER_RE.test(text) || RISK_RE.test(text))
  ) {
    return true;
  }
  return questions.some((question) => answersQuestion(text, question));
}

function givesAnswerAway(
  text: string,
  view: FinishedView,
  openQuestions: readonly OpenQuestion[]
): boolean {
  const questions = [...view.questions, ...openQuestions];
  if (questions.length > 0 && (NAMED_ANSWER_RE.test(text) || RISK_RE.test(text))) return true;
  const said = plain(text);
  if (view.solution.some((line) => said.includes(plain(line)))) return true;
  return questions.some((question) => answersQuestion(text, question));
}

/**
 * Checks one text that stands next to or in a new view: the introduction, or a text of the box "From
 * your tutor". `openQuestions` are the checks on the page that the Learner hasn't answered yet.
 */
export function checkViewText(
  text: string | undefined,
  view: FinishedView,
  where: string,
  openQuestions: readonly OpenQuestion[] = []
): ViewProblem[] {
  if (!text?.trim()) return [];
  const problems: ViewProblem[] = [];
  const missing = namesWhatIsNotThere(text, view);
  if (missing.length > 0) {
    problems.push({
      code: 'names_missing_control',
      message: `${where} names ${missing.map((name) => `"${name}"`).join(' and ')}, which this view doesn't have. ${controlSummary(view)}`,
    });
  }
  if (PLACE_RE.test(text)) {
    problems.push({
      code: 'names_a_position',
      message: `${where} names a choice by its letter or place. The page mixes the order, so say what the choice does.`,
    });
  }
  if (givesAnswerAway(text, view, openQuestions)) {
    problems.push({
      code: 'gives_answer_away',
      message: `${where} gives away the answer to a question that is still open. Say what to look at, not what to conclude.`,
    });
  }
  return problems;
}

const quotedList = (names: readonly string[]) => names.map((name) => `"${name}"`).join(', ');

function controlSummary(view: FinishedView): string {
  return `It has these buttons: ${quotedList(view.buttons)}.`;
}

const WHAT_IT_SHOWS: Readonly<Record<FinishedView['kind'], string>> = {
  scenario_walkthrough: 'It asks for a decision and shows what follows from it.',
  architecture_diagram: 'The Learner can press any box or arrow to read what it does.',
  config_inspector: 'The Learner edits the files and has the work checked.',
  concept_check: 'It asks one question and explains the answer afterwards.',
  simulation_lab: 'The Learner decides what happens and sees how the system reacts.',
};

/** What the Tutor needs to know about the finished view to introduce it. Says nothing of an answer. */
export function controlLines(view: FinishedView): string[] {
  return [
    ...(view.title ? [`Title: ${view.title}`] : []),
    WHAT_IT_SHOWS[view.kind],
    controlSummary(view),
    'Name nothing else that can be pressed, and leave every answer to the Learner.',
  ];
}

function plainIntroduction(view: FinishedView): string {
  switch (view.kind) {
    case 'scenario_walkthrough':
      return 'Here is the same idea as a decision. Pick what you would do, then click **Choose** to see what follows.';
    case 'architecture_diagram':
      return 'Here is the same idea as a picture. Follow the arrows, and press any box to read what it does.';
    case 'config_inspector':
      return 'Here is the same idea as a file to repair. Make your change, then click **Check my work**.';
    case 'concept_check':
      return 'Here is the same idea as a question. Pick your answer, then click **Check answer**.';
    case 'simulation_lab':
      return view.parts.has('setup')
        ? 'Here is the same idea as something to try. Change one rule, then click **Check rules** to see the effect.'
        : 'Here is the same idea as something to try. Choose what happens next, then click **Run event**.';
  }
}

/** The Tutor's introduction when it is true to the finished view, or else a plain one that is. */
export function introductionToShow(
  written: string,
  view: FinishedView,
  openQuestions: readonly OpenQuestion[] = []
): string {
  const isFit =
    written.trim() !== '' &&
    checkViewText(written, view, 'The introduction', openQuestions).length === 0;
  return isFit ? written : plainIntroduction(view);
}

/**
 * Checks an introduction when one turn opened one or more views.
 * For a single view this is identical to `introductionToShow`. When a multi-widget turn opens
 * multiple views together, a mentioned button/part/kind is valid if ANY opened view has it,
 * while open-question answer leaks and choice-position rules remain enforced across ALL views.
 */
export function introductionToShowForViews(
  written: string,
  views: readonly FinishedView[],
  openQuestions: readonly OpenQuestion[] = []
): string {
  const primary = views[views.length - 1];
  if (!primary) return written;
  if (views.length === 1) {
    return introductionToShow(written, primary, openQuestions);
  }
  if (!written.trim()) return plainIntroduction(primary);
  if (PLACE_RE.test(written)) return plainIntroduction(primary);

  const allQuestions: OpenQuestion[] = [
    ...views.flatMap((v) => v.questions),
    ...openQuestions,
  ];
  const allSolutions = views.flatMap((v) => v.solution);
  const said = plain(written);
  if (
    givesAnswerAwayToQuestions(written, allQuestions) ||
    allSolutions.some((line) => said.includes(plain(line)))
  ) {
    return plainIntroduction(primary);
  }

  // Merge available buttons, labels, parts, kinds, and max decisions across all opened views.
  const allButtons = new Set(views.flatMap((v) => v.buttons));
  const allLabels = views.flatMap((v) => [...v.labels, v.title]);
  const allParts = new Set(views.flatMap((v) => [...v.parts]));
  const allKinds = new Set(views.map((v) => v.kind));
  const maxDecisions = Math.max(0, ...views.map((v) => v.decisions));

  const known = [...allButtons, ...allLabels].map(plain);
  for (const match of written.matchAll(PRESSED_NAME_RE)) {
    const name = match[1] ?? match[2] ?? match[3];
    if (!known.some((label) => label.includes(plain(name).replace(/[.,!?]$/, '')))) {
      return plainIntroduction(primary);
    }
  }
  const own = [...allLabels, ...allButtons]
    .filter((label) => label.length >= 4)
    .sort((a, b) => b.length - a.length);
  let rest = written.replace(/[`*]/g, '');
  for (const label of own) rest = rest.replaceAll(label.replace(/[`*]/g, ''), ' … ');

  for (const button of ALL_BUTTONS) {
    if (allButtons.has(button)) continue;
    const pattern = button.includes(' ')
      ? String.raw`\b${escaped(button)}\b`
      : String.raw`\b(?:[Cc]lick|[Pp]ress|[Tt]ap|[Hh]it)\s+(?:on\s+)?(?:the\s+)?${button}\b`;
    if (new RegExp(pattern).test(rest)) return plainIntroduction(primary);
  }
  for (const { word, needs } of PART_WORDS) {
    const found = rest.match(word);
    if (found && !needs.some((part) => allParts.has(part))) return plainIntroduction(primary);
  }
  for (const { word, kind } of KIND_WORDS) {
    const found = rest.match(word);
    if (found && !allKinds.has(kind)) return plainIntroduction(primary);
  }
  for (const [, number] of rest.matchAll(/\bDecision\s+(\d+)\b/g)) {
    if (maxDecisions > 0 && Number(number) > maxDecisions) return plainIntroduction(primary);
  }
  const second = rest.match(/\b(?:second|both|two)\s+decisions?\b/i);
  if (second && maxDecisions === 1) return plainIntroduction(primary);

  return written;
}
