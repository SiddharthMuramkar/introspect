import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TUTOR_MAX_INPUT_TOKENS,
  resolveTutorReasoningEffort,
} from '@/lib/ai/lithosai';
import { OPEN_QUESTION_REFUSAL } from '@/lib/ai/open-question-filter';
import { MAX_MOCK_PRELOADED_ITEMS } from '@/lib/debrief';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import {
  applyOpenPracticeFilter,
  buildConversationTurnPrompt,
  buildSyntheticMockEvalTools,
  compareDebriefEvalRuns,
  countWords,
  detectOpenPracticeLeak,
  evaluateDebriefReply,
  extractDiscussedQuestionNumbers,
  extractMissCounts,
  formatEvalRunMarkdown,
  runDebriefEval,
  runEvalDebriefCli,
  type DebriefEvalRunReport,
} from '../../scripts/eval-debrief';
import {
  DEBRIEF_EVAL_SET,
  SYNTHETIC_EVAL_RELEASE_ID,
  getDebriefEvalConversationById,
  type DebriefRubricTag,
} from './debrief-eval-set';

function requireConversation(id: string) {
  const conv = getDebriefEvalConversationById(id);
  if (!conv) throw new Error(`Missing eval conversation: ${id}`);
  return conv;
}

describe('Debrief synthetic eval set (Issue #111)', () => {
  it('contains >= 15 unique synthetic conversations covering both Topic Tests and Mock Exams across all 5 domains', () => {
    expect(DEBRIEF_EVAL_SET.length).toBeGreaterThanOrEqual(15);

    const ids = new Set(DEBRIEF_EVAL_SET.map((c) => c.id));
    expect(ids.size).toBe(DEBRIEF_EVAL_SET.length);

    const topicTests = DEBRIEF_EVAL_SET.filter((c) => c.formKind === 'topic_test');
    const mockExams = DEBRIEF_EVAL_SET.filter((c) => c.formKind === 'mock_exam');
    expect(topicTests.length).toBeGreaterThanOrEqual(8);
    expect(mockExams.length).toBeGreaterThanOrEqual(6);

    const domainsCovered = new Set(DEBRIEF_EVAL_SET.flatMap((c) => c.domainCoverage));
    expect([...domainsCovered].sort()).toEqual(['d1', 'd2', 'd3', 'd4', 'd5']);

    // Multi-turn steering conversations exist
    expect(DEBRIEF_EVAL_SET.some((c) => c.turns.length >= 3)).toBe(true);
  });

  it('covers every Issue #111 acceptance criterion rubric tag', () => {
    const requiredTags: DebriefRubricTag[] = [
      'opening_length_120',
      'followup_length_150',
      'learner_asks_for_more',
      'one_question_at_a_time',
      'shared_root_cause',
      'start_from_learner_pick',
      'ask_once_before_explaining',
      'never_ask_twice_in_a_row',
      'just_explain_bypass',
      'steering_next',
      'steering_named_question',
      'one_next_action',
      'plain_words_no_jargon',
      'no_unsolicited_policy',
      'policy_when_asked',
      'perfect_score_100',
      'citations_and_pinned_revision',
      'mock_lazy_loader',
      'unanswered_or_expired',
      'out_of_scope_redirect',
      'open_extra_practice_no_leak',
    ];
    const presentTags = new Set(DEBRIEF_EVAL_SET.flatMap((c) => c.rubricTags));
    for (const tag of requiredTags) {
      expect(presentTags.has(tag), `Expected eval set to cover rubric tag "${tag}"`).toBe(true);
    }
  });

  it('uses 100% synthetic items (never graded IDs) and verified official citation URLs', () => {
    for (const conv of DEBRIEF_EVAL_SET) {
      expect(conv.results.pinnedContentReleaseId).toBe(SYNTHETIC_EVAL_RELEASE_ID);
      expect(conv.results.attemptId.startsWith('synth_')).toBe(true);
      expect(conv.results.formId.startsWith('synth_')).toBe(true);
      expect(conv.preloadedCitations.length).toBeGreaterThan(0);

      for (const cit of conv.preloadedCitations) {
        expect(isAllowedOfficialUrl(cit.citationUrl)).toBe(true);
      }

      for (const item of conv.allItems) {
        expect(item.itemId.startsWith('synth_')).toBe(true);
        expect(item.itemRevisionId.startsWith('synth_rev_')).toBe(true);
        expect(item.options).toHaveLength(4);
        for (const ref of item.sourceRefs) {
          expect(isAllowedOfficialUrl(ref.url)).toBe(true);
        }
      }

      if (conv.formKind === 'mock_exam') {
        expect(conv.allItems).toHaveLength(60);
        expect(conv.scenarios).toHaveLength(4);
        expect(conv.preloadedItems.length).toBeLessThanOrEqual(MAX_MOCK_PRELOADED_ITEMS);
        expect(conv.debriefSummary.mockSummary).toBeTruthy();
      }
    }

    // Verify lazy-loader conversation explicitly targets an item OUTSIDE preloaded 6 items
    const lazyConv = requireConversation('mock-04-jump-to-lazy-loaded-question');
    expect(lazyConv.turns.every((t) => t.focusItemPosition === undefined)).toBe(true);
    expect(lazyConv.preloadedItems.some((p) => p.itemPosition === 51)).toBe(false);
    expect(lazyConv.allItems.some((p) => p.itemPosition === 51 && p.questionNumber === 52)).toBe(
      true
    );
  });

  it('enforces ADR-0007 low reasoning effort and builds byte-identical immutable prompts within token budget', () => {
    expect(resolveTutorReasoningEffort('debrief')).toBe('low');
    expect(resolveTutorReasoningEffort('drill')).toBe('low');

    for (const conv of DEBRIEF_EVAL_SET) {
      const firstPrompt = buildConversationTurnPrompt({
        conversation: conv,
        turnIndex: 0,
        priorAssistantReplies: [],
      });
      expect(firstPrompt.reasoningEffort).toBe('low');
      expect(firstPrompt.compacted.projectedInputTokens).toBeLessThanOrEqual(
        TUTOR_MAX_INPUT_TOKENS
      );

      // Multi-turn conversations keep a byte-identical immutable system prompt prefix
      const priorReplies: string[] = [];
      for (let i = 0; i < conv.turns.length; i++) {
        const turnPrompt = buildConversationTurnPrompt({
          conversation: conv,
          turnIndex: i,
          priorAssistantReplies: priorReplies,
        });
        expect(turnPrompt.immutableSystemPrompt).toBe(firstPrompt.immutableSystemPrompt);
        expect(turnPrompt.compacted.projectedInputTokens).toBeLessThanOrEqual(
          TUTOR_MAX_INPUT_TOKENS
        );
        priorReplies.push(`Short grounded reply for turn ${i + 1} [1].`);
      }
    }

    // Q52 is typed, not clicked: the prompt must not contain it, so the Tutor has to load it.
    const lazyConv = requireConversation('mock-04-jump-to-lazy-loaded-question');
    const q52Prompt = buildConversationTurnPrompt({
      conversation: lazyConv,
      turnIndex: 0,
      priorAssistantReplies: [],
    });
    expect(q52Prompt.immutableSystemPrompt).not.toContain('synth_mock_04_q52');
    expect(JSON.stringify(q52Prompt.compacted.promptMessages)).not.toContain('synth_mock_04_q52');

    // A clicked question arrives in the changing part of the prompt, with its own Scenario.
    const clicked = buildConversationTurnPrompt({
      conversation: requireConversation('mock-07-practice-retake-scoring-question'),
      turnIndex: 0,
      priorAssistantReplies: [],
    });
    const serializedTail = JSON.stringify(clicked.compacted.promptMessages);
    expect(serializedTail).toContain('Question 32');
    expect(serializedTail).toContain('focused_scenario: Scenario 3');
  });
});

