import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse as parseYaml } from 'yaml';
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
import { readLabAsset, readLabSample } from './lab-samples';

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

// ---------------------------------------------------------------------------
// Real Lesson 1.1.1 Step 3 asset (`asset_d1_t1_l1_next_message`) — hand-derived
// from ticket-161.md, tests.md §1, and official Messages API error docs.
// ---------------------------------------------------------------------------

const CLOSING_SENTENCE =
  'Every tool request gets a result, even a failed or canceled one, and all results go together in the next message, before any new text.';

const ERROR_A_CALL_101 =
  '`tool_use` ids were found without `tool_result` blocks immediately after: call_101. Each `tool_use` block must have a corresponding `tool_result` block in the next message.';

const ERROR_A_CALL_102 =
  '`tool_use` ids were found without `tool_result` blocks immediately after: call_102. Each `tool_use` block must have a corresponding `tool_result` block in the next message.';

const ERROR_A_CALL_103 =
  '`tool_use` ids were found without `tool_result` blocks immediately after: call_103. Each `tool_use` block must have a corresponding `tool_result` block in the next message.';

function expectedErrorBCall100(pos: number): string {
  return `messages.2.content.${pos}: unexpected \`tool_use_id\` found in \`tool_result\` blocks: call_100. Each \`tool_result\` block must have a corresponding \`tool_use\` block in the previous message.`;
}

function loadRealAsset() {
  return readLabAsset('asset_d1_t1_l1_next_message');
}

function playReal(): LabPlayer<BuildScreen, BuildDraft, BuildAction> {
  return createLabPlayer(loadRealAsset()) as unknown as LabPlayer<
    BuildScreen,
    BuildDraft,
    BuildAction
  >;
}

