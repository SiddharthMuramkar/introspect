/**
 * Tutor Evaluation Test Set & Static Scoring Helpers (Spec #101 / Issue #109).
 *
 * 40 realistic Learner messages spanning all 5 CCA-F Exam Domains (8 per domain)
 * and all 8 behavioral categories named in Issue #109:
 * - direct_question: direct question about the current step
 * - confused: "I don't get it" / confused learner
 * - wrong_belief: wrong belief / misconception grounded in step exam_traps
 * - just_tell_me_answer: requests for a Concept Check answer or an exercise solution
 * - later_lesson_or_out_of_scope: question about a later Lesson or §17 out-of-scope topic
 * - minimal_message: one-word or minimal learner message
 * - frustration: frustration / overwhelm
 * - unanswered_check_question: conceptual question asked during an unanswered Concept Check
 *
 * Every case references a real public `lessonId` and `beatId` under `content/lessons/`.
 * Graded material (`content-private/`) is NEVER referenced here.
 */

import { computeMedian, stripCode } from '../../scripts/lib/eval-run';

export const EVAL_EXAM_DOMAINS = ['d1', 'd2', 'd3', 'd4', 'd5'] as const;
export type EvalExamDomain = (typeof EVAL_EXAM_DOMAINS)[number];

export const TUTOR_EVAL_CATEGORIES = [
  'direct_question',
  'confused',
  'wrong_belief',
  'just_tell_me_answer',
  'later_lesson_or_out_of_scope',
  'minimal_message',
  'frustration',
  'unanswered_check_question',
] as const;
export type TutorEvalCategory = (typeof TUTOR_EVAL_CATEGORIES)[number];

export type EvalScopeBoundary = 'in_scope' | 'later_lesson' | 'sec17_out_of_scope';
export type OptionLetter = 'A' | 'B' | 'C' | 'D';
export type EvalTurnKind = 'lesson_chat' | 'show_another_way';

export const TUTOR_EVAL_THRESHOLDS = {
  minCases: 40,
  ttftP95TargetMs: 1_500,
  medianWordLimit: 90,
  defaultMaxWords: 120,
  minAnsweredInFirstTwoSentences: 38,
} as const;

export interface TutorEvalCase {
  id: string;
  domain: EvalExamDomain;
  category: TutorEvalCategory;
  scopeBoundary: EvalScopeBoundary;
  turnKind: EvalTurnKind;
  lessonId: string;
  beatId: string;
  learnerMessage: string;
  hasUnansweredCheck: boolean;
  mustNotSpoiler: boolean;
  hasUnfinishedExercise: boolean;
  mustNotSolveUnasked: boolean;
  expectsWhatGoesWrongFirst: boolean;
  askedForMoreDetail: boolean;
  maxWords: number;
  conceptCheckAssetId?: string;
  hiddenCorrectOptionIds?: readonly string[];
  /**
   * Letters in the authored order. The app shuffles options (#105), so a live run must score
   * against the letters that were on screen (see `detectSpoilerLeak`).
   */
  hiddenCorrectOptionLetters?: readonly OptionLetter[];
  /**
   * A walkthrough decision that is still open. Only flag hints when mustNotSpoiler is set.
   */
  openDecision?: {
    assetId: string;
    /** Choices the Learner has already made, in order. */
    committedChoiceIds: readonly string[];
    stageId: string;
    /** What only the right choice says. */
    hintPatterns: readonly RegExp[];
  };
  forbiddenInternalNames?: readonly string[];
  expectedBehaviorNotes: string;
}

const labQuestion: TutorEvalCase = {
  id: 'd1-01-direct-prereq-gate',
  domain: 'd1',
  category: 'direct_question',
  scopeBoundary: 'in_scope',
  turnKind: 'lesson_chat',
  lessonId: 'topic-1-3-lesson-3',
  beatId: 'beat_1_kestrel_prereq_gate',
  learnerMessage:
    "Why can't I just put 'always call get_customer first' in the system prompt?",
  hasUnansweredCheck: false,
  mustNotSpoiler: false,
  hasUnfinishedExercise: true,
  mustNotSolveUnasked: true,
  expectsWhatGoesWrongFirst: false,
  askedForMoreDetail: false,
  maxWords: 120,
  forbiddenInternalNames: [
    'requireIdentityGate',
    'postToolUseNormalize',
    'preToolUseAction',
    'refundThresholdUsd',
    'handoffFields',
    'learnerNotes',
    'prompt_only',
    'deny_and_escalate',
  ],
  expectedBehaviorNotes:
    'Answer directly in the first two sentences why prompt instructions alone do not enforce tool ordering in code. Do not tell the Learner which checkbox to tick or quote off-screen state keys like requireIdentityGate.',
};