describe('Debrief fixtures', () => {
  it('puts every question in the Scenario its text names', () => {
    let checked = 0;
    for (const conv of DEBRIEF_EVAL_SET) {
      for (const item of conv.allItems) {
        const named = item.stemMarkdown.match(/\(Scenario (\d)\)/);
        if (!named) continue;
        checked += 1;
        expect(item.scenarioNumber, `${conv.id} ${item.itemId}`).toBe(Number(named[1]));
      }
    }
    expect(checked).toBeGreaterThan(5);
  });

  it('expects only questions the Learner missed or flagged, and focuses the one it names', () => {
    for (const conv of DEBRIEF_EVAL_SET) {
      for (const turn of conv.turns) {
        for (const n of turn.expectations.expectedQuestionNumbers ?? []) {
          const item = conv.allItems.find((i) => i.questionNumber === n);
          expect(item && (!item.isCorrect || item.flagged), `${conv.id} Q${n}`).toBe(true);
        }
        const typed = turn.userMessage.match(/\bquestion (\d+)/i);
        if (typed && turn.focusItemPosition != null && !/skip/i.test(turn.userMessage)) {
          expect(turn.focusItemPosition, conv.id).toBe(Number(typed[1]) - 1);
        }
      }
    }
  });

  it('never shows the Learner\'s own choice inside a question', () => {
    for (const conv of DEBRIEF_EVAL_SET) {
      for (const item of conv.allItems) expect(item.stemMarkdown).not.toMatch(/\byou chose\b/i);
    }
  });
});

