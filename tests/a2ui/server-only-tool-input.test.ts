import type { UIMessage, UIMessageChunk } from 'ai';
import { describe, expect, it } from 'vitest';
import {
  assertZeroSecretsSerialized,
  createSseRedactionState,
  sanitizeSseChunkForClient,
  SecretLeakError,
} from '@/lib/a2ui/redaction';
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

  it('strips rightChoiceId and its spellings from walkthrough stream, prose, saved messages, and secret audit (#167)', () => {
    const walkthroughWithAnswer = {
      title: 'Refund policy',
      right_choice_id: 'SECRET_PICK_TOP',
      stages: [
        {
          stageId: 's1',
          prompt: 'Which choice is safe?',
          rightChoiceId: 'SECRET_PICK_STAGE',
          correctChoiceId: 'SECRET_PICK_ALT',
          choices: [
            { choiceId: 'a', label: 'Block over cap', riskLevel: 'low', isRight: true, isCorrect: true, consequenceMarkdown: 'HIDDEN' },
            { choiceId: 'b', label: 'Allow all', riskLevel: 'high', isRight: false, consequenceMarkdown: 'HIDDEN' },
          ],
        },
      ],
    };
    const state = createSseRedactionState();
    const sseChunks = [
      { type: 'tool-input-available', toolCallId: 'c1', toolName: 'open_scenario_walkthrough', input: walkthroughWithAnswer },
      { type: 'tool-input-error', toolCallId: 'c1', toolName: 'open_scenario_walkthrough', input: walkthroughWithAnswer, errorText: 'rightChoiceId: "SECRET_PICK_ERR", isRight: true' },
      { type: 'text-delta', id: 't1', delta: 'Note: {"rightChoiceId": "SECRET_PICK_TEXT", "correct_choice_id": "SECRET_PICK_TEXT2", "isRight": true}' },
      { type: 'data-a2ui', data: { surfaceId: 'sw1', stages: [{ stageId: 's1', rightChoiceId: 'SECRET_PICK_DATA', choices: [{ choiceId: 'a', isRight: true }] }] } },
    ].map((chunk) => JSON.stringify(sanitizeSseChunkForClient(chunk as UIMessageChunk, state)));

    const saved = JSON.stringify(
      sanitizeMessageForPersistence({
        id: 'm_rc',
        role: 'assistant',
        parts: [
          {
            type: 'tool-open_scenario_walkthrough',
            toolCallId: 'c1',
            state: 'output-available',
            input: walkthroughWithAnswer,
            output: { ok: true, rightChoiceId: 'SECRET_PICK_OUT', isRight: true },
          },
          { type: 'text', text: 'Here is rightChoiceId="SECRET_PICK_SAVED_TEXT" and isRight=true.' },
        ],
      } as unknown as UIMessage)
    );

    for (const out of [...sseChunks, saved]) {
      expect(out).not.toContain('SECRET_PICK');
      expect(out).not.toMatch(/rightChoiceId|right_choice_id|correctChoiceId|correct_choice_id|isRight|isCorrect/i);
    }
    expect(sseChunks[0]).toContain('Block over cap');

    expect(() =>
      assertZeroSecretsSerialized({ stages: [{ stageId: 's1', rightChoiceId: 'a' }] }, 'walkthrough')
    ).toThrow(SecretLeakError);
    expect(() =>
      assertZeroSecretsSerialized(
        { stages: [{ stageId: 's1', choices: [{ choiceId: 'a', isRight: true }] }] },
        'walkthrough_is_right'
      )
    ).toThrow(SecretLeakError);

    // Graded ConceptCheck payloads still legitimately carry `isCorrect: boolean`.
    expect(() =>
      assertZeroSecretsSerialized(
        { grading: { submissionId: 'sub_1', isCorrect: true } },
        'graded_check',
        { allowGradedFeedbackSlice: true }
      )
    ).not.toThrow();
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
