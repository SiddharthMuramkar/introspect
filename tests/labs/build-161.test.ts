import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { describe, expect, it } from 'vitest';
import { BuildView } from '@/components/a2ui/widgets/labs/BuildView';
import { WidgetCallbacksContext, type WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import { executeDeterministicRpcHandler, RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { compileLabSurface } from '@/lib/a2ui/server-compiler';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { summarizeLabForTutor } from '@/lib/labs/engine';
import {
  cleanBuildDraft,
  composeNextMessage,
  findBuildOutcome,
  formatBuildPieceCode,
} from '@/lib/labs/request-lab/build/evaluate';
import type { BuildLab } from '@/lib/labs/request-lab/build/schema';
import { buildForm } from '@/lib/labs/request-lab/build/server';
import { summarizeBuildForTutor } from '@/lib/labs/request-lab/build/tutor-summary';
import type { BuildAction, BuildDraft, BuildScreen } from '@/lib/labs/request-lab/build/types';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import { readLabSample } from './lab-samples';

const SAMPLE = readLabSample('build');
const SAMPLE_LAB = SAMPLE.lab as BuildLab;

function playSample(): LabPlayer<BuildScreen, BuildDraft, BuildAction> {
  return createLabPlayer(SAMPLE) as unknown as LabPlayer<BuildScreen, BuildDraft, BuildAction>;
}

function renderBuildView(params: {
  screen: BuildScreen;
  draft: BuildDraft;
  completed?: boolean;
  actionCount?: number;
}): string {
  const state = {
    lab: {
      form: 'build',
      actionCount: params.actionCount ?? 0,
      lastSubmissionId: null,
      screen: params.screen,
    },
    labDraft: params.draft,
    completed: params.completed ?? false,
  };
  const dataModel = new DataModel({ requestLab: state });
  const context = {
    componentModel: {
      id: 'root',
      type: 'RequestLab',
      properties: { title: SAMPLE.title, statePath: '/requestLab' },
    },
    dataContext: {
      surface: { id: 'stage_build_test' },
      dataModel,
      resolveDynamicValue: (v: unknown) => v,
    },
  } as unknown as ComponentContext;

  const callbacks: WidgetCallbacksValue = {
    hideHeader: true,
    isTutorStreaming: false,
    onDraftChange: () => {},
    onRunSimulation: () => {},
    onSubmitConceptCheck: () => {},
    onTriggerCheckpoint: () => {},
    onLabAction: async () => ({ ok: true }) as never,
  };

  return renderToStaticMarkup(
    React.createElement(
      WidgetCallbacksContext.Provider,
      { value: callbacks },
      React.createElement(BuildView, { context })
    )
  );
}

describe('Request Lab "build" form (#161) — table test on frozen sample', () => {
  it('opens on round 0 with initial messages, empty next message, and no answer', () => {
    const player = playSample();
    expect(player.screen.goal).toBe('Change the delivery to clay pots.');
    expect(player.screen.round).toBe(0);
    expect(player.screen.messages).toHaveLength(2);
    expect(player.screen.messages[1].code).toContain('"call_301"');
    expect(player.screen.pieces.map((p) => p.id)).toEqual([
      'result_301',
      'result_300',
      'new_text',
    ]);
    expect(player.screen.answer).toBeNull();
    expect(player.screen.finished).toBe(false);
    expect(player.draft).toEqual({ pieces: [] });
    expect(player.completed).toBe(false);
  });

  // Hand-verified expectations for all 15 non-empty ordered subsets of round 0.
  const ROUND_0_UNEXPECTED_ID_CASES: Array<{ order: string[]; expectedIndex: number }> = [
    { order: ['result_300'], expectedIndex: 0 },
    { order: ['result_300', 'result_301'], expectedIndex: 0 },
    { order: ['result_301', 'result_300'], expectedIndex: 1 },
    { order: ['result_300', 'new_text'], expectedIndex: 0 },
    { order: ['new_text', 'result_300'], expectedIndex: 1 },
    { order: ['result_301', 'result_300', 'new_text'], expectedIndex: 1 },
    { order: ['result_301', 'new_text', 'result_300'], expectedIndex: 2 },
    { order: ['result_300', 'result_301', 'new_text'], expectedIndex: 0 },
    { order: ['result_300', 'new_text', 'result_301'], expectedIndex: 0 },
    { order: ['new_text', 'result_301', 'result_300'], expectedIndex: 2 },
    { order: ['new_text', 'result_300', 'result_301'], expectedIndex: 1 },
  ];

  it.each(ROUND_0_UNEXPECTED_ID_CASES)(
    'round 0 refuses $order with unexpected tool_use_id at index $expectedIndex',
    ({ order, expectedIndex }) => {
      const player = playSample();
      player.act({ type: 'send' }, { pieces: order });

      expect(player.screen.round).toBe(0);
      expect(player.screen.finished).toBe(false);
      expect(player.completed).toBe(false);
      expect(player.screen.messages).toHaveLength(2);
      expect(player.draft).toEqual({ pieces: order });

      expect(player.screen.answer?.type).toBe('error');
      expect(player.screen.answer?.code).toContain(`messages.2.content.${expectedIndex}:`);
      expect(player.screen.answer?.code).toContain('unexpected `tool_use_id`');
      expect(player.screen.answer?.code).toContain('call_300');
      expect(player.screen.answer?.code).not.toContain('{position:');
      expect(player.screen.answer?.why).toContain('call_300');
    }
  );

  it.each([{ order: ['new_text'] }, { order: ['new_text', 'result_301'] }])(
    'round 0 refuses $order with missing tool_result immediately after call_301',
    ({ order }) => {
      const player = playSample();
      player.act({ type: 'send' }, { pieces: order });

      expect(player.screen.round).toBe(0);
      expect(player.screen.finished).toBe(false);
      expect(player.completed).toBe(false);
      expect(player.screen.messages).toHaveLength(2);
      expect(player.draft).toEqual({ pieces: order });

      expect(player.screen.answer?.type).toBe('error');
      expect(player.screen.answer?.code).toContain(
        '`tool_use` ids were found without `tool_result` blocks immediately after: call_301'
      );
      expect(player.screen.answer?.why).toContain('call_301');
    }
  );

  it('round 0 returns an incomplete reply when only result_301 is sent', () => {
    const player = playSample();
    player.act({ type: 'send' }, { pieces: ['result_301'] });

    expect(player.screen.round).toBe(0);
    expect(player.screen.finished).toBe(false);
    expect(player.completed).toBe(false);
    expect(player.screen.messages).toHaveLength(2);
    expect(player.draft).toEqual({ pieces: ['result_301'] });

    expect(player.screen.answer?.type).toBe('reply');
    expect(player.screen.answer?.code).toContain('canceled');
    expect(player.screen.answer?.why).toContain('clay pots');
  });

  it('round 0 advances to round 1 when [result_301, new_text] is sent', () => {
    const player = playSample();
    player.act({ type: 'send' }, { pieces: ['result_301', 'new_text'] });

    expect(player.screen.round).toBe(1);
    expect(player.screen.finished).toBe(false);
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({ pieces: [] });

    // Message list grew by two: the composed user message + Claude's two-tool request.
    expect(player.screen.messages).toHaveLength(4);
    const composedUserMsg = JSON.parse(player.screen.messages[2].code) as {
      role: string;
      content: Array<{ type: string; tool_use_id?: string; text?: string }>;
    };
    expect(composedUserMsg.role).toBe('user');
    expect(composedUserMsg.content).toHaveLength(2);
    expect(composedUserMsg.content[0].type).toBe('tool_result');
    expect(composedUserMsg.content[0].tool_use_id).toBe('call_301');
    expect(composedUserMsg.content[1].type).toBe('text');

    expect(player.screen.messages[3].code).toContain('call_302');
    expect(player.screen.messages[3].code).toContain('call_303');
    expect(player.screen.pieces.map((p) => p.id)).toEqual(['result_302', 'result_303']);
    expect(player.screen.answer?.type).toBe('next_round');
    expect(player.screen.answer?.code).toBe(player.screen.messages[3].code);
    expect(player.screen.answer?.why).toBeNull();
  });

  // Hand-verified expectations for all 3 non-empty ordered subsets of round 1.
  it.each([
    { order: ['result_302'], missingId: 'call_303' },
    { order: ['result_303'], missingId: 'call_302' },
  ])(
    'round 1 refuses $order alone and names the missing $missingId',
    ({ order, missingId }) => {
      const player = playSample();
      player.act({ type: 'send' }, { pieces: ['result_301', 'new_text'] });
      player.act({ type: 'send' }, { pieces: order });

      expect(player.screen.round).toBe(1);
      expect(player.screen.finished).toBe(false);
      expect(player.completed).toBe(false);
      expect(player.draft).toEqual({ pieces: order });
      expect(player.screen.answer?.type).toBe('error');
      expect(player.screen.answer?.code).toContain(
        `\`tool_use\` ids were found without \`tool_result\` blocks immediately after: ${missingId}`
      );
      expect(player.screen.answer?.why).toContain(missingId);
    }
  );

  it.each([
    { order: ['result_302', 'result_303'] },
    { order: ['result_303', 'result_302'] },
  ])('round 1 accepts both results in order $order and finishes the exercise', ({ order }) => {
    const player = playSample();
    player.act({ type: 'send' }, { pieces: ['result_301', 'new_text'] });
    player.act({ type: 'send' }, { pieces: order });

    expect(player.screen.round).toBe(1);
    expect(player.screen.finished).toBe(true);
    expect(player.completed).toBe(true);
    expect(player.draft).toEqual({ pieces: order });
    expect(player.screen.answer?.type).toBe('done');
    expect(player.screen.answer?.code).toContain('120 euros');
    expect(player.screen.answer?.why).toContain('Every tool request gets a result');
  });

  it('lets the Learner recover from every wrong round-0 and round-1 message without Reset', () => {
    const wrongRound0 = [
      ...ROUND_0_UNEXPECTED_ID_CASES.map((c) => c.order),
      ['new_text'],
      ['new_text', 'result_301'],
      ['result_301'],
    ];
    for (const wrong of wrongRound0) {
      const player = playSample();
      player.act({ type: 'send' }, { pieces: wrong });
      expect(player.screen.round).toBe(0);
      player.act({ type: 'send' }, { pieces: ['result_301', 'new_text'] });
      expect(player.screen.round).toBe(1);
    }

    for (const wrong of [['result_302'], ['result_303']]) {
      const player = playSample();
      player.act({ type: 'send' }, { pieces: ['result_301', 'new_text'] });
      player.act({ type: 'send' }, { pieces: wrong });
      expect(player.screen.finished).toBe(false);
      player.act({ type: 'send' }, { pieces: ['result_302', 'result_303'] });
      expect(player.screen.finished).toBe(true);
      expect(player.completed).toBe(true);
    }
  });

  it('resets cleanly from round 0, round 1, and finished states', () => {
    const player = playSample();
    player.act({ type: 'send' }, { pieces: ['result_301', 'new_text'] });
    player.act({ type: 'send' }, { pieces: ['result_302', 'result_303'] });
    expect(player.completed).toBe(true);

    player.act({ type: 'reset' });
    expect(player.screen.round).toBe(0);
    expect(player.screen.messages).toHaveLength(2);
    expect(player.screen.answer).toBeNull();
    expect(player.screen.finished).toBe(false);
    expect(player.draft).toEqual({ pieces: [] });
    expect(player.completed).toBe(false);
  });
});

describe('Request Lab "build" form (#161) — edge cases, errors, helpers, tutorSummary, dryRun', () => {
  it('refuses empty send, send after finish, invalid action, and stale actionCount', () => {
    const player = playSample();
    expect(() => player.act({ type: 'send' }, { pieces: [] })).toThrow(RpcValidationError);

    player.act({ type: 'send' }, { pieces: ['result_301', 'new_text'] });
    player.act({ type: 'send' }, { pieces: ['result_302', 'result_303'] });
    expect(() =>
      player.act({ type: 'send' }, { pieces: ['result_302', 'result_303'] })
    ).toThrow(RpcValidationError);

    const compiled = compileLabSurface({
      kind: 'request_lab',
      assetId: SAMPLE.asset_id,
      title: SAMPLE.title,
      lab: SAMPLE_LAB,
    });
    const surface = {
      surfaceId: compiled.surfaceId,
      widgetKind: 'request_lab',
      publicSnapshot: compiled.createSurfaceMessage,
      state: compiled.state,
      serverSecrets: compiled.serverSecrets,
    } as unknown as ProductionSurfaceRowInternal;

    // Invalid action -> 400
    let caught: unknown;
    try {
      executeDeterministicRpcHandler({
        fn: 'runRequestLab',
        surface,
        submissionId: 'sub_bad_action',
        args: { action: { type: 'bogus' }, labDraft: { pieces: ['result_301'] }, actionCount: 0 },
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RpcValidationError);
    expect((caught as RpcValidationError).statusCode).toBe(400);

    // Advance once, then replay stale actionCount 0 -> 409
    const afterFirst = executeDeterministicRpcHandler({
      fn: 'runRequestLab',
      surface,
      submissionId: 'sub_ok_1',
      args: { action: { type: 'send' }, labDraft: { pieces: ['result_301'] }, actionCount: 0 },
    });
    const nextSurface = {
      ...surface,
      publicSnapshot: afterFirst.nextCreateSurfaceMessage,
      state: afterFirst.nextState!,
    };
    let staleErr: unknown;
    try {
      executeDeterministicRpcHandler({
        fn: 'runRequestLab',
        surface: nextSurface,
        submissionId: 'sub_stale',
        args: { action: { type: 'send' }, labDraft: { pieces: ['new_text'] }, actionCount: 0 },
      });
    } catch (err) {
      staleErr = err;
    }
    expect(staleErr).toBeInstanceOf(RpcValidationError);
    expect((staleErr as RpcValidationError).statusCode).toBe(409);
  });

  it('cleanBuildDraft drops unknown or wrong-round IDs, deduplicates, and never throws', () => {
    const opened = buildForm.open(SAMPLE_LAB);
    expect(cleanBuildDraft(opened.screen, null)).toEqual({ pieces: [] });
    expect(cleanBuildDraft(opened.screen, undefined)).toEqual({ pieces: [] });
    expect(cleanBuildDraft(opened.screen, 'bad')).toEqual({ pieces: [] });
    expect(cleanBuildDraft(opened.screen, { pieces: 'not-an-array' })).toEqual({ pieces: [] });
    expect(
      cleanBuildDraft(opened.screen, {
        pieces: ['new_text', 42, 'unknown', 'result_301', 'new_text', 'result_302'],
      })
    ).toEqual({ pieces: ['new_text', 'result_301'] });

    // Round-0 piece IDs are cleanly dropped on round-1 screen.
    const round1Player = playSample();
    round1Player.act({ type: 'send' }, { pieces: ['result_301', 'new_text'] });
    expect(
      cleanBuildDraft(round1Player.screen, {
        pieces: ['result_301', 'new_text', 'result_303'],
      })
    ).toEqual({ pieces: ['result_303'] });
  });

  it('composeNextMessage and formatBuildPieceCode produce valid indented JSON', () => {
    const pieces = [
      { id: 'a', code: '{ "type": "tool_result", "tool_use_id": "call_1" }' },
      { id: 'b', code: '{\n  "type": "text",\n  "text": "Hi"\n}' },
    ];
    expect(JSON.parse(composeNextMessage(pieces, []))).toEqual({ role: 'user', content: [] });
    expect(JSON.parse(composeNextMessage(pieces, ['b', 'missing', 'a', 'b']))).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'Hi' },
        { type: 'tool_result', tool_use_id: 'call_1' },
      ],
    });
    expect(formatBuildPieceCode('{"a": 1}\n{"b": 2}', true)).toBe('    {"a": 1}\n    {"b": 2},');
    expect(formatBuildPieceCode('{"a": 1}', false)).toBe('    {"a": 1}');
  });

  it('findBuildOutcome throws LabActionError on empty or unknown pieces without mutating round', () => {
    const round0 = SAMPLE_LAB.rounds[0];
    const originalCode = round0.results[0].outcome.code;
    const resolved = findBuildOutcome(round0, ['new_text', 'result_301', 'result_300']);
    expect(resolved.code).toContain('messages.2.content.2:');
    expect(round0.results[0].outcome.code).toBe(originalCode);

    expect(() => findBuildOutcome(round0, [])).toThrow(LabActionError);
    expect(() => findBuildOutcome(round0, ['nonexistent'])).toThrow(LabActionError);
  });

  it('summarizeBuildForTutor uses plain words, omits internal IDs, and stays <= 3,200 chars', () => {
    const allInternalIds = ['result_301', 'result_300', 'new_text', 'result_302', 'result_303'];
    const player = playSample();

    const checkNoIds = (stateObj: Record<string, unknown>) => {
      const json = JSON.stringify(stateObj);
      expect(json.length).toBeLessThanOrEqual(3200);
      for (const id of allInternalIds) {
        expect(json).not.toContain(id);
      }
      expect(json).not.toMatch(/Request Lab|What-if Lab/);
      return json;
    };

    // Open state with unsaved draft
    const openSummary = summarizeBuildForTutor({
      screen: player.screen,
      draft: { pieces: ['new_text', 'result_301'] },
      completed: false,
    });
    const openJson = checkNoIds(openSummary);
    expect(openJson).toContain('Change the delivery to clay pots.');
    expect(openJson).toContain('Make it clay pots instead');
    expect(openJson).toContain('call_301');

    // Error state
    player.act({ type: 'send' }, { pieces: ['new_text', 'result_301'] });
    const errSummary = summarizeLabForTutor('request_lab', {
      lab: { form: 'build', actionCount: 1, lastSubmissionId: 's1', screen: player.screen },
      labDraft: player.draft,
      completed: player.completed,
    });
    const errJson = checkNoIds(errSummary);
    expect(errJson).toContain('The API refused');
    expect(errJson).toContain('call_301');
    expect(errSummary.completed).toBe(false);

    // Completed state
    player.act({ type: 'send' }, { pieces: ['result_301', 'new_text'] });
    player.act({ type: 'send' }, { pieces: ['result_303', 'result_302'] });
    const doneSummary = summarizeLabForTutor('request_lab', {
      lab: { form: 'build', actionCount: 3, lastSubmissionId: 's3', screen: player.screen },
      labDraft: player.draft,
      completed: player.completed,
    });
    const doneJson = checkNoIds(doneSummary);
    expect(doneJson).toContain('Every tool request gets a result');
    expect(doneSummary.completed).toBe(true);

    // Size cap stress test with artificially huge messages and error payload
    const hugeCode = `{ "role": "user", "content": "${'x'.repeat(1800)}" }`;
    const hugeScreen: BuildScreen = {
      ...player.screen,
      messages: [
        { name: 'Msg 1', code: hugeCode },
        { name: 'Msg 2', code: hugeCode },
        { name: 'Msg 3', code: hugeCode },
        { name: 'Msg 4', code: hugeCode },
      ],
      answer: {
        type: 'error',
        code: 'E'.repeat(1800),
        why: 'Because it was way too big.',
        sentLabels: ['Piece A', 'Piece B'],
      },
    };
    const capped = summarizeBuildForTutor({
      screen: hugeScreen,
      draft: { pieces: ['result_302'] },
      completed: false,
    });
    expect(JSON.stringify({ ...capped, completed: false }).length).toBeLessThanOrEqual(3200);
  });

  it('runWidgetAssetQaDryRun plays every combination of both rounds and reset with zero errors', () => {
    const result = runWidgetAssetQaDryRun(SAMPLE);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    // 15 combinations in round 0 + 4 combinations in round 1 + 1 reset = 20 plays.
    expect(result.rpcExecuted).toHaveLength(20);
    expect(result.rpcExecuted).toContain('runRequestLab:canceled:result_301+new_text');
    expect(result.rpcExecuted).toContain('runRequestLab:both:result_302+result_303');
    expect(result.rpcExecuted).toContain('runRequestLab:both:result_303+result_302');
    expect(result.rpcExecuted).toContain('runRequestLab:reset');
  });

  it('dryRun reports problems if a player returns a mismatched outcome', () => {
    const opened = buildForm.open(SAMPLE_LAB);
    const brokenPlay = (): LabPlayer<BuildScreen, BuildDraft, BuildAction> => ({
      screen: opened.screen,
      draft: opened.draft,
      completed: false,
      act() {
        // Deliberately do nothing so every assertion catches the mismatch.
      },
    });
    const out = buildForm.dryRun(SAMPLE_LAB, brokenPlay);
    expect(out.played.length).toBeGreaterThan(0);
    expect(out.problems.length).toBeGreaterThan(0);
  });
});

