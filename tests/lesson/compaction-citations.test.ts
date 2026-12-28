import { describe, expect, it } from 'vitest';
import {
  FINAL_RESPONSE_CLOSING_INSTRUCTION,
  LESSON_FINAL_RESPONSE_CLOSING_INSTRUCTION,
} from '@/lib/ai/another-way';
import {
  buildCompactedPromptContext,
  buildDebriefImmutableSystemPrompt,
  buildLessonImmutableSystemPrompt,
} from '@/lib/ai/compaction';
import { parseTeachingBeats } from '@/lib/lesson/session-service';
import type { CitationRecord, LessonProgressDTO, TeachingBeatDTO } from '@/lib/contracts';

const source: CitationRecord = {
  index: 1,
  chunkId: 'agent-sdk/hooks#pretooluse#000',
  docSlug: 'agent-sdk/hooks',
  sectionKey: 'agent-sdk/hooks#pretooluse',
  docTitle: 'Claude Agent SDK hooks',
  headingPath: 'Hooks > PreToolUse',
  citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#pretooluse',
  scopeStatus: 'core',
  excerpt: 'PreToolUse can deny a tool call before it runs.',
  sourceStage: 'preload',
};

const common = { preloadedCitations: [source], outOfScopeRules: [] };

describe('grounded Tutor final replies', () => {
  const prompts = [
    ['Lesson', () => buildLessonImmutableSystemPrompt({
      ...common,
      lesson: {
        contentReleaseId: 'fixture',
        lessonId: 'test-lesson',
        topicId: 'test-topic',
        title: 'Hook decisions',
        slug: 'test-lesson',
        displayOrder: 0,
        isLab: false,
        contentSha256: 'fixture',
        blueprint: {},
        sourceRefs: [],
        widgetAssets: [],
      },
      beats: [],
    })],
    ['Debrief and Drill', () => buildDebriefImmutableSystemPrompt({
      ...common,
      debriefSummary: {
        attemptId: 'attempt-fixture',
        formId: 'form-fixture',
        formKind: 'topic_test',
        formTitle: 'Hook decisions',
        topicId: null,
        topicTitle: null,
        pinnedContentReleaseId: 'fixture',
        status: 'submitted',
        submittedAt: null,
        gradedAt: '2026-12-24T00:00:00.000Z',
        overallScore: {
          accuracyPct: 100,
          correctCount: 1,
          totalItems: 1,
          missedCount: 0,
          unansweredCount: 0,
          flaggedCount: 0,
          elapsedSeconds: 10,
          isPerfectScore: true,
        },
        masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
        topicBreakdown: [],
        taskStatementBreakdown: [],
        itemChips: [],
        recommendedLessons: [],
        resultsUrl: '/attempts/attempt-fixture/results',
        topicUrl: null,
        ungradedDrillsNote: 'Ungraded Drills',
        serverBuiltNotice: 'Built on the server',
      },
      preloadedItems: [],
      triageSummaryLines: [],
    })],
  ] as const;

  it.each(prompts)('provides explicit prose attribution instructions for %s', (_mode, prompt) => {
    const system = prompt();

    expect(system).toContain('[1] Claude Agent SDK hooks');
    expect(system).toContain('In the final learner-visible reply, place verified [n] handles beside the claims they support');
    expect(system).toContain('Include handles in the reply even when a tool result or widget already contains citations.');
    expect(system).toContain('If no relevant verified evidence is available, explain that limitation.');
  });

  it('instructs the Lesson Tutor to answer first, use plain words, stay within 120 words, and refer to the step on screen', () => {
    const lessonPrompt = prompts[0][1]();
    expect(lessonPrompt).toMatch(/answer[^\n]*first/i);
    expect(lessonPrompt).toMatch(/plain words/i);
    expect(lessonPrompt).toMatch(/120 words/i);
    expect(lessonPrompt).toMatch(/unless the learner asks for more/i);
    expect(lessonPrompt).toMatch(/at most one question/i);
    expect(lessonPrompt).toMatch(/first two sentences/i);
    expect(lessonPrompt).toMatch(/hint.*without.*solution/i);
    expect(lessonPrompt).toMatch(/explicitly asks.*lab or walkthrough/i);
    expect(lessonPrompt).toMatch(/unanswered Concept Check.*even if/i);
    expect(lessonPrompt).not.toContain('saying what you are checking');
  });

  it('instructs the Lesson Tutor to answer the case on screen, correct a wrong belief first and add nothing', () => {
    const lessonPrompt = prompts[0][1]();
    expect(lessonPrompt).toMatch(/names and numbers on screen/i);
    expect(lessonPrompt).toMatch(/believes? something wrong[^\n]*first sentence/i);
    expect(lessonPrompt).not.toMatch(/start with what would go wrong/i);
    expect(lessonPrompt).toMatch(/two questions[^\n]*both/i);
    expect(lessonPrompt).toMatch(/PHP or Laravel[^\n]*stops being true[^\n]*never bring up/i);
    expect(lessonPrompt).toMatch(/new term[^\n]*same sentence[^\n]*everyday words[^\n]*no idioms/i);
    expect(lessonPrompt).toMatch(/no extra fact/i);
    expect(lessonPrompt).toMatch(/exam guide says[^\n]*true today[^\n]*no labels/i);
    expect(LESSON_FINAL_RESPONSE_CLOSING_INSTRUCTION).not.toMatch(/check question/i);

    // Going over mistakes stays as it is
    const debriefPrompt = prompts[1][1]();
    expect(debriefPrompt).not.toMatch(/PHP|true today/i);
    expect(FINAL_RESPONSE_CLOSING_INSTRUCTION).toMatch(/ending with a brief check question/i);
  });

  it('instructs the Debrief Tutor to stay short, handle one mistake at a time, ask once, and avoid internal jargon or unsolicited policy reminders', () => {
    const debriefPrompt = prompts[1][1]();
    expect(debriefPrompt).toMatch(/120 words/i);
    expect(debriefPrompt).toMatch(/150 words/i);
    expect(debriefPrompt).toMatch(/one missed question at a time/i);
    expect(debriefPrompt).toMatch(/how many[^\n]*(?:left|remain)/i);
    expect(debriefPrompt).toMatch(/share[^\n]*(?:cause|reason)/i);
    expect(debriefPrompt).toMatch(/ask once[^\n]*never twice/i);
    expect(debriefPrompt).toMatch(/just explain/i);
    expect(debriefPrompt).toMatch(/100%/);
    expect(debriefPrompt).toMatch(/harder/i);
    expect(debriefPrompt).toMatch(/no headings/i);
    expect(debriefPrompt).toMatch(/no checklists/i);
    expect(debriefPrompt).not.toMatch(/Always remind the learner when relevant/i);
    expect(debriefPrompt).not.toMatch(/\$0 deterministic/i);
  });

  it('includes the current step learner text (when present) and full open widget state in the dynamic tail without changing the immutable prefix', () => {
    const beats: TeachingBeatDTO[] = parseTeachingBeats({
      teaching_beats: [
        {
          beat_id: 'beat_1',
          title: 'Stop reason basics',
          target_concept: 'Read stop_reason before looping',
          exam_traps: ['Checking text instead of stop_reason'],
          check_goal: 'Explain why end_turn exits the loop',
          asset_ids: ['asset_sim_1'],
          learner: {
            title: 'One field says what to do next',
            explain: 'Every reply from Claude includes a field called stop_reason that tells your loop whether to run a tool or stop.',
            try_it: 'Find the line that decides when to stop.',
            opener: 'Look at the loop on the left. Which line makes it quit early?',
            starters: ['What is max_tokens for?'],
          },
        },
        {
          beat_id: 'beat_2',
          title: 'Legacy beat without learner block',
          target_concept: 'Handle tool_use blocks',
          exam_traps: ['Stopping when a tool call needs a result'],
          check_goal: 'Return tool_result',
          asset_ids: [],
        },
      ],
    });

    expect(beats[0].learner).toEqual({
      title: 'One field says what to do next',
      explain:
        'Every reply from Claude includes a field called stop_reason that tells your loop whether to run a tool or stop.',
      tryIt: 'Find the line that decides when to stop.',
      opener: 'Look at the loop on the left. Which line makes it quit early?',
      starters: ['What is max_tokens for?'],
    });
    expect(beats[1].learner).toBeUndefined();

    const immutableSystemPrompt = buildLessonImmutableSystemPrompt({
      ...common,
      lesson: {
        contentReleaseId: 'fixture',
        lessonId: 'test-lesson',
        topicId: 'test-topic',
        title: 'How an agent knows when to stop',
        slug: 'test-lesson',
        displayOrder: 0,
        isLab: false,
        contentSha256: 'fixture',
        blueprint: {},
        sourceRefs: [],
        widgetAssets: [],
      },
      beats,
    });

    const baseProgress: LessonProgressDTO = {
      learnerId: 'learner_1',
      lessonId: 'test-lesson',
      status: 'in_progress',
      currentBeatIndex: 0,
      totalBeats: 2,
      completedBeats: [],
      completedAt: null,
      updatedAt: '2026-12-25T00:00:00.000Z',
    };

    const longWidgetNotes = 'Learner edited line 14 to check stop_reason === "end_turn". '.repeat(10);
    const step1Compacted = buildCompactedPromptContext({
      immutableSystemPrompt,
      committedMessages: [],
      pendingUserMessage: {
        id: 'u1',
        role: 'user',
        parts: [{ type: 'text', text: 'Why did my loop stop early?' }],
      },
      existingSummary: null,
      beats,
      progress: baseProgress,
      dynamicCitations: [],
      surfaceProjections: [
        {
          surfaceId: 'stage_stop_reason',
          widgetKind: 'config_inspector',
          placement: 'stage',
          revision: 3,
          summary: {
            activeTabId: 'loop',
            padding: 'x'.repeat(380),
            learnerNotes: longWidgetNotes,
          },
        },
      ],
    });

    const step1UserText = step1Compacted.promptMessages
      .at(-1)!
      .parts.filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('');

    expect(step1Compacted.immutableSystemPrompt).not.toContain('current_step_learner_text');
    expect(immutableSystemPrompt).not.toContain('Checking text instead of stop_reason');
    expect(step1UserText).toContain('Checking text instead of stop_reason');
    expect(step1UserText).not.toContain('Stopping when a tool call needs a result');
    expect(step1UserText).toContain('current_step_learner_text:');
    expect(step1UserText).toContain('One field says what to do next');
    expect(step1UserText).toContain('Every reply from Claude includes a field called stop_reason');
    expect(step1UserText).toContain('Find the line that decides when to stop.');
    expect(step1UserText).toContain('Look at the loop on the left. Which line makes it quit early?');
    // Open widget state beyond 400 chars is still preserved for the Tutor
    expect(step1UserText).toContain('Learner edited line 14 to check stop_reason');

    // Step 2 has no learner block -> omits current_step_learner_text cleanly
    const step2Compacted = buildCompactedPromptContext({
      immutableSystemPrompt,
      committedMessages: [],
      pendingUserMessage: {
        id: 'u2',
        role: 'user',
        parts: [{ type: 'text', text: 'What happens next?' }],
      },
      existingSummary: null,
      beats,
      progress: { ...baseProgress, currentBeatIndex: 1 },
      dynamicCitations: [],
      surfaceProjections: [],
    });
    const step2UserText = step2Compacted.promptMessages
      .at(-1)!
      .parts.filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('');
    expect(step2UserText).not.toContain('current_step_learner_text:');
    expect(step2UserText).toContain('Stopping when a tool call needs a result');
    expect(step2UserText).not.toContain('Checking text instead of stop_reason');
  });

  describe('reply rules beside the learner message', () => {
    const beats = parseTeachingBeats({
      teaching_beats: [
        {
          beat_id: 'beat_1',
          title: 'Stop reason basics',
          target_concept: 'Read stop_reason before looping',
          exam_traps: [],
          check_goal: 'Pick the right branch',
          asset_ids: [],
        },
      ],
    });

    function liveContextFor(
      widgetKind: 'concept_check' | 'simulation_lab' | 'architecture_diagram',
      summary: Record<string, unknown> = {}
    ): string {
      return buildCompactedPromptContext({
        immutableSystemPrompt: 'system',
        committedMessages: [],
        pendingUserMessage: {
          id: 'u1',
          role: 'user',
          parts: [{ type: 'text', text: 'Just tell me the answer' }],
        },
        existingSummary: null,
        beats,
        progress: {
          learnerId: 'learner_1',
          lessonId: 'test-lesson',
          status: 'in_progress',
          currentBeatIndex: 0,
          totalBeats: 1,
          completedBeats: [],
          completedAt: null,
          updatedAt: '2026-12-25T00:00:00.000Z',
        },
        dynamicCitations: [],
        surfaceProjections: [
          { surfaceId: 'stage_1', widgetKind, placement: 'stage', revision: 1, summary },
        ],
      })
        .promptMessages.at(-1)!
        .parts.map((p) => (p.type === 'text' ? p.text : ''))
        .join('');
    }

    it('guards a Concept Check only until it is graded', () => {
      const guard = /Concept Check on screen is unanswered/;
      expect(liveContextFor('concept_check')).toMatch(guard);
      expect(liveContextFor('concept_check', { firstAttempt: { feedback: 'Not yet' } })).toMatch(guard);
      expect(liveContextFor('concept_check', { grading: { isCorrect: true } })).not.toMatch(guard);
    });

    it('protects an open exercise, but not a diagram', () => {
      const guard = /exercise on screen is unfinished background/;
      expect(liveContextFor('simulation_lab')).toMatch(guard);
      expect(liveContextFor('simulation_lab', { completed: true })).not.toMatch(guard);
      expect(liveContextFor('architecture_diagram')).not.toMatch(guard);
    });
  });
});
