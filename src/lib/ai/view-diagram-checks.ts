import { VALID_HOOK_LIFECYCLE_EVENTS } from '@/lib/a2ui/config-inspector';
import type { ArchitectureLayout } from '@/lib/contracts';
import type { TutorNoteTexts, ViewProblem } from './view-checks';
import { ARROW_TAG_MEANINGS, BOX_TAG_MEANINGS, type BoxTag } from './view-tags';

export interface NewDiagramBox {
  id: string;
  label: string;
  role: string;
  detail?: string;
}

export interface NewDiagramArrow {
  id?: string;
  from: string;
  to: string;
  label: string;
  kind: string;
}

export interface NewDiagram extends TutorNoteTexts {
  title: string;
  subtitle?: string;
  layout?: ArchitectureLayout;
  nodes?: NewDiagramBox[];
  edges?: NewDiagramArrow[];
  participants?: NewDiagramBox[];
  messages?: NewDiagramArrow[];
}

/** The boxes and arrows that the page will draw. Same choice as `compileArchitectureDiagramSurface`. */
export function drawnParts(input: NewDiagram): { boxes: NewDiagramBox[]; arrows: NewDiagramArrow[] } {
  const nodes = input.nodes ?? [];
  const edges = input.edges ?? [];
  if (input.layout !== 'sequence') return { boxes: nodes, arrows: edges };
  const participants = input.participants ?? [];
  const messages = input.messages ?? [];
  return {
    boxes: participants.length >= 2 ? participants : nodes,
    arrows: messages.length > 0 ? messages : edges,
  };
}

const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(' and ');

// ----------------------------------------------------------------------------
// Does the tag fit the box? Only what a label makes plain. Anything unclear passes.
// ----------------------------------------------------------------------------

/** "Read file" and "notify_manager" do something, so they are neither a file nor a person. "Message history" is a thing. */
const ACTION_RE =
  /^(?:read|write|edit|open|save|search|load|update|get|fetch|find|create|delete|list|append|notify|ask|page|alert|email|message|call|contact|assign|escalate|route|send|check|look\s?up)[\s_](?!(?:history|logs?|records?|notes)\b)/i;
const FILE_NAME_RE = /\.(?:json|jsonl|md|ya?ml|toml|csv|txt|pdf|env|ts|js|py|sh)\b/i;
const STORED_THING_RE =
  /\b(?:files?|settings|folder|transcript|history|document|spreadsheet|records?|notes|logs?)$/i;
const RULE_RE =
  /\b(?:rules?|limits?|polic(?:y|ies)|checks?|gate|allow|deny|permissions?|settings|schema|claude\.md|review\.md)\b/i;
const CLAUDE_RE = /^(?:the\s+)?claude(?:\s+(?:code|model|opus|sonnet|haiku|session))?(?:\s*\(.*\))?$/i;
const PERSON_RE =
  /\b(?:person|people|specialist|manager|lead|reviewer|engineer|analyst|owner|operator|supervisor|developer|team|clerk|editor|nurse|doctor|lawyer|auditor|director)$/i;
const PROGRAM_RE = /\b(?:server|api|database|script|hook|tool|subagent|model|harness|program)\b/i;
const SAID_RE = /\b(?:request|question|answer|reply|response|message|prompt)\b/i;
const HOOK_EVENTS_RE = new RegExp(
  // One-word events such as "Stop" are ordinary words too, so they need the word "hook" next to them.
  `\\bhooks?\\b|\\b(?:${[...VALID_HOOK_LIFECYCLE_EVENTS].filter((e) => /[a-z][A-Z]/.test(e)).join('|')})\\b`,
  'i'
);

function tagFits(box: NewDiagramBox, tag: BoxTag, isMcpDiagram: boolean): boolean {
  const label = box.label.trim();
  const isAction = ACTION_RE.test(label);
  const isStored = !isAction && (FILE_NAME_RE.test(label) || STORED_THING_RE.test(label));
  const isPerson = !isAction && PERSON_RE.test(label);
  const isClaude = CLAUDE_RE.test(label);

  // In a diagram about MCP the page swaps these words for its own tags, whatever the role says.
  if (
    isMcpDiagram &&
    (tag === 'user' || tag === 'human') &&
    /\b(?:prompts?|resources?|client|host)\b/i.test(`${box.id} ${label}`)
  ) {
    return false;
  }

  switch (tag) {
    case 'user':
      return !isStored && !isClaude && (!PROGRAM_RE.test(label) || isPerson || SAID_RE.test(label));
    case 'human':
      return isPerson || (!isStored && !isClaude && !PROGRAM_RE.test(label));
    case 'agent':
      return !isStored;
    case 'hook':
      return HOOK_EVENTS_RE.test(`${label} ${box.detail ?? ''}`);
    case 'tool':
      return !isStored && !isClaude && !isPerson;
    case 'policy':
      return !isClaude && !isPerson && (!isStored || RULE_RE.test(label));
  }
}

const isBoxTag = (role: string): role is BoxTag => Object.hasOwn(BOX_TAG_MEANINGS, role);

function checkBoxes(boxes: readonly NewDiagramBox[]): ViewProblem[] {
  const isMcpDiagram = boxes.some((box) => /\bmcp\b/i.test(`${box.id} ${box.label}`));
  return boxes.flatMap((box): ViewProblem[] => {
    if (!isBoxTag(box.role)) {
      return [
        {
          code: 'box_tag_missing',
          message: `The box "${box.label}" has no tag that exists. Give it the role that fits. If none fits, don't draw the box: name the thing on an arrow.`,
        },
      ];
    }
    if (tagFits(box, box.role, isMcpDiagram)) return [];
    return [
      {
        code: 'box_tag_wrong',
        message: `The box "${box.label}" is tagged ${box.role}, which means ${BOX_TAG_MEANINGS[box.role]} Pick the tag that fits, or don't draw the box and name the thing on an arrow.`,
      },
    ];
  });
}

