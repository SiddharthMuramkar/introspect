import { describe, expect, it } from 'vitest';
import {
  buildDebriefImmutableSystemPrompt,
  buildLessonImmutableSystemPrompt,
} from '@/lib/ai/compaction';
import type { CitationRecord } from '@/lib/contracts';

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
});