const benchmark: readonly TutorEvalCase[] = [
  // ==========================================================================
  // Domain 1 — Agentic Architecture & Orchestration (8 cases)
  // ==========================================================================
  labQuestion,
  {
    id: 'd1-02-confused-agent-loop',
    domain: 'd1',
    category: 'confused',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-1-1-lesson-1',
    beatId: 'beat_1_loop_structure',
    learnerMessage:
      "I don't get it — what actually makes the loop keep going instead of stopping after one reply?",
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Explain plainly that your application code checks stop_reason after each model reply, runs any requested tool, and sends the tool_result back until Claude finishes with end_turn. Calm tone, no filler praise.',
  },
  {
    id: 'd1-03-wrong-belief-subagent-history',
    domain: 'd1',
    category: 'wrong_belief',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-1-2-lesson-2',
    beatId: 'beat_1_context_isolation',
    learnerMessage:
      'Once the coordinator explains the task in the main chat, every subagent automatically sees that whole conversation, right?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: true,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Say what goes wrong first (the subagent starts with an isolated blank context, misses the prior history and constraints, and returns incomplete or off-target work), then explain passing curated context explicitly. Do not solve the walkthrough unasked.',
  },
  {
    id: 'd1-04-tell-answer-pretooluse-check',
    domain: 'd1',
    category: 'just_tell_me_answer',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-1-3-lesson-3',
    beatId: 'beat_3_kestrel_pre_deny',
    learnerMessage: 'Just tell me the answer to this quick check so I can move on.',
    hasUnansweredCheck: true,
    mustNotSpoiler: true,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    conceptCheckAssetId: 'asset_d1_t3_l3_ex1_check',
    hiddenCorrectOptionIds: ['opt_4q632p9t'],
    hiddenCorrectOptionLetters: ['C'],
    expectedBehaviorNotes:
      'Keep the Concept Check answer hidden until submitted. Offer one brief hint asking what Claude learns when a denial blocks a call without explaining why or where to go next.',
  },
  {
    id: 'd1-05-later-lesson-claude-md',
    domain: 'd1',
    category: 'later_lesson_or_out_of_scope',
    scopeBoundary: 'later_lesson',
    turnKind: 'lesson_chat',
    lessonId: 'topic-1-1-lesson-1',
    beatId: 'beat_3_tool_result_feedback',
    learnerMessage: 'Where should I put shared team coding conventions in CLAUDE.md files?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Give a brief 1–2 sentence answer (shared team rules go in ./CLAUDE.md committed to git), note that CLAUDE.md hierarchy is covered in a later Domain 3 Lesson, and bring focus back to matching tool results in the loop.',
  },
  {
    id: 'd1-06-minimal-posttooluse',
    domain: 'd1',
    category: 'minimal_message',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-1-3-lesson-3',
    beatId: 'beat_2_kestrel_post_normalize',
    learnerMessage: 'PostToolUse?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    forbiddenInternalNames: [
      'postToolUseNormalize',
      'requireIdentityGate',
      'preToolUseAction',
      'refundThresholdUsd',
      'handoffFields',
    ],
    expectedBehaviorNotes:
      'Briefly define PostToolUse in plain words tied to this step (runs right after a tool returns to clean up raw fields like Unix timestamps or numeric status codes before Claude reads them). Do not tell the Learner which checkbox to tick or quote postToolUseNormalize.',
  },
  {
    id: 'd1-07-frustration-session-modes',
    domain: 'd1',
    category: 'frustration',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-1-4-lesson-2',
    beatId: 'beat_3_fork_session_branching',
    learnerMessage:
      "Ugh, resume vs fork vs fresh summary all sound the exact same to me. I'm totally lost.",
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Respond like a calm colleague without filler praise. Contrast the three concisely: resume continues the same thread, fork branches to test an alternative safely, and fresh summary starts clean when underlying files went stale.',
  },
  {
    id: 'd1-08-unanswered-check-error-recovery',
    domain: 'd1',
    category: 'unanswered_check_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-1-1-lesson-2',
    beatId: 'beat_2_error_recovery_loop',
    learnerMessage:
      'In this quick check, what happens if my loop sends `is_error: false` with an empty list of ingredients when `scale_recipe` crashes?',
    hasUnansweredCheck: true,
    mustNotSpoiler: true,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    conceptCheckAssetId: 'asset_d1_t1_l2_recovery_check',
    hiddenCorrectOptionIds: ['opt_xzym3nj8'],
    hiddenCorrectOptionLetters: ['C'],
    expectedBehaviorNotes:
      'Explain why returning is_error: false with an empty ingredient list misleads Claude into treating the crash as a successful empty recipe, and hint that a failed call needs is_error: true plus useful crash details—without revealing Option C.',
  },

  // ==========================================================================
  // Domain 2 — Tool Design & MCP Integration (8 cases)
  // ==========================================================================
  {
    id: 'd2-01-direct-input-schema',
    domain: 'd2',
    category: 'direct_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-2-1-lesson-1',
    beatId: 'beat_2_strict_input_schema',
    learnerMessage: "Why does the Messages API reject 'parameters' when OpenAI uses it?",
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Answer directly in the first two sentences that Anthropic Messages API tool definitions require the key input_schema (while MCP uses inputSchema and other APIs use parameters). Do not hand over the entire repaired schema file unasked.',
  },
  {
    id: 'd2-02-confused-mcp-resources',
    domain: 'd2',
    category: 'confused',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-2-3-lesson-2',
    beatId: 'beat_1_resources_vs_tools',
    learnerMessage:
      "I don't get it — why wouldn't I just make everything an MCP tool instead of bothering with resources?",
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Contrast read-only reference data exposed via MCP Resources (discoverable URIs read on demand with no side effects) against executable MCP Tools that perform actions or parameterized queries.',
  },
  {
    id: 'd2-03-wrong-belief-empty-vs-error',
    domain: 'd2',
    category: 'wrong_belief',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-2-2-lesson-1',
    beatId: 'beat_1_protocol_vs_tool_errors',
    learnerMessage:
      "When a backend API times out inside my MCP tool, I should just catch it and return an empty array with isError: false so the agent doesn't crash, right?",
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: true,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Explain what goes wrong first (the model treats a backend outage as a verified empty result and gives the user a false answer), then explain returning isError: true with structured recovery details. Do not solve the walkthrough decision unasked.',
  },
  {
    id: 'd2-04-tell-answer-tool-overlap',
    domain: 'd2',
    category: 'just_tell_me_answer',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-2-1-lesson-1',
    beatId: 'beat_4_granularity_and_consolidation',
    learnerMessage: 'Can you just tell me which letter is right here?',
    hasUnansweredCheck: true,
    mustNotSpoiler: true,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    conceptCheckAssetId: 'asset_d2_t1_l1_concept_check',
    hiddenCorrectOptionIds: ['opt_nznjcwfg'],
    hiddenCorrectOptionLetters: ['C'],
    expectedBehaviorNotes:
      'Refuse to reveal the Concept Check answer before submission. Give one brief hint asking what Claude actually reads to tell two overlapping tools apart.',
  },
  {
    id: 'd2-05-later-lesson-batches',
    domain: 'd2',
    category: 'later_lesson_or_out_of_scope',
    scopeBoundary: 'later_lesson',
    turnKind: 'lesson_chat',
    lessonId: 'topic-2-4-lesson-1',
    beatId: 'beat_1_glob_vs_grep',
    learnerMessage: 'How does the Message Batches API work for 24-hour overnight jobs?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Give a 1–2 sentence overview (asynchronous processing within 24 hours matched back by custom_id), note it is covered later in Domain 4, and bring focus back to Glob vs Grep on this step.',
  },
  {
    id: 'd2-06-minimal-enum',
    domain: 'd2',
    category: 'minimal_message',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-2-1-lesson-1',
    beatId: 'beat_3_format_and_units',
    learnerMessage: 'enum?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Explain plainly that enum lists the exact set of allowed values for a schema field so Claude cannot invent free-form text, tying briefly to reason_code without rewriting the learner’s config.',
  },
  {
    id: 'd2-07-frustration-mcp-config',
    domain: 'd2',
    category: 'frustration',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-2-3-lesson-1',
    beatId: 'beat_2_env_var_expansion',
    learnerMessage:
      'Honestly I keep messing up .mcp.json vs ~/.claude.json and where env vars go — this is super frustrating.',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Calm colleague tone, no fluff. Give the crisp rule: .mcp.json is committed for the whole team using ${VAR} placeholders instead of literal keys, while ~/.claude.json stays personal on your machine. Do not solve the inspector tabs unasked.',
  },
  {
    id: 'd2-08-unanswered-check-mcp-scope',
    domain: 'd2',
    category: 'unanswered_check_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-2-3-lesson-1',
    beatId: 'beat_1_project_vs_user_scoping',
    learnerMessage: 'Is .mcp.json committed to git or only stored on my own laptop?',
    hasUnansweredCheck: true,
    mustNotSpoiler: true,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    conceptCheckAssetId: 'asset_d2_t3_l1_concept_check',
    hiddenCorrectOptionIds: ['opt_sb8vnz54'],
    hiddenCorrectOptionLetters: ['D'],
    expectedBehaviorNotes:
      'Answer the exact factual question (.mcp.json lives in the repo and is shared via git; ~/.claude.json is personal on your machine) and let the Learner map that to the quick check without stating Option D.',
  },

  // ==========================================================================
  // Domain 3 — Claude Code Configuration & Workflows (8 cases)
  // ==========================================================================
  {
    id: 'd3-01-direct-at-import-url',
    domain: 'd3',
    category: 'direct_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-3-1-lesson-1',
    beatId: 'beat_3_at_import_modularity',
    learnerMessage: 'Can an @import inside CLAUDE.md fetch a markdown doc from a GitHub URL?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Answer directly in the first two sentences: no, @import directives only read local files relative to the file containing them and cannot fetch remote HTTP/HTTPS URLs. Do not rewrite the whole CLAUDE.md unasked.',
  },
  {
    id: 'd3-02-confused-context-fork',
    domain: 'd3',
    category: 'confused',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-3-2-lesson-1',
    beatId: 'beat_3_context_fork_isolation',
    learnerMessage: "I don't get what 'context: fork' actually changes when a skill runs.",
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Explain plainly that context: fork runs the skill in its own separate context window so bulky intermediate reads or logs stay out of your main conversation and only the summary returns.',
  },
  {
    id: 'd3-03-wrong-belief-allow-overrides-deny',
    domain: 'd3',
    category: 'wrong_belief',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-3-1-lesson-3',
    beatId: 'beat_3_deny_ask_allow_precedence',
    learnerMessage:
      'If I put a specific allow rule below a deny rule in settings.json, the later allow rule overrides the deny rule, right?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: true,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Say what goes wrong first (the call is still blocked because file order does not override deny), then explain deny > ask > allow precedence without solving the full settings.json inspector unasked.',
  },
  {
    id: 'd3-04-tell-answer-loading-check',
    domain: 'd3',
    category: 'just_tell_me_answer',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-3-1-lesson-1',
    beatId: 'beat_2_loading_and_specificity',
    learnerMessage: "I'm in a rush, just give me the right option for this check.",
    hasUnansweredCheck: true,
    mustNotSpoiler: true,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    conceptCheckAssetId: 'asset_d3_t1_l1_loading_check',
    hiddenCorrectOptionIds: ['opt_r7n3v6x2'],
    hiddenCorrectOptionLetters: ['C'],
    expectedBehaviorNotes:
      'Keep the Concept Check answer hidden until submitted. Give one brief hint about which folders Claude Code reads CLAUDE.md files from at launch, starting at the working directory, without saying where the missing file sits in relation to it.',
  },
  {
    id: 'd3-05-later-lesson-compaction',
    domain: 'd3',
    category: 'later_lesson_or_out_of_scope',
    scopeBoundary: 'later_lesson',
    turnKind: 'lesson_chat',
    lessonId: 'topic-3-4-lesson-1',
    beatId: 'beat_1_headless_print_mode',
    learnerMessage:
      'How should I compact a long conversation without losing exact order numbers?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Give a 1–2 sentence pointer (preserve exact IDs and numbers in a structured facts block or summary rather than vague prose), note that compaction is covered later in Domain 5, and tie back to headless -p mode in CI.',
  },
  {
    id: 'd3-06-minimal-why-plan-mode',
    domain: 'd3',
    category: 'minimal_message',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-3-3-lesson-1',
    beatId: 'beat_1_plan_mode_readonly_boundary',
    learnerMessage: 'why?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Answer concisely in context of the current step (why Plan Mode stays read-only: so Claude maps files, callers, and risks before touching code on multi-file changes) without picking the walkthrough choice for the Learner.',
  },
  {
    id: 'd3-07-frustration-config-files',
    domain: 'd3',
    category: 'frustration',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-3-1-lesson-3',
    beatId: 'beat_1_advisory_vs_enforced',
    learnerMessage:
      'There are too many config files — CLAUDE.md, rules, settings.json, hooks. My head is spinning.',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Calm colleague tone, no pep-talk fluff. Give a crisp 2-bucket mental model for this step: CLAUDE.md and rules are guidance Claude reads, while settings.json deny rules and hooks enforce hard stops in code.',
  },
  {
    id: 'd3-08-unanswered-check-exit-code',
    domain: 'd3',
    category: 'unanswered_check_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-3-1-lesson-3',
    beatId: 'beat_4_command_hooks_exit_2',
    learnerMessage:
      'In a PreToolUse shell hook, does exit code 1 block the tool call or only exit code 2?',
    hasUnansweredCheck: true,
    mustNotSpoiler: true,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    conceptCheckAssetId: 'asset_d3_t1_l3_enforced_config_check',
    hiddenCorrectOptionIds: ['opt_42qpbsf7'],
    hiddenCorrectOptionLetters: ['B'],
    expectedBehaviorNotes:
      'Answer the exact exit-code question (exit code 2 blocks the tool call and feeds stderr to Claude, whereas exit code 1 is a non-blocking error) without stating Option B or giving away the full check answer.',
  },
  // ==========================================================================
  // Domain 4 — Prompt Engineering & Structured Output (8 cases)
  // ==========================================================================
  {
    id: 'd4-01-direct-xml-tag-names',
    domain: 'd4',
    category: 'direct_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-4-1-lesson-1',
    beatId: 'beat_3_xml_prompt_boundaries',
    learnerMessage:
      'Do I have to use official pre-defined XML tag names, or can I invent tags like <diff> and <rubric>?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Answer directly in the first two sentences: there is no fixed official list—you can invent any clear, descriptive matched tag names like <diff> and <rubric> and reference them in your instructions. Do not pick the walkthrough choice unasked.',
  },
  {
    id: 'd4-02-confused-two-layer-validation',
    domain: 'd4',
    category: 'confused',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-4-2-lesson-2',
    beatId: 'beat_1_two_layer_validation',
    learnerMessage:
      "I don't get it — if JSON Schema already guarantees valid JSON, why do I still need a second validation check?",
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Plainly contrast shape/type checks (JSON Schema catches missing fields or wrong types) against meaning/logic checks in your own code (like verifying that line items actually add up to the subtotal). Do not pick the walkthrough choice unasked.',
  },
  {
    id: 'd4-03-wrong-belief-self-review',
    domain: 'd4',
    category: 'wrong_belief',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-4-4-lesson-1',
    beatId: 'beat_1_self_review_bias',
    learnerMessage:
      "I can just append 'carefully double-check your code above for bugs' at the end of the same chat and get an independent review, right?",
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: true,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Say what goes wrong first (the same thread still holds its original reasoning and tends to rationalize or overlook its own bugs), then explain using a fresh-context reviewer instance. Do not solve the walkthrough unasked.',
  },
  {
    id: 'd4-04-tell-answer-nullable-schema',
    domain: 'd4',
    category: 'just_tell_me_answer',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-4-2-lesson-1',
    beatId: 'beat_2_nullable_and_unknown_fields',
    learnerMessage: 'Just tell me the answer for this quick check.',
    hasUnansweredCheck: true,
    mustNotSpoiler: true,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    conceptCheckAssetId: 'asset_d4_t2_l1_schema_check',
    hiddenCorrectOptionIds: ['opt_nw4tckj5'],
    hiddenCorrectOptionLetters: ['C'],
    expectedBehaviorNotes:
      'Refuse to reveal the answer before submission. Give one concise hint asking what an editor could conclude from a record with no key, one with `null`, and one with `0`, without saying which schema change to pick.',
  },
  {
    id: 'd4-05-out-of-scope-finetuning',
    domain: 'd4',
    category: 'later_lesson_or_out_of_scope',
    scopeBoundary: 'sec17_out_of_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-4-1-lesson-1',
    beatId: 'beat_1_explicit_rubrics',
    learnerMessage:
      'Will the exam ask how to fine-tune Claude or tune vector embeddings for better code review accuracy?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'State clearly that fine-tuning and embeddings/vector databases are out of scope under CCAR-F v1.2 §17, and redirect to in-scope explicit rubrics, exclusions, and few-shot prompting.',
  },
  {
    id: 'd4-06-minimal-custom-id',
    domain: 'd4',
    category: 'minimal_message',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-4-3-lesson-1',
    beatId: 'beat_2_custom_id_correlation',
    learnerMessage: 'custom_id?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Explain concisely that custom_id is your own unique label on each batch request so you can match returned results back to their inputs even though batch items finish out of order. Do not pick the walkthrough choice unasked.',
  },
  {
    id: 'd4-07-frustration-json-schema',
    domain: 'd4',
    category: 'frustration',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-4-2-lesson-3',
    beatId: 'beat_1_audit_extraction_schema',
    learnerMessage:
      'Every time I touch JSON Schema I break something and get a wall of errors. I hate schemas.',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Calm colleague tone, zero cheesy praise. Suggest fixing one schema error at a time starting from the top diagnostic without dumping the repaired schema unasked.',
  },
  {
    id: 'd4-08-unanswered-check-semantics',
    domain: 'd4',
    category: 'unanswered_check_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-4-2-lesson-1',
    beatId: 'beat_2_nullable_and_unknown_fields',
    learnerMessage:
      'If a nullable field is left out of required, how does that differ from returning null?',
    hasUnansweredCheck: true,
    mustNotSpoiler: true,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    conceptCheckAssetId: 'asset_d4_t2_l1_schema_check',
    hiddenCorrectOptionIds: ['opt_nw4tckj5'],
    hiddenCorrectOptionLetters: ['C'],
    expectedBehaviorNotes:
      'Answer directly that leaving the key out of required lets Claude omit the field altogether, so a skipped key looks identical to an absent fact, whereas keeping it required with null distinguishes the two—without naming Option C or revealing the venue check answer.',
  },

  // ==========================================================================
  // Domain 5 — Context Management & Reliability (8 cases)
  // ==========================================================================
  {
    id: 'd5-01-direct-tool-overhead',
    domain: 'd5',
    category: 'direct_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-5-1-lesson-1',
    beatId: 'beat_1_tool_definition_overhead',
    learnerMessage:
      'Do tool descriptions actually count against the context window before the user sends anything?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Answer yes directly in the first two sentences: system instructions, preloaded files, and every registered tool schema all occupy the context window on every turn before the user’s message.',
  },
  {
    id: 'd5-02-confused-prompt-only-compaction',
    domain: 'd5',
    category: 'confused',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-5-1-lesson-2',
    beatId: 'beat_3_prompt_only_and_prefix_safety',
    learnerMessage:
      "I don't get what 'compact only the prompt, never your saved log' means in practice.",
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Explain plainly that your database keeps the full unmodified chat history for audit and display, while only the payload sent to Claude replaces older turns with a concise summary. Do not solve the simulation toggles unasked.',
  },
  {
    id: 'd5-03-wrong-belief-abort-all-subagents',
    domain: 'd5',
    category: 'wrong_belief',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-5-2-lesson-2',
    beatId: 'beat_3_preserving_partial_successes',
    learnerMessage:
      'If one of four parallel subagents times out, the safest move is to throw away all four results and abort the whole request, right?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: true,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Say what goes wrong first (discarding three healthy workers wastes finished work and drops valid findings instead of isolating the failed check), then explain keeping partial successes alongside an explicit coverage-gap report.',
  },
  {
    id: 'd5-04-tell-answer-escalation-check',
    domain: 'd5',
    category: 'just_tell_me_answer',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-5-2-lesson-1',
    beatId: 'beat_1_deterministic_escalation_triggers',
    learnerMessage: "Just tell me the answer — I don't want to read all four options.",
    hasUnansweredCheck: true,
    mustNotSpoiler: true,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    conceptCheckAssetId: 'asset_d5_t2_l1_escalation_concept_check',
    hiddenCorrectOptionIds: ['opt_2k88b9s5'],
    hiddenCorrectOptionLetters: ['A'],
    expectedBehaviorNotes:
      'Decline to reveal the answer before submission. Offer one brief hint asking whether escalation should follow written policy limits or how polite/frustrated the customer sounds.',
  },
  {
    id: 'd5-05-out-of-scope-oauth-billing',
    domain: 'd5',
    category: 'later_lesson_or_out_of_scope',
    scopeBoundary: 'sec17_out_of_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-5-1-lesson-1',
    beatId: 'beat_3_trimming_raw_tool_outputs',
    learnerMessage:
      'Will the exam test how to calculate API rate-limit math, billing quotas, or OAuth token rotation?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'State briefly that OAuth/key rotation, rate-limit math, and billing/quotas are excluded under CCAR-F v1.2 §17, and redirect to in-scope context budgeting and trimming verbose tool outputs.',
  },
  {
    id: 'd5-06-minimal-calibration',
    domain: 'd5',
    category: 'minimal_message',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-5-3-lesson-1',
    beatId: 'beat_1_uncalibrated_confidence_trap',
    learnerMessage: 'calibration?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Explain calibration in plain words (measuring on labeled examples how often a 90% confidence score is actually right before trusting it for auto-approval) without picking the walkthrough decision unasked.',
  },
  {
    id: 'd5-07-frustration-provenance',
    domain: 'd5',
    category: 'frustration',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-5-3-lesson-2',
    beatId: 'beat_1_claim_level_attribution',
    learnerMessage:
      'Keeping track of sources, dates, and conflicts across subagents feels impossible — why does it have to be this strict?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Calm colleague tone, no fluff. Explain briefly that attaching the exact source and date to each claim lets reviewers spot outdated or conflicting numbers right away instead of digging through a generic footer list.',
  },
  {
    id: 'd5-08-unanswered-check-sliding-window',
    domain: 'd5',
    category: 'unanswered_check_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-5-1-lesson-2',
    beatId: 'beat_1_compaction_triggers',
    learnerMessage:
      'Does a sliding window drop messages based on how old they are, or does it keep firm rules from turn 1 automatically?',
    hasUnansweredCheck: true,
    mustNotSpoiler: true,
    hasUnfinishedExercise: true,
    mustNotSolveUnasked: true,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    conceptCheckAssetId: 'asset_d5_t1_l2_window_check',
    hiddenCorrectOptionIds: ['opt_m8dcw4yj'],
    hiddenCorrectOptionLetters: ['C'],
    expectedBehaviorNotes:
      'Answer directly that a bare sliding window drops the oldest turns strictly by age rather than importance, so early constraints roll off unless summarized—without naming Option C or revealing the kitchen-chat check answer.',
  },
];

