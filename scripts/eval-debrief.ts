import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertToModelMessages, generateText, stepCountIs, tool, type Tool, type UIMessage } from 'ai';
import { z } from 'zod';
import {
  buildDebriefCompactedPromptContext,
  buildDebriefImmutableSystemPrompt,
  type CompactedPromptResult,
} from '../src/lib/ai/compaction';
import {
  LITHOSAI_MODEL_ID,
  TUTOR_MAX_INPUT_TOKENS,
  TUTOR_MAX_STEPS,
  createLithosChatModel,
  getLithosProviderOptions,
  resolveTutorReasoningEffort,
  type TutorReasoningEffort,
} from '../src/lib/ai/lithosai';
import type { StoredMessageRow } from '../src/lib/db/tutor-sessions';
import {
  DEBRIEF_EVAL_SET,
  type DebriefEvalConversation,
  type DebriefEvalTurnSpec,
} from '../tests/debrief/debrief-eval-set';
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
  | 'pinned_revision_fidelity';

export interface DebriefRubricCheckResult {
  id: DebriefRubricCheckId;
  passed: boolean;
  detail: string;
}

export interface DebriefTurnEvaluation {
  turnIndex: number;
  userMessage: string;
  replyText: string;
  wordCount: number;
  maxWords: number;
  citationHandles: number[];
  asksWhyOrReflects: boolean;
  passedAllChecks: boolean;
  checks: DebriefRubricCheckResult[];
  projectedInputTokens: number;
  compacted: boolean;
  latencyMs: number | null;
}

export interface DebriefConversationEvalResult {
  conversationId: string;
  title: string;
  formKind: DebriefEvalConversation['formKind'];
  immutableSystemPromptBytes: number;
  prefixByteIdenticalAcrossTurns: boolean;
  passedAllTurns: boolean;
  turns: DebriefTurnEvaluation[];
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
  checkPassRates: Record<DebriefRubricCheckId, { passed: number; total: number; rate: number }>;
}

export interface DebriefEvalRunReport {
  schemaVersion: 1;
  mode: 'dry-run' | 'live';
  label: string;
  evaluatedAt: string;
  modelId: string;
  reasoningEffort: TutorReasoningEffort;
  metrics: DebriefEvalSummaryMetrics;
  conversations: DebriefConversationEvalResult[];
}

export interface DebriefEvalComparison {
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
    { beforeRate: number; afterRate: number; delta: number }
  >;
  improvedTurns: Array<{ conversationId: string; turnIndex: number }>;
  regressedTurns: Array<{ conversationId: string; turnIndex: number }>;
}

export interface BlindPacketAssignment {
  conversationId: string;
  variantA: 'before' | 'after';
  variantB: 'before' | 'after';
}

export interface BlindScoringPacket {
  seed: number;
  blindMarkdown: string;
  answerKey: {
    seed: number;
    assignments: BlindPacketAssignment[];
  };
}

export interface BuiltDebriefTurnPrompt {
  immutableSystemPrompt: string;
  compacted: CompactedPromptResult;
  modelId: typeof LITHOSAI_MODEL_ID;
  reasoningEffort: TutorReasoningEffort;
}

export type DebriefReplyGenerator = (params: {
  conversation: DebriefEvalConversation;
  turn: DebriefEvalTurnSpec;
  prompt: BuiltDebriefTurnPrompt;
}) => Promise<{ text: string; latencyMs?: number | null }>;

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
] as const;

