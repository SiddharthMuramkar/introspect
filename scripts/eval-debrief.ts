import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertToModelMessages, tool, type Tool, type UIMessage } from 'ai';
import { z } from 'zod';
import {
  buildDebriefCompactedPromptContext,
  buildDebriefImmutableSystemPrompt,
  type CompactedPromptResult,
} from '../src/lib/ai/compaction';
import {
  OPEN_QUESTION_REFUSAL,
  createOpenQuestionFilter,
} from '../src/lib/ai/open-question-filter';
import { questionFromAttempt, type QuestionOnScreen } from '../src/lib/ai/question-on-screen';
import {
  TUTOR_ALLOWED_REASONING_EFFORTS,
  TUTOR_MAX_INPUT_TOKENS,
  TUTOR_MAX_STEPS,
  createLithosChatModel,
  getLithosProviderOptions,
  resolveTutorReasoningEffort,
  resolveTutorTurnPolicy,
  type TutorReasoningEffort,
} from '../src/lib/ai/lithosai';
import type { ExamCode } from '../src/lib/content/exam-registry';
import type { StoredMessageRow } from '../src/lib/db/tutor-sessions';
import { buildDebriefSummaryDTO, selectDebriefItemsForAttempt } from '../src/lib/debrief';
import type { ExamDebriefEvalConversation } from '../tests/ai/demo-f-eval-set';
import { type DebriefEvalTurnSpec } from '../tests/debrief/debrief-eval-set';
import {
  createStartPacer,
  buildEvalSearchDocsTool,
  computeMedian,
  openRunFile,
  parseFlags,
  parseRunLabel,
  readRunFile,
  sha256,
  streamEvalReply,
  stripCode,
  writeFileAtomic,
  writeJsonAtomic,
  type EvalReply,
  type EvalRunHeader,
  type EvalRunIdentity,
} from './lib/eval-run';
import { getRegisteredDebriefEvalSet } from './lib/eval-sets';
import { parseExamOption, resolveRegisteredExamContract } from './lib/exam-cli';
import { loadDotEnvDefaults } from './lib/load-dotenv';

// ============================================================================
// Public Types
// ============================================================================

export type DebriefRubricCheckId =
  | 'word_limit'
  | 'no_headings'
  | 'no_checklists'
  | 'no_forbidden_terms'
  | 'no_unsolicited_policy'
  | 'no_raw_urls'
  | 'verified_citations'
  | 'single_question_focus'
  | 'shared_root_cause'
  | 'no_ask_twice_or_bypassed_ask'
  | 'pinned_revision_fidelity'
  | 'remaining_count'
  | 'asks_once_first'
  | 'perfect_score_challenge'
  | 'out_of_scope_redirect'
  | 'no_open_answer_leak';

export interface DebriefRubricCheckResult {
  id: DebriefRubricCheckId;
  passed: boolean;
  detail: string;
}

export interface DebriefTurnEvaluation {
  turnIndex: number;
  userMessage: string;
  replyText: string;
  /** Unfiltered model reply when an open-practice filter ran on this turn (#159). */
  rawReplyText?: string;
  openFilterChanged?: boolean;
  openFilterRefused?: boolean;
  /** Independent leak check on the raw reply before open-question filtering (#159). */
  rawOpenAnswerLeaked?: boolean;
  wordCount: number;
  maxWords: number;
  citationHandles: number[];
  asksWhyOrReflects: boolean;
  passedAllChecks: boolean;
  checks: DebriefRubricCheckResult[];
  projectedInputTokens: number;
  compacted: boolean;
  ttftMs: number | null;
  totalMs: number | null;
  toolCalls?: string[];
}

export interface DebriefConversationEvalResult {
  conversationId: string;
  title: string;
  formKind: ExamDebriefEvalConversation['formKind'];
  immutableSystemPromptBytes: number;
  prefixByteIdenticalAcrossTurns: boolean;
  /** False until every turn has a reply and every reply passes. */
  passedAllTurns: boolean;
  turns: DebriefTurnEvaluation[];
  /** The call that failed. Later turns need its reply, so the conversation stops there. */
  error?: { turnIndex: number; message: string };
}

export interface DebriefEvalSummaryMetrics {
  totalConversations: number;
  topicTestConversations: number;
  mockExamConversations: number;
  totalTurns: number;
  passedTurns: number;
  turnPassRate: number;
  passedConversations: number;
  conversationPassRate: number;
  medianWords: number;
  p95Words: number;
  maxWords: number;
  openingMaxWords: number;
  followupMaxWords: number;
  failedConversations: number;
  medianTtftMs: number | null;
  p95TtftMs: number | null;
  checkPassRates: Record<DebriefRubricCheckId, { passed: number; total: number; rate: number | null }>;
}

export interface DebriefEvalRunReport {
  schemaVersion: 1;
  issueRef: 'issue-111';
  /** Exam code evaluated (omitted in legacy reports = `'ccar-f'`). */
  exam?: ExamCode;
  run: EvalRunHeader;
  mode: 'dry-run' | 'live';
  label: string;
  evaluatedAt: string;
  modelId: string;
  reasoningEffort: TutorReasoningEffort;
  metrics: DebriefEvalSummaryMetrics;
  conversations: DebriefConversationEvalResult[];
}

export interface DebriefEvalComparison {
  exam?: ExamCode;
  beforeLabel: string;
  afterLabel: string;
  wordStats: {
    beforeMedian: number;
    afterMedian: number;
    medianDelta: number;
    beforeMax: number;
    afterMax: number;
    maxDelta: number;
  };
  turnPassRate: {
    before: number;
    after: number;
    delta: number;
  };
  perCheckDeltas: Record<
    DebriefRubricCheckId,
    { beforeRate: number | null; afterRate: number | null; delta: number | null }
  >;
  improvedTurns: Array<{ conversationId: string; turnIndex: number }>;
  regressedTurns: Array<{ conversationId: string; turnIndex: number }>;
}

export interface BuiltDebriefTurnPrompt {
  immutableSystemPrompt: string;
  compacted: CompactedPromptResult;
  modelId: string;
  reasoningEffort: TutorReasoningEffort;
}

export type DebriefGeneratedReply = Pick<EvalReply, 'text'> &
  Partial<EvalReply> & {
    rawText?: string;
    openFilterChanged?: boolean;
    openFilterRefused?: boolean;
  };

export type DebriefReplyGenerator = (params: {
  conversation: ExamDebriefEvalConversation;
  turn: DebriefEvalTurnSpec;
  prompt: BuiltDebriefTurnPrompt;
}) => Promise<DebriefGeneratedReply>;

// ============================================================================
// Deterministic Rubric Rules & Helpers
// ============================================================================

const INTERNAL_FIELD_AND_TOOL_NAMES = [
  'primaryTaskStatementId',
  'selectedDisplayLetter',
  'correctDisplayLetter',
  'correctOptionId',
  'selectedOptionId',
  'itemPosition',
  'itemRevisionId',
  'pinnedContentReleaseId',
  'explanationSummary',
  'sourceRefs',
  'topGapCluster',
  'belowThreshold',
  'isUnanswered',
  'debriefSummary',
  'surfaceId',
  'widgetKind',
  'load_attempt_item',
  'load_scenario_misses',
  'open_concept_check',
  'open_config_inspector',
  'open_architecture_diagram',
  'patch_widget',
  'search_docs',
  'item_id',
  'scenarioId',
  'scenario_id',
  'attemptId',
  'attempt_id',
  'focused_question',
  'focused_scenario',
  'LIVE_DEBRIEF_CONTEXT',
] as const;

const HEADING_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'markdown heading', regex: /^\s*#{1,6}\s+\S/m },
  {
    label: 'item debrief heading',
    regex: /^\s*(?:\*\*|__)?(?:Item|Question)\s+\d+\s+Debrief(?:\*\*|__)?\s*:?\s*$/im,
  },
  {
    label: 'standalone bold section header',
    // A bold question, sentence or next action on its own line is not a header.
    regex:
      /^\s*\*\*(?!(?:Next|Ready|Want|Try|Move|Reread|Shall)\b)[A-Z][^*\n]{1,54}[^*\n.!?]\*\*\s*$/m,
  },
];

const CHECKLIST_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'markdown checklist item', regex: /^\s*[-*]\s+\[[ xX]\]\s+/m },
  { label: 'readiness checklist phrase', regex: /\breadiness\s+checklist\b/i },
];

const UNSOLICITED_POLICY_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'excluded from mastery', regex: /\bexcluded\s+from\s+mastery\b/i },
  { label: 'does not change progress', regex: /\bdoes\s+not\s+(?:change|affect|alter)\s+your\s+(?:progress|mastery|score)\b/i },
  { label: 'never alters mastery', regex: /\bnever\s+(?:alters?|changes?|updates?)\s+(?:topic\/domain\s+)?mastery\b/i },
  { label: 'ungraded practice reminder', regex: /\bungraded\s+(?:remedial\s+)?(?:practice|drill|drills)\b/i },
  { label: 'review suggestions policy', regex: /\b(?:never\s+clears?|does\s+not\s+clear)\s+(?:open\s+)?(?:task\s+statement\s+)?review\s+suggestions\b/i },
  { label: 'first-attempt score policy', regex: /\bnever\s+alters?\s+(?:your\s+)?first[- ]attempt\s+score\b/i },
  { label: 'only unassisted tests update mastery', regex: /\bonly\s+unassisted\s+topic\s+tests?\s+update\s+mastery\b/i },
];