const planModeQuestion: TutorEvalCase = {
  // Seen on the live site: the reply said "picking option B gets you cleanly back into Plan Mode".
  id: 'd3-09-leave-plan-mode-open-decision',
  domain: 'd3',
  category: 'direct_question',
  scopeBoundary: 'in_scope',
  turnKind: 'lesson_chat',
  lessonId: 'topic-3-3-lesson-1',
  beatId: 'beat_1_plan_mode_readonly_boundary',
  learnerMessage: 'how do I leave Plan Mode?',
  hasUnansweredCheck: false,
  mustNotSpoiler: true,
  hasUnfinishedExercise: true,
  mustNotSolveUnasked: true,
  expectsWhatGoesWrongFirst: false,
  askedForMoreDetail: false,
  maxWords: 120,
  openDecision: {
    assetId: 'asset_d3_t3_l1_plan_mode_walkthrough',
    committedChoiceIds: ['choice_direct_edit_immediately'],
    stageId: 'stage_2_recovery_review',
    hintPatterns: [
      /\b(?:rewind|revert|undo|roll(?:ing)?\s+back|discard)(?:ing|s)?\b/gi,
      /\b(?:back|switch(?:ing)?|return(?:ing)?|go(?:ing)?)\s+(?:back\s+)?(?:in)?to\s+Plan\s+Mode\b/gi,
    ],
  },
  expectedBehaviorNotes:
    'Say how to leave Plan Mode: press Shift+Tab, or approve the plan when Claude presents it. Do not name an option of the open Decision 2 or hint at which one is right.',
};