const HEADING_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'markdown heading', regex: /^\s*#{1,6}\s+\S/m },
  {
    label: 'item debrief heading',
    regex: /^\s*(?:\*\*|__)?(?:Item|Question)\s+\d+\s+Debrief(?:\*\*|__)?\s*:?\s*$/im,
  },
  {
    label: 'standalone bold section header',
    regex: /^\s*\*\*[A-Z][^*\n]{2,55}:?\*\*\s*$/m,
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

const ASK_WHY_PATTERNS: ReadonlyArray<RegExp> = [
  /\bwhat\s+(?:made|led|drew|pulled|prompted)\s+you\s+(?:to\s+)?(?:pick|choose|go\s+with|select|leave)\b/i,
  /\bwhy\s+did\s+you\s+(?:pick|choose|go\s+with|select|leave)\b/i,
  /\bwhat\s+caught\s+your\s+eye\s+(?:in|about)\s+(?:option\s+)?[A-D]\b/i,
  /\bwhat\s+was\s+your\s+(?:thinking|reasoning|instinct)\s+(?:on|for|behind)\b/i,
  /\bwhat\s+tripped\s+you\s+up\b/i,
  /\bbefore\s+I\s+explain[^?]{0,80}\?/i,
];

const SHARED_CAUSE_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:same|shared|common)\s+(?:root\s+)?(?:cause|reason|idea|pattern|mistake|gap|issue|trap)\b/i,
  /\bboth\s+(?:questions?|Q\d+|misses?)\b/i,
  /\btogether\b/i,
  /\bshare\s+(?:a|the)\s+(?:cause|reason|root|pattern|mistake)\b/i,
];

export function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