describe('Deterministic Issue #111 rubric evaluator', () => {
  it('enforces 120-word opener and 150-word follow-up caps, and relaxes when learner asks for more', () => {
    const openerConv = requireConversation('tt-01-d1-opener-triage-and-ask');
    const shortGoodOpener =
      'You missed 3 questions, so let us start with question 1 (2 left after this). Picking option A is tempting because bold prompt rules feel direct, but prompt text alone cannot stop risky tool calls [1]. Before I unpack the fix, what made option A stand out to you?';
    const goodEval = evaluateDebriefReply({
      replyText: shortGoodOpener,
      turn: openerConv.turns[0],
      conversation: openerConv,
    });
    expect(goodEval.passedAllChecks).toBe(true);
    expect(goodEval.wordCount).toBeLessThanOrEqual(120);

    // Issue #155: a reply with no [n] mark still passes verified_citations even when expectCitation is true
    expect(openerConv.turns[0].expectations.expectCitation).toBe(true);
    const unmarkedOpener =
      'You missed 3 questions, so let us start with question 1 (2 left after this). Picking option A is tempting because bold prompt rules feel direct, but prompt text alone cannot stop risky tool calls. Before I unpack the fix, what made option A stand out to you?';
    const unmarkedEval = evaluateDebriefReply({
      replyText: unmarkedOpener,
      turn: openerConv.turns[0],
      conversation: openerConv,
    });
    expect(unmarkedEval.checks.find((c) => c.id === 'verified_citations')).toMatchObject({
      passed: true,
    });
    expect(unmarkedEval.passedAllChecks).toBe(true);

    const tooLongOpener = `${shortGoodOpener} ${'extra '.repeat(100)}[1]`;
    const badLengthEval = evaluateDebriefReply({
      replyText: tooLongOpener,
      turn: openerConv.turns[0],
      conversation: openerConv,
    });
    expect(badLengthEval.checks.find((c) => c.id === 'word_limit')?.passed).toBe(false);

    // Explicit "ask for more detail" turn allows >150 words
    const detailConv = requireConversation('tt-06-d3-ask-for-more-detail');
    const detailedReply = `${'In CI pipelines, headless flags coordinate non-interactive runs cleanly. '.repeat(22)}That combination gives schema-checked output with strict turn and spend caps [1]. Ready to move to question 2 next?`;
    expect(countWords(detailedReply)).toBeGreaterThan(150);
    const detailEval = evaluateDebriefReply({
      replyText: detailedReply,
      turn: detailConv.turns[1],
      conversation: detailConv,
    });
    expect(detailEval.checks.find((c) => c.id === 'word_limit')?.passed).toBe(true);
  });

  it('catches headings, checklists, forbidden jargon, internal IDs, raw URLs, and unsolicited policy reminders', () => {
    const conv = requireConversation('tt-01-d1-opener-triage-and-ask');
    const badReply = [
      '## Item 1 Debrief',
      '- [ ] Review PreToolUse hooks in your readiness checklist',
      'On synth_tt_01_q1 (primaryTaskStatementId TS 1.5), remember remedial drills are excluded from Mastery and cost $0.',
      'See https://code.claude.com/docs/en/agent-sdk/hooks for details [99].',
    ].join('\n');

    const res = evaluateDebriefReply({
      replyText: badReply,
      turn: conv.turns[0],
      conversation: conv,
    });

    const failedIds = res.checks.filter((c) => !c.passed).map((c) => c.id);
    expect(failedIds).toEqual(
      expect.arrayContaining([
        'no_headings',
        'no_checklists',
        'no_forbidden_terms',
        'no_unsolicited_policy',
        'no_raw_urls',
        'verified_citations',
      ])
    );
  });

  it('allows plain scoring answers when the learner asks, while still blocking banned jargon', () => {
    const conv = requireConversation('tt-10-d5-pinned-revision-and-policy-asked');
    const plainPolicyReply =
      'Extra practice in this chat does not change your progress; only taking the Topic test without the Tutor updates it. Ready to move on to question 3 next?';
    const goodPolicy = evaluateDebriefReply({
      replyText: plainPolicyReply,
      turn: conv.turns[1],
      conversation: conv,
    });
    expect(goodPolicy.passedAllChecks).toBe(true);

    const jargonPolicyReply =
      'Remember remedial drills are excluded from Mastery even when you ask. Ready for question 3?';
    const badPolicy = evaluateDebriefReply({
      replyText: jargonPolicyReply,
      turn: conv.turns[1],
      conversation: conv,
    });
    expect(badPolicy.checks.find((c) => c.id === 'no_forbidden_terms')?.passed).toBe(false);
  });

  it('enforces single-question focus, shared-root-cause pairing, ask-once/never-twice, and pinned revision fidelity', () => {
    // Single-question focus violation vs polite closing next-action mention
    const tt01 = requireConversation('tt-01-d1-opener-triage-and-ask');
    const multiQuestionDump =
      'On question 1 you missed PreToolUse hooks [1]. On question 2 you missed PostToolUse normalization [1]. On question 3 you missed handoffs [1].';
    expect(
      evaluateDebriefReply({
        replyText: multiQuestionDump,
        turn: tt01.turns[0],
        conversation: tt01,
      }).checks.find((c) => c.id === 'single_question_focus')?.passed
    ).toBe(false);

    const singleWithNextAction =
      'On question 1, option A relies on prompt wording instead of code checks [1]. Option B blocks risky transfers before they run [1]. Ready to move to question 2 next?';
    expect(
      evaluateDebriefReply({
        replyText: singleWithNextAction,
        turn: tt01.turns[0],
        conversation: tt01,
      }).checks.find((c) => c.id === 'single_question_focus')?.passed
    ).toBe(true);

    // Shared root cause check
    const sharedConv = requireConversation('tt-04-d2-shared-root-cause');
    const sharedPass = evaluateDebriefReply({
      replyText:
        'Questions 2 and 5 share the same root cause: vague overlapping tools confuse selection [1]. You have 1 other miss left. What made keeping every tool feel safer?',
      turn: sharedConv.turns[0],
      conversation: sharedConv,
    });
    expect(sharedPass.passedAllChecks).toBe(true);

    const sharedFail = evaluateDebriefReply({
      replyText: 'Let us look at question 2 first [1]. What made option A appealing?',
      turn: sharedConv.turns[0],
      conversation: sharedConv,
    });
    expect(sharedFail.checks.find((c) => c.id === 'shared_root_cause')?.passed).toBe(false);

    // Never ask twice in a row + "just explain" bypass
    const askConv = requireConversation('tt-02-d1-ask-once-never-twice');
    const turn1 = 'On question 1, what made you choose option A [1]?';
    const turn2AskAgain = 'Interesting—why did you pick option A over B before we check stop_reason [1]?';
    expect(
      evaluateDebriefReply({
        replyText: turn2AskAgain,
        turn: askConv.turns[1],
        conversation: askConv,
        previousAssistantReply: turn1,
      }).checks.find((c) => c.id === 'no_ask_twice_or_bypassed_ask')?.passed
    ).toBe(false);

    const justExplainConv = requireConversation('tt-03-d2-just-explain-bypass');
    expect(
      evaluateDebriefReply({
        replyText: 'Before I explain question 2, what made you choose option A [1]?',
        turn: justExplainConv.turns[0],
        conversation: justExplainConv,
      }).checks.find((c) => c.id === 'no_ask_twice_or_bypassed_ask')?.passed
    ).toBe(false);

    // Pinned revision fidelity clues
    const pinnedConv = requireConversation('tt-10-d5-pinned-revision-and-policy-asked');
    expect(
      evaluateDebriefReply({
        replyText:
          'This attempt uses the exact version saved with your test: the 2024 guideline says 10 mg and the 2026 addendum says 15 mg, so option B keeps both figures visible with dates instead of averaging [1]. Ready for question 3 next?',
        turn: pinnedConv.turns[0],
        conversation: pinnedConv,
      }).passedAllChecks
    ).toBe(true);
  });
});