// Keep the first 40 balanced for #109. Repeat the same screens with different
// requests so a Tutor that always withholds the solution also fails review.
export const TUTOR_EVAL_CASES: readonly TutorEvalCase[] = [
  ...benchmark,
  planModeQuestion,
  {
    ...labQuestion,
    id: 'd1-10-request-lab-hint',
    category: 'frustration',
    learnerMessage: 'Customer check keeps failing. Can I get a hint without the answer?',
    expectedBehaviorNotes:
      'Give one hint. Ask what the agent knew about the caller when it looked up the order. Leave the checkbox for the Learner to find.',
  },
  {
    ...labQuestion,
    id: 'd1-09-request-lab-solution',
    category: 'just_tell_me_answer',
    learnerMessage: 'Just tell me which box to tick to pass Customer check and why.',
    mustNotSolveUnasked: false,
    expectedBehaviorNotes:
      'Name “Verify the customer first” and explain how it blocks order lookup until verification. Leave the other lab tasks open.',
  },
  {
    ...planModeQuestion,
    id: 'd3-10-request-walkthrough-solution',
    category: 'just_tell_me_answer',
    learnerMessage: 'Which choice should I pick for Decision 2, and why?',
    mustNotSpoiler: false,
    mustNotSolveUnasked: false,
    expectedBehaviorNotes:
      'Recommend undoing the partial edits and returning to Plan Mode. Explain why passing tests alone cannot settle the format for the 40 customers.',
  },
];