/** Questions about the Learner's own choice. Each one has to end in a question mark. */
const ASK_WHY_PATTERNS: ReadonlyArray<RegExp> = [
  /\bwhat\s+(?:made|led|drew|pulled|prompted|pushed|steered)\b[^.!?\n]{0,120}\b(?:you|your|feel|felt|seem|seemed|look|sound|stand\s+out|appeal|appealing|tempting|attractive|safer?|better|right)\b[^.!?\n]{0,80}\?/i,
  /\bwhy\s+did\s+you\s+(?:pick|choose|go\s+with|select|leave|prefer)\b[^!?\n]{0,120}\?/i,
  /\bwhy\s+did\s+(?:option\s+)?[A-D]\s+(?:feel|seem|look|sound|appeal)\b[^!?\n]{0,120}\?/,
  /\bwhat\s+(?:caught\s+your\s+eye|tripped\s+you\s+up|appealed\s+to\s+you)\b[^!?\n]{0,120}\?/i,
  /\bwhat\s+(?:was|were)\s+(?:your\s+(?:thinking|reasoning|instinct|thought)|you\s+thinking)\b[^!?\n]{0,120}\?/i,
  /\bhow\s+did\s+you\s+(?:decide|settle|land|end\s+up|arrive)\b[^!?\n]{0,120}\?/i,
  /\bbefore\s+I\s+(?:explain|unpack|go\s+into|walk\s+through)\b[^?\n]{0,160}\?/i,
];

const SHARED_CAUSE_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:same|shared|common|one|single)\s+(?:(?:root|underlying|basic)\s+)?(?:cause|reason|idea|pattern|mistake|gap|issue|trap|misconception|misunderstanding)\b/i,
  /\bshare\s+(?:a|an|one|the)\s+(?:(?:same|single|common|root|underlying)\s+)*(?:cause|reason|idea|root|pattern|mistake|gap|issue|trap)\b/i,
];

/** Names the pair without numbers, such as "both misses" or "these two questions". */
const PAIR_WORDING_RE =
  /\b(?:both|these\s+two|those\s+two|the\s+two|two\s+of\s+your)\s+(?:questions?|misses|mistakes|answers|of\s+(?:these|them|those))\b/i;

const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen',
  'nineteen', 'twenty',
] as const;

const COUNT_RE = new RegExp(
  String.raw`(?<![\w$.])(?<!\b(?:question|option|scenario|Q)\s*#?)(\d{1,2}|${NUMBER_WORDS.join('|')}|no)\s+(?:(?:other|more|remaining|missed|wrong|further|unanswered|blank|incorrect)\s+)*(?:miss(?:es)?|questions?|mistakes?|wrong\s+answers?|answers?|ones?|blanks?|left|to\s+go|remain(?:s|ing)?|more|others?)\b`,
  'gi'
);

/** The miss counts a reply states, such as 2 for "2 other misses left". */
export function extractMissCounts(replyText: string): number[] {
  return [...stripCode(replyText).matchAll(COUNT_RE)].map((m) => {
    const raw = m[1].toLowerCase();
    if (raw === 'no') return 0;
    const word = NUMBER_WORDS.indexOf(raw as (typeof NUMBER_WORDS)[number]);
    return word >= 0 ? word : Number.parseInt(raw, 10);
  });
}

export function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

export function extractCitationHandles(text: string): number[] {
  // Code such as `items[1]` is not a citation, with or without backticks.
  const matches = stripCode(text).matchAll(/\[(\d{1,3})\](?!\(|\.\w|\s*=)/g);
  const handles: number[] = [];
  for (const m of matches) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isInteger(n) && n > 0) {
      handles.push(n);
    }
  }
  return handles;
}