describe('real asset: asset_d1_t1_l1_next_message', () => {
  // Hand-derived Round 1 matrix: all 11 non-empty ordered subsets containing `result_100`.
  const ROUND_1_UNEXPECTED_ID_CASES: Array<{ order: string[]; expectedIndex: number }> = [
    { order: ['result_100'], expectedIndex: 0 },
    { order: ['result_100', 'result_101'], expectedIndex: 0 },
    { order: ['result_101', 'result_100'], expectedIndex: 1 },
    { order: ['result_100', 'new_text'], expectedIndex: 0 },
    { order: ['new_text', 'result_100'], expectedIndex: 1 },
    { order: ['result_101', 'result_100', 'new_text'], expectedIndex: 1 },
    { order: ['result_101', 'new_text', 'result_100'], expectedIndex: 2 },
    { order: ['result_100', 'result_101', 'new_text'], expectedIndex: 0 },
    { order: ['result_100', 'new_text', 'result_101'], expectedIndex: 0 },
    { order: ['new_text', 'result_101', 'result_100'], expectedIndex: 2 },
    { order: ['new_text', 'result_100', 'result_101'], expectedIndex: 1 },
  ];

  it('opens on Round 1 with Saturday seat-price call_101, 3 pieces, empty draft, and no answer', () => {
    const player = playReal();
    expect(player.screen.goal).toBe("Move the traveler's trip to Sunday.");
    expect(player.screen.round).toBe(0);
    expect(player.screen.piecesLabel).toBe('What goes into the next message?');
    expect(player.screen.messages).toHaveLength(2);

    const userMsg = JSON.parse(player.screen.messages[0].code) as {
      role: string;
      content: string;
    };
    expect(userMsg.role).toBe('user');
    expect(userMsg.content).toMatch(/Saturday/i);

    const assistantMsg = JSON.parse(player.screen.messages[1].code) as {
      role: string;
      content: Array<{ type: string; id?: string; name?: string }>;
    };
    expect(assistantMsg.role).toBe('assistant');
    expect(Array.isArray(assistantMsg.content)).toBe(true);
    expect(assistantMsg.content.some((b) => b.type === 'tool_use' && b.id === 'call_101')).toBe(
      true
    );

    expect(player.screen.pieces.map((p) => p.id)).toEqual([
      'result_101',
      'result_100',
      'new_text',
    ]);
    expect(player.screen.answer).toBeNull();
    expect(player.screen.finished).toBe(false);
    expect(player.draft).toEqual({ pieces: [] });
    expect(player.completed).toBe(false);
  });

  it.each(ROUND_1_UNEXPECTED_ID_CASES)(
    'Round 1 refuses $order with Error B at messages.2.content.$expectedIndex naming call_100',
    ({ order, expectedIndex }) => {
      const player = playReal();
      player.act({ type: 'send' }, { pieces: order });

      expect(player.screen.round).toBe(0);
      expect(player.screen.messages).toHaveLength(2);
      expect(player.screen.finished).toBe(false);
      expect(player.completed).toBe(false);
      expect(player.draft).toEqual({ pieces: order });

      expect(player.screen.answer?.type).toBe('error');
      expect(player.screen.answer?.code).toBe(expectedErrorBCall100(expectedIndex));
      expect(player.screen.answer?.code).not.toContain('{position:');
      expect(player.screen.answer?.why).toContain('call_100');
      expect(player.screen.answer?.why).toMatch(/never asked|previous|not requested|already/i);
    }
  );

  it('Round 1 refuses [new_text] and [new_text, result_101] with Error A (no path prefix) and distinct why explanations', () => {
    const onlyText = playReal();
    onlyText.act({ type: 'send' }, { pieces: ['new_text'] });
    expect(onlyText.screen.round).toBe(0);
    expect(onlyText.screen.messages).toHaveLength(2);
    expect(onlyText.screen.finished).toBe(false);
    expect(onlyText.completed).toBe(false);
    expect(onlyText.draft).toEqual({ pieces: ['new_text'] });
    expect(onlyText.screen.answer?.type).toBe('error');
    expect(onlyText.screen.answer?.code).toBe(ERROR_A_CALL_101);
    expect(onlyText.screen.answer?.code).not.toMatch(/^messages\.\d+:/);
    expect(onlyText.screen.answer?.why).toMatch(/cancel/i);
    expect(onlyText.screen.answer?.why).toMatch(/tool_result|result/i);

    const textBeforeResult = playReal();
    textBeforeResult.act({ type: 'send' }, { pieces: ['new_text', 'result_101'] });
    expect(textBeforeResult.screen.round).toBe(0);
    expect(textBeforeResult.screen.messages).toHaveLength(2);
    expect(textBeforeResult.screen.finished).toBe(false);
    expect(textBeforeResult.completed).toBe(false);
    expect(textBeforeResult.draft).toEqual({ pieces: ['new_text', 'result_101'] });
    expect(textBeforeResult.screen.answer?.type).toBe('error');
    expect(textBeforeResult.screen.answer?.code).toBe(ERROR_A_CALL_101);
    expect(textBeforeResult.screen.answer?.code).not.toMatch(/^messages\.\d+:/);
    expect(textBeforeResult.screen.answer?.why).toMatch(/before|ahead|first/i);
    expect(textBeforeResult.screen.answer?.why).toMatch(/text/i);

    expect(onlyText.screen.answer?.why).not.toBe(textBeforeResult.screen.answer?.why);
  });

  it('Round 1 returns a partial reply on [result_101] alone that does not mention Sunday', () => {
    const player = playReal();
    player.act({ type: 'send' }, { pieces: ['result_101'] });

    expect(player.screen.round).toBe(0);
    expect(player.screen.messages).toHaveLength(2);
    expect(player.screen.finished).toBe(false);
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({ pieces: ['result_101'] });

    expect(player.screen.answer?.type).toBe('reply');
    const parsed = JSON.parse(player.screen.answer!.code) as {
      role: string;
      content: Array<{ type: string; text?: string }>;
    };
    expect(parsed.role).toBe('assistant');
    expect(Array.isArray(parsed.content)).toBe(true);
    expect(parsed.content.length).toBeGreaterThan(0);
    const replyText = parsed.content.map((b) => b.text ?? '').join(' ');
    expect(replyText).toMatch(/cancel/i);
    expect(replyText).not.toMatch(/sunday/i);

    expect(player.screen.answer?.why).toMatch(/sunday|text/i);
  });

  it('Round 1 advances to Round 2 on [result_101, new_text] with parallel tool calls call_102 and call_103', () => {
    const player = playReal();
    player.act({ type: 'send' }, { pieces: ['result_101', 'new_text'] });

    expect(player.screen.round).toBe(1);
    expect(player.screen.finished).toBe(false);
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({ pieces: [] });
    expect(player.screen.messages).toHaveLength(4);

    const sentUserMsg = JSON.parse(player.screen.messages[2].code) as {
      role: string;
      content: Array<{ type: string; tool_use_id?: string; is_error?: boolean; text?: string }>;
    };
    expect(sentUserMsg.role).toBe('user');
    expect(sentUserMsg.content).toHaveLength(2);
    expect(sentUserMsg.content[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 'call_101',
      is_error: true,
    });
    expect(sentUserMsg.content[1]).toMatchObject({
      type: 'text',
      text: 'Make it Sunday instead',
    });

    const sundayAssistantMsg = JSON.parse(player.screen.messages[3].code) as {
      role: string;
      content: Array<{ type: string; id?: string; input?: { day?: string } }>;
    };
    expect(sundayAssistantMsg.role).toBe('assistant');
    expect(Array.isArray(sundayAssistantMsg.content)).toBe(true);
    const toolUses = sundayAssistantMsg.content.filter((b) => b.type === 'tool_use');
    expect(toolUses.map((b) => b.id)).toEqual(['call_102', 'call_103']);
    for (const block of toolUses) {
      expect(block.input?.day).toMatch(/Sunday/i);
    }

    expect(player.screen.pieces.map((p) => p.id)).toEqual(['result_102', 'result_103']);
    expect(player.screen.answer?.type).toBe('next_round');
    expect(player.screen.answer?.code).toBe(player.screen.messages[3].code);
  });

  it.each([
    { order: ['result_102'], expectedError: ERROR_A_CALL_103, missingId: 'call_103' },
    { order: ['result_103'], expectedError: ERROR_A_CALL_102, missingId: 'call_102' },
  ])(
    'Round 2 refuses $order alone with Error A naming missing $missingId',
    ({ order, expectedError, missingId }) => {
      const player = playReal();
      player.act({ type: 'send' }, { pieces: ['result_101', 'new_text'] });
      player.act({ type: 'send' }, { pieces: order });

      expect(player.screen.round).toBe(1);
      expect(player.screen.messages).toHaveLength(4);
      expect(player.screen.finished).toBe(false);
      expect(player.completed).toBe(false);
      expect(player.draft).toEqual({ pieces: order });

      expect(player.screen.answer?.type).toBe('error');
      expect(player.screen.answer?.code).toBe(expectedError);
      expect(player.screen.answer?.why).toContain(missingId);
    }
  );

  it.each([
    { order: ['result_102', 'result_103'] },
    { order: ['result_103', 'result_102'] },
  ])(
    'Round 2 finishes on $order with Sunday answer and exact closing sentence',
    ({ order }) => {
      const player = playReal();
      player.act({ type: 'send' }, { pieces: ['result_101', 'new_text'] });
      player.act({ type: 'send' }, { pieces: order });

      expect(player.screen.round).toBe(1);
      expect(player.screen.messages).toHaveLength(4);
      expect(player.screen.finished).toBe(true);
      expect(player.completed).toBe(true);
      expect(player.draft).toEqual({ pieces: order });

      expect(player.screen.answer?.type).toBe('done');
      const parsed = JSON.parse(player.screen.answer!.code) as {
        role: string;
        content: Array<{ type: string; text?: string }>;
      };
      expect(parsed.role).toBe('assistant');
      expect(Array.isArray(parsed.content)).toBe(true);
      const replyText = parsed.content.map((b) => b.text ?? '').join(' ');
      expect(replyText).toMatch(/sunday/i);
      expect(replyText).toMatch(/\$|\bseats?\b|\bprices?\b/i);
      expect(replyText).toMatch(/\d{2}:\d{2}|\btrains?\b|\bdepart/i);

      expect(player.screen.answer?.why).toBe(CLOSING_SENTENCE);
    }
  );

  it('recovers without Reset from all 14 wrong Round 1 orders and both wrong Round 2 orders', () => {
    const wrongRound1: string[][] = [
      ...ROUND_1_UNEXPECTED_ID_CASES.map((c) => c.order),
      ['new_text'],
      ['new_text', 'result_101'],
      ['result_101'],
    ];
    expect(wrongRound1).toHaveLength(14);

    for (const wrong of wrongRound1) {
      const player = playReal();
      player.act({ type: 'send' }, { pieces: wrong });
      expect(player.screen.round).toBe(0);

      player.act({ type: 'send' }, { pieces: ['result_101', 'new_text'] });
      expect(player.screen.round).toBe(1);
      expect(player.screen.messages).toHaveLength(4);
      expect(player.draft).toEqual({ pieces: [] });
    }

    for (const wrong of [['result_102'], ['result_103']]) {
      for (const winning of [
        ['result_102', 'result_103'],
        ['result_103', 'result_102'],
      ]) {
        const player = playReal();
        player.act({ type: 'send' }, { pieces: ['result_101', 'new_text'] });
        player.act({ type: 'send' }, { pieces: wrong });
        expect(player.screen.finished).toBe(false);

        player.act({ type: 'send' }, { pieces: winning });
        expect(player.screen.finished).toBe(true);
        expect(player.completed).toBe(true);
        expect(player.screen.answer?.why).toBe(CLOSING_SENTENCE);
      }
    }
  });

  it('resets cleanly from Round 1 error, Round 1 reply, Round 2 opening, Round 2 error, and done', () => {
    const assertResetToStart = (player: LabPlayer<BuildScreen, BuildDraft, BuildAction>) => {
      player.act({ type: 'reset' });
      expect(player.screen.round).toBe(0);
      expect(player.screen.messages).toHaveLength(2);
      expect(player.screen.pieces.map((p) => p.id)).toEqual([
        'result_101',
        'result_100',
        'new_text',
      ]);
      expect(player.screen.answer).toBeNull();
      expect(player.screen.finished).toBe(false);
      expect(player.completed).toBe(false);
      expect(player.draft).toEqual({ pieces: [] });
    };

    const p1 = playReal();
    p1.act({ type: 'send' }, { pieces: ['new_text'] });
    assertResetToStart(p1);

    const p2 = playReal();
    p2.act({ type: 'send' }, { pieces: ['result_101'] });
    assertResetToStart(p2);

    const p3 = playReal();
    p3.act({ type: 'send' }, { pieces: ['result_101', 'new_text'] });
    assertResetToStart(p3);

    const p4 = playReal();
    p4.act({ type: 'send' }, { pieces: ['result_101', 'new_text'] });
    p4.act({ type: 'send' }, { pieces: ['result_102'] });
    assertResetToStart(p4);

    const p5 = playReal();
    p5.act({ type: 'send' }, { pieces: ['result_101', 'new_text'] });
    p5.act({ type: 'send' }, { pieces: ['result_102', 'result_103'] });
    assertResetToStart(p5);
  });

  it('refuses empty send and send after done with 400 validation errors', () => {
    const player = playReal();
    let emptyErr: unknown;
    try {
      player.act({ type: 'send' }, { pieces: [] });
    } catch (err) {
      emptyErr = err;
    }
    expect(emptyErr).toBeInstanceOf(RpcValidationError);
    expect((emptyErr as RpcValidationError).statusCode).toBe(400);

    player.act({ type: 'send' }, { pieces: ['result_101', 'new_text'] });
    player.act({ type: 'send' }, { pieces: ['result_102', 'result_103'] });
    let afterDoneErr: unknown;
    try {
      player.act({ type: 'send' }, { pieces: ['result_102', 'result_103'] });
    } catch (err) {
      afterDoneErr = err;
    }
    expect(afterDoneErr).toBeInstanceOf(RpcValidationError);
    expect((afterDoneErr as RpcValidationError).statusCode).toBe(400);
  });

  it('passes runWidgetAssetQaDryRun across all 20 plays (15 Round 1 + 4 Round 2 + 1 reset)', () => {
    const result = runWidgetAssetQaDryRun(loadRealAsset());
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.rpcExecuted).toHaveLength(20);
    expect(result.rpcExecuted).toContain('runRequestLab:reset');
  });

  it('summarizeBuildForTutor stays <= 3,200 chars and omits all internal IDs across every state', () => {
    const forbiddenIds = [
      'result_101',
      'result_100',
      'new_text',
      'result_102',
      'result_103',
      'asset_d1_t1_l1_next_message',
      'answer_key',
      'rationale',
    ];
    const checkSummary = (summary: Record<string, unknown>, completed: boolean) => {
      const json = JSON.stringify({ ...summary, completed });
      expect(json.length).toBeLessThanOrEqual(3200);
      for (const id of forbiddenIds) {
        expect(json).not.toContain(id);
      }
      expect(json).not.toMatch(/Request Lab|What-if Lab/i);
      return json;
    };

    const player = playReal();
    // 1. Opening state with unsaved draft
    const openJson = checkSummary(
      summarizeBuildForTutor({
        screen: player.screen,
        draft: { pieces: ['new_text', 'result_101'] },
        completed: false,
      }),
      false
    );
    expect(openJson).toContain("Move the traveler's trip to Sunday.");
    expect(openJson).toContain('call_101');

    // 2. Round 1 error state
    player.act({ type: 'send' }, { pieces: ['new_text', 'result_101'] });
    const errJson = checkSummary(
      summarizeBuildForTutor({
        screen: player.screen,
        draft: player.draft,
        completed: player.completed,
      }),
      player.completed
    );
    expect(errJson).toContain('The API refused');
    expect(errJson).toContain('call_101');

    // 3. Round 2 opening state
    player.act({ type: 'send' }, { pieces: ['result_101', 'new_text'] });
    const round2Json = checkSummary(
      summarizeBuildForTutor({
        screen: player.screen,
        draft: player.draft,
        completed: player.completed,
      }),
      player.completed
    );
    expect(round2Json).toContain('call_102');
    expect(round2Json).toContain('call_103');

    // 4. Finished state
    player.act({ type: 'send' }, { pieces: ['result_103', 'result_102'] });
    const doneJson = checkSummary(
      summarizeBuildForTutor({
        screen: player.screen,
        draft: player.draft,
        completed: player.completed,
      }),
      player.completed
    );
    expect(doneJson).toContain(CLOSING_SENTENCE);
  });

  it('leaks zero Round 2 IDs or closing sentence in compiled Round 1 snapshot', () => {
    const asset = loadRealAsset();
    const compiled = compileLabSurface({
      kind: 'request_lab',
      assetId: asset.asset_id,
      title: asset.title,
      lab: asset.lab,
    });
    const compiledJson = JSON.stringify(compiled.createSurfaceMessage);
    for (const secret of [
      'call_102',
      'call_103',
      'result_102',
      'result_103',
      'Every tool request gets a result',
      'Every tool call got a matching tool result',
    ]) {
      expect(compiledJson).not.toContain(secret);
    }

    const player = playReal();
    const openScreenJson = JSON.stringify(player.screen);
    expect(openScreenJson).not.toContain('call_102');
    expect(openScreenJson).not.toContain('call_103');
    expect(openScreenJson).not.toContain('Every tool request gets a result');

    player.act({ type: 'send' }, { pieces: ['new_text'] });
    const errorScreenJson = JSON.stringify(player.screen);
    expect(errorScreenJson).not.toContain('call_102');
    expect(errorScreenJson).not.toContain('call_103');
    expect(errorScreenJson).not.toContain('Every tool request gets a result');
  });

  it('Step 3 copy in topic-1-1-lesson-1.yaml meets word count, brand-name, fact-preservation, and anti-spoiler rules', () => {
    const lessonPath = path.resolve(
      process.cwd(),
      'content/lessons/domain-1/topic-1-1-lesson-1.yaml'
    );
    const lesson = parseYaml(fs.readFileSync(lessonPath, 'utf8')) as {
      teaching_beats: Array<{
        beat_id: string;
        asset_ids: string[];
        learner: {
          title: string;
          explain: string;
          try_it: string;
          opener: string;
          starters: string[];
        };
      }>;
    };
    const step3 = lesson.teaching_beats.find(
      (b) => b.beat_id === 'beat_3_tool_result_feedback'
    );
    expect(step3).toBeDefined();
    expect(step3!.asset_ids).toEqual(['asset_d1_t1_l1_next_message']);

    const { title, explain, try_it, opener, starters } = step3!.learner;
    const explainWords = explain.trim().split(/\s+/).filter(Boolean).length;
    expect(explainWords).toBeGreaterThanOrEqual(60);
    expect(explainWords).toBeLessThanOrEqual(120);

    // Core Step 3 concepts taught in explain (AC 5)
    expect(explain).toMatch(/parallel tool calls/i);
    expect(explain).toContain('stop_reason');
    expect(explain).toContain('tool_use');
    expect(explain).toContain('tool_result');
    expect(explain).toContain('is_error');
    expect(explain).toMatch(/unchanged/i);

    const player = playReal();
    const preSendTexts = [
      title,
      explain,
      try_it,
      opener,
      ...starters,
      player.screen.goal,
      player.screen.piecesLabel,
      ...player.screen.pieces.map((p) => p.label),
    ];

    const giveawayPatterns = [
      /\b(?:Request\s+Lab|What-?if\s+Lab)\b/i,
      /\beven\s+a\s+(?:failed\s+or\s+)?canceled\b/i,
      /\bcanceled\b[^.?!]{0,60}\b(?:needs?|must|requires?|gets?)\b[^.?!]{0,40}\b(?:tool_result|result|is_error)\b/i,
      /\b(?:tool_result|results?)\b[^.?!]{0,40}\b(?:before|ahead\s+of|must\s+come\s+first|go(?:es)?\s+first)\b[^.?!]{0,40}\b(?:new\s+)?text\b/i,
      /\bput(?:ting)?\s+(?:the\s+)?(?:error|canceled|call_101)\s+result\s+first\b/i,
      /\b(?:skip|omit|exclude|leave\s+out|drop)\s+`?call_100`?\b/i,
      /\b(?:two|2)\s+pieces\b/i,
    ];

    for (const text of preSendTexts) {
      for (const pattern of giveawayPatterns) {
        expect(text, `Pre-send text violated ${pattern}: ${text}`).not.toMatch(pattern);
      }
    }
  });
});