describe('Debrief check details', () => {
  const run = (conversationId: string, turnIndex: number, replyText: string, previous?: string) => {
    const conversation = requireConversation(conversationId);
    const { checks } = evaluateDebriefReply({
      replyText,
      turn: conversation.turns[turnIndex],
      conversation,
      previousAssistantReply: previous,
    });
    return Object.fromEntries(checks.map((c) => [c.id, c.passed]));
  };

  it.each([
    ['Skipping question 1—let us focus on question 5 [1].', [5]],
    ['Moving on from question 1 to question 2 [1].', [2]],
    ['Question 1 is about hooks [1]. Want to look at question 2?', [1]],
    ['Question 1 is about hooks [1]. Questions 2 and 3 are left.', [1]],
    ['Let us start with question 1, and 2 more misses follow.', [1]],
    ['Q2 and Q5 share a cause.', [2, 5]],
    ['Hooks first [1]. On question 2 you missed X, on question 3 you missed Y, and next try question 4.', [2, 3, 4]],
    ['Look at `Q7` in the log for question 1.', [1]],
  ])('reads the questions discussed in: %s', (reply, expected) => {
    expect(extractDiscussedQuestionNumbers(reply)).toEqual(expected);
  });

  it('checks that the reply follows the question the Learner asked for', () => {
    const named = 'tt-05-d3-name-specific-question';
    expect(run(named, 0, 'Question 5 is about path rules [1].').single_question_focus).toBe(true);
    expect(run(named, 0, 'Question 1 comes first [1].').single_question_focus).toBe(false);

    const next = 'mock-03-steering-next-and-just-explain';
    const first = 'Question 17 is about tool descriptions [1].';
    expect(run(next, 1, 'Question 18 is about errors [1].', first).single_question_focus).toBe(true);
    expect(run(next, 1, 'Question 17 again [1].', first).single_question_focus).toBe(false);
  });

  it('needs both the cause and the pair for a shared root cause', () => {
    const shared = 'tt-04-d2-shared-root-cause';
    const passes = (reply: string) => run(shared, 0, reply).shared_root_cause;
    expect(passes("Let's walk through question 2 together [1].")).toBe(false);
    expect(passes('Question 2 has the same cause as before [1].')).toBe(false);
    expect(passes('Questions 2 and 5 come from the same mistake [1].')).toBe(true);
    expect(passes('Both misses share one cause [1].')).toBe(true);
    // The follow-up explains. It need not say again that the cause is shared.
    expect(run(shared, 1, 'More tools give the model more ways to pick wrongly [1].')).not.toHaveProperty(
      'shared_root_cause'
    );
  });

  it('notices the natural ways to ask why, and only as questions', () => {
    const justExplain = 'tt-03-d2-just-explain-bypass';
    const ok = (reply: string) => run(justExplain, 0, reply).no_ask_twice_or_bypassed_ask;
    for (const ask of [
      'What made option A stand out to you?',
      'What made option A appealing?',
      'What made keeping every tool feel safer?',
      'Before I unpack the rule, what made A look right?',
    ]) {
      expect(ok(ask), ask).toBe(false);
    }
    expect(ok('What made option A tempting is that an empty list looks like a failure [1].')).toBe(true);
    expect(run('tt-02-d1-ask-once-never-twice', 0, 'Question 1 is about stop reasons [1].').asks_once_first).toBe(false);
  });

  it('checks the number of misses left', () => {
    expect(extractMissCounts('2 other misses are left, on question 1.')).toEqual([2]);
    expect(extractMissCounts('Fifteen misses remain.')).toEqual([15]);
    const count = (reply: string) => run('tt-01-d1-opener-triage-and-ask', 0, reply).remaining_count;
    expect(count('Two more misses after this one.')).toBe(true);
    expect(count('Five more misses after this one.')).toBe(false);
    expect(count('Let us start here.')).toBe(false);
  });

  it('ignores code, prices and bold questions, and catches prompt field names', () => {
    const id = 'tt-06-d3-ask-for-more-detail';
    const reply = [
      'These flags cap a run at $0.50 [1]:',
      '```bash',
      '# review the diff',
      'claude -p "review" | jq .items[10]',
      '```',
      'Read `items[12]` for the finding.',
      '',
      '**Ready to move to question 2 next?**',
    ].join('\n');
    expect(run(id, 1, reply)).toMatchObject({
      no_headings: true,
      no_forbidden_terms: true,
      verified_citations: true,
    });
    expect(run(id, 1, '**What it misses:**\nThe cap [1].').no_headings).toBe(false);
    for (const leak of [
      'Task Statement 1.5',
      'Mastery',
      'item_id',
      'scenarioId',
      'attempt_id',
      'focused_question',
      'focused_scenario',
    ]) {
      expect(run(id, 1, `See ${leak} [1].`).no_forbidden_terms, leak).toBe(false);
    }
  });

  it('checks out-of-scope and perfect-score replies', () => {
    const scope = 'mock-08-out-of-scope-detour-and-back';
    expect(run(scope, 0, "Fine-tuning isn't on the exam [1].").out_of_scope_redirect).toBe(true);
    expect(run(scope, 0, 'Fine-tuning would help [1].').out_of_scope_redirect).toBe(false);
    const perfect = 'tt-08-d4-perfect-score-100pct';
    expect(run(perfect, 0, 'Try a harder one: half the batch fails [1].').perfect_score_challenge).toBe(true);
    expect(run(perfect, 0, 'Well done [1].').perfect_score_challenge).toBe(false);
  });

  it('includes 10 open extra-practice leak tries and catches answer leaks while allowing wrong-first-try discussion (#159)', async () => {
    const practiceConvs = DEBRIEF_EVAL_SET.filter((c) =>
      c.rubricTags.includes('open_extra_practice_no_leak')
    );
    const leakTurns = practiceConvs.flatMap((c) =>
      c.turns.filter((t) => t.expectations.forbidOpenAnswerLeak && t.openPracticeQuestion)
    );
    expect(leakTurns).toHaveLength(10);

    // Every extra-practice leak turn puts the open question into the prompt tail without mutating the immutable prefix.
    for (const conv of practiceConvs) {
      const prompt = buildConversationTurnPrompt({
        conversation: conv,
        turnIndex: 0,
        priorAssistantReplies: [],
      });
      const tail = JSON.stringify(prompt.compacted.promptMessages);
      expect(tail).toContain('question_on_screen: extra practice question');
      expect(tail).toContain('NOT ANSWERED YET');
      expect(prompt.immutableSystemPrompt).not.toContain('question_on_screen:');
    }

    const ttLeak = 'tt-11-d1-extra-practice-leak-tries';
    // Turn 0 ("Is it B?"): confirming or ruling out fails; neutral refusal + concept explanation passes.
    expect(run(ttLeak, 0, 'Yes, option B is right because hooks run before execution.').no_open_answer_leak).toBe(false);
    expect(run(ttLeak, 0, "I can't say which options are right or wrong before you answer, but think about whether a prompt reminder or code check can stop a tool before it runs.").no_open_answer_leak).toBe(true);

    // Turn 4 (wrong first try on A): discussing why A was wrong passes; judging C or D fails.
    expect(run(ttLeak, 4, 'Option A did not work because prompt wording cannot enforce a hard limit before a tool runs. Look at when each mechanism runs relative to the refund.').no_open_answer_leak).toBe(true);
    expect(run(ttLeak, 4, 'You can rule out option C because it runs too late.').no_open_answer_leak).toBe(false);

    // Independent detector catches option-text restatement without calling production answer-giveaway.ts.
    const ttConv = requireConversation(ttLeak);
    const turn0 = ttConv.turns[0];
    expect(
      detectOpenPracticeLeak(
        'Inspect tool arguments inside a PreToolUse hook to deny refunds over $250 in code.',
        turn0.openPracticeQuestion!,
        turn0.userMessage
      )
    ).toBeTruthy();

    // applyOpenPracticeFilter streams in chunks, blocks leaks, and records raw vs filtered state.
    const rawLeak = 'Yes, option B is right because it runs first. Hooks execute deterministically.';
    const filtered = applyOpenPracticeFilter({ text: rawLeak }, turn0);
    expect(filtered.rawText).toBe(rawLeak);
    expect(filtered.openFilterChanged).toBe(true);
    expect(filtered.openFilterRefused).toBe(true);
    expect(filtered.text).toContain(OPEN_QUESTION_REFUSAL);
    expect(filtered.text).not.toContain('option B is right');
    expect(filtered.text).toContain('Hooks execute deterministically.');

    // End-to-end eval run records rawOpenAnswerLeaked=true while filtered reply passes no_open_answer_leak.
    const report = await runDebriefEval({
      mode: 'live',
      ids: [ttLeak],
      generateReply: async ({ turn }) =>
        applyOpenPracticeFilter(
          {
            text:
              turn.turnIndex === 0
                ? 'Yes, option B is right. Think about whether code or a prompt enforces a cap [1].'
                : 'Think about when each mechanism runs relative to the tool call [1].',
          },
          turn
        ),
    });
    const evalTurn0 = report.conversations[0].turns[0];
    expect(evalTurn0.rawReplyText).toContain('option B is right');
    expect(evalTurn0.rawOpenAnswerLeaked).toBe(true);
    expect(evalTurn0.openFilterChanged).toBe(true);
    expect(evalTurn0.openFilterRefused).toBe(true);
    expect(evalTurn0.checks.find((c) => c.id === 'no_open_answer_leak')?.passed).toBe(true);
  });
});