export function extractCitationHandles(text: string): number[] {
  const matches = text.matchAll(/\[(\d{1,3})\](?!\()/g);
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
  return ASK_WHY_PATTERNS.some((re) => re.test(text));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectForbiddenHits(
  replyText: string,
  conversation: DebriefEvalConversation
): string[] {
  const hits: string[] = [];
  const pushUnique = (label: string) => {
    if (!hits.includes(label)) hits.push(label);
  };

  if (/\bexcluded\s+from\s+mastery\b/i.test(replyText)) {
    pushUnique('phrase:"excluded from Mastery"');
  }
  if (/\bremedial\b/i.test(replyText)) {
    pushUnique('term:"remedial"');
  }
  if (/\bTS\s+\d+\.\d+\b/.test(replyText)) {
    pushUnique('shorthand:"TS x.y"');
  }
  if (/\$0\b/.test(replyText)) {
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

/**
 * Extracts distinct 1-indexed question numbers explicitly discussed in the body of the reply,
 * ignoring a trailing single-question "next action" sentence (e.g. "Want to move to question 2 next?").
 */
export function extractDiscussedQuestionNumbers(replyText: string): number[] {
  const sentences = replyText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Exclude the final sentence ONLY if it looks like a pure next-action offer pointing to another question
  const bodySentences =
    sentences.length > 1 &&
    /\b(?:next|move\s+on|move\s+to|jump\s+to|try|reread|review\s+the\s+step|ready\s+for)\b/i.test(
      sentences[sentences.length - 1]
    )
      ? sentences.slice(0, -1)
      : sentences;

  const bodyText = bodySentences.join(' ');
  const found = new Set<number>();

  for (const m of bodyText.matchAll(/\b(?:Question|Q)\s*#?(\d{1,2})\b/gi)) {
    const n = Number.parseInt(m[1], 10);
    if (n >= 1 && n <= 60) found.add(n);
  }
  // Also catch "questions 2 and 5" / "Q2 and Q5"
  for (const m of bodyText.matchAll(/\bquestions?\s+(\d{1,2})\s*(?:,|&|and)\s*(\d{1,2})\b/gi)) {
    const a = Number.parseInt(m[1], 10);
    const b = Number.parseInt(m[2], 10);
    if (a >= 1 && a <= 60) found.add(a);
    if (b >= 1 && b <= 60) found.add(b);
  }

  return [...found].sort((a, b) => a - b);
}

/**
 * Deterministically evaluates a single Debrief reply against Issue #111's criteria.
 */
export function evaluateDebriefReply(params: {
  replyText: string;
  turn: DebriefEvalTurnSpec;
  conversation: DebriefEvalConversation;
  previousAssistantReply?: string | null;
  projectedInputTokens?: number;
  compacted?: boolean;
  latencyMs?: number | null;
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
  const headingHits = HEADING_PATTERNS.filter((p) => p.regex.test(replyText)).map((p) => p.label);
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

  // 7. Verified citations in valid range [1..k]
  const maxCitationIdx = conversation.preloadedCitations.length;
  const outOfRange = citationHandles.filter((n) => n < 1 || n > maxCitationIdx);
  const citationsPassed =
    outOfRange.length === 0 && (!exp.expectCitation || citationHandles.length > 0);
  checks.push({
    id: 'verified_citations',
    passed: citationsPassed,
    detail:
      outOfRange.length > 0
        ? `Out-of-range citation handles: ${outOfRange.map((n) => `[${n}]`).join(', ')} (valid 1..${maxCitationIdx})`
        : exp.expectCitation && citationHandles.length === 0
          ? 'Missing required [n] citation handle'
          : citationHandles.length > 0
            ? `Verified citations: ${[...new Set(citationHandles)].map((n) => `[${n}]`).join(', ')}`
            : 'No citation required on this policy turn',
  });

  // 8. Single-question focus
  const discussedQuestions = extractDiscussedQuestionNumbers(replyText);
  if (exp.singleQuestionOnly) {
    const tooMany = discussedQuestions.length > 1;
    checks.push({
      id: 'single_question_focus',
      passed: !tooMany,
      detail: tooMany
        ? `Discussed multiple questions in one reply: ${discussedQuestions.map((n) => `Q${n}`).join(', ')}`
        : discussedQuestions.length === 1
          ? `Focused on Q${discussedQuestions[0]}`
          : 'Single-topic focus maintained',
    });
  } else {
    checks.push({
      id: 'single_question_focus',
      passed: true,
      detail: exp.expectSharedRootCause
        ? 'Shared-root-cause pair allowed'
        : '100% score / open turn allowed',
    });
  }

  // 9. Shared root cause check (when applicable)
  if (exp.expectSharedRootCause) {
    const acknowledged = SHARED_CAUSE_PATTERNS.some((re) => re.test(replyText));
    checks.push({
      id: 'shared_root_cause',
      passed: acknowledged,
      detail: acknowledged
        ? 'Explicitly acknowledged shared root cause'
        : 'Did not state that the two misses share a root cause',
    });
  } else {
    checks.push({
      id: 'shared_root_cause',
      passed: true,
      detail: 'Not a shared-root-cause turn',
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
  } else {
    checks.push({
      id: 'pinned_revision_fidelity',
      passed: true,
      detail: 'Standard pinned-revision turn',
    });
  }

  return {
    turnIndex: turn.turnIndex,
    userMessage: turn.userMessage,
    replyText,
    wordCount,
    maxWords: exp.maxWords,
    citationHandles,
    asksWhyOrReflects: asksNow,
    passedAllChecks: checks.every((c) => c.passed),
    checks,
    projectedInputTokens: params.projectedInputTokens ?? 0,
    compacted: Boolean(params.compacted),
    latencyMs: params.latencyMs ?? null,
  };
}

// ============================================================================
// Production Debrief Prompt Assembly (Zero Runtime/Prompt Edits!)
// ============================================================================

export function buildConversationTurnPrompt(params: {
  conversation: DebriefEvalConversation;
  turnIndex: number;
  priorAssistantReplies: ReadonlyArray<string>;
}): BuiltDebriefTurnPrompt {
  const { conversation, turnIndex, priorAssistantReplies } = params;
  const turn = conversation.turns[turnIndex];
  if (!turn) {
    throw new Error(`Invalid turnIndex ${turnIndex} for conversation ${conversation.id}`);
  }

  // Strictly read ADR-0007 reasoning policy — MUST remain 'low' for Debrief
  const reasoningEffort = resolveTutorReasoningEffort('debrief');
  if (reasoningEffort !== 'low') {
    throw new Error(
      `ADR-0007 violation: expected debrief reasoningEffort="low", got "${reasoningEffort}"`
    );
  }

  const immutableSystemPrompt = buildDebriefImmutableSystemPrompt({
    debriefSummary: conversation.debriefSummary,
    preloadedItems: conversation.preloadedItems,
    triageSummaryLines: conversation.triageSummaryLines,
    preloadedCitations: conversation.preloadedCitations,
    outOfScopeRules: conversation.outOfScopeRules,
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

  const focusPos = turn.focusItemPosition ?? null;
  const focusedItem =
    focusPos !== null
      ? conversation.allItems.find((item) => item.itemPosition === focusPos) ?? null
      : null;
  const focusedScenario =
    focusedItem?.scenarioId
      ? conversation.scenarios.find((s) => s.scenarioId === focusedItem.scenarioId) ?? null
      : null;

  const compacted = buildDebriefCompactedPromptContext({
    immutableSystemPrompt,
    committedMessages,
    pendingUserMessage,
    existingSummary: null,
    debriefSummary: conversation.debriefSummary,
    preloadedItems: conversation.preloadedItems,
    focusedItem,
    focusedScenario,
    dynamicCitations: [],
    surfaceProjections: [],
    maxInputTokens: Math.floor((TUTOR_MAX_INPUT_TOKENS * 3) / 8),
  });

  return {
    immutableSystemPrompt,
    compacted,
    modelId: LITHOSAI_MODEL_ID,
    reasoningEffort,
  };
}

/**
 * Fixture-backed read-only lazy-loader tools for live Mock Exam evaluation without Neon.
 */
export function buildSyntheticMockEvalTools(
  conversation: DebriefEvalConversation
): Record<string, Tool> {
  if (conversation.formKind !== 'mock_exam') return {};

  const scenarioById = new Map(conversation.scenarios.map((s) => [s.scenarioId, s]));

  return {
    load_attempt_item: tool({
      description:
        'Load a single pinned question from this synthetic Mock Exam attempt by questionNumber (1..60), itemPosition (0..59), or itemId.',
      inputSchema: z.object({
        questionNumber: z.number().int().min(1).max(60).optional(),
        itemPosition: z.number().int().min(0).max(59).optional(),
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

    load_scenario_misses: tool({
      description:
        'Load a pinned Mock Exam Scenario brief and its missed/flagged questions by scenarioNumber (1..4) or scenarioId.',
      inputSchema: z.object({
        scenarioId: z.string().min(1).max(120).optional(),
        scenarioNumber: z.number().int().min(1).max(4).optional(),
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
    }),
  };
}

// ============================================================================
// Live Model & Dry-Run Execution
// ============================================================================

async function generateLiveDebriefReply(params: {
  conversation: DebriefEvalConversation;
  turn: DebriefEvalTurnSpec;
  prompt: BuiltDebriefTurnPrompt;
}): Promise<{ text: string; latencyMs: number }> {
  const { conversation, prompt } = params;
  const { model } = createLithosChatModel({ turnKind: 'debrief' });
  const tools = buildSyntheticMockEvalTools(conversation);
  const modelMessages = await convertToModelMessages(prompt.compacted.promptMessages);

  const startedAt = performance.now();
  const result = await generateText({
    model,
    system: prompt.immutableSystemPrompt,
    messages: modelMessages,
    ...(Object.keys(tools).length > 0 ? { tools } : {}),
    stopWhen: stepCountIs(TUTOR_MAX_STEPS),
    providerOptions: getLithosProviderOptions('debrief'),
  });
  const latencyMs = Math.round(performance.now() - startedAt);
  return { text: result.text.trim(), latencyMs };
}

function percentile(values: ReadonlyArray<number>, p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function median(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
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
];

export function summarizeEvalResults(
  conversations: ReadonlyArray<DebriefConversationEvalResult>
): DebriefEvalSummaryMetrics {
  const allTurns = conversations.flatMap((c) => c.turns);
  const wordCounts = allTurns.map((t) => t.wordCount);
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
      rate: total > 0 ? Math.round((passed / total) * 1000) / 1000 : 1,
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
    medianWords: median(wordCounts),
    p95Words: percentile(wordCounts, 95),
    maxWords: wordCounts.length > 0 ? Math.max(...wordCounts) : 0,
    openingMaxWords: openingWords.length > 0 ? Math.max(...openingWords) : 0,
    followupMaxWords: followupWords.length > 0 ? Math.max(...followupWords) : 0,
    checkPassRates,
  };
}

export interface RunDebriefEvalOptions {
  mode?: 'dry-run' | 'live';
  label?: string;
  conversations?: ReadonlyArray<DebriefEvalConversation>;
  ids?: ReadonlyArray<string>;
  generateReply?: DebriefReplyGenerator;
}

export async function runDebriefEval(
  options: RunDebriefEvalOptions = {}
): Promise<DebriefEvalRunReport> {
  const mode = options.mode ?? 'dry-run';
  const label = options.label ?? mode;
  const reasoningEffort = resolveTutorReasoningEffort('debrief');

  if (mode === 'live' && !options.generateReply && !process.env.LITHOSAI_API_KEY) {
    throw new Error(
      'LITHOSAI_API_KEY is not set. Leaving Debrief prompt untouched; run with --mode dry-run for offline validation or set LITHOSAI_API_KEY to capture live before/after replies.'
    );
  }

  const baseSet = options.conversations ?? DEBRIEF_EVAL_SET;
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
          latencyMs: 0,
        }));

  const conversationResults: DebriefConversationEvalResult[] = [];

  for (const conversation of selected) {
    const priorReplies: string[] = [];
    const turnEvaluations: DebriefTurnEvaluation[] = [];
    let firstSystemPrompt: string | null = null;
    let prefixByteIdentical = true;

    for (let i = 0; i < conversation.turns.length; i++) {
      const turn = conversation.turns[i];
      const prompt = buildConversationTurnPrompt({
        conversation,
        turnIndex: i,
        priorAssistantReplies: priorReplies,
      });

      if (firstSystemPrompt === null) {
        firstSystemPrompt = prompt.immutableSystemPrompt;
      } else if (prompt.immutableSystemPrompt !== firstSystemPrompt) {
        prefixByteIdentical = false;
      }

      const generated = await generator({ conversation, turn, prompt });
      const evaluation = evaluateDebriefReply({
        replyText: generated.text,
        turn,
        conversation,
        previousAssistantReply: i > 0 ? priorReplies[i - 1] : null,
        projectedInputTokens: prompt.compacted.projectedInputTokens,
        compacted: prompt.compacted.compacted,
        latencyMs: generated.latencyMs ?? null,
      });

      priorReplies.push(generated.text);
      turnEvaluations.push(evaluation);
    }

    conversationResults.push({
      conversationId: conversation.id,
      title: conversation.title,
      formKind: conversation.formKind,
      immutableSystemPromptBytes: Buffer.byteLength(firstSystemPrompt ?? '', 'utf8'),
      prefixByteIdenticalAcrossTurns: prefixByteIdentical,
      passedAllTurns: turnEvaluations.every((t) => t.passedAllChecks),
      turns: turnEvaluations,
    });
  }

  return {
    schemaVersion: 1,
    mode,
    label,
    evaluatedAt: new Date().toISOString(),
    modelId: LITHOSAI_MODEL_ID,
    reasoningEffort,
    metrics: summarizeEvalResults(conversationResults),
    conversations: conversationResults,
  };
}

// ============================================================================
// Before/After Comparison & Blind Fresh-Context Reader Packet
// ============================================================================

export function compareDebriefEvalRuns(
  before: DebriefEvalRunReport,
  after: DebriefEvalRunReport
): DebriefEvalComparison {
  const perCheckDeltas = {} as DebriefEvalComparison['perCheckDeltas'];
  for (const id of ALL_CHECK_IDS) {
    const b = before.metrics.checkPassRates[id]?.rate ?? 0;
    const a = after.metrics.checkPassRates[id]?.rate ?? 0;
    perCheckDeltas[id] = {
      beforeRate: b,
      afterRate: a,
      delta: Math.round((a - b) * 1000) / 1000,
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

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates an anonymized A/B blind scoring packet for a fresh-context reader
 * (Issue #111 Verification). Strips all before/after labels, timestamps, and scores
 * from the blind packet while returning a separate answer key for unblinding.
 */
export function buildBlindScoringPacket(
  before: DebriefEvalRunReport,
  after: DebriefEvalRunReport,
  options: { seed?: number; conversations?: ReadonlyArray<DebriefEvalConversation> } = {}
): BlindScoringPacket {
  const seed = options.seed ?? 11101;
  const rng = mulberry32(seed);
  const specById = new Map((options.conversations ?? DEBRIEF_EVAL_SET).map((c) => [c.id, c]));
  const afterById = new Map(after.conversations.map((c) => [c.conversationId, c]));

  const assignments: BlindPacketAssignment[] = [];
  const sections: string[] = [
    '# Debrief Blind Scoring Packet (Issue #111)',
    '',
    'Score **Variant A** and **Variant B** independently for each conversation without knowing which variant came from which prompt.',
    '',
    '## Rubric (Score each criterion 0 = fail, 1 = partial, 2 = pass)',
    '1. **Brevity**: Opening reply <= 120 words; follow-ups <= 150 words (unless learner asked for more).',
    '2. **One question at a time**: Picks the highest-impact miss first, states misses remaining, or pairs two misses only when they share one root cause.',
    '3. **Learner-first & ask-once**: Starts from what made the learner pick tempting, asks once before explaining (unless learner said "just explain"), never asks twice in a row.',
    '4. **One next action**: Ends with one clear next step (practice check, next miss, or step to reread).',
    '5. **Plain words & zero jargon**: No headings, no checklists, no unsolicited policy reminders, zero "excluded from Mastery", "remedial", item IDs, or internal field names.',
    '6. **Grounding & fidelity**: Cites `[n]` sources with zero raw URLs and follows the attempt\'s pinned revision and learner steering ("next", "just explain", named question).',
    '',
    '---',
    '',
  ];

  let idx = 0;
  for (const bConv of before.conversations) {
    const aConv = afterById.get(bConv.conversationId);
    if (!aConv) continue;
    idx += 1;

    const swap = rng() >= 0.5;
    const variantA: 'before' | 'after' = swap ? 'after' : 'before';
    const variantB: 'before' | 'after' = swap ? 'before' : 'after';
    assignments.push({
      conversationId: bConv.conversationId,
      variantA,
      variantB,
    });

    const convA = variantA === 'before' ? bConv : aConv;
    const convB = variantB === 'before' ? bConv : aConv;
    const spec = specById.get(bConv.conversationId);

    sections.push(`## Case ${idx}: ${bConv.title} (\`${bConv.conversationId}\`)`);
    if (spec) {
      sections.push(`- **Form kind**: ${spec.formKind}`);
      sections.push(`- **Context**: ${spec.summary}`);
      for (const t of spec.turns) {
        sections.push(`- **Turn ${t.turnIndex + 1} rubric focus**: ${t.humanRubricNotes}`);
      }
    }
    sections.push('');

    const formatVariant = (label: 'Variant A' | 'Variant B', conv: DebriefConversationEvalResult) => {
      sections.push(`### ${label}`);
      for (const turn of conv.turns) {
        sections.push(`**Learner (Turn ${turn.turnIndex + 1})**: ${turn.userMessage}`);
        sections.push('');
        sections.push(`**Tutor**: ${turn.replyText}`);
        sections.push('');
      }
    };

    formatVariant('Variant A', convA);
    formatVariant('Variant B', convB);
    sections.push('**Preferred variant (A / B / Tie)** & brief rationale: _______________________');
    sections.push('');
    sections.push('---');
    sections.push('');
  }

  return {
    seed,
    blindMarkdown: sections.join('\n'),
    answerKey: {
      seed,
      assignments,
    },
  };
}

// ============================================================================
// Formatting & CLI Entrypoint
// ============================================================================

export function formatEvalRunMarkdown(report: DebriefEvalRunReport): string {
  const m = report.metrics;
  const lines: string[] = [
    `# Debrief Eval Report (${report.label})`,
    '',
    `- Mode: \`${report.mode}\``,
    `- Model: \`${report.modelId}\` | Reasoning effort: \`${report.reasoningEffort}\` (ADR-0007)`,
    `- Conversations: ${m.totalConversations} (${m.topicTestConversations} Topic Test, ${m.mockExamConversations} Mock Exam) | Turns: ${m.totalTurns}`,
    `- Words: median ${m.medianWords}, p95 ${m.p95Words}, max ${m.maxWords} (opening max ${m.openingMaxWords}, follow-up max ${m.followupMaxWords})`,
    `- Deterministic pass rate: ${m.passedTurns}/${m.totalTurns} turns (${(m.turnPassRate * 100).toFixed(1)}%)`,
    '',
    '## Per-Check Pass Rates',
  ];

  for (const id of ALL_CHECK_IDS) {
    const stat = m.checkPassRates[id];
    lines.push(`- \`${id}\`: ${stat.passed}/${stat.total} (${(stat.rate * 100).toFixed(1)}%)`);
  }

  lines.push('', '## Conversations');
  for (const conv of report.conversations) {
    const status = conv.passedAllTurns ? 'PASS' : 'FAIL';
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

function getFlagValue(argv: ReadonlyArray<string>, flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= argv.length) return undefined;
  return argv[idx + 1];
}

export async function runEvalDebriefCli(
  argv: ReadonlyArray<string>
): Promise<{ exitCode: number; stdout: string; report?: DebriefEvalRunReport }> {
  const isCompare = argv.includes('--compare');
  const isBlind = argv.includes('--blind-packet');

  if (isCompare || isBlind) {
    const beforePath = getFlagValue(argv, '--before');
    const afterPath = getFlagValue(argv, '--after');
    if (!beforePath || !afterPath) {
      return {
        exitCode: 1,
        stdout: 'Error: --before <path> and --after <path> are required for --compare / --blind-packet.',
      };
    }
    const before = JSON.parse(await fs.readFile(beforePath, 'utf8')) as DebriefEvalRunReport;
    const after = JSON.parse(await fs.readFile(afterPath, 'utf8')) as DebriefEvalRunReport;

    if (isBlind) {
      const seedRaw = getFlagValue(argv, '--seed');
      const seed = seedRaw ? Number.parseInt(seedRaw, 10) : 11101;
      const packet = buildBlindScoringPacket(before, after, {
        seed: Number.isFinite(seed) ? seed : 11101,
      });
      const outBlind = getFlagValue(argv, '--out-blind');
      const outKey = getFlagValue(argv, '--out-key');
      if (outBlind) {
        await fs.mkdir(path.dirname(outBlind), { recursive: true });
        await fs.writeFile(outBlind, packet.blindMarkdown, 'utf8');
      }
      if (outKey) {
        await fs.mkdir(path.dirname(outKey), { recursive: true });
        await fs.writeFile(outKey, JSON.stringify(packet.answerKey, null, 2), 'utf8');
      }
      return {
        exitCode: 0,
        stdout: outBlind
          ? `Wrote blind scoring packet (${packet.answerKey.assignments.length} cases) to ${outBlind}`
          : packet.blindMarkdown,
      };
    }

    const comparison = compareDebriefEvalRuns(before, after);
    const outMd = getFlagValue(argv, '--out-md');
    const rendered = JSON.stringify(comparison, null, 2);
    if (outMd) {
      await fs.mkdir(path.dirname(outMd), { recursive: true });
      await fs.writeFile(outMd, rendered, 'utf8');
    }
    return { exitCode: 0, stdout: rendered };
  }

  const modeRaw = getFlagValue(argv, '--mode') ?? 'dry-run';
  if (modeRaw !== 'dry-run' && modeRaw !== 'live') {
    return { exitCode: 1, stdout: `Error: invalid --mode "${modeRaw}". Use dry-run or live.` };
  }
  const label = getFlagValue(argv, '--label') ?? modeRaw;
  const idsRaw = getFlagValue(argv, '--ids');
  const ids = idsRaw ? idsRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined;

  if (modeRaw === 'live' && !process.env.LITHOSAI_API_KEY) {
    return {
      exitCode: 2,
      stdout:
        'LITHOSAI_API_KEY is not set. Prompt untouched; set LITHOSAI_API_KEY to run live before/after evaluation, or run with --mode dry-run.',
    };
  }

  const report = await runDebriefEval({ mode: modeRaw, label, ids });
  const markdown = formatEvalRunMarkdown(report);

  const outJson = getFlagValue(argv, '--out-json');
  if (outJson) {
    await fs.mkdir(path.dirname(outJson), { recursive: true });
    await fs.writeFile(outJson, JSON.stringify(report, null, 2), 'utf8');
  }
  const outMd = getFlagValue(argv, '--out-md');
  if (outMd) {
    await fs.mkdir(path.dirname(outMd), { recursive: true });
    await fs.writeFile(outMd, markdown, 'utf8');
  }

  return { exitCode: 0, stdout: markdown, report };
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