// ----------------------------------------------------------------------------
// Can the arrows be followed?
// ----------------------------------------------------------------------------

/** Words that only repeat that there is an arrow. */
const EMPTY_ARROW_LABEL_RE =
  /^(?:(?:sends?|calls?|returns?|passes|uses|goes(?: to)?|next|then|flow|data|allow|deny|normalize|escalate|step\s*\d*|arrow|edge|link|\d+)[.:]?|[^\p{L}\p{N}]*)$/iu;

function checkArrows(
  boxes: readonly NewDiagramBox[],
  arrows: readonly NewDiagramArrow[]
): ViewProblem[] {
  const problems: ViewProblem[] = [];
  const labelOf = new Map(boxes.map((box) => [box.id, box.label]));
  const nameOf = (arrow: NewDiagramArrow) =>
    `The arrow from "${labelOf.get(arrow.from) ?? arrow.from}" to "${labelOf.get(arrow.to) ?? arrow.to}"`;

  for (const arrow of arrows) {
    if (!labelOf.has(arrow.from) || !labelOf.has(arrow.to)) {
      problems.push({
        code: 'arrow_to_nowhere',
        message: `${nameOf(arrow)} starts or ends at a box that isn't drawn.`,
      });
      continue;
    }
    if (arrow.from === arrow.to) {
      problems.push({
        code: 'arrow_to_itself',
        message: `${nameOf(arrow)} leads back to the same box. Every arrow goes from one box to another.`,
      });
    }
    if (!Object.hasOwn(ARROW_TAG_MEANINGS, arrow.kind)) {
      problems.push({
        code: 'arrow_tag_missing',
        message: `${nameOf(arrow)} has no tag that exists. Give it the kind that fits.`,
      });
    }
    if (EMPTY_ARROW_LABEL_RE.test(arrow.label.trim())) {
      problems.push({
        code: 'arrow_says_nothing',
        message: `${nameOf(arrow)} doesn't say what is sent. Name it in the label, such as "Sends order id 41".`,
      });
    }
  }
  return problems;
}

function offThePath(names: readonly string[]): ViewProblem[] {
  if (names.length === 0) return [];
  return [
    {
      code: 'box_off_the_path',
      message: `${quoted(names)} can't be reached by following the arrows from the start to an end. Connect it or leave it out.`,
    },
  ];
}

/** Every box that `from` leads to, `from` itself included. */
function reach(from: readonly string[], next: ReadonlyMap<string, readonly string[]>): Set<string> {
  const seen = new Set(from);
  for (const id of seen) for (const to of next.get(id) ?? []) seen.add(to);
  return seen;
}

function checkGraphPath(
  boxes: readonly NewDiagramBox[],
  arrows: readonly NewDiagramArrow[]
): ViewProblem[] {
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const { from, to } of arrows) {
    outgoing.set(from, [...(outgoing.get(from) ?? []), to]);
    incoming.set(to, [...(incoming.get(to) ?? []), from]);
  }
  const starts = boxes.filter((box) => outgoing.has(box.id) && !incoming.has(box.id));
  const ends = boxes.filter((box) => incoming.has(box.id) && !outgoing.has(box.id));
  if (starts.length === 0) {
    return [
      {
        code: 'no_start',
        message:
          'The arrows have no start: every box has an arrow leading to it. Begin with a box that only sends. If something comes back at the end, draw it as its own box, such as "Final answer".',
      },
    ];
  }
  if (ends.length === 0) {
    return [
      {
        code: 'no_end',
        message:
          'The arrows never end: every box sends something on. Finish at a box that only receives, such as "Final answer".',
      },
    ];
  }
  const fromStart = reach(starts.map((box) => box.id), outgoing);
  const toEnd = reach(ends.map((box) => box.id), incoming);
  return offThePath(
    boxes.filter((box) => !fromStart.has(box.id) || !toEnd.has(box.id)).map((box) => box.label)
  );
}

/** A sequence is read top to bottom, so nobody sends anything before something reached them. */
function checkSequencePath(
  boxes: readonly NewDiagramBox[],
  arrows: readonly NewDiagramArrow[]
): ViewProblem[] {
  const reached = new Set([arrows[0].from]);
  const tooEarly = new Set<string>();
  for (const { from, to } of arrows) {
    if (!reached.has(from)) tooEarly.add(from);
    reached.add(to);
  }
  return offThePath(
    boxes.filter((box) => !reached.has(box.id) || tooEarly.has(box.id)).map((box) => box.label)
  );
}

export function checkDiagram(input: NewDiagram): ViewProblem[] {
  const { boxes, arrows } = drawnParts(input);
  const problems = [...checkBoxes(boxes), ...checkArrows(boxes, arrows)];
  const ids = new Set(boxes.map((box) => box.id));
  const usable = arrows.filter((a) => a.from !== a.to && ids.has(a.from) && ids.has(a.to));
  if (usable.length === 0) {
    return [
      ...problems,
      { code: 'no_arrows', message: 'No arrow leads from one box to another. Show who sends what to whom.' },
    ];
  }
  const checkPath = input.layout === 'sequence' ? checkSequencePath : checkGraphPath;
  return [...problems, ...checkPath(boxes, usable)];
}