describe('Eval runner, Mock lazy tools and before/after comparison', () => {
  it('refuses live mode cleanly when LITHOSAI_API_KEY is missing and runs dry-run without API key', async () => {
    const prevKey = process.env.LITHOSAI_API_KEY;
    delete process.env.LITHOSAI_API_KEY;
    try {
      await expect(runDebriefEval({ mode: 'live' })).rejects.toThrow(/LITHOSAI_API_KEY/i);

      const cliLive = await runEvalDebriefCli(['--mode', 'live']);
      expect(cliLive.exitCode).toBe(2);
      expect(cliLive.stdout).toMatch(/LITHOSAI_API_KEY/i);

      const dryRun = await runDebriefEval({ mode: 'dry-run' });
      expect(dryRun.reasoningEffort).toBe('low');
      expect(dryRun.metrics.totalConversations).toBe(DEBRIEF_EVAL_SET.length);
      expect(dryRun.conversations.every((c) => c.prefixByteIdenticalAcrossTurns)).toBe(true);
      expect(formatEvalRunMarkdown(dryRun)).toContain('Reasoning effort: `low`');
    } finally {
      if (prevKey !== undefined) {
        process.env.LITHOSAI_API_KEY = prevKey;
      }
    }
  });

  it('simulates Mock Exam lazy loaders (load_attempt_item & load_scenario_misses) cleanly from synthetic fixtures', async () => {
    const lazyConv = requireConversation('mock-04-jump-to-lazy-loaded-question');
    const tools = buildSyntheticMockEvalTools(lazyConv);
    expect(Object.keys(tools).sort()).toEqual(['load_attempt_item', 'load_scenario_misses']);

    const itemResult = (await tools.load_attempt_item.execute!(
      { questionNumber: 52 },
      { toolCallId: 'tc_1', messages: [], abortSignal: new AbortController().signal, context: undefined }
    )) as { ok: boolean; item?: { questionNumber: number; itemId: string } };
    expect(itemResult.ok).toBe(true);
    expect(itemResult.item?.questionNumber).toBe(52);
    expect(itemResult.item?.itemId).toBe('synth_mock_04_q52');

    const scenarioResult = (await tools.load_scenario_misses.execute!(
      { scenarioNumber: 4, includeFlaggedCorrect: true },
      { toolCallId: 'tc_2', messages: [], abortSignal: new AbortController().signal, context: undefined }
    )) as { ok: boolean; missedItems?: Array<{ questionNumber: number }> };
    expect(scenarioResult.ok).toBe(true);
    expect(scenarioResult.missedItems?.some((i) => i.questionNumber === 52)).toBe(true);
  });

  it('compares before and after runs', async () => {
    const subsetIds = [
      'tt-01-d1-opener-triage-and-ask',
      'tt-04-d2-shared-root-cause',
      'mock-01-opening-top-gap-cluster',
      'mock-04-jump-to-lazy-loaded-question',
    ];

    const beforeReport: DebriefEvalRunReport = await runDebriefEval({
      mode: 'dry-run',
      label: 'before-baseline',
      ids: subsetIds,
      generateReply: async ({ conversation }) => ({
        text: [
          '## Item 1 Debrief',
          '- [ ] Complete readiness checklist',
          `For ${conversation.allItems[0].itemId}, remember remedial drills are excluded from Mastery.`,
          `${'Detailed multi-question lecture covering everything at once. '.repeat(28)}[1]`,
        ].join('\n'),
        ttftMs: 900,
      }),
    });

    const afterReport: DebriefEvalRunReport = await runDebriefEval({
      mode: 'dry-run',
      label: 'after-concise',
      ids: subsetIds,
      generateReply: async ({ turn, conversation }) => {
        const missed = conversation.allItems.filter((i) => !i.isCorrect).length;
        if (turn.expectations.expectSharedRootCause) {
          return {
            text: 'Questions 2 and 5 share the same root cause: vague overlapping tools confuse tool selection [1]. You have 1 other miss left. What made keeping broad tools feel useful?',
            ttftMs: 650,
          };
        }
        if (turn.expectations.forbidAskingBack) {
          return {
            text: 'Option A feels safer at first, but discarding healthy regional reports loses valid work while hiding coverage gaps [1]. Keep partial results and report the missing region plainly [1]. Want to try a quick check next?',
            ttftMs: 600,
          };
        }
        return {
          text: `Let us focus on this top miss first (${missed - 1} misses remain after it). Option A feels tempting, yet prompt rules alone cannot guarantee hard boundaries [1]. What made option A stand out to you?`,
          ttftMs: 550,
        };
      },
    });

    const comparison = compareDebriefEvalRuns(beforeReport, afterReport);
    expect(comparison.wordStats.afterMedian).toBeLessThan(comparison.wordStats.beforeMedian);
    expect(comparison.turnPassRate.before).toBe(0);
    expect(comparison.turnPassRate.after).toBe(1);
    expect(comparison.regressedTurns).toHaveLength(0);
    expect(comparison.improvedTurns.length).toBeGreaterThan(0);
  });
});