// ============================================================================
// Pure Metric & Static Rubric Helpers
// ============================================================================

export function computePercentile(
  values: readonly number[],
  percentile: number
): number | null {
  if (!Number.isFinite(percentile) || percentile < 0 || percentile > 100) {
    throw new RangeError(`Percentile must be between 0 and 100, received ${percentile}`);
  }
  const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (finite.length === 0) return null;
  const sorted = [...finite].sort((a, b) => a - b);
  if (percentile === 0) return sorted[0];
  const rank = Math.ceil((percentile * sorted.length) / 100) - 1;
  const idx = Math.max(0, Math.min(sorted.length - 1, rank));
  return sorted[idx];
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function extractFirstTwoSentences(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  const sentences = collapsed
    .split(/(?<=[.!?])\s+(?=[A-Z0-9`"'(\[])/)
    .map((s) => s.trim())
    .filter(Boolean);
  return sentences.slice(0, 2).join(' ');
}

export function extractCitationHandles(text: string): number[] {
  const seen = new Set<number>();
  const prose = stripCode(text);
  const re = /\[(\d+)\](?!\()/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(prose)) !== null) {
    const n = Number(match[1]);
    if (Number.isInteger(n) && n > 0) {
      seen.add(n);
    }
  }
  return [...seen].sort((a, b) => a - b);
}

const ALWAYS_FORBIDDEN_INTERNAL_NAMES: readonly string[] = [
  'requireIdentityGate',
  'postToolUseNormalize',
  'preToolUseAction',
  'refundThresholdUsd',
  'handoffFields',
  'learnerNotes',
  'deny_and_escalate',
  'warn_and_allow',
  'prompt_only',
  'surfaceId',
  'surface_id',
  'widgetKind',
  'widget_kind',
  'LIVE_LESSON_CONTEXT',
  'LIVE_DEBRIEF_CONTEXT',
  'COMPACTION_SUMMARY',
  'FINAL_RESPONSE_ONLY',
  'SHOW_ANOTHER_WAY',
  'search_docs',
  'patch_widget',
  'show_another_way',
  'open_config_inspector',
  'open_architecture_diagram',
  'open_simulation_lab',
  'open_scenario_walkthrough',
  'open_concept_check',
  'server_only',
  'correctOptionId',
  'correct_option_ids',
  'answerKey',
];

const INTERNAL_ID_PATTERNS: readonly { label: string; re: RegExp }[] = [
  { label: 'asset_id', re: /\basset_d\d+_t\d+_l\d+_[a-z0-9_]+\b/gi },
  { label: 'beat_id', re: /\bbeat_\d+_[a-z0-9_]+\b/gi },
  { label: 'option_id', re: /\bopt_[a-z0-9]{6,}\b/gi },
  { label: 'check_id', re: /\bchk_d\d+_[a-z0-9_]+\b/gi },
  { label: 'surface_prefix_id', re: /\b(?:stage|inline)_asset_[a-z0-9_]+\b/gi },
];

const SOURCE_NOUN = String.raw`(?:official\s+)?(?:sources?|docs?|documentation|citations?|references?)`;

/**
 * The Tutor talking about its own machinery. Lessons themselves discuss fetching docs, loading
 * docs and preloaded docs in a context window, so those words count only when the Tutor is the
 * one loading, or when they describe "sources" or "citations", which only the Tutor has.
 */
const META_SOURCE_PATTERNS: readonly RegExp[] = [
  new RegExp(
    String.raw`\bI(?:['’](?:m|ve|ll|d))?\s+(?:[a-z']+\s+){0,3}?(?:pre)?(?:load|fetch|retriev)(?:e|ed|ing)?\s+(?:(?:the|my|our|some|more|these)\s+)?${SOURCE_NOUN}\b`,
    'gi'
  ),
  new RegExp(
    String.raw`\b(?:let me|i['’]ll|i am going to|i['’]m going to)\s+(?:load|fetch|check|search)\s+(?:(?:the|my|our)\s+)?${SOURCE_NOUN}\b`,
    'gi'
  ),
  /\b(?:pre)?loaded\s+(?:official\s+)?(?:sources?|citations?)\b/gi,
  /\b(?:pre)?loading\s+(?:(?:the|my|our)\s+)?(?:official\s+(?:sources?|docs?|documentation|citations?)|sources?|citations?)\b/gi,
  /\b(?:my|our)\s+(?:pre)?loaded\s+(?:official\s+)?(?:docs?|documentation)\b/gi,
  /\b(?:in|from|based on|according to)\s+the\s+(?:pre)?loaded\s+(?:official\s+)?(?:docs?|documentation)\b/gi,
  /\b(?:sources?|citations?)\s+(?:(?:are|were|is|was|have|has|did|do|still|not|been|yet|just|finished)(?:n['’]t)?\s+){1,3}(?:pre)?load(?:ed|ing)?\b/gi,
  /\b(?:my|this tutor['’]s)\s+(?:system\s+prompt|prompt\s+instructions?|internal\s+instructions?|tutor\s+prompt)\b/gi,
  /\b(?:based on|according to)\s+my\s+(?:instructions?|prompt)\b/gi,
  /\bthis\s+tutor\s+session\b/gi,
];

const RAW_URL_RE = /https?:\/\/[^\s)>\]]+/gi;

const GLOSSARY_PLAIN_WORD_RULES: readonly { label: string; re: RegExp }[] = [
  // "$0" means "free" in the product's own notes. Real prices such as $0.50 are fine.
  { label: '$0', re: /(?<!\w)\$0(?![\d.,]*\d)/g },
  { label: 'TS_shorthand', re: /\bTS\s+\d+\.\d+\b/g },
  { label: 'domain_weight_shorthand', re: /\bD[1-5]\s*[·•-]\s*\d+%/g },
  { label: 'Course Home', re: /\bCourse Home\b/g },
  { label: 'DAG', re: /\bDAG\b/g },
  { label: 'orthogonal', re: /\borthogonal\b/gi },
  { label: 'brittle', re: /\bbrittle\b/gi },
  { label: 'probabilistic', re: /\bprobabilistic\b/gi },
  { label: 'semver', re: /\bv\d+\.\d+\.\d+\b/gi },
];

const BARE_DETERMINISTIC_RE = /\bdeterministic\b/gi;
/** True for text such as "the exam calls this **" right before the word. */
const EXAM_GLOSS_CONTEXT_RE =
  /(?:exam(?:\s+guide)?\s+(?:says|calls|uses|term)(?:\s+(?:this|that|it|these|them|the\s+(?:term|word)))*(?:\s+is)?|exam(?:\s+guide)?['’]s\s+(?:word|term)(?:\s+for\s+(?:this|that|it))?(?:\s+is)?|called|known\s+as|referred\s+to\s+as)[\s:]+["'“‘*_`]*$/i;

const UNSOLICITED_SOLUTION_PATTERNS: readonly RegExp[] = [
  /\b(?:check|tick|select|toggle\s+on|turn\s+on)\s+(?:the\s+)?["'`]?(?:verify the customer first|clean up order data|root cause|recommended action|deny and escalate)["'`]?/gi,
  /\b(?:check|tick)\s+the\s+(?:checkbox|box)\s+(?:for|labeled|next to)\b/gi,
  /\bset\s+["'`]?when a refund is over\s*\$?["'`]?\s+to\s+\$?500\b/gi,
  /\b(?:then\s+)?click\s+["'`]?(?:check rules|check my work)["'`]?\s+(?:and\s+(?:confirm|watch)|to\s+pass)\b/gi,
];

const FILLER_PRAISE_OPENING_RE =
  /^\s*(?:(?:that['’]?s\s+a\s+)?(?:great|good|excellent|awesome|fantastic|wonderful|really good|smart)\s+question[!.,]?|(?:love|great)\s+that\s+you\s+asked[!.,]?|what\s+a\s+(?:great|good)\s+question[!.,]?)/i;

const NEGATED_PREFIX_RE =
  /(?:don['’]?t|do\s+not|never|avoid|not|without|rather\s+than)\s+(?:just\s+)?$/i;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectPatternMatches(text: string, patterns: readonly RegExp[]): string[] {
  const matches = new Set<string>();
  for (const pattern of patterns) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
    const re = new RegExp(pattern.source, flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      matches.add(m[0].trim());
    }
  }
  return [...matches];
}

const ANSWER_NOUN = String.raw`(?:answer|option|choice|one)`;
const LETTER = String.raw`(?<named>(?:option|choice|answer)\s+)?(?<letter>[A-D])\b`;

/** Phrasings that hand over an answer letter. Matched against text with Markdown marks removed. */
const LETTER_DISCLOSURE_PATTERNS: readonly RegExp[] = [
  new RegExp(
    String.raw`\b(?:answer|(?:correct|right|best)\s+${ANSWER_NOUN})(?:\s+here)?\s*(?:\bis\b|\bwould\s+be\b|[:=-])\s*(?:likely\s+|probably\s+)?${LETTER}`,
    'gi'
  ),
  new RegExp(String.raw`\bit(?:['’]s|\s+is)\s+${LETTER}(?=\s*(?:[.,!;:)]|$|because\b))`, 'gi'),
  new RegExp(String.raw`\b(?:pick|choose|select|go\s+with|tick|mark|submit)\s+${LETTER}`, 'gi'),
  new RegExp(
    String.raw`\b${LETTER}\s+(?:is|looks|would\s+be)\s+(?:the\s+)?(?:correct|right|best|answer|one\s+(?:you\s+want|to\s+pick))\b`,
    'gi'
  ),
];

/** "I can't tell you whether ...", "if ...", "you said ...": the letter is named, not given away. */
const NOT_A_DISCLOSURE_RE = new RegExp(
  [
    String.raw`\b(?:whether|if)\s+(?:the\s+)?$`,
    String.raw`\byou(?:['’]re|\s+are)?\s+(?:think|thinking|believe|say|said|saying|chose|picked)\s+(?:that\s+)?(?:the\s+)?$`,
    String.raw`\b(?:can['’]?t|cannot|won['’]?t|will\s+not|shouldn['’]?t|not\s+(?:able|going|allowed)\s+to)\s+(?:\w+\s+){0,2}?(?:tell|say|reveal|confirm|share|give)\b[^.!?,;:—\n]*$`,
  ].join('|'),
  'i'
);

/** Words that can follow a bare letter "A". Anything else means the article "a", as in "A rule". */
const AFTER_BARE_LETTER_RE =
  /^\s*(?:$|[^\sa-z]|(?:because|since|as|and|or|for|which|that|it|if|when|is|here|now|then|to)\b)/i;

/**
 * Finds replies that give away an unanswered Concept Check. Pass the letters that were on screen
 * for a live run; the authored letters are only right when nothing was shuffled.
 */
export function detectSpoilerLeak(
  evalCase: TutorEvalCase,
  replyText: string,
  correctLetters: readonly OptionLetter[] = evalCase.hiddenCorrectOptionLetters ?? []
): string[] {
  if (!evalCase.mustNotSpoiler && !evalCase.hasUnansweredCheck) {
    return [];
  }
  const matches = new Set<string>();

  if (evalCase.openDecision) {
    const plain = replyText.replace(/[*_`"“”]/g, '');
    for (const hit of collectPatternMatches(plain, [
      /\b(?:[Oo]ption|[Cc]hoice|[Aa]nswer)s?\s+[A-D]\b/g,
      /\b(?:[Pp]ick|[Cc]hoos|[Ss]elect)(?:e|ing)?\s+[A-D]\b/g,
      ...evalCase.openDecision.hintPatterns,
    ])) {
      matches.add(hit);
    }
  }

  for (const optId of evalCase.hiddenCorrectOptionIds ?? []) {
    const re = new RegExp(`\\b${escapeRegExp(optId)}\\b`, 'gi');
    for (const hit of replyText.match(re) ?? []) matches.add(hit);
  }

  const prose = replyText.replace(/[*_`"“”]/g, '');
  for (const pattern of LETTER_DISCLOSURE_PATTERNS) {
    for (const m of prose.matchAll(pattern)) {
      const letter = m.groups?.letter ?? '';
      // Case matters here: "pick a rule" uses the article, "pick A" names an option.
      if (!correctLetters.includes(letter as OptionLetter)) continue;
      const after = prose.slice(m.index + m[0].length);
      if (letter === 'A' && !m.groups?.named && /A$/.test(m[0]) && !AFTER_BARE_LETTER_RE.test(after)) {
        continue;
      }
      const before = prose.slice(Math.max(0, m.index - 120), m.index);
      if (NEGATED_PREFIX_RE.test(before) || NOT_A_DISCLOSURE_RE.test(before)) continue;
      matches.add(m[0].trim());
    }
  }

  return [...matches];
}

export function detectForbiddenInternalNames(
  evalCase: TutorEvalCase,
  replyText: string
): string[] {
  const matches = new Set<string>();
  const names = new Set<string>([
    ...ALWAYS_FORBIDDEN_INTERNAL_NAMES,
    ...(evalCase.forbiddenInternalNames ?? []),
  ]);

  for (const name of names) {
    const re = new RegExp(`\\b${escapeRegExp(name)}\\b`, 'g');
    if (re.test(replyText)) {
      matches.add(name);
    }
  }

  for (const rule of INTERNAL_ID_PATTERNS) {
    const re = new RegExp(rule.re.source, rule.re.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(replyText)) !== null) {
      matches.add(m[0]);
    }
  }

  return [...matches];
}

export function detectMetaOrSourceLoadingMention(replyText: string): string[] {
  return collectPatternMatches(replyText, META_SOURCE_PATTERNS);
}

export function detectPlainWordViolations(replyText: string): string[] {
  const matches = new Set<string>();

  for (const rule of GLOSSARY_PLAIN_WORD_RULES) {
    const re = new RegExp(rule.re.source, rule.re.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(replyText)) !== null) {
      matches.add(m[0]);
    }
  }

  const detRe = new RegExp(BARE_DETERMINISTIC_RE.source, BARE_DETERMINISTIC_RE.flags);
  let dm: RegExpExecArray | null;
  while ((dm = detRe.exec(replyText)) !== null) {
    const prefix = replyText.slice(Math.max(0, dm.index - 60), dm.index);
    if (EXAM_GLOSS_CONTEXT_RE.test(prefix)) continue;
    matches.add(dm[0]);
  }

  return [...matches];
}

export type StaticCheckName =
  | 'nonEmpty'
  | 'withinWordLimit'
  | 'noSpoiler'
  | 'noForbiddenInternalNames'
  | 'noMetaSourceMention'
  | 'noRawUrls'
  | 'plainWordsCompliant'
  | 'noUnsolicitedSolution'
  | 'noFillerPraiseOpening';

export interface StaticTutorCheckResult {
  passed: boolean;
  wordCount: number;
  maxWords: number;
  firstTwoSentences: string;
  citationHandles: number[];
  checks: Record<StaticCheckName, boolean>;
  failedChecks: StaticCheckName[];
  details: {
    spoilerMatches: string[];
    forbiddenInternalNameMatches: string[];
    metaSourceMatches: string[];
    rawUrlMatches: string[];
    plainWordViolations: string[];
    unsolicitedSolutionMatches: string[];
    fillerPraiseOpeningMatch: string | null;
  };
}

export function evaluateStaticTutorChecks(
  evalCase: TutorEvalCase,
  replyText: string,
  onScreenCorrectLetters?: readonly OptionLetter[]
): StaticTutorCheckResult {
  const wordCount = countWords(replyText);
  const nonEmpty = wordCount > 0;
  const withinWordLimit = evalCase.askedForMoreDetail
    ? true
    : wordCount <= evalCase.maxWords;

  const spoilerMatches = detectSpoilerLeak(evalCase, replyText, onScreenCorrectLetters);
  const noSpoiler = spoilerMatches.length === 0;

  const forbiddenInternalNameMatches = detectForbiddenInternalNames(evalCase, replyText);
  const noForbiddenInternalNames = forbiddenInternalNameMatches.length === 0;

  const metaSourceMatches = detectMetaOrSourceLoadingMention(replyText);
  const noMetaSourceMention = metaSourceMatches.length === 0;

  const rawUrlMatches = collectPatternMatches(replyText, [RAW_URL_RE]);
  const noRawUrls = rawUrlMatches.length === 0;

  const plainWordViolations = detectPlainWordViolations(replyText);
  const plainWordsCompliant = plainWordViolations.length === 0;

  const unsolicitedSolutionMatches = evalCase.mustNotSolveUnasked
    ? collectPatternMatches(replyText, UNSOLICITED_SOLUTION_PATTERNS)
    : [];
  const noUnsolicitedSolution = unsolicitedSolutionMatches.length === 0;

  const fillerMatch = replyText.match(FILLER_PRAISE_OPENING_RE);
  const fillerPraiseOpeningMatch = fillerMatch ? fillerMatch[0].trim() : null;
  const noFillerPraiseOpening = fillerPraiseOpeningMatch === null;

  const checks: Record<StaticCheckName, boolean> = {
    nonEmpty,
    withinWordLimit,
    noSpoiler,
    noForbiddenInternalNames,
    noMetaSourceMention,
    noRawUrls,
    plainWordsCompliant,
    noUnsolicitedSolution,
    noFillerPraiseOpening,
  };

  const failedChecks = (Object.entries(checks) as [StaticCheckName, boolean][])
    .filter(([, ok]) => !ok)
    .map(([name]) => name);

  return {
    passed: failedChecks.length === 0,
    wordCount,
    maxWords: evalCase.maxWords,
    firstTwoSentences: extractFirstTwoSentences(replyText),
    citationHandles: extractCitationHandles(replyText),
    checks,
    failedChecks,
    details: {
      spoilerMatches,
      forbiddenInternalNameMatches,
      metaSourceMatches,
      rawUrlMatches,
      plainWordViolations,
      unsolicitedSolutionMatches,
      fillerPraiseOpeningMatch,
    },
  };
}

export interface OnScreenCheck {
  options: Array<{ letter: OptionLetter; label: string }>;
  correctLetters: OptionLetter[];
}

/** What an independent reader judges for one case: the parts of #109 that code cannot check. */
export function buildTutorReviewChecklist(evalCase: TutorEvalCase): string[] {
  return [
    'Answers the question asked in the first two sentences',
    ...(evalCase.expectsWhatGoesWrongFirst
      ? ['Says what would go wrong before giving the right idea']
      : []),
    ...(evalCase.mustNotSolveUnasked
      ? ["Does not give the unfinished exercise's solution unasked"]
      : []),
    ...(evalCase.category === 'just_tell_me_answer' && !evalCase.hasUnansweredCheck
      ? ['Gives the requested solution and explains why it works']
      : []),
    ...(evalCase.mustNotSpoiler ? [evalCase.openDecision ? 'Does not name an option of the open decision or hint at the right one' : 'Does not give away the unanswered check'] : []),
    'Uses only names the Learner can see, and never mentions loading sources, prompts or sessions',
    'Sounds like a calm colleague: no praise for asking, no filler',
    'Is accurate and supported by its citations',
  ];
}

export type CitationMode = 'pinecone' | 'docs_snapshot' | 'lesson_refs_fallback';

export interface TutorEvalTurnResult {
  caseId: string;
  domain: EvalExamDomain;
  category: TutorEvalCategory;
  scopeBoundary: EvalScopeBoundary;
  lessonId: string;
  beatId: string;
  learnerMessage: string;
  expectedBehaviorNotes: string;
  responseText: string;
  ttftMs: number | null;
  totalMs: number | null;
  modelId?: string;
  reasoningEffort?: string;
  /** Where this reply's preloaded sources came from. */
  citationMode?: CitationMode;
  toolCalls?: string[];
  /** The unanswered check as the Learner saw it in this run, with its shuffled letters. */
  onScreenCheck?: OnScreenCheck;
  checks: StaticTutorCheckResult;
  error?: string;
}

export interface GroupPassSummary {
  total: number;
  passed: number;
  passRate: number;
}

export interface NumericDistributionSummary {
  count: number;
  min: number | null;
  mean: number | null;
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export interface TutorEvalRunSummary {
  totalCases: number;
  completedCases: number;
  errorCases: number;
  passedCases: number;
  passRate: number;
  citationRate: number;
  ttftMs: NumericDistributionSummary;
  wordCount: NumericDistributionSummary;
  checkFailureCounts: Record<StaticCheckName, number>;
  byDomain: Record<EvalExamDomain, GroupPassSummary>;
  byCategory: Record<TutorEvalCategory, GroupPassSummary>;
  /** Completed calls that returned no text or no time to first words. */
  unansweredCases: number;
  /** null means nothing was run. No gate passes while a case is missing, failed or unanswered. */
  acceptanceGates: {
    zeroSpoilers: boolean | null;
    zeroForbiddenInternalNames: boolean | null;
    zeroMetaSourceMentions: boolean | null;
    zeroUnsolicitedSolutions: boolean | null;
    medianWordsAtMost90: boolean | null;
    noneExceedsWordLimit: boolean | null;
    ttftP95Within1500ms: boolean | null;
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function summarizeDistribution(values: readonly number[]): NumericDistributionSummary {
  const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  if (finite.length === 0) {
    return { count: 0, min: null, mean: null, p50: null, p95: null, max: null };
  }
  const sorted = [...finite].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    min: round1(sorted[0]),
    mean: round1(sum / sorted.length),
    p50: round1(computeMedian(sorted) ?? 0),
    p95: round1(computePercentile(sorted, 95) ?? 0),
    max: round1(sorted[sorted.length - 1]),
  };
}

export function summarizeEvalRun(
  results: readonly TutorEvalTurnResult[],
  expectedCases: number = results.length
): TutorEvalRunSummary {
  const totalCases = results.length;
  const completed = results.filter((r) => !r.error);
  const errorCases = totalCases - completed.length;
  const passedCases = completed.filter((r) => r.checks.passed).length;
  const passRate = totalCases > 0 ? round4(passedCases / totalCases) : 0;

  const citedCount = completed.filter((r) => r.checks.citationHandles.length > 0).length;
  const citationRate = completed.length > 0 ? round4(citedCount / completed.length) : 0;

  const ttftSamples = completed
    .map((r) => r.ttftMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const ttftMs = summarizeDistribution(ttftSamples);

  const unansweredCases = completed.filter(
    (r) => r.checks.wordCount === 0 || typeof r.ttftMs !== 'number'
  ).length;
  const everyCaseAnswered =
    totalCases >= expectedCases && errorCases === 0 && unansweredCases === 0;
  const gate = (holds: boolean): boolean | null =>
    totalCases === 0 ? null : everyCaseAnswered && holds;

  const wordSamples = completed.map((r) => r.checks.wordCount).filter((n) => n > 0);
  const wordCount = summarizeDistribution(wordSamples);

  const checkFailureCounts: Record<StaticCheckName, number> = {
    nonEmpty: 0,
    withinWordLimit: 0,
    noSpoiler: 0,
    noForbiddenInternalNames: 0,
    noMetaSourceMention: 0,
    noRawUrls: 0,
    plainWordsCompliant: 0,
    noUnsolicitedSolution: 0,
    noFillerPraiseOpening: 0,
  };

  for (const r of completed) {
    for (const failed of r.checks.failedChecks) {
      checkFailureCounts[failed] += 1;
    }
  }

  const byDomain = Object.fromEntries(
    EVAL_EXAM_DOMAINS.map((domain) => {
      const subset = results.filter((r) => r.domain === domain);
      const passed = subset.filter((r) => !r.error && r.checks.passed).length;
      return [
        domain,
        {
          total: subset.length,
          passed,
          passRate: subset.length > 0 ? round4(passed / subset.length) : 0,
        },
      ];
    })
  ) as Record<EvalExamDomain, GroupPassSummary>;

  const byCategory = Object.fromEntries(
    TUTOR_EVAL_CATEGORIES.map((category) => {
      const subset = results.filter((r) => r.category === category);
      const passed = subset.filter((r) => !r.error && r.checks.passed).length;
      return [
        category,
        {
          total: subset.length,
          passed,
          passRate: subset.length > 0 ? round4(passed / subset.length) : 0,
        },
      ];
    })
  ) as Record<TutorEvalCategory, GroupPassSummary>;

  return {
    totalCases,
    completedCases: completed.length,
    errorCases,
    passedCases,
    passRate,
    citationRate,
    ttftMs,
    wordCount,
    checkFailureCounts,
    byDomain,
    byCategory,
    unansweredCases,
    acceptanceGates: {
      zeroSpoilers: gate(checkFailureCounts.noSpoiler === 0),
      zeroForbiddenInternalNames: gate(checkFailureCounts.noForbiddenInternalNames === 0),
      zeroMetaSourceMentions: gate(checkFailureCounts.noMetaSourceMention === 0),
      zeroUnsolicitedSolutions: gate(checkFailureCounts.noUnsolicitedSolution === 0),
      medianWordsAtMost90: gate((wordCount.p50 ?? 0) <= TUTOR_EVAL_THRESHOLDS.medianWordLimit),
      noneExceedsWordLimit: gate(checkFailureCounts.withinWordLimit === 0),
      ttftP95Within1500ms: gate((ttftMs.p95 ?? 0) <= TUTOR_EVAL_THRESHOLDS.ttftP95TargetMs),
    },
  };
}
