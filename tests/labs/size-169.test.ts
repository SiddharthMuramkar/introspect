import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse as parseYaml } from 'yaml';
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
import { readLabAsset, readLabSample, type LabAsset } from './lab-samples';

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

interface AssistantTextBlock {
  type: 'text';
  text: string;
}

interface AssistantToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

type AssistantContentBlock = AssistantTextBlock | AssistantToolUseBlock;

function parseAssistantReply(code: string): AssistantContentBlock[] {
  const parsed = JSON.parse(code) as { role?: unknown; content?: unknown };
  expect(parsed.role).toBe('assistant');
  expect(Array.isArray(parsed.content)).toBe(true);
  const blocks = parsed.content as unknown[];
  expect(blocks.length).toBeGreaterThan(0);

  return blocks.map((block) => {
    expect(typeof block).toBe('object');
    expect(block).not.toBeNull();
    const rec = block as Record<string, unknown>;
    if (rec.type === 'text') {
      expect(typeof rec.text).toBe('string');
      expect((rec.text as string).trim().length).toBeGreaterThan(0);
      return rec as unknown as AssistantTextBlock;
    }
    expect(rec.type).toBe('tool_use');
    expect(typeof rec.id).toBe('string');
    expect((rec.id as string).length).toBeGreaterThan(0);
    expect(typeof rec.name).toBe('string');
    expect((rec.name as string).length).toBeGreaterThan(0);
    expect(typeof rec.input).toBe('object');
    expect(rec.input).not.toBeNull();
    return rec as unknown as AssistantToolUseBlock;
  });
}

function assertValidOneLineJsonParts(parts: ReadonlyArray<{ id: string; code: string }>): void {
  for (const part of parts) {
    expect(part.code.length, `part ${part.id} exceeded 80 chars: ${part.code}`).toBeLessThanOrEqual(
      80
    );
    expect(() => JSON.parse(part.code), `part ${part.id} is invalid JSON: ${part.code}`).not.toThrow();
  }
}

const REAL_SIZE_ASSET_IDS = [
  'asset_d5_t1_l1_tools_request',
  'asset_d5_t1_l1_guides_request',
  'asset_d5_t1_l1_pitches_request',
] as const;

