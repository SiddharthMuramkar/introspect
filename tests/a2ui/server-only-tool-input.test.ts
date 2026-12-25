import type { UIMessage, UIMessageChunk } from 'ai';
import { describe, expect, it } from 'vitest';
import { createSseRedactionState, sanitizeSseChunkForClient } from '@/lib/a2ui/redaction';
import {
  applyLearnerDraftMerge,
  compileConceptCheckSurface,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import { sanitizeMessageForPersistence } from '@/lib/ai/compaction';

const choice = (id: string) => ({
  choiceId: id,
  label: `Choice ${id}`,
  consequence: 'HIDDEN plain outcome',
  consequenceMarkdown: 'HIDDEN outcome',
  tradeoffNote: 'HIDDEN trade-off',
  riskLevel: 'high',
  nextStageId: 'HIDDEN_stage_2',
});
const WALKTHROUGH = {
  title: 'Refund policy',
  stages: [
    { stageId: 's1', prompt: 'What now?', choices: [choice('a'), choice('b')] },
    { stageId: 'HIDDEN_stage_2', prompt: 'HIDDEN next prompt', choices: [choice('c')] },
  ],
};
const INSPECTOR = {
  title: 'Fix the hook',
  tabs: [{ id: 't1', label: 'hooks.json', content: '{}', referenceContent: 'HIDDEN answer' }],
  referenceFiles: { t1: 'HIDDEN answer' },
};

describe('tool inputs with content the Learner must not see yet', () => {
  it.each([
    ['open_scenario_walkthrough', WALKTHROUGH, 'What now?'],
    ['open_config_inspector', INSPECTOR, 'hooks.json'],
  ])('%s hides it in the stream and in saved messages', (toolName, input, visibleText) => {
    const chunks = [
      { type: 'tool-input-available', toolCallId: 'c1', toolName, input },
      { type: 'tool-input-error', toolCallId: 'c1', toolName, input, errorText: JSON.stringify(input) },
      { type: 'tool-input-error', toolCallId: 'c1', toolName, input: JSON.stringify(input), errorText: 'x' },
    ].map((chunk) =>
      JSON.stringify(sanitizeSseChunkForClient(chunk as UIMessageChunk, createSseRedactionState()))
    );
    const saved = JSON.stringify(
      sanitizeMessageForPersistence({
        id: 'm1',
        role: 'assistant',
        parts: [
          { type: `tool-${toolName}`, toolCallId: 'c1', state: 'output-available', input, output: { ok: true } },
          {
            type: 'dynamic-tool',
            toolName,
            toolCallId: 'c2',
            state: 'output-error',
            input,
            rawInput: input,
            errorText: JSON.stringify(input),
          },
        ],
      } as unknown as UIMessage)
    );

    for (const out of [...chunks, saved]) expect(out).not.toContain('HIDDEN');
    expect(chunks[0]).toContain(visibleText);
    expect(saved).toContain(visibleText);
  });

  it('leaves the same field names alone for other tools and in widget payloads', () => {
    const state = createSseRedactionState();
    const data = { grading: null, currentStage: { choices: [{ consequence: 'Shown after a choice' }] } };
    expect(sanitizeSseChunkForClient({ type: 'data-a2ui', data } as UIMessageChunk, state)).toEqual({
      type: 'data-a2ui',
      data,
    });
  });
});

describe('ConceptCheck drafts that name options the question no longer has', () => {
  const surface = compileConceptCheckSurface({
    surfaceId: 'cc_unknown',
    checkId: 'chk_unknown',
    checkKind: 'multi_select',
    prompt: 'Pick all that apply.',
    examDomain: 'D1',
    taskStatement: '1.1',
    options: [
      { id: 'A', label: 'Choice A' },
      { id: 'B', label: 'Choice B' },
    ],
    correctOptionIds: ['A'],
    rationale: 'Choice A is correct.',
    citationIndices: [],
  }).createSurfaceMessage;
  const selected = applyLearnerDraftMerge(surface, { selectedOptionIds: ['B'] });

  it.each([
    [{ selectedOptionIds: ['A', 'gone'] }, ['A']],
    [{ selectedOptionIds: ['gone'] }, ['B']],
    [{ selectedOptionId: 'gone' }, ['B']],
    [{ selectedOptionIds: [] }, []],
  ])('merges %j as %j', (patch, expected) => {
    expect(extractSurfaceState(applyLearnerDraftMerge(selected, patch)).selectedOptionIds).toEqual(expected);
  });
});