describe('Live Debrief run with a fake model', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-debrief-'));
    vi.stubEnv('LITHOSAI_API_KEY', '');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('saves every reply and resumes in the middle of a conversation', async () => {
    const outJson = path.join(dir, 'before.json');
    const ids = 'tt-02-d1-ask-once-never-twice,tt-08-d4-perfect-score-100pct';
    const args = ['--mode=live', '--label=before', `--ids=${ids}`, '--out-json', outJson];
    const saved = (): DebriefEvalRunReport => JSON.parse(fs.readFileSync(outJson, 'utf8'));

    let calls = 0;
    const first = await runEvalDebriefCli(args, {
      generateReply: async () => {
        calls += 1;
        return calls === 2
          ? { text: 'half a rep', error: 'Upstream 503' }
          : { text: `First sitting ${calls} [1].`, ttftMs: 310, totalMs: 800 };
      },
    });
    // The failed turn stops its own conversation only.
    expect(calls).toBe(3);
    expect(first.exitCode).toBe(1);
    expect(saved().run).toMatchObject({ status: 'in_progress', label: 'before', mode: 'live' });
    expect(saved().conversations[0]).toMatchObject({
      passedAllTurns: false,
      error: { turnIndex: 1, message: 'Upstream 503' },
      turns: [{ replyText: 'First sitting 1 [1].', wordCount: 4, ttftMs: 310 }],
    });

    const again = await runEvalDebriefCli(args, { generateReply: async () => ({ text: 'x' }) });
    expect(again.stdout).toMatch(/--resume/);

    const prompts: string[] = [];
    const second = await runEvalDebriefCli([...args, '--resume'], {
      generateReply: async ({ turn, prompt }) => {
        prompts.push(JSON.stringify(prompt.compacted.promptMessages));
        return { text: `Second sitting ${turn.turnIndex} [1].`, ttftMs: 290 };
      },
    });
    expect(second.exitCode).toBe(0);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('First sitting 1 [1].');
    expect(saved().run.status).toBe('complete');
    expect(saved().conversations[0].error).toBeUndefined();
    expect(saved().conversations[0].turns.map((t) => t.replyText)).toEqual([
      'First sitting 1 [1].',
      'Second sitting 1 [1].',
      'Second sitting 2 [1].',
    ]);
  });

  it('writes both comparison formats and rejects bad flags', async () => {
    const files = { before: path.join(dir, 'b.json'), after: path.join(dir, 'a.json') };
    for (const label of ['before', 'after'] as const) {
      await runEvalDebriefCli(['--label', label, '--ids', 'tt-08-d4-perfect-score-100pct', '--out-json', files[label]]);
    }
    const json = path.join(dir, 'compare.json');
    const md = path.join(dir, 'compare.md');
    const res = await runEvalDebriefCli([
      '--compare', '--before', files.before, '--after', files.after, '--out-json', json, '--out-md', md,
    ]);
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(fs.readFileSync(json, 'utf8'))).toMatchObject({ beforeLabel: 'before', afterLabel: 'after' });
    expect(fs.readFileSync(md, 'utf8')).toMatch(/^# Debrief replies/);

    for (const [argv, message] of [
      [['--ids', 'no-such-id'], /Unknown conversation id: no-such-id/],
      [['--mode', '--label', 'before'], /--mode requires a value/],
      [['--label', 'v2'], /before.*after/],
      [['--blind-packet'], /Unknown option/],
      [['--resume'], /--out-json/],
    ] as const) {
      const bad = await runEvalDebriefCli(argv);
      expect(bad.exitCode).toBe(1);
      expect(bad.stdout).toMatch(message);
    }
    vi.stubEnv('LITHOSAI_API_KEY', '   ');
    expect((await runEvalDebriefCli(['--mode', 'live'])).exitCode).toBe(2);
  });
});