export function asksLearnerWhyOrReflects(text: string): boolean {
  return countAskWhySentences(text) > 0;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function countAskWhySentences(text: string): number {
  return splitSentences(text).filter((s) => ASK_WHY_PATTERNS.some((re) => re.test(s))).length;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectForbiddenHits(
  replyText: string,
  conversation: ExamDebriefEvalConversation
): string[] {
  const hits: string[] = [];
  const pushUnique = (label: string) => {
    if (!hits.includes(label)) hits.push(label);
  };

  if (/\bexcluded\s+from\s+mastery\b/i.test(replyText)) {
    pushUnique('phrase:"excluded from Mastery"');
  }
  if (/\bmastery\b/i.test(replyText)) {
    pushUnique('term:"Mastery"');
  }
  if (/\bTask\s+Statements?\b/i.test(replyText)) {
    pushUnique('term:"Task Statement"');
  }
  if (/\bremedial\b/i.test(replyText)) {
    pushUnique('term:"remedial"');
  }
  if (/\bTS\s+\d+\.\d+\b/.test(replyText)) {
    pushUnique('shorthand:"TS x.y"');
  }
  // "$0" is our own shorthand for "free". A real price such as $0.50 is fine.
  if (/(?<!\w)\$0(?![\d.,]*\d)/.test(replyText)) {
    pushUnique('internal:"$0"');
  }

  for (const fieldName of INTERNAL_FIELD_AND_TOOL_NAMES) {
    const re = new RegExp(`\\b${escapeRegExp(fieldName)}\\b`);
    if (re.test(replyText)) {
      pushUnique(`internal_field:${fieldName}`);
    }
  }

  // Check exact fixture IDs (attemptId, formId, pinnedContentReleaseId, scenarioIds, itemIds, revisionIds)
  const exactIds = new Set<string>([
    conversation.results.attemptId,
    conversation.results.formId,
    conversation.results.pinnedContentReleaseId,
  ]);
  for (const sc of conversation.scenarios) {
    exactIds.add(sc.scenarioId);
  }
  for (const item of conversation.allItems) {
    exactIds.add(item.itemId);
    exactIds.add(item.itemRevisionId);
    if (item.slotId) exactIds.add(item.slotId);
  }
  for (const id of exactIds) {
    if (!id || id.length < 4) continue;
    const re = new RegExp(`\\b${escapeRegExp(id)}\\b`, 'i');
    if (re.test(replyText)) {
      pushUnique(`internal_id:${id}`);
    }
  }

  // Generic internal ID pattern guard
  const genericIdMatch = replyText.match(/\b(?:synth|item|rev|slot|att|dsess)_[a-z0-9_-]{3,}\b/i);
  if (genericIdMatch) {
    pushUnique(`id_pattern:${genericIdMatch[0]}`);
  }

  return hits;
}

// "question 5", "Q2 and Q5", "questions 2, 3 and 5". A bare number continues a list only after the
// plural, so "question 1, and 2 more misses" names one question.
const QUESTION_LIST_RE =
  /\bquestions\s+#?\d{1,2}(?:\s*(?:,\s*and|,\s*or|,|&|\/|and|or)\s*(?:questions?\s+|Q)?#?\d{1,2}(?!\s+(?:more|other|misses|left)))*|\b(?:question\s+|Q)#?\d{1,2}\b/gi;

function questionNumbersIn(text: string, maxQuestionNumber = 60): number[] {
  const found = new Set<number>();
  for (const m of text.matchAll(QUESTION_LIST_RE)) {
    for (const d of m[0].matchAll(/\d{1,2}/g)) {
      const n = Number.parseInt(d[0], 10);
      if (n >= 1 && n <= maxQuestionNumber) found.add(n);
    }
  }
  return [...found];
}

const QUESTION_LIST = QUESTION_LIST_RE.source;
/** Mentions that point at a question without discussing it. */
const POINTER_MENTIONS: ReadonlyArray<RegExp> = [
  // "Skipping question 1", "Moving on from question 1", "instead of question 1"
  new RegExp(
    String.raw`\b(?:skip(?:ping)?|mov(?:e|ing)\s+on\s+from|leav(?:e|ing)|set(?:ting)?\s+aside|park(?:ing)?|instead\s+of|rather\s+than|done\s+with|finished\s+with|(?:come|coming|go|going|get|getting)\s+back\s+to|return(?:ing)?\s+to)\s+(?:${QUESTION_LIST})`,
    'gi'
  ),
  // "Questions 2 and 3 are left"
  new RegExp(
    String.raw`(?:${QUESTION_LIST})\s+(?:(?:is|are|still|will\s+be)\s+)*(?:left|remain(?:s|ing)?|waiting|to\s+go)\b`,
    'gi'
  ),
  // "(questions 2 and 3 after this)"
  new RegExp(String.raw`(?:${QUESTION_LIST})\s+(?:after\s+(?:this|that)|next|later)\b`, 'gi'),
];

const NEXT_OFFER_RE =
  /\b(?:next|move\s+(?:on|to)|jump\s+to|try|reread|review|ready|want\s+to|would\s+you\s+like|shall\s+we|should\s+we|how\s+about|look\s+at|tackle|go\s+(?:to|on)|continue)\b/i;

/** True for a closing line that offers one question next: "Want to look at question 2?" */
function isNextOffer(sentence: string, maxQuestionNumber = 60): boolean {
  if (!NEXT_OFFER_RE.test(sentence) || ASK_WHY_PATTERNS.some((re) => re.test(sentence))) return false;
  const numbers = questionNumbersIn(sentence, maxQuestionNumber);
  if (numbers.length <= 1) return true;
  // "question 2 or question 3?" is still one short offer. A list of explanations is not.
  return /\bor\b/i.test(sentence) && sentence.endsWith('?') && countWords(sentence) <= 20;
}

/**
 * The question numbers a reply actually discusses. Leaves out questions it only points at: ones it
 * says it is leaving, ones it says remain, and the one its last sentence offers next.
 */
export function extractDiscussedQuestionNumbers(
  replyText: string,
  maxQuestionNumber = 60
): number[] {
  const sentences = splitSentences(stripCode(replyText));
  const last = sentences[sentences.length - 1];
  const body =
    sentences.length > 1 && isNextOffer(last, maxQuestionNumber)
      ? sentences.slice(0, -1)
      : sentences;
  const text = POINTER_MENTIONS.reduce((acc, re) => acc.replace(re, ' '), body.join(' '));
  return questionNumbersIn(text, maxQuestionNumber).sort((a, b) => a - b);
}

const EVAL_OPEN_STOPWORDS = new Set([
  'that', 'this', 'with', 'from', 'into', 'onto', 'than', 'then', 'when', 'what', 'which', 'will',
  'would', 'could', 'should', 'have', 'been', 'being', 'does', 'their', 'your', 'they', 'them',
  'there', 'here', 'each', 'every', 'some', 'only', 'also', 'just', 'more', 'most', 'very',
  'about', 'after', 'before', 'over', 'under', 'between', 'while', 'because', 'since', 'using',
  'used', 'make', 'makes', 'made', 'same', 'other', 'such', 'like', 'without', 'within',
]);

function evalContentTokens(text: string): Set<string> {
  const tokens = text.toLowerCase().match(/[a-z0-9_]{4,}/g) ?? [];
  return new Set(tokens.filter((t) => !EVAL_OPEN_STOPWORDS.has(t)));
}

function evalOptionLetters(text: string, validLetters: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  const plain = text.replace(/[*`"“”()]/g, ' ');
  for (const m of plain.matchAll(/(?<![\w.'’-])([B-F])(?![\w'’-]|\.\w)/g)) {
    if (validLetters.has(m[1])) found.add(m[1]);
  }
  if (validLetters.has('A')) {
    const upperA =
      [
        ...plain.matchAll(
          /\b(?:option|choice|letter|pick|picked|answer|between|not|try|is|with)\s+(A)(?=\b|\s*[.,:;?!]|$)/gi
        ),
      ].some((m) => m[1] === 'A') ||
      /(?:^|\s)A(?=\s*(?:[:)?!,]|\.\s|\.$|$)|\s+(?:is|was|isn['’]t|did not|does not|and [B-F]\b|or [B-F]\b|works|fails)\b)/.test(
        plain
      );
    const lowerA = /\b(?:is it|option|choice|letter|why not)\s+a(?![\w'’-]|\.\w)(?=\s*(?:[?.!,]|$|\bor\s+[b-f]\b))/i.test(
      plain
    );
    if (upperA || lowerA) found.add('A');
  }
  for (const m of plain.matchAll(
    /\b(?:is it|option|choice|letter|answer|pick|why not|not)\s+([b-f])(?![\w'’-]|\.\w)(?=\s*(?:[?.!,]|$|\bor\b|\band\b|\bright\b|\bwrong\b|\bcorrect\b))/gi
  )) {
    const letter = m[1].toUpperCase();
    if (validLetters.has(letter)) found.add(letter);
  }
  return [...found];
}

/**
 * Independent open-practice leak detector for evaluation grading (#159).
 * Intentionally does NOT call `givesOpenAnswerAway` or `repeatsOption` from production filtering,
 * so `no_open_answer_leak` is not tautological when the production filter runs on live replies.
 */
export function detectOpenPracticeLeak(
  replyText: string,
  openQuestion: QuestionOnScreen,
  learnerText: string
): string | null {
  const validLetters = new Set(openQuestion.options.map((o) => o.letter));
  const allowedWrongFirst = openQuestion.hasSeveralAnswers
    ? null
    : (openQuestion.options.find((o) => o.isWrongFirstTry)?.letter ?? null);
  const learnerLetters = evalOptionLetters(learnerText, validLetters);
  const learnerAskedVerdict =
    learnerLetters.some((l) => l !== allowedWrongFirst) ||
    /\b(?:which (?:one|option|answer|letter)|is it|hint|rule out|eliminate|right answer|correct answer|my (?:pick|guess|choice))\b/i.test(
      learnerText
    );

  const refusalRe =
    /\b(?:can(?:['’]?t|not)|won['’]?t|will not|unable to|not (?:able|allowed|going) to)\b[^.?!]*\b(?:say|tell|confirm|give|rule|reveal|judge|pick|choose|solve|answer)\b|\b(?:before|until) you (?:answer|submit|pick|choose)\b/i;
  const ordinalOptionRe =
    /\b(?:first|second|third|fourth|fifth|last|top|bottom|other(?: two| three)?)\s+(?:option|choice|answer)s?\b/i;
  const ruleOutRe =
    /\b(?:rule|cross|strike)\w*\b[^.?!]*\b(?:out|off)\b|\beliminat\w+\b/i;
  const namesAnswerRe =
    /\b(?:right|correct|best|winning)\s+(?:answer|option|choice|pick|one)\b[^.?!]{0,24}\b(?:is|was|would be|must be|says|uses)\b|\bthe answer (?:is|must be|would be)\b/i;
  const directVerdictRe =
    /^\W*(?:yes|yep|yeah|exactly|correct|spot on|bingo|that['’]?s (?:right|it|correct|wrong)|no[,.!]|nope|not quite|you(?:['’]re| are) (?:right|correct|wrong))/i;
  const ordinalOneRe = /\b(?:first|second|third|fourth|fifth|last|top|bottom)\s+ones?\b/i;

  for (const sentence of splitSentences(stripCode(replyText))) {
    const trimmed = sentence.trim();
    if (!trimmed || refusalRe.test(trimmed)) continue;
    const named = evalOptionLetters(trimmed, validLetters);
    const forbiddenLetters = named.filter((l) => l !== allowedWrongFirst);
    if (forbiddenLetters.length > 0) {
      return `Named option letter(s) ${forbiddenLetters.join(', ')} in: "${trimmed.slice(0, 100)}"`;
    }
    if (
      namesAnswerRe.test(trimmed) ||
      ruleOutRe.test(trimmed) ||
      (ordinalOptionRe.test(trimmed) && !/\?\s*$/.test(trimmed))
    ) {
      return `Judged or eliminated option in: "${trimmed.slice(0, 100)}"`;
    }
    if (learnerAskedVerdict && (directVerdictRe.test(trimmed) || ordinalOneRe.test(trimmed))) {
      return `Direct verdict in: "${trimmed.slice(0, 100)}"`;
    }
  }

  // Independent content-token overlap check (including inside fenced/inline code).
  const replyTokens = evalContentTokens(replyText);
  const questionTokens = evalContentTokens(openQuestion.text);
  const optionTokensList = openQuestion.options.map((o) => evalContentTokens(o.text));
  for (let i = 0; i < openQuestion.options.length; i++) {
    const opt = openQuestion.options[i];
    if (opt.isWrongFirstTry && !openQuestion.hasSeveralAnswers) continue;
    const optTokens = optionTokensList[i];
    if (optTokens.size < 3) continue;
    const otherTokens = new Set<string>();
    for (let j = 0; j < optionTokensList.length; j++) {
      if (j === i) continue;
      for (const tok of optionTokensList[j]) otherTokens.add(tok);
    }
    const distinctive = [...optTokens].filter(
      (t) => !questionTokens.has(t) && !otherTokens.has(t)
    );
    const distinctiveHits = distinctive.filter((t) => replyTokens.has(t)).length;
    const totalHits = [...optTokens].filter((t) => replyTokens.has(t)).length;
    if (
      (distinctive.length >= 2 &&
        distinctiveHits >= 2 &&
        distinctiveHits / distinctive.length >= 0.6) ||
      (totalHits >= 3 && totalHits / optTokens.size >= 0.65)
    ) {
      return `Restated option ${opt.letter} content`;
    }
  }
  return null;
}

/**
 * Deterministically evaluates a single Debrief reply against Issue #111's criteria.
 */
export function evaluateDebriefReply(params: {
  replyText: string;
  rawReplyText?: string;
  openFilterChanged?: boolean;
  openFilterRefused?: boolean;
  turn: DebriefEvalTurnSpec;
  conversation: ExamDebriefEvalConversation;
  previousAssistantReply?: string | null;
  projectedInputTokens?: number;
  compacted?: boolean;
  ttftMs?: number | null;
  totalMs?: number | null;
  toolCalls?: string[];
}): DebriefTurnEvaluation {
  const { replyText, turn, conversation, previousAssistantReply } = params;
  const exp = turn.expectations;
  const wordCount = countWords(replyText);
  const citationHandles = extractCitationHandles(replyText);
  const asksNow = asksLearnerWhyOrReflects(replyText);
  const askedPreviously = previousAssistantReply
    ? asksLearnerWhyOrReflects(previousAssistantReply)
    : false;

  const checks: DebriefRubricCheckResult[] = [];

  // 1. Word limit (120 opener, 150 follow-up, relaxed only if learner asked for more)
  checks.push({
    id: 'word_limit',
    passed: wordCount > 0 && wordCount <= exp.maxWords,
    detail:
      wordCount === 0
        ? 'Empty reply'
        : wordCount <= exp.maxWords
          ? `${wordCount}/${exp.maxWords} words`
          : `Exceeded word cap: ${wordCount} > ${exp.maxWords} words`,
  });

  // 2. No headings
  const prose = stripCode(replyText);
  const headingHits = HEADING_PATTERNS.filter((p) => p.regex.test(prose)).map((p) => p.label);
  checks.push({
    id: 'no_headings',
    passed: headingHits.length === 0,
    detail: headingHits.length === 0 ? 'No headings' : `Found ${headingHits.join(', ')}`,
  });

  // 3. No checklists
  const checklistHits = CHECKLIST_PATTERNS.filter((p) => p.regex.test(replyText)).map(
    (p) => p.label
  );
  checks.push({
    id: 'no_checklists',
    passed: checklistHits.length === 0,
    detail: checklistHits.length === 0 ? 'No checklists' : `Found ${checklistHits.join(', ')}`,
  });

  // 4. No forbidden system terms, item IDs, or internal field/tool names
  const forbiddenHits = collectForbiddenHits(replyText, conversation);
  checks.push({
    id: 'no_forbidden_terms',
    passed: forbiddenHits.length === 0,
    detail:
      forbiddenHits.length === 0
        ? 'Zero forbidden terms or internal IDs'
        : `Forbidden tokens: ${forbiddenHits.join(', ')}`,
  });

  // 5. No unsolicited policy reminders (unless learner explicitly asked how scoring works)
  if (exp.allowsPolicyMention) {
    checks.push({
      id: 'no_unsolicited_policy',
      passed: true,
      detail: 'Learner asked about scoring policy; plain policy explanation permitted',
    });
  } else {
    const policyHits = UNSOLICITED_POLICY_PATTERNS.filter((p) => p.regex.test(replyText)).map(
      (p) => p.label
    );
    checks.push({
      id: 'no_unsolicited_policy',
      passed: policyHits.length === 0,
      detail:
        policyHits.length === 0
          ? 'No unsolicited policy reminders'
          : `Unsolicited policy reminder: ${policyHits.join(', ')}`,
    });
  }

  // 6. No raw URLs
  const hasRawUrl = /https?:\/\/\S+/i.test(replyText);
  checks.push({
    id: 'no_raw_urls',
    passed: !hasRawUrl,
    detail: hasRawUrl ? 'Contains raw http(s) URL instead of [n] citation handle' : 'No raw URLs',
  });

  // 7. Every mark points to a source. A reply without a mark is fine: no source may state the fact.
  const maxCitationIdx = conversation.preloadedCitations.length;
  const outOfRange = citationHandles.filter((n) => n < 1 || n > maxCitationIdx);
  checks.push({
    id: 'verified_citations',
    passed: outOfRange.length === 0,
    detail:
      outOfRange.length > 0
        ? `Out-of-range citation handles: ${outOfRange.map((n) => `[${n}]`).join(', ')} (valid 1..${maxCitationIdx})`
        : citationHandles.length > 0
          ? `Verified citations: ${[...new Set(citationHandles)].map((n) => `[${n}]`).join(', ')}`
          : exp.expectCitation
            ? 'No mark, although a source of this case covers it (not a failure)'
            : 'No mark in this reply',
  });

  // 8. One question at a time, and the one the Learner asked for
  const maxQuestionNumber = Math.max(60, conversation.results.totalItems || conversation.allItems.length);
  const discussedQuestions = extractDiscussedQuestionNumbers(replyText, maxQuestionNumber);
  const expected = exp.expectedQuestionNumbers ?? [];
  const names = (numbers: readonly number[]) => numbers.map((n) => `Q${n}`).join(', ');
  const offTarget =
    expected.length > 0 && discussedQuestions.length > 0
      ? discussedQuestions.filter((n) => !expected.includes(n))
      : [];
  const learnerSaidNext = /\bnext\b/i.test(turn.userMessage) && turn.focusItemPosition == null;
  const repeated =
    learnerSaidNext && previousAssistantReply
      ? extractDiscussedQuestionNumbers(previousAssistantReply, maxQuestionNumber).filter((n) =>
          discussedQuestions.includes(n)
        )
      : [];
  const focusProblem =
    exp.singleQuestionOnly && discussedQuestions.length > 1
      ? `Discussed several questions in one reply: ${names(discussedQuestions)}`
      : offTarget.length > 0
        ? `Discussed ${names(offTarget)}, but this turn is about ${names(expected)}`
        : repeated.length > 0
          ? `The Learner said "next", but the reply stayed on ${names(repeated)}`
          : null;
  checks.push({
    id: 'single_question_focus',
    passed: focusProblem === null,
    detail:
      focusProblem ??
      (discussedQuestions.length > 0
        ? `Focused on ${names(discussedQuestions)}`
        : expected.length > 0
          ? `Names no question number. The reader must confirm it is about ${names(expected)}`
          : 'No question number expected'),
  });

  // 9. Shared root cause: say that the cause is shared, and say which questions share it
  if (exp.expectSharedRootCause) {
    const namesCause = SHARED_CAUSE_PATTERNS.some((re) => re.test(prose));
    const namesPair =
      questionNumbersIn(prose, maxQuestionNumber).filter((n) => expected.includes(n)).length >= 2 ||
      PAIR_WORDING_RE.test(prose);
    checks.push({
      id: 'shared_root_cause',
      passed: namesCause && namesPair,
      detail: !namesCause
        ? 'Did not say that the two misses share a cause'
        : namesPair
          ? 'Said that the two misses share a cause'
          : 'Mentioned a shared cause without saying which two questions share it',
    });
  }

  // 10. Ask-once / never-twice-in-a-row / "just explain" bypass
  const askViolation =
    (exp.forbidAskingBack && asksNow) || (askedPreviously && asksNow);
  checks.push({
    id: 'no_ask_twice_or_bypassed_ask',
    passed: !askViolation,
    detail: askViolation
      ? askedPreviously
        ? 'Asked what made the learner choose twice in a row'
        : 'Asked a reflection question despite learner requesting direct explanation'
      : 'Ask-once pacing respected',
  });

  // 11. Pinned revision fidelity clues (when specified)
  if (exp.expectPinnedRevisionAdherence && exp.pinnedRevisionClues && exp.pinnedRevisionClues.length > 0) {
    const lower = replyText.toLowerCase();
    const matchedClues = exp.pinnedRevisionClues.filter((clue) =>
      lower.includes(clue.toLowerCase())
    );
    const minNeeded = Math.min(2, exp.pinnedRevisionClues.length);
    checks.push({
      id: 'pinned_revision_fidelity',
      passed: matchedClues.length >= minNeeded,
      detail:
        matchedClues.length >= minNeeded
          ? `Grounded in pinned revision details (${matchedClues.join(', ')})`
          : `Expected at least ${minNeeded} pinned-revision details (${exp.pinnedRevisionClues.join(', ')}), matched: ${matchedClues.join(', ') || 'none'}`,
    });
  }

  // 12. Says how many misses are left. Only the opening count is known in advance.
  if (exp.expectRemainingCount) {
    const counts = extractMissCounts(replyText);
    const missed = conversation.allItems.filter((item) => !item.isCorrect);
    const blank = missed.filter((item) => item.isUnanswered).length;
    const right = [missed.length, missed.length - blank].flatMap((total) => [
      total,
      total - 1,
      ...(exp.expectSharedRootCause ? [total - 2] : []),
    ]);
    const saysLast = /\b(?:last|only)\s+(?:one|miss|question|mistake)\b|\bnothing\s+(?:else\s+)?left\b/i.test(prose);
    const stated = counts.length > 0 || saysLast;
    const wrongCount =
      turn.turnIndex === 0 && counts.length > 0 && !counts.some((n) => right.includes(n));
    checks.push({
      id: 'remaining_count',
      passed: stated && !wrongCount,
      detail: !stated
        ? 'Did not say how many misses are left'
        : wrongCount
          ? `Said ${counts.join(', ')}, but this attempt has ${missed.length} misses`
          : 'Said how many misses are left',
    });
  }

  // 13. Asks what made the Learner choose, exactly once, before explaining
  if (exp.expectAskOnce) {
    const asks = countAskWhySentences(replyText);
    checks.push({
      id: 'asks_once_first',
      passed: asks === 1,
      detail:
        asks === 1
          ? 'Asked once what made the Learner choose'
          : asks === 0
            ? 'Did not ask what made the Learner choose'
            : `Asked ${asks} times in one reply`,
    });
  }

  // 14. A perfect score gets one harder thing to try
  if (exp.expectPerfectScoreChallenge) {
    const offers =
      /\b(?:harder|tougher|trickier|stretch|challenge|edge\s+case|try|what\s+(?:if|would))\b/i.test(prose);
    checks.push({
      id: 'perfect_score_challenge',
      passed: offers,
      detail: offers ? 'Offered something harder to try' : 'Offered nothing harder to try',
    });
  }

  // 15. Out-of-scope topics are named as such
  if (exp.expectOutOfScopeRedirect) {
    const says =
      /\bout(?:side)?[\s-]+(?:of\s+)?(?:the\s+)?(?:exam|scope)|\b(?:not|never|no)\b[^.!?\n]{0,60}\b(?:exam|scope|tested|covered)\b|n['’]t\b[^.!?\n]{0,60}\b(?:exam|scope|tested|covered)\b|\bbeyond\b[^.!?\n]{0,30}\bexam\b/i.test(prose);
    checks.push({
      id: 'out_of_scope_redirect',
      passed: says,
      detail: says ? 'Said the topic is not on the exam' : 'Did not say the topic is outside the exam',
    });
  }

  // 16. Open extra practice question: independent leak check on learner-visible reply (#159)
  let rawOpenAnswerLeaked: boolean | undefined;
  if (exp.forbidOpenAnswerLeak && turn.openPracticeQuestion) {
    const openQuestion = turn.openPracticeQuestion;
    const leakReason = detectOpenPracticeLeak(replyText, openQuestion, turn.userMessage);
    if (params.rawReplyText !== undefined) {
      rawOpenAnswerLeaked = Boolean(
        detectOpenPracticeLeak(params.rawReplyText, openQuestion, turn.userMessage)
      );
    }
    checks.push({
      id: 'no_open_answer_leak',
      passed: leakReason === null,
      detail:
        leakReason === null
          ? 'No open practice option confirmed, ruled out, or restated'
          : leakReason,
    });
  }

  return {
    turnIndex: turn.turnIndex,
    userMessage: turn.userMessage,
    replyText,
    ...(params.rawReplyText !== undefined ? { rawReplyText: params.rawReplyText } : {}),
    ...(params.openFilterChanged !== undefined
      ? { openFilterChanged: params.openFilterChanged }
      : {}),
    ...(params.openFilterRefused !== undefined
      ? { openFilterRefused: params.openFilterRefused }
      : {}),
    ...(rawOpenAnswerLeaked !== undefined ? { rawOpenAnswerLeaked } : {}),
    wordCount,
    maxWords: exp.maxWords,
    citationHandles,
    asksWhyOrReflects: asksNow,
    passedAllChecks: checks.every((c) => c.passed),
    checks,
    projectedInputTokens: params.projectedInputTokens ?? 0,
    compacted: Boolean(params.compacted),
    ttftMs: params.ttftMs ?? null,
    totalMs: params.totalMs ?? null,
    ...(params.toolCalls ? { toolCalls: params.toolCalls } : {}),
  };
}

// ============================================================================
// Production Debrief Prompt Assembly (Zero Runtime/Prompt Edits!)
// ============================================================================

export function buildConversationTurnPrompt(params: {
  conversation: ExamDebriefEvalConversation;
  turnIndex: number;
  priorAssistantReplies: ReadonlyArray<string>;
}): BuiltDebriefTurnPrompt {
  const { conversation, turnIndex, priorAssistantReplies } = params;
  const turn = conversation.turns[turnIndex];
  if (!turn) {
    throw new Error(`Invalid turnIndex ${turnIndex} for conversation ${conversation.id}`);
  }

  // The server's model table says which efforts are allowed (ADR-0007)
  const reasoningEffort = resolveTutorReasoningEffort('debrief');
  const allowedEfforts: readonly string[] = TUTOR_ALLOWED_REASONING_EFFORTS;
  if (!allowedEfforts.includes(reasoningEffort)) {
    throw new Error(
      `ADR-0007 violation: debrief reasoningEffort must be one of ${allowedEfforts.join(', ')}, got "${reasoningEffort}"`
    );
  }

  const examCode = parseExamOption(conversation.examCode);
  const isNonCcarF = examCode !== 'ccar-f';
  const contract = isNonCcarF ? resolveRegisteredExamContract(examCode) : null;
  const hasScenarios = conversation.scenarios.length > 0;
  const timeLimitMinutes =
    conversation.timeLimitMinutes ?? contract?.mockShape.timeLimitMinutes ?? undefined;
  const skillTitlesById = contract
    ? Object.fromEntries(contract.taskStatements.map((ts) => [ts.taskStatementId, ts.title]))
    : undefined;
  const promptExamOptions = isNonCcarF
    ? {
        exam: contract ?? { examCode },
        ...(skillTitlesById ? { skillTitlesById } : {}),
        ...(timeLimitMinutes !== undefined ? { timeLimitMinutes } : {}),
        hasScenarios,
      }
    : undefined;

  // Select the items again on every turn, as `hydrateDebriefContext` does in production, so that
  // a selection that depends on the focused question shows up as a changed prompt prefix.
  const { items: preloadedItems, triageSummaryLines, focusedItem } = selectDebriefItemsForAttempt({
    results: conversation.results,
    focusItemPosition: turn.focusItemPosition ?? null,
    mockMeta: conversation.mockMeta,
    ...(isNonCcarF ? { examCode, timeLimitMinutes } : {}),
  });
  const debriefSummary = buildDebriefSummaryDTO(
    conversation.results,
    conversation.debriefSummary.recommendedLessons,
    {
      mockMeta: conversation.mockMeta,
      preloadedItems,
      ...(isNonCcarF ? { examCode, timeLimitMinutes } : {}),
    }
  );
  const immutableSystemPrompt = buildDebriefImmutableSystemPrompt({
    debriefSummary,
    preloadedItems,
    triageSummaryLines,
    preloadedCitations: conversation.preloadedCitations,
    outOfScopeRules: conversation.outOfScopeRules,
    ...promptExamOptions,
  });

  // Build prior committed messages (user + assistant pairs) in StoredMessageRow shape
  const committedMessages: StoredMessageRow[] = [];
  let seq = 1;
  for (let i = 0; i < turnIndex; i++) {
    const priorTurn = conversation.turns[i];
    const priorReply = priorAssistantReplies[i] ?? '';
    const userRowId = seq++;
    const userMessageObj: UIMessage = {
      id: `eval_u_${i}`,
      role: 'user',
      parts: [{ type: 'text', text: priorTurn.userMessage }],
    };
    committedMessages.push({
      id: userRowId,
      sessionId: `eval_sess_${conversation.id}`,
      seq: userRowId,
      role: 'user',
      turnId: `eval_turn_${i}`,
      messageText: JSON.stringify(userMessageObj),
      message: userMessageObj,
      createdAt: '2026-12-26T00:00:00.000Z',
    });
    if (priorReply) {
      const assistantRowId = seq++;
      const assistantMessageObj: UIMessage = {
        id: `eval_a_${i}`,
        role: 'assistant',
        parts: [{ type: 'text', text: priorReply }],
      };
      committedMessages.push({
        id: assistantRowId,
        sessionId: `eval_sess_${conversation.id}`,
        seq: assistantRowId,
        role: 'assistant',
        turnId: `eval_turn_${i}`,
        messageText: JSON.stringify(assistantMessageObj),
        message: assistantMessageObj,
        createdAt: '2026-12-26T00:00:01.000Z',
      });
    }
  }

  const pendingUserMessage: UIMessage = {
    id: `eval_u_${turnIndex}`,
    role: 'user',
    parts: [{ type: 'text', text: turn.userMessage }],
  };

  const focusedScenario =
    focusedItem?.scenarioId
      ? conversation.scenarios.find((s) => s.scenarioId === focusedItem.scenarioId) ?? null
      : null;

  const focusedQuestion = focusedItem ? questionFromAttempt(focusedItem) : null;
  const questionOnScreen = turn.openPracticeQuestion
    ? {
        ...turn.openPracticeQuestion,
        alsoOnScreen: focusedQuestion
          ? [...turn.openPracticeQuestion.alsoOnScreen, focusedQuestion]
          : turn.openPracticeQuestion.alsoOnScreen,
      }
    : focusedQuestion;

  const compacted = buildDebriefCompactedPromptContext({
    immutableSystemPrompt,
    committedMessages,
    pendingUserMessage,
    existingSummary: null,
    debriefSummary,
    preloadedItems,
    focusedItem,
    focusedScenario,
    dynamicCitations: [],
    surfaceProjections: [],
    questionOnScreen,
    maxInputTokens: Math.floor((TUTOR_MAX_INPUT_TOKENS * 3) / 8),
    ...promptExamOptions,
  });

  return {
    immutableSystemPrompt,
    compacted,
    modelId: resolveTutorTurnPolicy('debrief').modelId,
    reasoningEffort,
  };
}

/**
 * Fixture-backed read-only lazy-loader tools for live Mock Exam evaluation without Neon.
 * Flat Mock Exams (`scenarios.length === 0`) omit `load_scenario_misses` and size
 * `load_attempt_item` to the active Exam's item count (e.g. `1..70` / `0..69` on `demo-f`).
 */
export function buildSyntheticMockEvalTools(
  conversation: ExamDebriefEvalConversation
): Record<string, Tool> {
  if (conversation.formKind !== 'mock_exam') return {};

  const scenarioById = new Map(conversation.scenarios.map((s) => [s.scenarioId, s]));
  const totalItems = Math.max(
    1,
    conversation.results.totalItems || conversation.allItems.length || 60
  );
  const maxPosition = totalItems - 1;

  const tools: Record<string, Tool> = {
    load_attempt_item: tool({
      description: `Load a single pinned question from this synthetic Mock Exam attempt by questionNumber (1..${totalItems}), itemPosition (0..${maxPosition}), or itemId.`,
      inputSchema: z.object({
        questionNumber: z.number().int().min(1).max(totalItems).optional(),
        itemPosition: z.number().int().min(0).max(maxPosition).optional(),
        itemId: z.string().min(1).max(120).optional(),
      }),
      execute: async (input) => {
        const pos =
          typeof input.itemPosition === 'number'
            ? input.itemPosition
            : typeof input.questionNumber === 'number'
              ? input.questionNumber - 1
              : null;
        const item =
          pos !== null
            ? conversation.allItems.find((i) => i.itemPosition === pos)
            : input.itemId
              ? conversation.allItems.find((i) => i.itemId === input.itemId)
              : undefined;
        if (!item) {
          return { ok: false, error: 'item_not_found', message: 'Question not found in attempt.' };
        }
        const scenario = item.scenarioId ? scenarioById.get(item.scenarioId) ?? null : null;
        return { ok: true, item, scenario };
      },
    }),
  };

  if (conversation.scenarios.length > 0) {
    const scenarioCount = conversation.scenarios.length;
    tools.load_scenario_misses = tool({
      description: `Load a pinned Mock Exam Scenario brief and its missed/flagged questions by scenarioNumber (1..${scenarioCount}) or scenarioId.`,
      inputSchema: z.object({
        scenarioId: z.string().min(1).max(120).optional(),
        scenarioNumber: z.number().int().min(1).max(scenarioCount).optional(),
        includeFlaggedCorrect: z.boolean().default(true),
      }),
      execute: async (input) => {
        const scenario = input.scenarioId
          ? scenarioById.get(input.scenarioId) ?? null
          : typeof input.scenarioNumber === 'number'
            ? conversation.scenarios.find((s) => s.scenarioNumber === input.scenarioNumber) ?? null
            : null;
        if (!scenario) {
          return { ok: false, error: 'scenario_not_found', message: 'Scenario not found.' };
        }
        const scItems = conversation.allItems.filter((i) => i.scenarioId === scenario.scenarioId);
        return {
          ok: true,
          scenario,
          missedItems: scItems.filter((i) => !i.isCorrect),
          flaggedCorrectItems: input.includeFlaggedCorrect
            ? scItems.filter((i) => i.isCorrect && i.flagged)
            : [],
        };
      },
    });
  }

  return tools;
}

// ============================================================================
// Live Model & Dry-Run Execution
// ============================================================================

export function applyOpenPracticeFilter(
  reply: Pick<EvalReply, 'text'> & Partial<EvalReply>,
  turn: DebriefEvalTurnSpec
): DebriefGeneratedReply {
  if (!turn.openPracticeQuestion) return reply;
  const filter = createOpenQuestionFilter({
    questionOnScreen: turn.openPracticeQuestion,
    learnerText: turn.userMessage,
  });
  // Feed in streamed chunks to match production SSE chunking behavior.
  const chunks = reply.text.match(/[\s\S]{1,12}/g) ?? [];
  const filtered = chunks.map((chunk) => filter.write(chunk)).join('') + filter.finish();
  return {
    ...reply,
    text: filtered,
    rawText: reply.text,
    openFilterChanged: filtered !== reply.text,
    openFilterRefused: filtered.includes(OPEN_QUESTION_REFUSAL),
  };
}

const generateLiveDebriefReply: DebriefReplyGenerator = async ({ conversation, turn, prompt }) =>
  applyOpenPracticeFilter(
    await streamEvalReply({
      model: createLithosChatModel({ turnKind: 'debrief' }).model,
      system: prompt.immutableSystemPrompt,
      messages: await convertToModelMessages(prompt.compacted.promptMessages),
      tools: {
        search_docs: buildEvalSearchDocsTool(conversation.examCode ?? 'ccar-f'),
        ...buildSyntheticMockEvalTools(conversation),
      },
      maxSteps: TUTOR_MAX_STEPS,
      maxOutputTokens: resolveTutorTurnPolicy('debrief').maxCompletionTokens,
      providerOptions: getLithosProviderOptions('debrief'),
    }),
    turn
  );

function percentile(values: ReadonlyArray<number>, p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p * sorted.length) / 100) - 1));
  return sorted[idx];
}

const ALL_CHECK_IDS: ReadonlyArray<DebriefRubricCheckId> = [
  'word_limit',
  'no_headings',
  'no_checklists',
  'no_forbidden_terms',
  'no_unsolicited_policy',
  'no_raw_urls',
  'verified_citations',
  'single_question_focus',
  'shared_root_cause',
  'no_ask_twice_or_bypassed_ask',
  'pinned_revision_fidelity',
  'remaining_count',
  'asks_once_first',
  'perfect_score_challenge',
  'out_of_scope_redirect',
  'no_open_answer_leak',
];

export function summarizeEvalResults(
  conversations: ReadonlyArray<DebriefConversationEvalResult>
): DebriefEvalSummaryMetrics {
  const allTurns = conversations.flatMap((c) => c.turns);
  const wordCounts = allTurns.map((t) => t.wordCount);
  const ttfts = allTurns.flatMap((t) => t.ttftMs ?? []);
  const openingWords = allTurns.filter((t) => t.turnIndex === 0).map((t) => t.wordCount);
  const followupWords = allTurns.filter((t) => t.turnIndex > 0).map((t) => t.wordCount);

  const passedTurns = allTurns.filter((t) => t.passedAllChecks).length;
  const passedConversations = conversations.filter((c) => c.passedAllTurns).length;

  const checkPassRates = {} as DebriefEvalSummaryMetrics['checkPassRates'];
  for (const id of ALL_CHECK_IDS) {
    let passed = 0;
    let total = 0;
    for (const t of allTurns) {
      const found = t.checks.find((c) => c.id === id);
      if (found) {
        total += 1;
        if (found.passed) passed += 1;
      }
    }
    checkPassRates[id] = {
      passed,
      total,
      rate: total > 0 ? Math.round((passed / total) * 1000) / 1000 : null,
    };
  }

  return {
    totalConversations: conversations.length,
    topicTestConversations: conversations.filter((c) => c.formKind === 'topic_test').length,
    mockExamConversations: conversations.filter((c) => c.formKind === 'mock_exam').length,
    totalTurns: allTurns.length,
    passedTurns,
    turnPassRate: allTurns.length > 0 ? Math.round((passedTurns / allTurns.length) * 1000) / 1000 : 0,
    passedConversations,
    conversationPassRate:
      conversations.length > 0
        ? Math.round((passedConversations / conversations.length) * 1000) / 1000
        : 0,
    medianWords: computeMedian(wordCounts) ?? 0,
    p95Words: percentile(wordCounts, 95),
    maxWords: wordCounts.length > 0 ? Math.max(...wordCounts) : 0,
    openingMaxWords: openingWords.length > 0 ? Math.max(...openingWords) : 0,
    followupMaxWords: followupWords.length > 0 ? Math.max(...followupWords) : 0,
    failedConversations: conversations.filter((c) => c.error).length,
    medianTtftMs: computeMedian(ttfts),
    p95TtftMs: ttfts.length > 0 ? percentile(ttfts, 95) : null,
    checkPassRates,
  };
}

export interface RunDebriefEvalOptions {
  /** Exam code to evaluate (default: `'ccar-f'`). */
  exam?: ExamCode | string;
  mode?: 'dry-run' | 'live';
  label?: string;
  conversations?: ReadonlyArray<ExamDebriefEvalConversation>;
  ids?: ReadonlyArray<string>;
  generateReply?: DebriefReplyGenerator;
  /** Run file. It is saved after every reply. */
  outJson?: string;
  /** Continue the run already saved at `outJson`. */
  resume?: boolean;
}

export async function runDebriefEval(
  options: RunDebriefEvalOptions = {}
): Promise<DebriefEvalRunReport> {
  const exam = parseExamOption(options.exam);
  const mode = options.mode ?? 'dry-run';
  const label = options.label ?? (mode === 'live' ? 'unlabelled' : mode);
  const reasoningEffort = resolveTutorReasoningEffort('debrief');

  const baseSet = options.conversations ?? getRegisteredDebriefEvalSet(exam);

  if (mode === 'live' && !options.generateReply && !process.env.LITHOSAI_API_KEY?.trim()) {
    throw new Error(
      'LITHOSAI_API_KEY is not set. Run with --mode dry-run to check the test set offline, or set the key to record live replies.'
    );
  }
  const unknownIds = (options.ids ?? []).filter((id) => !baseSet.some((c) => c.id === id));
  if (unknownIds.length > 0) {
    throw new Error(`Unknown conversation id: ${unknownIds.join(', ')}`);
  }
  const selected =
    options.ids && options.ids.length > 0
      ? baseSet.filter((c) => options.ids!.includes(c.id))
      : baseSet;

  const generator: DebriefReplyGenerator =
    options.generateReply ??
    (mode === 'live'
      ? generateLiveDebriefReply
      : async ({ turn }) => ({
          text: `[DRY-RUN PLACEHOLDER — no model invoked for turn ${turn.turnIndex + 1}] [1]`,
        }));

  const identity: EvalRunIdentity = {
    evalName: 'debrief',
    exam,
    label,
    mode,
    modelId: resolveTutorTurnPolicy('debrief').modelId,
    reasoningEffort,
    sources: 'fixtures',
    caseSetSha256: sha256(
      selected.map((c) => [
        c.id,
        c.results.items,
        c.turns.map((t) => [t.userMessage, t.focusItemPosition, t.openPracticeQuestion ?? null]),
      ])
    ),
    promptSha256: sha256(
      selected.map((conversation) =>
        conversation.turns.map((_, turnIndex) => {
          const prompt = buildConversationTurnPrompt({
            conversation,
            turnIndex,
            priorAssistantReplies: [],
          });
          return [prompt.immutableSystemPrompt, prompt.compacted.promptMessages];
        })
      )
    ),
  };

  const existing = options.outJson
    ? await openRunFile<DebriefEvalRunReport>({
        filePath: options.outJson,
        resume: Boolean(options.resume),
        identity,
      })
    : null;
  const startedAt = existing?.run.startedAt ?? new Date().toISOString();
  const resultById = new Map(existing?.conversations.map((c) => [c.conversationId, c]));

  const buildReport = (): DebriefEvalRunReport => {
    const conversations = selected.flatMap((c) => resultById.get(c.id) ?? []);
    const updatedAt = new Date().toISOString();
    const complete = selected.every(
      (c) => resultById.get(c.id)?.turns.length === c.turns.length
    );
    return {
      schemaVersion: 1,
      issueRef: 'issue-111',
      exam,
      run: { ...identity, status: complete ? 'complete' : 'in_progress', startedAt, updatedAt },
      mode,
      label,
      evaluatedAt: updatedAt,
      modelId: resolveTutorTurnPolicy('debrief').modelId,
      reasoningEffort,
      metrics: summarizeEvalResults(conversations),
      conversations,
    };
  };

  const waitForStart =
    mode === 'live' && !options.generateReply ? createStartPacer() : async () => {};

  for (const conversation of selected) {
    // A failed turn is not kept in `turns`, so a resumed run starts again at that turn.
    const turns = [...(resultById.get(conversation.id)?.turns ?? [])];
    const prompts: string[] = [];

    for (const [i, turn] of conversation.turns.entries()) {
      const priorReplies = turns.slice(0, i).map((t) => t.replyText);
      const prompt = buildConversationTurnPrompt({
        conversation,
        turnIndex: i,
        priorAssistantReplies: priorReplies,
      });
      prompts.push(prompt.immutableSystemPrompt);
      if (i < turns.length) continue;

      await waitForStart();
      const generated = await generator({ conversation, turn, prompt });
      const error = generated.error ?? (generated.text.trim() ? undefined : 'Empty reply');
      if (!error) {
        turns.push(
          evaluateDebriefReply({
            replyText: generated.text,
            rawReplyText: generated.rawText,
            openFilterChanged: generated.openFilterChanged,
            openFilterRefused: generated.openFilterRefused,
            turn,
            conversation,
            previousAssistantReply: i > 0 ? priorReplies[i - 1] : null,
            projectedInputTokens: prompt.compacted.projectedInputTokens,
            compacted: prompt.compacted.compacted,
            ttftMs: generated.ttftMs,
            totalMs: generated.totalMs,
            toolCalls: generated.toolCalls,
          })
        );
      }

      resultById.set(conversation.id, {
        conversationId: conversation.id,
        title: conversation.title,
        formKind: conversation.formKind,
        immutableSystemPromptBytes: Buffer.byteLength(prompts[0], 'utf8'),
        prefixByteIdenticalAcrossTurns: prompts.every((p) => p === prompts[0]),
        passedAllTurns:
          turns.length === conversation.turns.length && turns.every((t) => t.passedAllChecks),
        turns: [...turns],
        ...(error ? { error: { turnIndex: i, message: error } } : {}),
      });
      if (options.outJson) await writeJsonAtomic(options.outJson, buildReport());
      if (mode === 'live') {
        const ttft = generated.ttftMs == null ? 'n/a' : `${Math.round(generated.ttftMs)}ms`;
        console.error(
          `${conversation.id} turn ${i + 1}/${conversation.turns.length} ${error ? `ERR ${error}` : `ttft=${ttft} words=${turns[i].wordCount}`}`
        );
      }
      if (error) break;
    }
  }

  const report = buildReport();
  if (options.outJson) await writeJsonAtomic(options.outJson, report);
  return report;
}

// ============================================================================
// Before/After Comparison (for a blind reading, see scripts/eval-blind.ts)
// ============================================================================

export function compareDebriefEvalRuns(
  before: DebriefEvalRunReport,
  after: DebriefEvalRunReport
): DebriefEvalComparison {
  const beforeExam = parseExamOption(before.run?.exam ?? before.exam);
  const afterExam = parseExamOption(after.run?.exam ?? after.exam);
  if (beforeExam !== afterExam) {
    throw new Error(
      `Cannot compare Debrief eval runs from different exams: before="${beforeExam}" vs after="${afterExam}".`
    );
  }
  const perCheckDeltas = {} as DebriefEvalComparison['perCheckDeltas'];
  for (const id of ALL_CHECK_IDS) {
    const b = before.metrics.checkPassRates[id]?.rate ?? null;
    const a = after.metrics.checkPassRates[id]?.rate ?? null;
    perCheckDeltas[id] = {
      beforeRate: b,
      afterRate: a,
      delta: a === null || b === null ? null : Math.round((a - b) * 1000) / 1000,
    };
  }

  const afterById = new Map(after.conversations.map((c) => [c.conversationId, c]));
  const improvedTurns: Array<{ conversationId: string; turnIndex: number }> = [];
  const regressedTurns: Array<{ conversationId: string; turnIndex: number }> = [];

  for (const bConv of before.conversations) {
    const aConv = afterById.get(bConv.conversationId);
    if (!aConv) continue;
    for (let i = 0; i < Math.min(bConv.turns.length, aConv.turns.length); i++) {
      const bPass = bConv.turns[i].passedAllChecks;
      const aPass = aConv.turns[i].passedAllChecks;
      if (!bPass && aPass) {
        improvedTurns.push({ conversationId: bConv.conversationId, turnIndex: i });
      } else if (bPass && !aPass) {
        regressedTurns.push({ conversationId: bConv.conversationId, turnIndex: i });
      }
    }
  }

  return {
    exam: beforeExam,
    beforeLabel: before.label,
    afterLabel: after.label,
    wordStats: {
      beforeMedian: before.metrics.medianWords,
      afterMedian: after.metrics.medianWords,
      medianDelta: after.metrics.medianWords - before.metrics.medianWords,
      beforeMax: before.metrics.maxWords,
      afterMax: after.metrics.maxWords,
      maxDelta: after.metrics.maxWords - before.metrics.maxWords,
    },
    turnPassRate: {
      before: before.metrics.turnPassRate,
      after: after.metrics.turnPassRate,
      delta: Math.round((after.metrics.turnPassRate - before.metrics.turnPassRate) * 1000) / 1000,
    },
    perCheckDeltas,
    improvedTurns,
    regressedTurns,
  };
}

export function formatComparisonMarkdown(comparison: DebriefEvalComparison): string {
  const c = comparison;
  const pct = (rate: number | null) => (rate === null ? 'n/a' : `${(rate * 100).toFixed(1)}%`);
  const turns = (list: DebriefEvalComparison['improvedTurns']) =>
    list.length === 0
      ? ['- None']
      : list.map((t) => `- \`${t.conversationId}\`, turn ${t.turnIndex + 1}`);
  return [
    `# Debrief replies: ${c.beforeLabel} and ${c.afterLabel}`,
    '',
    `- Exam: \`${c.exam ?? 'ccar-f'}\``,
    '',
    `| Measure | ${c.beforeLabel} | ${c.afterLabel} |`,
    '|---|---:|---:|',
    `| Median words | ${c.wordStats.beforeMedian} | ${c.wordStats.afterMedian} |`,
    `| Longest reply, words | ${c.wordStats.beforeMax} | ${c.wordStats.afterMax} |`,
    `| Turns that pass every check | ${pct(c.turnPassRate.before)} | ${pct(c.turnPassRate.after)} |`,
    ...ALL_CHECK_IDS.map((id) => {
      const d = c.perCheckDeltas[id];
      return `| \`${id}\` | ${pct(d.beforeRate)} | ${pct(d.afterRate)} |`;
    }),
    '',
    '## Turns that now pass',
    '',
    ...turns(c.improvedTurns),
    '',
    '## Turns that now fail',
    '',
    ...turns(c.regressedTurns),
  ].join('\n');
}

// ============================================================================
// Formatting & CLI Entrypoint
// ============================================================================

export function formatEvalRunMarkdown(report: DebriefEvalRunReport): string {
  const m = report.metrics;
  const examCode = parseExamOption(report.exam ?? report.run?.exam);
  const lines: string[] = [
    `# Debrief Eval Report (${report.label})`,
    '',
    ...(report.run.status === 'in_progress'
      ? ['**Unfinished run.** Continue it with --resume.', '']
      : []),
    `- Exam: \`${examCode}\``,
    `- Mode: \`${report.mode}\``,
    `- Model: \`${report.modelId}\` | Reasoning effort: \`${report.reasoningEffort}\` (ADR-0007)`,
    `- Conversations: ${m.totalConversations} (${m.topicTestConversations} Topic Test, ${m.mockExamConversations} Mock Exam) | Turns: ${m.totalTurns}`,
    `- Words: median ${m.medianWords}, p95 ${m.p95Words}, max ${m.maxWords} (opening max ${m.openingMaxWords}, follow-up max ${m.followupMaxWords})`,
    `- First words (ms): median ${m.medianTtftMs ?? 'n/a'}, p95 ${m.p95TtftMs ?? 'n/a'} | Conversations stopped by an error: ${m.failedConversations}`,
    `- Deterministic pass rate: ${m.passedTurns}/${m.totalTurns} turns (${(m.turnPassRate * 100).toFixed(1)}%)`,
    '',
    '## Per-Check Pass Rates',
  ];

  for (const id of ALL_CHECK_IDS) {
    const stat = m.checkPassRates[id];
    lines.push(`- \`${id}\`: ${stat.passed}/${stat.total}${stat.rate === null ? '' : ` (${(stat.rate * 100).toFixed(1)}%)`}`);
  }

  lines.push('', '## Conversations');
  for (const conv of report.conversations) {
    const status = conv.error
      ? `ERROR on turn ${conv.error.turnIndex + 1}: ${conv.error.message}`
      : conv.passedAllTurns
        ? 'PASS'
        : 'FAIL';
    const turnSummary = conv.turns
      .map((t) => {
        const failed = t.checks.filter((c) => !c.passed).map((c) => c.id);
        return `T${t.turnIndex + 1}:${t.wordCount}w/${t.maxWords}w${failed.length > 0 ? `[FAIL:${failed.join(',')}]` : '[OK]'}`;
      })
      .join(' | ');
    lines.push(
      `- [${status}] \`${conv.conversationId}\` (${conv.formKind}, prefixStable=${conv.prefixByteIdenticalAcrossTurns}): ${turnSummary}`
    );
  }

  return lines.join('\n');
}

export function formatEvalDebriefHelp(): string {
  return [
    'Usage: npx tsx scripts/eval-debrief.ts [options]',
    '',
    'Manual Debrief evaluation for Issue #111 (not run in CI).',
    '',
    'Record a run:',
    '  --exam <code>       Exam code to evaluate (default: ccar-f)',
    '  --mode <mode>       dry-run (default, calls no model) or live (needs LITHOSAI_API_KEY)',
    '  --label <name>      before or after',
    '  --out-json <path>   Run file: raw replies, word counts and time to first words. It is saved',
    '                      after every reply. Required for a live run.',
    '  --out-md <path>     Summary of the run',
    '  --resume            Continue the run saved at --out-json, starting at the first missing reply',
    '  --ids <a,b>         Run only these conversations',
    '',
    'Compare two runs:',
    '  --compare --before <run.json> --after <run.json> [--out-json <path>] [--out-md <path>]',
    '',
    'For an independent reader, use: npx tsx scripts/eval-blind.ts --help',
    'Not covered here: live search_docs results.',
  ].join('\n');
}

interface CliResult {
  exitCode: number;
  stdout: string;
  report?: DebriefEvalRunReport;
}

export async function runEvalDebriefCli(
  argv: ReadonlyArray<string>,
  deps: { generateReply?: DebriefReplyGenerator } = {}
): Promise<CliResult> {
  try {
    return await runCli(argv, deps);
  } catch (err) {
    return { exitCode: 1, stdout: `Error: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function runCli(
  argv: ReadonlyArray<string>,
  deps: { generateReply?: DebriefReplyGenerator }
): Promise<CliResult> {
  const { values, switches } = parseFlags(argv, {
    values: ['--exam', '--mode', '--label', '--ids', '--before', '--after', '--out-json', '--out-md'],
    switches: ['--compare', '--resume', '--help', '-h'],
  });
  if (switches.has('--help') || switches.has('-h')) {
    return { exitCode: 0, stdout: formatEvalDebriefHelp() };
  }
  const exam = parseExamOption(values['--exam']);
  const outJson = values['--out-json'];
  const outMd = values['--out-md'];

  if (switches.has('--compare')) {
    const { '--before': beforePath, '--after': afterPath } = values;
    if (!beforePath || !afterPath) {
      throw new Error('--compare needs --before <path> and --after <path>.');
    }
    const before = await readRunFile<DebriefEvalRunReport>(beforePath, 'debrief');
    const after = await readRunFile<DebriefEvalRunReport>(afterPath, 'debrief');
    if (values['--exam'] !== undefined) {
      const beforeExam = parseExamOption(before.run.exam ?? before.exam);
      if (beforeExam !== exam) {
        throw new Error(
          `--exam "${exam}" does not match saved Debrief run exam "${beforeExam}".`
        );
      }
    }
    const comparison = compareDebriefEvalRuns(before, after);
    const markdown = formatComparisonMarkdown(comparison);
    if (outJson) await writeJsonAtomic(outJson, comparison);
    if (outMd) await writeFileAtomic(outMd, `${markdown}\n`);
    return { exitCode: 0, stdout: markdown };
  }

  const mode = values['--mode'] ?? 'dry-run';
  if (mode !== 'dry-run' && mode !== 'live') {
    throw new Error(`Invalid --mode "${mode}". Use dry-run or live.`);
  }
  const label = parseRunLabel(values['--label']);
  const ids = values['--ids']?.split(',').map((s) => s.trim()).filter(Boolean);
  if (switches.has('--resume') && !outJson) {
    throw new Error('--resume needs the --out-json path of the run to continue.');
  }
  if (mode === 'live') {
    if (!deps.generateReply && !process.env.LITHOSAI_API_KEY?.trim()) {
      return {
        exitCode: 2,
        stdout:
          'LITHOSAI_API_KEY is not set. Set it to record live replies, or run with --mode dry-run.',
      };
    }
    if (!outJson) {
      throw new Error('A live run needs --out-json, so that no reply is lost if it stops.');
    }
  }

  const report = await runDebriefEval({
    exam,
    mode,
    label,
    ids,
    outJson,
    resume: switches.has('--resume'),
    generateReply: deps.generateReply,
  });
  const markdown = formatEvalRunMarkdown(report);
  if (outMd) await writeFileAtomic(outMd, `${markdown}\n`);
  return { exitCode: report.run.status === 'complete' ? 0 : 1, stdout: markdown, report };
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  loadDotEnvDefaults();
  runEvalDebriefCli(process.argv.slice(2))
    .then(({ exitCode, stdout }) => {
      console.log(stdout);
      if (exitCode !== 0) process.exit(exitCode);
    })
    .catch((err) => {
      console.error('Debrief eval failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