describe('BuildView static rendering (#161)', () => {
  it('renders opening state with empty next message, disabled Send, enabled Reset, and no answer', () => {
    const opened = buildForm.open(SAMPLE_LAB);
    const markup = renderBuildView({ screen: opened.screen, draft: opened.draft });

    expect(markup).toContain('data-testid="request-lab-widget"');
    expect(markup).toContain('data-testid="lab-goal"');
    expect(markup).toContain('Change the delivery to clay pots.');
    expect(markup).toContain('data-testid="lab-program-sends"');
    expect(markup).toContain('data-testid="lab-option-result_301"');
    expect(markup).toContain('data-testid="lab-option-result_300"');
    expect(markup).toContain('data-testid="lab-option-new_text"');
    expect(markup).toMatch(/data-testid="lab-act-button"[^>]*disabled=""/);
    expect(markup).not.toMatch(/data-testid="lab-reset-button"[^>]*disabled=""/);
    expect(markup).not.toContain('data-testid="lab-claude-replies"');
    expect(markup).not.toContain('data-testid="lab-feedback"');
    expect(markup).not.toContain('data-testid="lab-ask-button"');
    expect(markup).not.toMatch(/Request Lab|What-if Lab/);
  });

  it('renders selected pieces with Up/Down controls disabled at boundaries and enables Send', () => {
    const opened = buildForm.open(SAMPLE_LAB);
    const markup = renderBuildView({
      screen: opened.screen,
      draft: { pieces: ['new_text', 'result_301'] },
    });

    expect(markup).toContain('data-testid="lab-part-new_text"');
    expect(markup).toContain('data-testid="lab-part-result_301"');
    expect(markup).not.toMatch(/data-testid="lab-act-button"[^>]*disabled=""/);

    const firstPart = markup.slice(
      markup.indexOf('data-testid="lab-part-new_text"'),
      markup.indexOf('data-testid="lab-part-result_301"')
    );
    expect(firstPart).toMatch(/data-testid="lab-move-up"[^>]*disabled=""/);
    expect(firstPart).not.toMatch(/data-testid="lab-move-down"[^>]*disabled=""/);

    const secondPart = markup.slice(
      markup.indexOf('data-testid="lab-part-result_301"'),
      markup.indexOf('data-testid="lab-part-next-message-close"')
    );
    expect(secondPart).not.toMatch(/data-testid="lab-move-up"[^>]*disabled=""/);
    expect(secondPart).toMatch(/data-testid="lab-move-down"[^>]*disabled=""/);
  });

  it('renders API error box, incomplete reply box, and finished disabled state', () => {
    const player = playSample();
    player.act({ type: 'send' }, { pieces: ['new_text', 'result_301'] });
    const errHtml = renderBuildView({
      screen: player.screen,
      draft: player.draft,
      actionCount: 1,
    });
    expect(errHtml).toContain('data-testid="lab-feedback"');
    expect(errHtml).toContain('The API refuses');
    expect(errHtml).toContain('call_301');
    expect(errHtml).toContain('data-testid="lab-ask-button"');

    // Incomplete reply
    const replyPlayer = playSample();
    replyPlayer.act({ type: 'send' }, { pieces: ['result_301'] });
    const replyHtml = renderBuildView({
      screen: replyPlayer.screen,
      draft: replyPlayer.draft,
      actionCount: 1,
    });
    expect(replyHtml).toContain('data-testid="lab-claude-replies"');
    expect(replyHtml).toContain('Example reply');
    expect(replyHtml).toContain('clay pots');
    expect(replyHtml).toContain('data-testid="lab-ask-button"');

    // Finished state
    player.act({ type: 'send' }, { pieces: ['result_301', 'new_text'] });
    player.act({ type: 'send' }, { pieces: ['result_302', 'result_303'] });
    const doneHtml = renderBuildView({
      screen: player.screen,
      draft: player.draft,
      completed: true,
      actionCount: 3,
    });
    expect(doneHtml).toContain('data-testid="lab-claude-replies"');
    expect(doneHtml).toContain('Every tool request gets a result');
    expect(doneHtml).toMatch(/data-testid="lab-act-button"[^>]*disabled=""/);
    expect(doneHtml).not.toMatch(/data-testid="lab-reset-button"[^>]*disabled=""/);
    // All checkboxes and move buttons are disabled once finished.
    const checkboxes = doneHtml.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(checkboxes.length).toBe(2);
    for (const cb of checkboxes) {
      expect(cb).toContain('disabled=""');
    }
  });
});
