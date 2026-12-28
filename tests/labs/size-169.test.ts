import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SizeView } from '@/components/a2ui/widgets/labs/SizeView';
import { WidgetCallbacksContext, type WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import { openLab, runLabAction, summarizeLabForTutor } from '@/lib/labs/engine';
import {
  buildSizeRequest,
  cleanSizeDraft,
  findSizeResult,
} from '@/lib/labs/request-lab/size/evaluate';
import type { SizeLab } from '@/lib/labs/request-lab/size/schema';
import { sizeForm } from '@/lib/labs/request-lab/size/server';
import { summarizeSizeForTutor } from '@/lib/labs/request-lab/size/tutor-summary';
import type { SizeAction, SizeDraft, SizeScreen } from '@/lib/labs/request-lab/size/types';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import type { LabSettings } from '@/lib/labs/shared/settings';
import { readLabSample, type LabAsset } from './lab-samples';

function asSizePlayer(asset: LabAsset): LabPlayer<SizeScreen, SizeDraft, SizeAction> {
  return createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
}

/** A second valid `size` asset that exercises `adds_parts` (like Step 2's index + guide). */
function makeAddedPartsAsset(): LabAsset {
  return WidgetAssetSchema.parse({
    asset_id: 'asset_test_size_added_parts',
    lesson_id: 'topic-5-1-lesson-1',
    widget_kind: 'request_lab',
    title: 'Guide lookup size check',
    task_statement_ids: ['5.1'],
    source_refs: [
      {
        ref_type: 'doc_slug',
        ref_value: 'platform/handle-tool-calls',
        scope_constraint: 'standard',
      },
    ],
    lab: {
      form: 'size',
      goal: 'Answer a guest who asks what they may bring.',
      limit_tokens: 200_000,
      controls: [
        {
          type: 'options',
          id: 'ctrl_guides',
          label: 'Guides in the request',
          start: 'opt_all',
          options: [
            { id: 'opt_all', label: 'All 12 guides' },
            { id: 'opt_index', label: 'A short index' },
            { id: 'opt_none', label: 'No guides' },
          ],
        },
        {
          type: 'options',
          id: 'ctrl_question',
          label: "The guest's question",
          start: 'opt_tent',
          options: [
            { id: 'opt_tent', label: 'A second tent' },
            { id: 'opt_heater', label: 'A gas heater' },
          ],
        },
      ],
      parts: [
        {
          id: 'part_core',
          name: 'Core rules',
          pieces: [{ text: '{ "system": "Core campsite rules. …" }', tokens: 2_000 }],
        },
        {
          id: 'part_all_guides',
          name: 'All 12 guides',
          when: { ctrl_guides: 'opt_all' },
          pieces: [{ text: '{ "system": "12 full campsite guides. …" }', tokens: 40_000 }],
        },
        {
          id: 'part_index',
          name: 'Guide index',
          when: { ctrl_guides: 'opt_index' },
          pieces: [{ text: '{ "system": "Guide titles: heaters, bikes, dogs. …" }', tokens: 500 }],
        },
        {
          id: 'part_q_tent',
          name: "Guest's message",
          when: { ctrl_question: 'opt_tent' },
          pieces: [{ text: '{ "role": "user", "content": "May I bring a second tent?" }', tokens: 100 }],
        },
        {
          id: 'part_q_heater',
          name: "Guest's message",
          when: { ctrl_question: 'opt_heater' },
          pieces: [{ text: '{ "role": "user", "content": "May I bring a gas heater?" }', tokens: 100 }],
        },
      ],
      results: [
        {
          id: 'res_tent',
          when: { ctrl_question: 'opt_tent' },
          code: JSON.stringify({
            role: 'assistant',
            content: [{ type: 'text', text: 'Yes, one small second tent fits on each pitch.' }],
          }),
          why: 'The core rules already cover extra tents.',
        },
        {
          id: 'res_heater_all',
          when: { ctrl_guides: 'opt_all', ctrl_question: 'opt_heater' },
          code: JSON.stringify({
            role: 'assistant',
            content: [{ type: 'text', text: 'Gas heaters are not allowed inside tents.' }],
          }),
          why: 'All twelve guides were loaded up front, so the request stayed large.',
        },
        {
          id: 'res_heater_index',
          when: { ctrl_guides: 'opt_index', ctrl_question: 'opt_heater' },
          code: JSON.stringify({
            role: 'assistant',
            content: [{ type: 'text', text: 'Gas heaters are not allowed inside tents.' }],
          }),
          why: 'Claude asked for the heater guide from the index, and the program added only that one.',
          adds_parts: [
            {
              id: 'part_guide_req',
              name: "Claude's request",
              code: '{ "type": "tool_use", "name": "read_guide", "input": { "topic": "heaters" } }',
              tokens: 150,
            },
            {
              id: 'part_guide_doc',
              name: 'Heater guide',
              code: '{ "type": "tool_result", "content": "Heater guide: no gas heaters in tents." }',
              tokens: 3_350,
            },
          ],
        },
        {
          id: 'res_heater_none',
          when: { ctrl_guides: 'opt_none', ctrl_question: 'opt_heater' },
          code: JSON.stringify({
            role: 'assistant',
            content: [{ type: 'text', text: 'A small gas heater is usually fine if kept away from walls.' }],
          }),
          why: 'Without the guides or an index, Claude did not know this campsite bans gas heaters.',
        },
      ],
    },
  }) as LabAsset;
}

function renderSizeViewHtml(state: Record<string, unknown>): string {
  const dataModel = new DataModel({ requestLab: state });
  const context = {
    componentModel: {
      id: 'root',
      type: 'RequestLab',
      properties: { title: 'Fernhill plant advice', statePath: '/requestLab' },
    },
    dataContext: {
      surface: { id: 'stage_size_test' },
      dataModel,
      resolveDynamicValue: (v: unknown) => v,
    },
  } as unknown as ComponentContext;

  const callbacks: WidgetCallbacksValue = {
    onDraftChange: () => {},
    onRunSimulation: () => {},
    onSubmitConceptCheck: () => {},
    onTriggerCheckpoint: () => {},
    isTutorStreaming: false,
  };

  return renderToStaticMarkup(
    createElement(
      WidgetCallbacksContext.Provider,
      { value: callbacks },
      createElement(SizeView, { context })
    )
  );
}

describe('Size Request Lab form (#169 Phase A)', () => {
  it('opens cleanly with start settings, no reply, and zero leaked results', () => {
    const sample = readLabSample('size');
    const player = asSizePlayer(sample);

    expect(player.screen.goal).toBe('Suggest a plant for a dark hallway.');
    expect(player.screen.limitTokens).toBe(200_000);
    expect(player.screen.reply).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({
      settings: {
        fields: { light: true, photos: true, history: true },
        wish: 'middle',
      },
      changed: false,
    });

    // No authored reply text should exist in screen before Send.
    const serialized = JSON.stringify(player.screen);
    expect(serialized).not.toContain('lemon tree');
    expect(serialized).not.toContain('Take the fern');
    expect(serialized).not.toContain('grow in the dark');

    const req = buildSizeRequest(player.screen, player.draft);
    expect(req.parts.map((p) => p.id)).toEqual(['rules', 'lookup_1', 'wish_middle', 'lookup_2']);
    expect(req.parts.map((p) => p.tokens)).toEqual([2_000, 36_000, 100, 36_000]);
    expect(req.totalTokens).toBe(74_100);
  });

  it('plays all 24 combinations of the frozen sample against hand-checked expectations', () => {
    const sample = readLabSample('size');
    const sizes: number[] = [];

    for (const light of [false, true]) {
      for (const photos of [false, true]) {
        for (const history of [false, true]) {
          for (const wish of ['first', 'middle', 'last'] as const) {
            const player = asSizePlayer(sample);
            const settings = {
              fields: { light, photos, history },
              wish,
            };

            const lookupTokens =
              1_000 + (light ? 3_000 : 0) + (photos ? 7_000 : 0) + (history ? 25_000 : 0);
            const expectedTotal = 2_000 + 100 + lookupTokens * 2;
            const expectedLookupCode = `{ "type": "tool_result", "content": "id${light ? ', light' : ''}${photos ? ', photos' : ''}${history ? ', 36 more' : ''} …" }`;
            const expectedPartIds =
              wish === 'first'
                ? ['rules', 'wish_first', 'lookup_1', 'lookup_2']
                : wish === 'middle'
                  ? ['rules', 'lookup_1', 'wish_middle', 'lookup_2']
                  : ['rules', 'lookup_1', 'lookup_2', 'wish_last'];

            // Size line and request parts update immediately before Send.
            const before = buildSizeRequest(player.screen, { settings, changed: false });
            expect(before.totalTokens).toBe(expectedTotal);
            expect(before.parts.map((p) => p.id)).toEqual(expectedPartIds);
            expect(before.parts.find((p) => p.id === 'lookup_1')?.code).toBe(expectedLookupCode);
            expect(before.parts.find((p) => p.id === 'lookup_2')?.code).toBe(expectedLookupCode);
            sizes.push(expectedTotal);

            // Send through production RPC handler.
            player.act({ type: 'send' }, { settings, changed: true });

            expect(player.draft).toEqual({ settings, changed: false });
            expect(player.screen.reply).not.toBeNull();
            expect(player.screen.reply?.addedParts).toEqual([]);

            if (!light) {
              expect(player.screen.reply?.code).toContain(
                "I can't tell which of these plants grow in the dark."
              );
              expect(player.screen.reply?.why).toBe(
                'The field that Claude needs is not in the request.'
              );
            } else if (history && wish === 'middle') {
              expect(player.screen.reply?.code).toContain('Take the lemon tree. It loves full sun.');
              expect(player.screen.reply?.why).toBe(
                'Claude missed the dark hallway. A fact in the middle of a long request is missed more often.'
              );
            } else {
              expect(player.screen.reply?.code).toContain(
                'Take the fern. It grows well in a dark hallway.'
              );
              expect(player.screen.reply?.why).toBe(
                "Claude had the light of each plant and the customer's wish."
              );
            }
          }
        }
      }
    }

    // Smallest is 4,100 and largest is 74,100 -> 35% of the 200,000 bar (>= 15%).
    expect(sizes).toHaveLength(24);
    expect(Math.min(...sizes)).toBe(4_100);
    expect(Math.max(...sizes)).toBe(74_100);
    expect((Math.max(...sizes) - Math.min(...sizes)) / 200_000).toBeGreaterThanOrEqual(0.15);
  });

  it('passes production QA dryRun for both the frozen sample and an adds_parts asset', () => {
    const sampleResult = runWidgetAssetQaDryRun(readLabSample('size'), 'd1');
    expect(sampleResult.ok).toBe(true);
    expect(sampleResult.errors).toEqual([]);
    expect(sampleResult.rpcExecuted.length).toBeGreaterThanOrEqual(24);

    const addedPartsResult = runWidgetAssetQaDryRun(makeAddedPartsAsset(), 'd5');
    expect(addedPartsResult.ok).toBe(true);
    expect(addedPartsResult.errors).toEqual([]);
    expect(addedPartsResult.rpcExecuted.length).toBeGreaterThanOrEqual(6);
  });

  it('adds parts and grows totalTokens on Send, then removes them on the next control change or Reset', () => {
    const asset = makeAddedPartsAsset();
    const player = asSizePlayer(asset);
    const indexHeater = { ctrl_guides: 'opt_index', ctrl_question: 'opt_heater' };

    // Before Send: core (2,000) + index (500) + question (100) = 2,600.
    const before = buildSizeRequest(player.screen, { settings: indexHeater, changed: false });
    expect(before.parts.map((p) => p.id)).toEqual(['part_core', 'part_index', 'part_q_heater']);
    expect(before.totalTokens).toBe(2_600);

    // After Send: adds Claude's request (150) + Heater guide (3,350) -> +3,500 = 6,100.
    player.act({ type: 'send' }, { settings: indexHeater, changed: true });
    expect(player.draft.changed).toBe(false);
    expect(player.screen.reply?.addedParts.map((p) => p.id)).toEqual([
      'part_guide_req',
      'part_guide_doc',
    ]);

    const afterSend = buildSizeRequest(player.screen, player.draft);
    expect(afterSend.parts.map((p) => p.id)).toEqual([
      'part_core',
      'part_index',
      'part_q_heater',
      'part_guide_req',
      'part_guide_doc',
    ]);
    expect(afterSend.totalTokens).toBe(6_100);

    // Next change sets changed: true -> addedParts drop out immediately and total drops back by 3,500.
    const afterChange = buildSizeRequest(player.screen, {
      settings: indexHeater,
      changed: true,
    });
    expect(afterChange.parts.map((p) => p.id)).toEqual([
      'part_core',
      'part_index',
      'part_q_heater',
    ]);
    expect(afterChange.totalTokens).toBe(2_600);

    // Switching question with changed: true also drops addedParts.
    const afterSwitch = buildSizeRequest(player.screen, {
      settings: { ctrl_guides: 'opt_index', ctrl_question: 'opt_tent' },
      changed: true,
    });
    expect(afterSwitch.parts.map((p) => p.id)).toEqual(['part_core', 'part_index', 'part_q_tent']);
    expect(afterSwitch.totalTokens).toBe(2_600);

    // Reset clears reply and restores starting settings (all guides + second tent = 42,100).
    player.act({ type: 'reset' });
    expect(player.screen.reply).toBeNull();
    expect(player.draft).toEqual({
      settings: { ctrl_guides: 'opt_all', ctrl_question: 'opt_tent' },
      changed: false,
    });
    expect(buildSizeRequest(player.screen, player.draft).totalTokens).toBe(42_100);
  });

  it('cleans malformed or stale drafts without throwing', () => {
    const sample = readLabSample('size');
    const lab = sample.lab as SizeLab;
    const { screen } = sizeForm.open(lab);

    for (const raw of [null, undefined, 123, 'bad', [], { settings: 'oops', changed: 'yes' }]) {
      expect(cleanSizeDraft(screen, raw)).toEqual({
        settings: { fields: { light: true, photos: true, history: true }, wish: 'middle' },
        changed: false,
      });
    }

    // Unknown control, option, and tick ids are dropped; valid entries are kept.
    expect(
      cleanSizeDraft(screen, {
        settings: {
          fields: { light: false, unknown_tick: true, photos: 'nope' },
          wish: 'nonexistent',
          extra_control: 'x',
        },
        changed: true, // screen.reply is null -> cleaned to false
      })
    ).toEqual({
      settings: { fields: { light: false, photos: true, history: true }, wish: 'middle' },
      changed: false,
    });

    // When a reply exists on screen, changed: true is preserved.
    const screenWithReply: SizeScreen = {
      ...screen,
      reply: { code: lab.results[0].code, why: lab.results[0].why, addedParts: [] },
    };
    expect(
      cleanSizeDraft(screenWithReply, {
        settings: { fields: { light: false, photos: false, history: false }, wish: 'first' },
        changed: true,
      })
    ).toEqual({
      settings: { fields: { light: false, photos: false, history: false }, wish: 'first' },
      changed: true,
    });
    expect(cleanSizeDraft(screenWithReply, { changed: 'truthy' }).changed).toBe(false);
  });

  it('throws LabActionError (400 / 409) on invalid settings, invalid action, or stale actionCount', () => {
    const sample = readLabSample('size');
    const lab = sample.lab as SizeLab;

    // Direct findSizeResult errors.
    const badSettingsList: LabSettings[] = [{}, { fields: { light: true }, wish: 'bogus' }];
    for (const badSettings of badSettingsList) {
      try {
        findSizeResult(lab, badSettings);
        expect.unreachable('expected LabActionError');
      } catch (err) {
        expect(err).toBeInstanceOf(LabActionError);
        expect((err as LabActionError).statusCode).toBe(400);
      }
    }

    // Engine action & conflict checks.
    const opened = openLab('request_lab', lab);
    const state0 = opened as unknown as Record<string, unknown>;
    const secrets = { lab };

    expect(() =>
      runLabAction({
        kind: 'request_lab',
        state: state0,
        secrets,
        args: { action: { type: 'bogus' }, labDraft: {}, actionCount: 0 },
        submissionId: 'sub_bad',
      })
    ).toThrow(LabActionError);

    const afterSend = runLabAction({
      kind: 'request_lab',
      state: state0,
      secrets,
      args: { action: { type: 'send' }, labDraft: opened.labDraft, actionCount: 0 },
      submissionId: 'sub_1',
    });
    expect(afterSend.lab.actionCount).toBe(1);
    expect(afterSend.lab.lastSubmissionId).toBe('sub_1');

    // Stale actionCount (0 when server is at 1) -> 409.
    try {
      runLabAction({
        kind: 'request_lab',
        state: afterSend as unknown as Record<string, unknown>,
        secrets,
        args: { action: { type: 'send' }, labDraft: afterSend.labDraft, actionCount: 0 },
        submissionId: 'sub_stale',
      });
      expect.unreachable('expected 409 LabActionError');
    } catch (err) {
      expect(err).toBeInstanceOf(LabActionError);
      expect((err as LabActionError).statusCode).toBe(409);
    }
  });

  it('produces a plain-words tutorSummary without internal IDs and strictly <= 3,200 JSON chars', () => {
    const asset = makeAddedPartsAsset();
    const lab = asset.lab as SizeLab;
    const player = asSizePlayer(asset);

    // Before Send.
    const beforeSummary = summarizeSizeForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    assertZeroSecretsSerialized(beforeSummary, 'size-tutor-before');
    const beforeJson = JSON.stringify({ ...beforeSummary, completed: false });
    expect(beforeJson.length).toBeLessThanOrEqual(3_200);
    expect(beforeJson).toContain('Guides in the request');
    expect(beforeJson).toContain('All 12 guides');
    expect(beforeJson).toContain('A second tent');
    expect(beforeJson).toContain('About 42,100 of 200,000 tokens');
    for (const internalId of [
      'ctrl_guides',
      'ctrl_question',
      'opt_all',
      'opt_index',
      'opt_none',
      'opt_tent',
      'opt_heater',
      'part_core',
      'part_all_guides',
      'part_index',
      'part_q_tent',
      'part_q_heater',
      'part_guide_req',
      'part_guide_doc',
      'res_tent',
      'res_heater_index',
    ]) {
      expect(beforeJson).not.toContain(internalId);
    }

    // After Send with addedParts.
    player.act(
      { type: 'send' },
      { settings: { ctrl_guides: 'opt_index', ctrl_question: 'opt_heater' }, changed: true }
    );
    const afterSummary = summarizeSizeForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    const afterJson = JSON.stringify({ ...afterSummary, completed: false });
    expect(afterJson.length).toBeLessThanOrEqual(3_200);
    expect(afterJson).toContain('About 6,100 of 200,000 tokens');
    expect(afterJson).toContain('Gas heaters are not allowed inside tents.');
    expect(afterJson).toContain('Heater guide');
    expect(afterJson).not.toContain('part_guide_doc');
    expect(afterJson).not.toContain('opt_index');

    // After changing a control (reply hidden, addedParts removed).
    const changedSummary = summarizeSizeForTutor({
      screen: player.screen,
      draft: {
        settings: { ctrl_guides: 'opt_none', ctrl_question: 'opt_heater' },
        changed: true,
      },
      completed: false,
    });
    const changedJson = JSON.stringify({ ...changedSummary, completed: false });
    expect(changedJson).toContain('About 2,100 of 200,000 tokens');
    expect(changedJson).not.toContain('Gas heaters are not allowed inside tents.');
    expect(changedJson).not.toContain('Heater guide');

    // Through engine's summarizeLabForTutor wrapper.
    const opened = openLab('request_lab', lab);
    const engineSummary = summarizeLabForTutor(
      'request_lab',
      opened as unknown as Record<string, unknown>
    );
    expect(engineSummary.completed).toBe(false);
    expect(JSON.stringify(engineSummary).length).toBeLessThanOrEqual(3_200);

    // Worst-case max-size stress test: 2,000-char reply + 7 max-length parts + 4 controls.
    const hugeParts = Array.from({ length: 7 }, (_, i) => ({
      id: `p_${i}`,
      name: `Part ${i + 1} with a fairly long plain description label`,
      pieces: [{ text: `{ "part": "${'x'.repeat(65)}" }`, tokens: 10_000 }],
    }));
    const hugeScreen: SizeScreen = {
      goal: 'A'.repeat(300),
      controls: Array.from({ length: 4 }, (_, i) => ({
        type: 'options' as const,
        id: `c_${i}`,
        label: `Control group number ${i + 1} with a long label`,
        start: 'a',
        options: [
          { id: 'a', label: `First long option label for group ${i + 1}` },
          { id: 'b', label: `Second long option label for group ${i + 1}` },
          { id: 'c', label: `Third long option label for group ${i + 1}` },
          { id: 'd', label: `Fourth long option label for group ${i + 1}` },
        ],
      })),
      limitTokens: 200_000,
      parts: hugeParts,
      reply: {
        code: JSON.stringify({
          role: 'assistant',
          content: [{ type: 'text', text: 'R'.repeat(1_940) }],
        }),
        why: 'W'.repeat(350),
        addedParts: [],
      },
    };
    const hugeDraft: SizeDraft = {
      settings: { c_0: 'a', c_1: 'b', c_2: 'c', c_3: 'd' },
      changed: false,
    };
    const hugeSummary = summarizeSizeForTutor({
      screen: hugeScreen,
      draft: hugeDraft,
      completed: false,
    });
    expect(JSON.stringify({ ...hugeSummary, completed: false }).length).toBeLessThanOrEqual(3_200);
  });

  it('renders SizeView cleanly across initial, reply (with addedParts), and changed states', () => {
    const asset = makeAddedPartsAsset();
    const lab = asset.lab as SizeLab;
    const opened = openLab('request_lab', lab);

    // 1. Initial state: controls, size line, program sends, Send/Reset; no reply or Ask about this.
    const initialHtml = renderSizeViewHtml(opened as unknown as Record<string, unknown>);
    expect(initialHtml).toContain('data-testid="request-lab-widget"');
    expect(initialHtml).toContain('data-testid="lab-goal"');
    expect(initialHtml).toContain('Answer a guest who asks what they may bring.');
    expect(initialHtml).toContain('data-testid="lab-control-ctrl_guides"');
    expect(initialHtml).toContain('data-testid="lab-option-opt_all"');
    expect(initialHtml).toContain('data-testid="lab-size-line"');
    expect(initialHtml).toContain('About 42,100 of 200,000 tokens');
    expect(initialHtml).toContain('aria-valuenow="42100"');
    expect(initialHtml).toContain('data-testid="lab-program-sends"');
    expect(initialHtml).toContain('about 40,000');
    expect(initialHtml).toContain('data-testid="lab-act-button"');
    expect(initialHtml).toContain('Send to Claude');
    expect(initialHtml).toContain('data-testid="lab-reset-button"');
    expect(initialHtml).not.toContain('data-testid="lab-claude-replies"');
    expect(initialHtml).not.toContain('data-testid="lab-ask-button"');
    expect(initialHtml).not.toMatch(/Request Lab|What-if Lab/);

    // 2. Reply state with addedParts: reply box, Example reply, why, Ask about this, grown size & added parts.
    const afterSend = runLabAction({
      kind: 'request_lab',
      state: opened as unknown as Record<string, unknown>,
      secrets: { lab },
      args: {
        action: { type: 'send' },
        labDraft: {
          settings: { ctrl_guides: 'opt_index', ctrl_question: 'opt_heater' },
          changed: true,
        },
        actionCount: 0,
      },
      submissionId: 'sub_reply',
    });
    const replyHtml = renderSizeViewHtml(afterSend as unknown as Record<string, unknown>);
    expect(replyHtml).toContain('About 6,100 of 200,000 tokens');
    expect(replyHtml).toContain('data-testid="lab-part-part_guide_req"');
    expect(replyHtml).toContain('data-testid="lab-part-part_guide_doc"');
    expect(replyHtml).toContain('about 3,350');
    expect(replyHtml).toContain('data-testid="lab-claude-replies"');
    expect(replyHtml).toContain('Example reply');
    expect(replyHtml).toContain(
      'Claude asked for the heater guide from the index, and the program added only that one.'
    );
    expect(replyHtml).toContain('data-testid="lab-ask-button"');
    expect(replyHtml).toContain('Ask about this');
    expect(replyHtml).not.toMatch(/Request Lab|What-if Lab/);

    // 3. Changed state after Send: reply & Ask about this vanish, addedParts vanish, size drops back.
    const changedHtml = renderSizeViewHtml({
      ...afterSend,
      labDraft: {
        settings: { ctrl_guides: 'opt_index', ctrl_question: 'opt_heater' },
        changed: true,
      },
    });
    expect(changedHtml).toContain('About 2,600 of 200,000 tokens');
    expect(changedHtml).not.toContain('data-testid="lab-part-part_guide_req"');
    expect(changedHtml).not.toContain('data-testid="lab-part-part_guide_doc"');
    expect(changedHtml).not.toContain('data-testid="lab-claude-replies"');
    expect(changedHtml).not.toContain('data-testid="lab-ask-button"');
  });

  it('keeps SizeView free of server/zod imports and banned internal names', () => {
    const viewSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/a2ui/widgets/labs/SizeView.tsx'),
      'utf8'
    );
    expect(viewSource).not.toMatch(/from 'zod'/);
    expect(viewSource).not.toMatch(/\/server'/);
    expect(viewSource).not.toMatch(/import (?!type)[^;]*\/schema'/);
    expect(viewSource).not.toMatch(/Request Lab|What-if Lab/);
  });
});