describe('Lesson 5.1.1 Steps 1–3 real size assets (#169 Phase B)', () => {
  it('plays all 16 combinations of Step 1 (asset_d5_t1_l1_tools_request) against hand-derived expectations', () => {
    const asset = readLabAsset('asset_d5_t1_l1_tools_request');
    const opener = asSizePlayer(asset);

    expect(opener.screen.goal).toBe('Check in a guest');
    expect(opener.screen.limitTokens).toBe(200_000);
    expect(opener.screen.reply).toBeNull();
    expect(opener.completed).toBe(false);
    expect(opener.draft).toEqual({
      settings: { tools: { arrival: true, pool: true, kiosk: true, repair: true } },
      changed: false,
    });

    // Zero unrevealed replies leaked in opening screen.
    const openingSerialized = JSON.stringify(opener.screen);
    expect(openingSerialized).not.toContain('pool_guest_checkin');
    expect(openingSerialized).not.toContain('arrival_guest_checkin');
    expect(openingSerialized).not.toContain("don't have a pitch check-in tool");
    expect(openingSerialized).not.toContain('only have pool check-in tools');

    const openingReq = buildSizeRequest(opener.screen, opener.draft);
    expect(openingReq.parts.map((p) => p.id)).toEqual(['tools', 'rules', 'guest']);
    expect(openingReq.parts.map((p) => p.tokens)).toEqual([50_000, 1_900, 100]);
    expect(openingReq.totalTokens).toBe(52_000);

    const sizes: number[] = [];

    for (const arrival of [false, true]) {
      for (const pool of [false, true]) {
        for (const kiosk of [false, true]) {
          for (const repair of [false, true]) {
            const player = asSizePlayer(asset);
            const settings: LabSettings = {
              tools: { arrival, pool, kiosk, repair },
            };

            const expectedToolTokens =
              (arrival ? 5_000 : 0) +
              (pool ? 15_000 : 0) +
              (kiosk ? 15_000 : 0) +
              (repair ? 15_000 : 0);
            const expectedTotal = 2_000 + expectedToolTokens;
            const expectedPartIds =
              expectedToolTokens > 0 ? ['tools', 'rules', 'guest'] : ['rules', 'guest'];

            const before = buildSizeRequest(player.screen, { settings, changed: false });
            expect(before.totalTokens).toBe(expectedTotal);
            expect(before.parts.map((p) => p.id)).toEqual(expectedPartIds);
            assertValidOneLineJsonParts(before.parts);

            if (expectedToolTokens > 0) {
              const toolsPart = before.parts.find((p) => p.id === 'tools');
              expect(toolsPart?.tokens).toBe(expectedToolTokens);
              const parsedTools = JSON.parse(toolsPart!.code) as { tools: string[] };
              const expectedList = [
                ...(arrival ? ['5 arrival'] : []),
                ...(pool ? ['15 pool'] : []),
                ...(kiosk ? ['15 kiosk'] : []),
                ...(repair ? ['15 repair'] : []),
              ];
              expect(parsedTools.tools).toEqual(expectedList);
            }

            sizes.push(expectedTotal);

            player.act({ type: 'send' }, { settings, changed: true });
            expect(player.completed).toBe(false);
            expect(player.draft).toEqual({ settings, changed: false });
            expect(player.screen.reply).not.toBeNull();
            expect(player.screen.reply?.addedParts).toEqual([]);

            const blocks = parseAssistantReply(player.screen.reply!.code);
            const why = player.screen.reply!.why;

            if (!arrival && pool) {
              expect(blocks[0].type).toBe('text');
              const replyText = (blocks[0] as AssistantTextBlock).text;
              expect(replyText).toContain('only have pool check-in tools');
              expect(replyText).toContain('not a pitch check-in tool');
              expect(replyText).toContain("can't check you in for pitch 14");
              expect(why).toMatch(/five arrival tools/i);
              expect(why).toMatch(/swimming pool/i);
            } else if (!arrival) {
              expect(blocks[0].type).toBe('text');
              const replyText = (blocks[0] as AssistantTextBlock).text;
              expect(replyText).toContain("I don't have a pitch check-in tool");
              expect(replyText).toContain("can't check you in for pitch 14");
              expect(replyText).not.toMatch(/\bpool\b/i);
              expect(why).toMatch(/five arrival tools/i);
              expect(why).toMatch(/no tool to check the guest in/i);
            } else if (pool && kiosk && repair) {
              expect(blocks[0].type).toBe('tool_use');
              expect((blocks[0] as AssistantToolUseBlock).name).toBe('pool_guest_checkin');
              expect((blocks[0] as AssistantToolUseBlock).name).not.toBe('arrival_guest_checkin');
              expect(why).toMatch(/pool check-in tool/i);
              expect(why).toMatch(/\bcan\b/i);
              expect(why).not.toMatch(/\balways\b/i);
            } else if (!pool && !kiosk && !repair) {
              expect(blocks[0].type).toBe('tool_use');
              expect((blocks[0] as AssistantToolUseBlock).name).toBe('arrival_guest_checkin');
              expect(why).toMatch(/only the five arrival tools/i);
            } else {
              expect(blocks[0].type).toBe('tool_use');
              expect((blocks[0] as AssistantToolUseBlock).name).toBe('arrival_guest_checkin');
              expect(why).toMatch(/right arrival tool/i);
              expect(why).toMatch(/unused tools/i);
              expect(why).toMatch(/happened to|this time/i);
              expect(why).toMatch(/risk.*wrong tool|similar wrong tool/i);
            }

            // Changing a control after Send sets changed: true and hides the reply in summary.
            const changedDraft = cleanSizeDraft(player.screen, { settings, changed: true });
            expect(changedDraft.changed).toBe(true);
            const changedSummary = summarizeSizeForTutor({
              screen: player.screen,
              draft: changedDraft,
              completed: false,
            });
            expect(changedSummary.reply).toBeNull();
          }
        }
      }
    }

    // Reset restores starting settings (all 4 ticked = 52,000) and clears reply.
    opener.act({ type: 'send' }, { settings: { tools: { arrival: false, pool: false, kiosk: false, repair: false } }, changed: true });
    expect(opener.screen.reply).not.toBeNull();
    opener.act({ type: 'reset' });
    expect(opener.screen.reply).toBeNull();
    expect(opener.completed).toBe(false);
    expect(opener.draft).toEqual({
      settings: { tools: { arrival: true, pool: true, kiosk: true, repair: true } },
      changed: false,
    });
    expect(buildSizeRequest(opener.screen, opener.draft).totalTokens).toBe(52_000);

    // 16 combinations; min = 2,000, max = 52,000 -> 25.0% bar growth (>= 15%).
    expect(sizes).toHaveLength(16);
    expect(Math.min(...sizes)).toBe(2_000);
    expect(Math.max(...sizes)).toBe(52_000);
    expect((Math.max(...sizes) - Math.min(...sizes)) / 200_000).toBe(0.25);
  });

  it('plays all 6 combinations of Step 2 (asset_d5_t1_l1_guides_request) with C1 fire-rule replies and C2 token totals', () => {
    const asset = readLabAsset('asset_d5_t1_l1_guides_request');
    const opener = asSizePlayer(asset);

    expect(opener.screen.goal).toBe('Answer a guest who asks what they may bring');
    expect(opener.screen.limitTokens).toBe(200_000);
    expect(opener.screen.reply).toBeNull();
    expect(opener.completed).toBe(false);
    expect(opener.draft).toEqual({
      settings: { guides: 'all', question: 'tent' },
      changed: false,
    });

    // C2: tools part is conditioned on guides: index, so opening ("all" + "tent") is 3 parts = 41,600.
    const openingReq = buildSizeRequest(opener.screen, opener.draft);
    expect(openingReq.parts.map((p) => p.id)).toEqual(['core_rules', 'all_guides', 'guest_tent']);
    expect(openingReq.parts.map((p) => p.tokens)).toEqual([1_500, 40_000, 100]);
    expect(openingReq.totalTokens).toBe(41_600);

    const preSendSizes: number[] = [];
    let allHeaterReplyText = '';
    let indexHeaterReplyText = '';

    for (const guides of ['all', 'index', 'none'] as const) {
      for (const question of ['tent', 'heater'] as const) {
        const player = asSizePlayer(asset);
        const settings: LabSettings = { guides, question };
        const guestPartId = question === 'tent' ? 'guest_tent' : 'guest_heater';

        const expectedPrePartIds =
          guides === 'all'
            ? ['core_rules', 'all_guides', guestPartId]
            : guides === 'index'
              ? ['tools', 'core_rules', 'guide_index', guestPartId]
              : ['core_rules', guestPartId];
        const expectedPreTotal =
          guides === 'all' ? 41_600 : guides === 'index' ? 2_600 : 1_600;

        const before = buildSizeRequest(player.screen, { settings, changed: false });
        expect(before.parts.map((p) => p.id)).toEqual(expectedPrePartIds);
        expect(before.totalTokens).toBe(expectedPreTotal);
        assertValidOneLineJsonParts(before.parts);
        // #124: core_rules, all_guides, and guide_index use consistent { "system": "..." } JSON
        // and human-worded index entries without bare snake_case ids.
        const corePart = before.parts.find((p) => p.id === 'core_rules');
        expect(JSON.parse(corePart!.code)).toEqual({ system: expect.any(String) });
        if (guides === 'all') {
          const allPart = before.parts.find((p) => p.id === 'all_guides');
          expect(JSON.parse(allPart!.code)).toEqual({ system: expect.any(String) });
        }
        if (guides === 'index') {
          const indexPart = before.parts.find((p) => p.id === 'guide_index');
          const parsedIndex = JSON.parse(indexPart!.code) as { system?: string };
          expect(parsedIndex).toEqual({ system: expect.any(String) });
          expect(parsedIndex.system).toMatch(/gas heaters/i);
          expect(parsedIndex.system).not.toContain('gas_heaters');
        }
        preSendSizes.push(expectedPreTotal);

        player.act({ type: 'send' }, { settings, changed: true });
        expect(player.completed).toBe(false);
        expect(player.draft).toEqual({ settings, changed: false });
        expect(player.screen.reply).not.toBeNull();

        const blocks = parseAssistantReply(player.screen.reply!.code);
        expect(blocks[0].type).toBe('text');
        const replyText = (blocks[0] as AssistantTextBlock).text;
        const why = player.screen.reply!.why;

        if (question === 'tent') {
          expect(player.screen.reply!.addedParts).toEqual([]);
          expect(buildSizeRequest(player.screen, player.draft).totalTokens).toBe(expectedPreTotal);
          expect(replyText).toMatch(/one tent per pitch/i);
          expect(why).toMatch(/core rules/i);
        } else if (guides === 'all') {
          allHeaterReplyText = replyText;
          expect(player.screen.reply!.addedParts).toEqual([]);
          expect(buildSizeRequest(player.screen, player.draft).totalTokens).toBe(41_600);
          // C1: pine-wood fire risk / electric heaters on hook-up pitches only (never tent awning!).
          // #29: compact reply text wraps cleanly to 2 lines so Step 2 stays <= 1,140 px even with lab-error.
          expect(replyText).toMatch(/not allowed/i);
          expect(replyText).toMatch(/pine-wood fire risk|fire risk/i);
          expect(replyText).toMatch(/electric heaters/i);
          expect(replyText).not.toMatch(/awning/i);
          expect(replyText.length).toBeLessThanOrEqual(115);
        } else if (guides === 'index') {
          indexHeaterReplyText = replyText;
          const added = player.screen.reply!.addedParts;
          expect(added.map((p) => p.id)).toEqual(['guide_call', 'guide_text']);
          expect(added.map((p) => p.tokens)).toEqual([100, 3_400]);
          assertValidOneLineJsonParts(added);
          expect(added[1].code).not.toMatch(/awning/i);
          expect(added[1].code).toMatch(/…"\s*\}$/);

          const postSend = buildSizeRequest(player.screen, player.draft);
          expect(postSend.parts.map((p) => p.id)).toEqual([
            'tools',
            'core_rules',
            'guide_index',
            'guest_heater',
            'guide_call',
            'guide_text',
          ]);
          expect(postSend.totalTokens).toBe(6_100);
          expect(postSend.totalTokens - expectedPreTotal).toBe(3_500);

          // C1 fire-rule reply + #124/#21/#13 accurate two-turn program-fetched narration & approx token count.
          expect(replyText).toMatch(/not allowed/i);
          expect(replyText).toMatch(/pine-wood fire risk|fire risk/i);
          expect(replyText).toMatch(/electric heaters/i);
          expect(replyText).not.toMatch(/awning/i);
          expect(replyText.length).toBeLessThanOrEqual(115);
          expect(why).toMatch(/Claude asked for read_guide/i);
          expect(why).toMatch(/your program fetched the gas heater guide/i);
          expect(why).toMatch(/second round trip/i);
          expect(why).toMatch(/about\s+3,500/i);
          expect(why).not.toMatch(/\(\+?3,500\s+tokens?\)/i);
          expect(why).toMatch(/fire rule/i);

          // Switching controls without Send immediately removes guide_call & guide_text.
          const changedSame = buildSizeRequest(player.screen, { settings, changed: true });
          expect(changedSame.parts.map((p) => p.id)).toEqual(expectedPrePartIds);
          expect(changedSame.totalTokens).toBe(2_600);

          const switchedToTent = buildSizeRequest(player.screen, {
            settings: { guides: 'index', question: 'tent' },
            changed: true,
          });
          expect(switchedToTent.parts.map((p) => p.id)).toEqual([
            'tools',
            'core_rules',
            'guide_index',
            'guest_tent',
          ]);
          expect(switchedToTent.totalTokens).toBe(2_600);

          const switchedToNone = buildSizeRequest(player.screen, {
            settings: { guides: 'none', question: 'heater' },
            changed: true,
          });
          expect(switchedToNone.parts.map((p) => p.id)).toEqual(['core_rules', 'guest_heater']);
          expect(switchedToNone.totalTokens).toBe(1_600);
        } else {
          // C1: none + heater gives plausible outdoor general advice (NOT inside tent awning), wrong for this campsite.
          expect(player.screen.reply!.addedParts).toEqual([]);
          expect(buildSizeRequest(player.screen, player.draft).totalTokens).toBe(1_600);
          expect(replyText).toMatch(/generally fine outdoors/i);
          expect(replyText).not.toMatch(/inside a tent awning/i);
          expect(why).toMatch(/did not know a gas heater guide exists/i);
          expect(why).toMatch(/wrong for this campsite/i);
        }
      }
    }

    // All-guides heater reply and index heater reply match identically.
    expect(indexHeaterReplyText).toBe(allHeaterReplyText);

    // Reset restores start (all + tent = 41,600) and clears reply + addedParts.
    opener.act(
      { type: 'send' },
      { settings: { guides: 'index', question: 'heater' }, changed: true }
    );
    expect(buildSizeRequest(opener.screen, opener.draft).totalTokens).toBe(6_100);
    opener.act({ type: 'reset' });
    expect(opener.screen.reply).toBeNull();
    expect(opener.completed).toBe(false);
    expect(opener.draft).toEqual({
      settings: { guides: 'all', question: 'tent' },
      changed: false,
    });
    expect(buildSizeRequest(opener.screen, opener.draft).totalTokens).toBe(41_600);

    // 6 combinations; pre-send min = 1,600, max = 41,600 -> 20.0% bar growth (>= 15%).
    expect(preSendSizes).toHaveLength(6);
    expect(Math.min(...preSendSizes)).toBe(1_600);
    expect(Math.max(...preSendSizes)).toBe(41_600);
    expect((Math.max(...preSendSizes) - Math.min(...preSendSizes)) / 200_000).toBe(0.2);
  });

  it('plays all 24 combinations of Step 3 (asset_d5_t1_l1_pitches_request) against hand-derived expectations including C6', () => {
    const asset = readLabAsset('asset_d5_t1_l1_pitches_request');
    const opener = asSizePlayer(asset);

    expect(opener.screen.goal).toBe('Offer a pitch that suits the guest');
    expect(opener.screen.limitTokens).toBe(200_000);
    expect(opener.screen.reply).toBeNull();
    expect(opener.completed).toBe(false);
    expect(opener.draft).toEqual({
      settings: {
        fields: { essentials: true, photos: true, extra: true },
        condition: 'middle',
      },
      changed: false,
    });

    const openingReq = buildSizeRequest(opener.screen, opener.draft);
    expect(openingReq.parts.map((p) => p.id)).toEqual([
      'rules',
      'lookup_meadow',
      'note_middle',
      'lookup_woods',
      'lookup_lakeside',
    ]);
    expect(openingReq.totalTokens).toBe(37_600);

    const sizes: number[] = [];

    for (const essentials of [false, true]) {
      for (const photos of [false, true]) {
        for (const extra of [false, true]) {
          for (const condition of ['first', 'middle', 'last'] as const) {
            const player = asSizePlayer(asset);
            const settings: LabSettings = {
              fields: { essentials, photos, extra },
              condition,
            };

            const perLookup =
              500 + (essentials ? 1_000 : 0) + (photos ? 2_000 : 0) + (extra ? 8_500 : 0);
            const expectedTotal = 1_500 + 100 + perLookup * 3;
            const expectedPartIds =
              condition === 'first'
                ? ['rules', 'note_first', 'lookup_meadow', 'lookup_woods', 'lookup_lakeside']
                : condition === 'middle'
                  ? ['rules', 'lookup_meadow', 'note_middle', 'lookup_woods', 'lookup_lakeside']
                  : ['rules', 'lookup_meadow', 'lookup_woods', 'lookup_lakeside', 'note_last'];

            const before = buildSizeRequest(player.screen, { settings, changed: false });
            expect(before.totalTokens).toBe(expectedTotal);
            expect(before.parts.map((p) => p.id)).toEqual(expectedPartIds);
            assertValidOneLineJsonParts(before.parts);

            // All 3 lookups carry identical field count & token size.
            const lookupParts = before.parts.filter((p) => p.id.startsWith('lookup_'));
            expect(lookupParts).toHaveLength(3);
            expect(lookupParts.map((p) => p.tokens)).toEqual([perLookup, perLookup, perLookup]);
            expect(lookupParts[1].code).toBe(lookupParts[0].code);
            expect(lookupParts[2].code).toBe(lookupParts[0].code);
            if (photos) {
              expect(lookupParts[0].code).toContain('name/photos');
            } else {
              expect(lookupParts[0].code).not.toContain('name/photos');
            }
            if (extra) {
              expect(lookupParts[0].code).toMatch(/repair/i);
              expect(lookupParts[0].code).toContain('repairs, …');
              expect(lookupParts[0].code).not.toContain('repairs+33');
              expect(lookupParts[0].code).not.toContain('33 more');
              expect(lookupParts[0].code).not.toContain('34 more');
            }

            sizes.push(expectedTotal);

            player.act({ type: 'send' }, { settings, changed: true });
            expect(player.completed).toBe(false);
            expect(player.draft).toEqual({ settings, changed: false });
            expect(player.screen.reply).not.toBeNull();
            expect(player.screen.reply?.addedParts).toEqual([]);

            const blocks = parseAssistantReply(player.screen.reply!.code);
            expect(blocks[0].type).toBe('text');
            const replyText = (blocks[0] as AssistantTextBlock).text;
            const why = player.screen.reply!.why;

            if (!essentials) {
              expect(replyText).toMatch(/can't tell which pitches/i);
              expect(why).toMatch(/size, power, and distance to the lake/i);
            } else if (extra && condition === 'middle') {
              expect(replyText).toMatch(/L-04/);
              expect(replyText).toMatch(/beside the lake/i);
              expect(why).toMatch(/missed more often/i);
              expect(why).toMatch(/not always/i);
            } else if (!extra) {
              expect(replyText).toMatch(/M-12/);
              expect(replyText).toMatch(/away from the water/i);
              expect(why).toMatch(/extra fields.*trimmed out/i);
              if (photos) {
                expect(why).toMatch(/Name and photos/i);
                expect(why).toMatch(/about 6,000 tokens/i);
              } else {
                expect(why).not.toMatch(/6,000/);
              }
            } else {
              // C6: right_edges mentions placing key facts at the start or end helps in a long request,
              // while extra fields (like repair history) still fill the window.
              expect(replyText).toMatch(/M-12/);
              expect(replyText).toMatch(/away from the water/i);
              expect(why).toMatch(/placing key facts at the start or end helps in a long request/i);
              expect(why).toMatch(/extra fields.*still fill the window/i);
            }
          }
        }
      }
    }

    // Reset restores start (all ticks true + middle = 37,600) and clears reply.
    opener.act(
      { type: 'send' },
      { settings: { fields: { essentials: false, photos: false, extra: false }, condition: 'first' }, changed: true }
    );
    expect(opener.screen.reply).not.toBeNull();
    opener.act({ type: 'reset' });
    expect(opener.screen.reply).toBeNull();
    expect(opener.completed).toBe(false);
    expect(opener.draft).toEqual({
      settings: { fields: { essentials: true, photos: true, extra: true }, condition: 'middle' },
      changed: false,
    });
    expect(buildSizeRequest(opener.screen, opener.draft).totalTokens).toBe(37_600);

    // 24 combinations across 8 exact field totals; min = 3,100, max = 37,600 -> 17.25% bar growth (>= 15%).
    expect(sizes).toHaveLength(24);
    const distinctSizes = [...new Set(sizes)].sort((a, b) => a - b);
    expect(distinctSizes).toEqual([3_100, 6_100, 9_100, 12_100, 28_600, 31_600, 34_600, 37_600]);
    expect((Math.max(...sizes) - Math.min(...sizes)) / 200_000).toBe(0.1725);
  });

  it('passes runWidgetAssetQaDryRun, sizeForm.dryRun, and >= 15% bar growth on all 3 real assets', () => {
    const expectedCounts: Record<(typeof REAL_SIZE_ASSET_IDS)[number], number> = {
      asset_d5_t1_l1_tools_request: 16,
      asset_d5_t1_l1_guides_request: 6,
      asset_d5_t1_l1_pitches_request: 24,
    };

    for (const assetId of REAL_SIZE_ASSET_IDS) {
      const asset = readLabAsset(assetId);
      const lab = asset.lab as SizeLab;

      const qa = runWidgetAssetQaDryRun(asset, 'd5');
      expect(qa.ok, `${assetId} QA errors: ${qa.errors.join('; ')}`).toBe(true);
      expect(qa.errors).toEqual([]);
      expect(qa.rpcExecuted.length).toBeGreaterThanOrEqual(expectedCounts[assetId]);

      const dry = sizeForm.dryRun(lab, () => asSizePlayer(asset));
      expect(dry.problems).toEqual([]);
      expect(dry.played).toHaveLength(expectedCounts[assetId] + 1);
      expect(dry.played.at(-1)).toBe('reset');

      // Independently check bar growth >= 15% from opening/max/min pre-send token totals.
      const limitTokens = lab.limit_tokens;
      expect(limitTokens).toBeDefined();
      if (limitTokens === undefined) throw new Error(`${assetId} expected limit_tokens`);
      const { screen } = sizeForm.open(lab);
      const allTotals: number[] = [];
      const walk = (idx: number, acc: LabSettings) => {
        if (idx === lab.controls.length) {
          const req = buildSizeRequest(screen, { settings: acc, changed: false });
          expect(req.totalTokens).toBeLessThanOrEqual(limitTokens);
          allTotals.push(req.totalTokens);
          return;
        }
        const ctrl = lab.controls[idx];
        if (ctrl.type === 'options') {
          for (const opt of ctrl.options) walk(idx + 1, { ...acc, [ctrl.id]: opt.id });
        } else if (ctrl.type === 'ticks') {
          const n = ctrl.ticks.length;
          for (let mask = 0; mask < 1 << n; mask++) {
            const group: Record<string, boolean> = {};
            ctrl.ticks.forEach((t, bit) => {
              group[t.id] = Boolean(mask & (1 << bit));
            });
            walk(idx + 1, { ...acc, [ctrl.id]: group });
          }
        }
      };
      walk(0, {});

      const growth = (Math.max(...allTotals) - Math.min(...allTotals)) / limitTokens;
      expect(growth, `${assetId} bar growth ${growth}`).toBeGreaterThanOrEqual(0.15);
    }
  });

  it('produces clean, ID-free, <= 3,200-char tutorSummary on all 3 real assets across initial, sent, and changed states', () => {
    const internalSnakeIdsByAsset: Record<(typeof REAL_SIZE_ASSET_IDS)[number], string[]> = {
      asset_d5_t1_l1_tools_request: [
        'no_arrival_with_pool',
        'no_arrival_no_pool',
        'all_fifty',
        'only_arrival',
        'arrival_with_extras',
      ],
      asset_d5_t1_l1_guides_request: [
        'core_rules',
        'all_guides',
        'guide_index',
        'guest_tent',
        'guest_heater',
        'guide_call',
        'guide_text',
        'all_tent',
        'all_heater',
        'index_tent',
        'index_heater',
        'none_tent',
        'none_heater',
      ],
      asset_d5_t1_l1_pitches_request: [
        'note_first',
        'note_middle',
        'note_last',
        'lookup_meadow',
        'lookup_woods',
        'lookup_lakeside',
        'no_essentials',
        'missed_middle',
        'right_trimmed_lean',
        'right_trimmed_with_photos',
        'right_edges',
      ],
    };

    const sendDraftsByAsset: Record<(typeof REAL_SIZE_ASSET_IDS)[number], SizeDraft> = {
      asset_d5_t1_l1_tools_request: {
        settings: { tools: { arrival: true, pool: true, kiosk: true, repair: true } },
        changed: true,
      },
      asset_d5_t1_l1_guides_request: {
        settings: { guides: 'index', question: 'heater' },
        changed: true,
      },
      asset_d5_t1_l1_pitches_request: {
        settings: { fields: { essentials: true, photos: true, extra: true }, condition: 'middle' },
        changed: true,
      },
    };

    for (const assetId of REAL_SIZE_ASSET_IDS) {
      const asset = readLabAsset(assetId);
      const lab = asset.lab as SizeLab;
      const player = asSizePlayer(asset);

      const expectedControlLabels = lab.controls.map((c) => c.label);
      const checkSummary = (label: string, summary: Record<string, unknown>) => {
        assertZeroSecretsSerialized(summary, `${assetId}-${label}`);
        const json = JSON.stringify({ ...summary, completed: false });
        expect(json.length, `${assetId} ${label} summary length`).toBeLessThanOrEqual(3_200);
        for (const snakeId of internalSnakeIdsByAsset[assetId]) {
          expect(json, `${assetId} ${label} leaked ${snakeId}`).not.toContain(snakeId);
        }
        // Control entries use plain visible labels (never internal control IDs).
        const controls = summary.controls as Array<{ label: string }>;
        expect(controls.map((c) => c.label)).toEqual(expectedControlLabels);
      };

      // Initial state
      checkSummary(
        'initial',
        summarizeSizeForTutor({ screen: player.screen, draft: player.draft, completed: false })
      );

      // Post-Send state (including Step 2 index+heater with 2 added parts)
      player.act({ type: 'send' }, sendDraftsByAsset[assetId]);
      const sentSummary = summarizeSizeForTutor({
        screen: player.screen,
        draft: player.draft,
        completed: false,
      });
      checkSummary('sent', sentSummary);
      expect(sentSummary.reply).not.toBeNull();

      // Changed-after-Send state
      const changedSummary = summarizeSizeForTutor({
        screen: player.screen,
        draft: { ...player.draft, changed: true },
        completed: false,
      });
      checkSummary('changed', changedSummary);
      expect(changedSummary.reply).toBeNull();
    }
  });

  it('enforces docs and copy invariants across all 3 real assets and Step 3 no-giveaway on Lesson 5.1.1 YAML', () => {
    for (const assetId of REAL_SIZE_ASSET_IDS) {
      const asset = readLabAsset(assetId);
      const lab = asset.lab as SizeLab;

      const visibleTexts: string[] = [
        asset.title,
        lab.goal,
        ...lab.controls.flatMap((c) => [
          c.label ?? '',
          ...(c.type === 'options' ? c.options.map((o) => o.label) : []),
          ...(c.type === 'ticks' ? c.ticks.map((t) => t.label) : []),
        ]),
        ...lab.parts.flatMap((p) => [p.name, ...p.pieces.map((pc) => pc.text)]),
        ...lab.results.flatMap((r) => [
          r.code,
          r.why,
          ...(r.adds_parts ?? []).flatMap((ap) => [ap.name, ap.code]),
        ]),
      ];

      for (const text of visibleTexts) {
        expect(text, `${assetId} leaked internal lab name`).not.toMatch(
          /\b(?:Request\s*Lab|What-?if\s*Lab|RequestLab|WhatIfLab)\b/i
        );
        // Never claim token counts / sizes are exact (while allowing "exact fire rule" in Step 2).
        expect(text, `${assetId} claimed exact token size`).not.toMatch(
          /\bexact(?:ly)?\s+(?:[\d,]+\s+)?(?:tokens?|size|count|number)\b|\b(?:tokens?|size|count)\s+(?:is|are)\s+exact(?:ly)?\b/i
        );
      }

      for (const row of lab.results) {
        parseAssistantReply(row.code);
        // Never claim Claude always misses the middle or always picks the wrong tool.
        expect(row.why, `${assetId}/${row.id} overclaimed "always"`).not.toMatch(
          /\balways\b[^.]*\b(?:miss|forget|wrong|mistake)\b/i
        );
        expect(row.why, `${assetId}/${row.id} overclaimed "always"`).not.toMatch(
          /\b(?:middle|wrong tool)\b[^.]*(?<!\bnot\s)\balways\b/i
        );
      }
    }

    // Lesson 5.1.1 YAML invariants across all 4 Steps: <= 120-word explains, factual accuracy,
    // layout-agnostic openers, glossed terms, Step 3 anti-spoiler, and Step 4 no-spoiler/no-syntax.
    const lessonYaml = parseYaml(
      fs.readFileSync(
        path.resolve(process.cwd(), 'content/lessons/domain-5/topic-5-1-lesson-1.yaml'),
        'utf8'
      )
    ) as {
      teaching_beats: Array<{
        beat_id: string;
        target_concept: string;
        exam_traps?: string[];
        check_goal: string;
        asset_ids: string[];
        learner?: { explain: string; try_it: string; opener: string; starters: string[] };
      }>;
    };

    expect(lessonYaml.teaching_beats.map((b) => b.beat_id)).toEqual([
      'beat_1_tool_definition_overhead',
      'beat_2_progressive_disclosure',
      'beat_3_trimming_raw_tool_outputs',
      'beat_4_conceptual_prefix_stability',
    ]);

    const assetTitleById = new Map<string, string>(
      [...REAL_SIZE_ASSET_IDS, 'asset_d5_t1_l1_cache_request'].map((id) => [
        id,
        readLabAsset(id).title,
      ])
    );

    for (const beat of lessonYaml.teaching_beats) {
      expect(beat.learner, `${beat.beat_id} missing learner copy`).toBeDefined();
      const words = beat.learner!.explain.trim().split(/\s+/).filter(Boolean).length;
      expect(words, `${beat.beat_id} explain word count=${words}`).toBeGreaterThanOrEqual(60);
      expect(words, `${beat.beat_id} explain word count=${words}`).toBeLessThanOrEqual(120);
      // #121: layout-agnostic Tutor openers (never "below", "on the left", or "on the right").
      expect(beat.learner!.opener, `${beat.beat_id} opener used spatial wording`).not.toMatch(
        /\bbelow\b|\bon the (?:left|right)\b/i
      );
      // #171: alternate-view anti-giveaway & plain-words guardrails fit inside [SHOW_ANOTHER_WAY] slices.
      expect(beat.target_concept.trim().length, `${beat.beat_id} target_concept`).toBeLessThanOrEqual(600);
      const widgetFocus = `Authored widget: ${assetTitleById.get(beat.asset_ids[0]) ?? ''} — ${beat.check_goal.trim()}`;
      expect(widgetFocus.length, `${beat.beat_id} widgetFocus`).toBeLessThanOrEqual(320);
      expect(beat.target_concept, `${beat.beat_id} target_concept guardrail`).toMatch(/From your tutor/i);
      expect(beat.check_goal, `${beat.beat_id} check_goal guardrail`).toMatch(/From your tutor/i);
    }

    const step1 = lessonYaml.teaching_beats[0].learner!;
    expect(step1.explain).toMatch(/\*\*attention budget\*\*\s*\(limited focus\)/i);
    expect(step1.explain).toMatch(/\*\*context engineering\*\*/i);
    expect(step1.explain).toMatch(
      /merging unrelated tools while keeping those samples stays bloated and blurs inputs/i
    );
    expect(step1.explain).not.toMatch(/merging keeps the size/i);
    expect(step1.explain).not.toMatch(/skip this/i);
    expect(step1.explain).toMatch(/system-prompt instructions to ignore unused tools leave them in the window/i);
    expect(step1.explain).toContain('(calls can fail)');
    expect(step1.explain).toMatch(/\(calls can fail\)\.\s+/);
    expect(step1.explain).not.toContain('(calls fail)');
    expect(step1.explain).toMatch(/files loaded up front/i);
    expect(step1.explain).not.toMatch(/\bpreloaded files\b/i);
    expect(step1.explain).toMatch(
      /\*\*Tool search\*\* keeps large catalogs out of the window until Claude searches tool names, descriptions, and inputs for matching words\./
    );
    expect(step1.opener).not.toMatch(/before Maya types a word/i);
    expect(step1.try_it).toMatch(/pitch \(campsite spot\)/i);

    const step2 = lessonYaml.teaching_beats[1].learner!;
    expect(step2.explain).toMatch(
      /must load at startup \(in the system prompt of every request\)/i
    );
    expect(step2.explain).not.toMatch(/\bon turn one\b/i);
    expect(step2.explain).not.toMatch(/\bon every turn\b/i);
    expect(step2.explain).toMatch(/\bon the first reply\b/i);
    expect(step2.explain).toMatch(/\bon every request\b/i);
    expect(step2.try_it).toMatch(/hook-up pitches/i);

    const step3Learner = lessonYaml.teaching_beats[2].learner!;
    expect(step3Learner.try_it).toMatch(/earlier tool results/i);
    const step3Fields = [
      ['explain', step3Learner.explain],
      ['try_it', step3Learner.try_it],
      ['opener', step3Learner.opener],
      ...step3Learner.starters.map((s, idx) => [`starters[${idx}]`, s] as const),
    ];

    for (const [field, text] of step3Fields) {
      expect(text, `Step 3 ${field} spoiled "middle"`).not.toMatch(/\bmiddle\b/i);
      expect(text, `Step 3 ${field} spoiled "first or last"`).not.toMatch(/first or last/i);
    }

    const step4Beat = lessonYaml.teaching_beats[3];
    const step4 = step4Beat.learner!;
    expect(step4.explain).toMatch(
      /saved reading work \(a \*\*cache entry\*\*\) lasts five minutes by default/i
    );
    expect(step4.explain).toMatch(/not context-window space/i);
    expect(step4.explain).toMatch(/cached tokens still count/i);
    expect(step4.explain).toContain(
      'Your program marks where reusable parts end, and Claude reuses its work up to the last matching mark.'
    );
    expect(step4.explain).not.toMatch(/cache_control|ephemeral/i);
    expect(step4.explain).not.toMatch(
      /what (?:never )?changes goes (?:first|last)|static.*first|dynamic.*last/i
    );
    expect(step4.try_it).toMatch(/marks \(cache breakpoints\)/i);
    expect(step4.try_it).not.toMatch(/cache_control|ephemeral/i);
    expect(step4Beat.target_concept).toMatch(/under 5 minutes apart/i);
    expect(step4Beat.target_concept).toMatch(/swapping unchanged parts/i);
    expect(step4Beat.target_concept).toMatch(/purely procedural/i);
    expect(step4Beat.target_concept).toMatch(/plausible distractors obeying all stated constraints/i);
    expect(step4Beat.check_goal).toMatch(/under 5 minutes apart/i);
    expect(step4Beat.check_goal).toMatch(/purely procedural/i);
    expect(step4Beat.check_goal).toMatch(/plausible distractors obeying all constraints/i);
    const step4TrapsJoined = (step4Beat.exam_traps ?? []).join(' ');
    expect(step4TrapsJoined).toMatch(/Rules and Price list/i);
    expect(step4TrapsJoined).toMatch(/20 minutes/i);
    expect(step4TrapsJoined).toMatch(/purely procedural/i);
    expect(step4TrapsJoined).toMatch(/plausible engineering mistake/i);

    const cacheAsset = readLabAsset('asset_d5_t1_l1_cache_request');
    expect(cacheAsset.tutor_notes).toMatch(/well under five minutes apart/i);

    const quiz1Yaml = parseYaml(
      fs.readFileSync(
        path.resolve(process.cwd(), 'content/assets/domain-5/asset_d5_t1_l1_quiz_1.yaml'),
        'utf8'
      )
    ) as { prompt_markdown: string };
    expect(quiz1Yaml.prompt_markdown).toMatch(/\(WO means work order\)/);
  });
});
