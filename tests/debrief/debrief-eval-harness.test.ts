import { describe, expect, it } from 'vitest';
import {
  TUTOR_MAX_INPUT_TOKENS,
  resolveTutorReasoningEffort,
} from '@/lib/ai/lithosai';
import { MAX_MOCK_PRELOADED_ITEMS } from '@/lib/debrief';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import {
  buildBlindScoringPacket,
  buildConversationTurnPrompt,
  buildSyntheticMockEvalTools,
  compareDebriefEvalRuns,
  countWords,
  evaluateDebriefReply,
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
    const q52Pos = lazyConv.turns[0].focusItemPosition;
    expect(q52Pos).toBe(51);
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

    // Confirm lazy-loaded focused item Q52 appears in dynamic prompt tail without mutating system prompt
    const lazyConv = requireConversation('mock-04-jump-to-lazy-loaded-question');
    const q52Prompt = buildConversationTurnPrompt({
      conversation: lazyConv,
      turnIndex: 0,
      priorAssistantReplies: [],
    });
    expect(q52Prompt.immutableSystemPrompt).not.toContain('synth_mock_04_q52');
    const serializedTail = JSON.stringify(q52Prompt.compacted.promptMessages);
    expect(serializedTail).toContain('Question 52');
    expect(serializedTail).toContain('Northwind Clinical Trial Synthesis');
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

describe('Eval runner, Mock lazy tools, before/after comparison & blind scoring packet', () => {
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

  it('compares before vs after runs and builds a deterministic anonymized blind-scoring packet', async () => {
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
        latencyMs: 900,
      }),
    });

    const afterReport: DebriefEvalRunReport = await runDebriefEval({
      mode: 'dry-run',
      label: 'after-concise',
      ids: subsetIds,
      generateReply: async ({ turn }) => {
        if (turn.expectations.expectSharedRootCause) {
          return {
            text: 'Questions 2 and 5 share the same root cause: vague overlapping tools confuse tool selection [1]. You have 1 other miss left. What made keeping broad tools feel useful?',
            latencyMs: 650,
          };
        }
        if (turn.expectations.forbidAskingBack) {
          return {
            text: 'Option A feels safer at first, but discarding healthy regional reports loses valid work while hiding coverage gaps [1]. Keep partial results and report the missing region plainly [1]. Want to try a quick check next?',
            latencyMs: 600,
          };
        }
        return {
          text: 'Let us focus on this top miss first (more misses remain after it). Option A feels tempting, yet prompt rules alone cannot guarantee hard boundaries [1]. What made option A stand out to you?',
          latencyMs: 550,
        };
      },
    });

    const comparison = compareDebriefEvalRuns(beforeReport, afterReport);
    expect(comparison.wordStats.afterMedian).toBeLessThan(comparison.wordStats.beforeMedian);
    expect(comparison.turnPassRate.before).toBe(0);
    expect(comparison.turnPassRate.after).toBe(1);
    expect(comparison.regressedTurns).toHaveLength(0);
    expect(comparison.improvedTurns.length).toBeGreaterThan(0);

    // Blind scoring packet is deterministic for a given seed and leaks zero before/after labels
    const packet1 = buildBlindScoringPacket(beforeReport, afterReport, { seed: 2026 });
    const packet2 = buildBlindScoringPacket(beforeReport, afterReport, { seed: 2026 });
    expect(packet1).toEqual(packet2);
    expect(packet1.answerKey.assignments).toHaveLength(subsetIds.length);
    expect(packet1.blindMarkdown).toContain('### Variant A');
    expect(packet1.blindMarkdown).toContain('### Variant B');
    expect(packet1.blindMarkdown).not.toContain('before-baseline');
    expect(packet1.blindMarkdown).not.toContain('after-concise');
    // Both orientations appear across cases (genuine anonymization)
    const variantASources = new Set(packet1.answerKey.assignments.map((a) => a.variantA));
    expect(variantASources.size).toBe(2);
  });
});
