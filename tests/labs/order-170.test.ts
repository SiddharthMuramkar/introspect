import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { describe, expect, it } from 'vitest';
import { OrderView } from '@/components/a2ui/widgets/labs/OrderView';
import {
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from '@/components/a2ui/widgets/shared';
import { executeDeterministicRpcHandler, RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import {
  applyLearnerDraftMerge,
  compileLabSurface,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { summarizeLabForTutor } from '@/lib/labs/engine';
import {
  cleanOrderDraft,
  findOrderResult,
  partsOnScreen,
} from '@/lib/labs/request-lab/order/evaluate';
import { orderForm } from '@/lib/labs/request-lab/order/server';
import { summarizeOrderForTutor } from '@/lib/labs/request-lab/order/tutor-summary';
import type { OrderAction, OrderDraft, OrderScreen } from '@/lib/labs/request-lab/order/types';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import { readLabAsset, readLabSample } from './lab-samples';

type OrderPlayer = LabPlayer<OrderScreen, OrderDraft, OrderAction>;

const INITIAL_ORDER = ['stock', 'rules', 'care'] as const;
const FIRST_SENT_LINE = 'First customer, 10:15';
const SECOND_SENT_LINE = 'Second customer, 10:17';
const FIRST_WHY = 'Claude read all five parts. The next request can reuse the start.';
const BEST_CLOSING = 'What never changes goes first. What changes with each request goes last.';

const FIRST_CODES: Record<string, string> = {
  tools: '{ "name": "find_plant", "description": "…" }',
  stock: 'Roses: 41',
  rules: 'You answer for Fernhill Nursery. …',
  care: 'Water roses twice a week. …',
  question: 'Do you have roses?',
};

const SECOND_CODES: Record<string, string> = {
  ...FIRST_CODES,
  stock: 'Roses: 38',
  question: 'How often do roses need water?',
};

/**
 * Hand-authored expectations for all 6 permutations of `[stock, rules, care]` derived from
 * ticket #170's prefix-caching rules and the frozen sample story (never copied from YAML `results`).
 */
const EXPECTED_PERMUTATIONS: ReadonlyArray<{
  order: [string, string, string];
  fromCache: readonly string[];
  completed: boolean;
  closing: string | null;
  why: string;
  screenOrder: readonly [string, string, string, string, string];
  tags: readonly [
    'cache' | 'again',
    'cache' | 'again',
    'cache' | 'again',
    'cache' | 'again',
    'cache' | 'again',
  ];
}> = [
  {
    order: ['stock', 'rules', 'care'],
    fromCache: ['tools'],
    completed: false,
    closing: null,
    why: 'The number of roses changed near the top, so Claude read everything after it again.',
    screenOrder: ['tools', 'stock', 'rules', 'care', 'question'],
    tags: ['cache', 'again', 'again', 'again', 'again'],
  },
  {
    order: ['stock', 'care', 'rules'],
    fromCache: ['tools'],
    completed: false,
    closing: null,
    why: 'The number of roses changed near the top, so Claude read everything after it again.',
    screenOrder: ['tools', 'stock', 'care', 'rules', 'question'],
    tags: ['cache', 'again', 'again', 'again', 'again'],
  },
  {
    order: ['rules', 'stock', 'care'],
    fromCache: ['tools', 'rules'],
    completed: false,
    closing: null,
    why: 'The rules were reused. The number of roses changed, so the care guide after it was read again.',
    screenOrder: ['tools', 'rules', 'stock', 'care', 'question'],
    tags: ['cache', 'cache', 'again', 'again', 'again'],
  },
  {
    order: ['care', 'stock', 'rules'],
    fromCache: ['tools', 'care'],
    completed: false,
    closing: null,
    why: 'The care guide was reused. The number of roses changed, so the rules after it were read again.',
    screenOrder: ['tools', 'care', 'stock', 'rules', 'question'],
    tags: ['cache', 'cache', 'again', 'again', 'again'],
  },
  {
    order: ['rules', 'care', 'stock'],
    fromCache: ['tools', 'rules', 'care'],
    completed: true,
    closing: BEST_CLOSING,
    why: 'The rules and the care guide were reused. Only the stock and the question were read again.',
    screenOrder: ['tools', 'rules', 'care', 'stock', 'question'],
    tags: ['cache', 'cache', 'cache', 'again', 'again'],
  },
  {
    order: ['care', 'rules', 'stock'],
    fromCache: ['tools', 'rules', 'care'],
    completed: true,
    closing: BEST_CLOSING,
    why: 'The rules and the care guide were reused. Only the stock and the question were read again.',
    screenOrder: ['tools', 'care', 'rules', 'stock', 'question'],
    tags: ['cache', 'cache', 'cache', 'again', 'again'],
  },
];

function getOrderSample() {
  const asset = readLabSample('order');
  if (asset.widget_kind !== 'request_lab') {
    throw new Error('Expected frozen request_lab sample');
  }
  const { lab } = asset;
  if (lab.form !== 'order') {
    throw new Error('Expected frozen order Request Lab sample');
  }
  return { ...asset, lab };
}

function createOrderPlayer(): OrderPlayer {
  return createLabPlayer(getOrderSample()) as unknown as OrderPlayer;
}

function openOrderSurface(): ProductionSurfaceRowInternal {
  const sample = getOrderSample();
  const compiled = compileLabSurface({
    kind: 'request_lab',
    assetId: sample.asset_id,
    title: sample.title,
    lab: sample.lab,
  });
  return {
    sessionId: 'test_order_session',
    surfaceId: compiled.surfaceId,
    placement: 'stage',
    widgetKind: 'request_lab',
    title: compiled.title,
    revision: 1,
    publicSnapshot: compiled.createSurfaceMessage,
    state: extractSurfaceState(compiled.createSurfaceMessage),
    serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
    isActiveStageTab: true,
    displayOrder: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function runOrderRpc(
  surface: ProductionSurfaceRowInternal,
  action: { type: string },
  labDraft: Record<string, unknown>,
  actionCount: number,
  submissionId = `sub_order_${actionCount}`
): ProductionSurfaceRowInternal {
  const out = executeDeterministicRpcHandler({
    fn: 'runRequestLab',
    surface,
    submissionId,
    args: { action, labDraft, actionCount },
  });
  return {
    ...surface,
    revision: surface.revision + 1,
    publicSnapshot: out.nextCreateSurfaceMessage,
    state: out.nextState ?? extractSurfaceState(out.nextCreateSurfaceMessage),
  };
}

function sortedIds(ids: readonly string[] | null): string[] {
  return [...(ids ?? [])].sort();
}

function collectKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out);
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      out.push(key);
      collectKeys(nested, out);
    }
  }
  return out;
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) collectStrings(nested, out);
  }
  return out;
}

function assertSummaryHasNoInternalIds(
  summary: Record<string, unknown>,
  internalIds: readonly string[]
): void {
  const keys = collectKeys(summary);
  expect(keys).not.toContain('id');
  expect(keys).not.toContain('partId');
  expect(keys).not.toContain('fromCache');
  expect(keys).not.toContain('from_cache');
  expect(keys).not.toContain('secondCodes');
  expect(keys).not.toContain('second_code');

  const idSet = new Set(internalIds);
  for (const str of collectStrings(summary)) {
    expect(idSet.has(str), `unexpected internal id leaf string "${str}"`).toBe(false);
  }
}

function expectNamesInOrder(serialized: string, names: readonly string[]): void {
  let cursor = -1;
  for (const name of names) {
    const idx = serialized.indexOf(name, cursor + 1);
    expect(idx, `expected "${name}" after index ${cursor} in summary`).toBeGreaterThan(cursor);
    cursor = idx;
  }
}

const TEST_CALLBACKS: WidgetCallbacksValue = {
  onDraftChange: () => {},
  onRunSimulation: () => {},
  onSubmitConceptCheck: () => {},
  onTriggerCheckpoint: () => {},
  isTutorStreaming: false,
};

function makeOrderComponentContext(dataModel: DataModel, title = 'Fernhill opening hours'): ComponentContext {
  return {
    componentModel: {
      id: 'root',
      type: 'RequestLab',
      properties: { title, statePath: '/requestLab' },
    },
    dataContext: {
      surface: { id: 'stage_asset_ll_frozen_lab_order' },
      dataModel,
      resolveDynamicValue: (v: unknown) => v,
    },
  } as unknown as ComponentContext;
}

function renderOrderView(params: {
  screen: OrderScreen;
  draft: OrderDraft;
  completed: boolean;
  actionCount?: number;
  title?: string;
}): string {
  const title = params.title ?? 'Fernhill opening hours';
  const dataModel = new DataModel({
    requestLab: {
      title,
      lab: {
        form: 'order',
        actionCount: params.actionCount ?? params.screen.sends,
        lastSubmissionId: null,
        screen: params.screen,
      },
      labDraft: params.draft,
      completed: params.completed,
      tutorAnnotation: '',
      explanationNote: '',
      hint: null,
      citations: [],
    },
  });
  const context = makeOrderComponentContext(dataModel, title);

  return renderToStaticMarkup(
    React.createElement(
      WidgetCallbacksContext.Provider,
      { value: TEST_CALLBACKS },
      React.createElement(OrderView, { context })
    )
  );
}

function extractProgramSendsSlice(html: string): string {
  const start = html.indexOf('data-testid="lab-program-sends"');
  if (start === -1) throw new Error('Missing lab-program-sends in rendered HTML');
  const endCandidates = [
    html.indexOf('data-testid="lab-act-button"', start),
    html.indexOf('data-testid="lab-claude-replies"', start),
  ].filter((idx) => idx !== -1);
  const end = endCandidates.length > 0 ? Math.min(...endCandidates) : html.length;
  return html.slice(start, end);
}

function extractPartOrder(html: string): string[] {
  return [...extractProgramSendsSlice(html).matchAll(/data-testid="lab-part-([^"]+)"/g)].map(
    (m) => m[1]
  );
}

function extractPartSlice(html: string, partId: string): string {
  const box = extractProgramSendsSlice(html);
  const marker = `data-testid="lab-part-${partId}"`;
  const start = box.indexOf(marker);
  if (start === -1) throw new Error(`Missing lab-part-${partId} in rendered HTML`);
  const nextPart = box.indexOf('data-testid="lab-part-', start + marker.length);
  return nextPart === -1 ? box.slice(start) : box.slice(start, nextPart);
}

function extractButtonTag(html: string, testId: string): string {
  const match = html.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`));
  if (!match) throw new Error(`Missing button "${testId}" in HTML`);
  return match[0];
}

function extractCodeInnerHtml(partSlice: string): string {
  const match = partSlice.match(/<code[^>]*>([\s\S]*?)<\/code>/);
  if (!match) throw new Error(`Missing <code> in part slice: ${partSlice}`);
  return match[1];
}

// ---------------------------------------------------------------------------
// 1. Table test across all 6 permutations of [stock, rules, care]
// ---------------------------------------------------------------------------

describe('Request Lab "order" form — table test for all 6 permutations (#170)', () => {
  it('keeps second-request text and results table off the compiled initial surface', () => {
    const sample = getOrderSample();
    const compiled = compileLabSurface({
      kind: 'request_lab',
      assetId: sample.asset_id,
      title: sample.title,
      lab: sample.lab,
    });
    const publicJson = JSON.stringify(compiled.createSurfaceMessage);

    expect(compiled.serverSecrets).toEqual({ lab: sample.lab });
    expect(publicJson).not.toContain('Roses: 38');
    expect(publicJson).not.toContain('How often do roses need water?');
    expect(publicJson).not.toContain('Water them twice a week.');
    expect(publicJson).not.toContain(SECOND_SENT_LINE);
    expect(publicJson).not.toContain('The number of roses changed');
    expect(publicJson).not.toContain('The rules were reused');
    expect(publicJson).not.toContain('The care guide was reused');
    expect(publicJson).not.toContain(BEST_CLOSING);
  });

  it.each(EXPECTED_PERMUTATIONS)(
    'plays open -> 1st Send -> 2nd Send for order $order',
    (expected) => {
      const player = createOrderPlayer();

      // --- Initial open state ---
      expect(player.screen.goal).toBe('Answer two customers, with as little as possible read again.');
      expect(player.screen.intro).toBe(
        'Prompt caching is switched on. Your program marks the end of each of the first four parts for it.'
      );
      expect(player.screen.sends).toBe(0);
      expect(player.screen.sentLine).toBeNull();
      expect(player.screen.reply).toBeNull();
      expect(player.screen.secondCodes).toBeNull();
      expect(player.screen.fromCache).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft).toEqual({ order: [...INITIAL_ORDER], moved: false });

      const openScreenJson = JSON.stringify(player.screen);
      expect(openScreenJson).not.toContain('Roses: 38');
      expect(openScreenJson).not.toContain('How often do roses need water?');
      expect(openScreenJson).not.toContain(SECOND_SENT_LINE);
      expect(openScreenJson).not.toContain(expected.why);
      expect(openScreenJson).not.toContain(BEST_CLOSING);

      const openParts = partsOnScreen(player.screen, player.draft);
      expect(openParts.map((p) => p.id)).toEqual(['tools', 'stock', 'rules', 'care', 'question']);
      expect(openParts.map((p) => p.fixed)).toEqual([true, false, false, false, true]);
      expect(openParts.map((p) => p.code)).toEqual([
        FIRST_CODES.tools,
        FIRST_CODES.stock,
        FIRST_CODES.rules,
        FIRST_CODES.care,
        FIRST_CODES.question,
      ]);
      expect(openParts.every((p) => p.tag === null)).toBe(true);

      // --- 1st Send ---
      player.act({ type: 'send' }, { order: [...expected.order], moved: false });

      expect(player.screen.sends).toBe(1);
      expect(player.screen.sentLine).toBe(FIRST_SENT_LINE);
      expect(player.screen.reply).not.toBeNull();
      expect(player.screen.reply?.why).toContain('Claude read all five parts');
      expect(player.screen.reply?.why).toBe(FIRST_WHY);
      expect(player.screen.reply?.closing).toBeNull();
      expect(JSON.parse(player.screen.reply!.code)).toEqual({
        role: 'assistant',
        content: [{ type: 'text', text: 'Yes, we have 41 roses.' }],
      });
      expect(player.screen.secondCodes).toBeNull();
      expect(player.screen.fromCache).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft).toEqual({ order: [...expected.order], moved: false });

      const firstScreenJson = JSON.stringify(player.screen);
      expect(firstScreenJson).not.toContain('Roses: 38');
      expect(firstScreenJson).not.toContain('How often do roses need water?');
      expect(firstScreenJson).not.toContain(BEST_CLOSING);

      const firstParts = partsOnScreen(player.screen, player.draft);
      expect(firstParts.map((p) => p.id)).toEqual([...expected.screenOrder]);
      expect(firstParts.find((p) => p.id === 'stock')?.code).toBe('Roses: 41');
      expect(firstParts.find((p) => p.id === 'question')?.code).toBe('Do you have roses?');
      expect(firstParts.every((p) => p.tag === null)).toBe(true);

      // --- 2nd Send ---
      player.act({ type: 'send' }, { order: [...expected.order], moved: false });

      expect(player.screen.sends).toBe(2);
      expect(player.screen.sentLine).toBe(SECOND_SENT_LINE);
      expect(player.screen.reply).not.toBeNull();
      expect(JSON.parse(player.screen.reply!.code)).toEqual({
        role: 'assistant',
        content: [{ type: 'text', text: 'Water them twice a week.' }],
      });
      expect(player.screen.reply?.why).toBe(expected.why);
      expect(player.screen.reply?.closing).toBe(expected.closing);
      expect(player.screen.secondCodes).toEqual({
        stock: 'Roses: 38',
        question: 'How often do roses need water?',
      });
      expect(player.screen.fromCache).not.toBeNull();
      expect(sortedIds(player.screen.fromCache)).toEqual(sortedIds(expected.fromCache));
      expect(player.completed).toBe(expected.completed);
      expect(player.draft).toEqual({ order: [...expected.order], moved: false });

      const secondParts = partsOnScreen(player.screen, player.draft);
      expect(secondParts.map((p) => p.id)).toEqual([...expected.screenOrder]);
      expect(secondParts[0]).toMatchObject({ id: 'tools', fixed: true });
      expect(secondParts[4]).toMatchObject({ id: 'question', fixed: true });
      expect(secondParts.map((p) => p.tag)).toEqual([...expected.tags]);
      expect(secondParts.map((p) => p.code)).toEqual(
        expected.screenOrder.map((id) => SECOND_CODES[id])
      );
    }
  );
});

// ---------------------------------------------------------------------------
// 2. Full lifecycle, edge cases, and error handling
// ---------------------------------------------------------------------------

describe('Request Lab "order" form — lifecycle, moves, resets, and errors (#170)', () => {
  it('rejects a 3rd Send after sends === 2 with moved: false (400 plain message)', () => {
    const sample = getOrderSample();
    for (const order of [
      ['stock', 'rules', 'care'],
      ['rules', 'care', 'stock'],
    ] as const) {
      const player = createOrderPlayer();
      player.act({ type: 'send' }, { order: [...order], moved: false });
      player.act({ type: 'send' }, { order: [...order], moved: false });
      expect(player.screen.sends).toBe(2);

      let caughtRpc: unknown = null;
      try {
        player.act({ type: 'send' }, { order: [...order], moved: false });
      } catch (err) {
        caughtRpc = err;
      }
      expect(caughtRpc).toBeInstanceOf(RpcValidationError);
      const rpcErr = caughtRpc as RpcValidationError;
      expect(rpcErr.statusCode).toBe(400);
      expect(rpcErr.message.trim().length).toBeGreaterThan(0);
      expect(rpcErr.message).not.toMatch(/\{|"|stack|LabActionError/i);

      // Direct form.act throws LabActionError with statusCode 400.
      let caughtForm: unknown = null;
      try {
        orderForm.act({
          lab: sample.lab,
          screen: player.screen,
          draft: { order: [...order], moved: false },
          action: { type: 'send' },
        });
      } catch (err) {
        caughtForm = err;
      }
      expect(caughtForm).toBeInstanceOf(LabActionError);
      expect((caughtForm as LabActionError).statusCode).toBe(400);
    }
  });

  it('restarts at Send 1 when a part moves after sends === 1 (moved: true)', () => {
    const player = createOrderPlayer();
    player.act({ type: 'send' }, { order: ['stock', 'rules', 'care'], moved: false });
    expect(player.screen.sends).toBe(1);

    const movedDraft: OrderDraft = { order: ['rules', 'stock', 'care'], moved: true };
    const previewParts = partsOnScreen(player.screen, movedDraft);
    expect(previewParts.map((p) => p.id)).toEqual(['tools', 'rules', 'stock', 'care', 'question']);
    expect(previewParts.find((p) => p.id === 'stock')?.code).toBe('Roses: 41');
    expect(previewParts.find((p) => p.id === 'question')?.code).toBe('Do you have roses?');
    expect(previewParts.every((p) => p.tag === null)).toBe(true);

    // Sending after move starts fresh as Send 1, NOT Send 2.
    player.act({ type: 'send' }, movedDraft);
    expect(player.screen.sends).toBe(1);
    expect(player.screen.sentLine).toBe(FIRST_SENT_LINE);
    expect(player.screen.reply?.why).toContain('Claude read all five parts');
    expect(player.screen.reply?.closing).toBeNull();
    expect(player.screen.fromCache).toBeNull();
    expect(player.screen.secondCodes).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({ order: ['rules', 'stock', 'care'], moved: false });

    // Next Send becomes Send 2 for the new order.
    player.act({ type: 'send' }, { order: ['rules', 'stock', 'care'], moved: false });
    expect(player.screen.sends).toBe(2);
    expect(player.screen.sentLine).toBe(SECOND_SENT_LINE);
    expect(sortedIds(player.screen.fromCache)).toEqual(['rules', 'tools']);
    expect(player.completed).toBe(false);
    expect(partsOnScreen(player.screen, player.draft).map((p) => p.tag)).toEqual([
      'cache',
      'cache',
      'again',
      'again',
      'again',
    ]);
  });

  it('restores first-request text and clears tags immediately when moving after sends === 2, then restarts at Send 1', () => {
    const player = createOrderPlayer();
    player.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });
    player.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });
    expect(player.screen.sends).toBe(2);
    expect(player.completed).toBe(true);
    expect(player.screen.secondCodes).toEqual({
      stock: 'Roses: 38',
      question: 'How often do roses need water?',
    });

    // Moving a part immediately reverts partsOnScreen to first-request codes and clears tags.
    const movedDraft: OrderDraft = { order: ['care', 'stock', 'rules'], moved: true };
    const afterMoveParts = partsOnScreen(player.screen, movedDraft);
    expect(afterMoveParts.map((p) => p.id)).toEqual(['tools', 'care', 'stock', 'rules', 'question']);
    expect(afterMoveParts.find((p) => p.id === 'stock')?.code).toBe('Roses: 41');
    expect(afterMoveParts.find((p) => p.id === 'question')?.code).toBe('Do you have roses?');
    expect(afterMoveParts.every((p) => p.tag === null)).toBe(true);

    // Sending again starts as Send 1 (completed resets to false).
    player.act({ type: 'send' }, movedDraft);
    expect(player.screen.sends).toBe(1);
    expect(player.screen.sentLine).toBe(FIRST_SENT_LINE);
    expect(player.screen.fromCache).toBeNull();
    expect(player.screen.secondCodes).toBeNull();
    expect(player.screen.reply?.closing).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({ order: ['care', 'stock', 'rules'], moved: false });

    // Following Send is Send 2 for ['care', 'stock', 'rules'].
    player.act({ type: 'send' }, { order: ['care', 'stock', 'rules'], moved: false });
    expect(player.screen.sends).toBe(2);
    expect(sortedIds(player.screen.fromCache)).toEqual(['care', 'tools']);
    expect(player.completed).toBe(false);

    // Moving again to a best order reaches completed: true after two sends.
    player.act({ type: 'send' }, { order: ['care', 'rules', 'stock'], moved: true });
    expect(player.screen.sends).toBe(1);
    expect(player.completed).toBe(false);
    player.act({ type: 'send' }, { order: ['care', 'rules', 'stock'], moved: false });
    expect(player.screen.sends).toBe(2);
    expect(player.completed).toBe(true);
    expect(player.screen.reply?.closing).toBe(BEST_CLOSING);
    expect(sortedIds(player.screen.fromCache)).toEqual(['care', 'rules', 'tools']);
  });

  it('treats moving back to the same order after sends === 2 (moved: true) as a fresh Send 1', () => {
    const player = createOrderPlayer();
    player.act({ type: 'send' }, { order: ['stock', 'rules', 'care'], moved: false });
    player.act({ type: 'send' }, { order: ['stock', 'rules', 'care'], moved: false });
    expect(player.screen.sends).toBe(2);

    const movedBackDraft: OrderDraft = { order: ['stock', 'rules', 'care'], moved: true };
    const parts = partsOnScreen(player.screen, movedBackDraft);
    expect(parts.find((p) => p.id === 'stock')?.code).toBe('Roses: 41');
    expect(parts.find((p) => p.id === 'question')?.code).toBe('Do you have roses?');
    expect(parts.every((p) => p.tag === null)).toBe(true);

    // Must not throw 400; starts fresh as Send 1.
    player.act({ type: 'send' }, movedBackDraft);
    expect(player.screen.sends).toBe(1);
    expect(player.screen.sentLine).toBe(FIRST_SENT_LINE);
    expect(player.screen.fromCache).toBeNull();
    expect(player.screen.secondCodes).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({ order: ['stock', 'rules', 'care'], moved: false });

    // Next Send is Send 2 again.
    player.act({ type: 'send' }, { order: ['stock', 'rules', 'care'], moved: false });
    expect(player.screen.sends).toBe(2);
    expect(sortedIds(player.screen.fromCache)).toEqual(['tools']);
  });

  it('resets cleanly from sends === 1 and from sends === 2 (including completed: true)', () => {
    // Reset from sends === 1
    const fromOne = createOrderPlayer();
    fromOne.act({ type: 'send' }, { order: ['care', 'rules', 'stock'], moved: false });
    expect(fromOne.screen.sends).toBe(1);
    fromOne.act({ type: 'reset' });
    expect(fromOne.screen.sends).toBe(0);
    expect(fromOne.screen.sentLine).toBeNull();
    expect(fromOne.screen.reply).toBeNull();
    expect(fromOne.screen.fromCache).toBeNull();
    expect(fromOne.screen.secondCodes).toBeNull();
    expect(fromOne.completed).toBe(false);
    expect(fromOne.draft).toEqual({ order: [...INITIAL_ORDER], moved: false });

    // Reset from sends === 2 with completed: true
    const fromTwo = createOrderPlayer();
    fromTwo.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });
    fromTwo.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });
    expect(fromTwo.screen.sends).toBe(2);
    expect(fromTwo.completed).toBe(true);
    fromTwo.act({ type: 'reset' });
    expect(fromTwo.screen.sends).toBe(0);
    expect(fromTwo.screen.sentLine).toBeNull();
    expect(fromTwo.screen.reply).toBeNull();
    expect(fromTwo.screen.fromCache).toBeNull();
    expect(fromTwo.screen.secondCodes).toBeNull();
    expect(fromTwo.completed).toBe(false);
    expect(fromTwo.draft).toEqual({ order: [...INITIAL_ORDER], moved: false });
  });

  it('enforces RPC actionCount conflicts (409), unknown actions (400), and draft-merge sanitization', () => {
    const opened = openOrderSurface();
    const afterOne = runOrderRpc(opened, { type: 'send' }, { order: ['rules', 'stock', 'care'] }, 0);

    // Stale actionCount -> 409
    let staleErr: unknown = null;
    try {
      runOrderRpc(afterOne, { type: 'send' }, {}, 0);
    } catch (err) {
      staleErr = err;
    }
    expect(staleErr).toBeInstanceOf(RpcValidationError);
    expect((staleErr as RpcValidationError).statusCode).toBe(409);

    // Unknown action -> 400
    let unknownActionErr: unknown = null;
    try {
      runOrderRpc(afterOne, { type: 'shuffle' }, {}, 1);
    } catch (err) {
      unknownActionErr = err;
    }
    expect(unknownActionErr).toBeInstanceOf(RpcValidationError);
    expect((unknownActionErr as RpcValidationError).statusCode).toBe(400);

    // Learner draft merge sanitizes via cleanOrderDraft and blocks server-only lab writes
    const mergedOpen = applyLearnerDraftMerge(opened.publicSnapshot, {
      labDraft: { order: ['tools', 'care', 'bogus', 'care'], moved: true, extra: 'drop' },
    });
    expect(extractSurfaceState(mergedOpen).labDraft).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: false,
    });
    expect(() =>
      applyLearnerDraftMerge(opened.publicSnapshot, { lab: { screen: { sends: 2 } } })
    ).toThrow();
  });

  it('findOrderResult returns the matching row and throws LabActionError (400) for invalid orders', () => {
    const { lab } = getOrderSample();

    const best = findOrderResult(lab, ['rules', 'care', 'stock']);
    expect(sortedIds(best.from_cache)).toEqual(['care', 'rules', 'tools']);
    expect(best.closing).toBe(BEST_CLOSING);

    const invalidOrders: ReadonlyArray<readonly string[]> = [
      ['stock', 'rules', 'unknown'],
      ['stock', 'rules'],
      [],
      ['stock', 'stock', 'rules'],
      ['tools', 'stock', 'rules', 'care'],
    ];

    for (const badOrder of invalidOrders) {
      let caught: unknown = null;
      try {
        findOrderResult(lab, badOrder);
      } catch (err) {
        caught = err;
      }
      expect(caught, `expected LabActionError for [${badOrder.join(', ')}]`).toBeInstanceOf(
        LabActionError
      );
      expect((caught as LabActionError).statusCode).toBe(400);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. cleanOrderDraft edge cases (must NEVER throw)
// ---------------------------------------------------------------------------

describe('cleanOrderDraft edge cases (#170)', () => {
  function screensBySends(): Record<0 | 1 | 2, OrderScreen> {
    const player = createOrderPlayer();
    const s0 = player.screen;
    player.act({ type: 'send' });
    const s1 = player.screen;
    player.act({ type: 'send' });
    const s2 = player.screen;
    return { 0: s0, 1: s1, 2: s2 };
  }

  it('handles null, undefined, primitives, arrays, and empty objects without throwing', () => {
    const { 0: s0, 2: s2 } = screensBySends();
    const fallback: OrderDraft = { order: [...INITIAL_ORDER], moved: false };

    for (const raw of [
      null,
      undefined,
      42,
      'bad',
      true,
      false,
      [],
      ['rules', 'care', 'stock'],
      {},
      { order: 'rules', moved: false },
      { order: 123, moved: false },
      { order: null, moved: false },
      { order: { first: 'stock' } },
    ]) {
      expect(() => cleanOrderDraft(s0, raw)).not.toThrow();
      expect(cleanOrderDraft(s0, raw)).toEqual(fallback);
      expect(() => cleanOrderDraft(s2, raw)).not.toThrow();
      expect(cleanOrderDraft(s2, raw)).toEqual(fallback);
    }
  });

  it('drops unknown and fixed ids, deduplicates repeats, and fills missing movable ids in default order', () => {
    const { 0: s0 } = screensBySends();

    expect(
      cleanOrderDraft(s0, { order: ['tools', 'care', 'unknown', 'care', 'question'] })
    ).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: false,
    });

    expect(cleanOrderDraft(s0, { order: ['rules', 'rules', 'rules'] })).toEqual({
      order: ['rules', 'stock', 'care'],
      moved: false,
    });

    expect(cleanOrderDraft(s0, { order: [123, null, undefined, {}, 'care', 'rules'] })).toEqual({
      order: ['care', 'rules', 'stock'],
      moved: false,
    });

    expect(cleanOrderDraft(s0, { order: ['tools', 'question', 'bogus'] })).toEqual({
      order: ['stock', 'rules', 'care'],
      moved: false,
    });
  });

  it('clamps moved to false when sends === 0, forces moved: true on sentOrder mismatch, preserves move-and-move-back, and rejects truthy non-booleans', () => {
    const { 0: s0, 1: s1, 2: s2 } = screensBySends();

    // sentOrder is tracked across open -> Send 1 -> Send 2
    expect(s0.sentOrder).toBeNull();
    expect(s1.sentOrder).toEqual([...INITIAL_ORDER]);
    expect(s2.sentOrder).toEqual([...INITIAL_ORDER]);

    // Clamped to false when sends === 0
    expect(cleanOrderDraft(s0, { order: ['care', 'stock', 'rules'], moved: true })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: false,
    });

    // Same order as sentOrder: preserves boolean (supports move-and-move-back)
    expect(cleanOrderDraft(s1, { order: [...INITIAL_ORDER], moved: false })).toEqual({
      order: [...INITIAL_ORDER],
      moved: false,
    });
    expect(cleanOrderDraft(s1, { order: [...INITIAL_ORDER], moved: true })).toEqual({
      order: [...INITIAL_ORDER],
      moved: true,
    });
    expect(cleanOrderDraft(s2, { order: [...INITIAL_ORDER], moved: false })).toEqual({
      order: [...INITIAL_ORDER],
      moved: false,
    });
    expect(cleanOrderDraft(s2, { order: [...INITIAL_ORDER], moved: true })).toEqual({
      order: [...INITIAL_ORDER],
      moved: true,
    });

    // Different order from sentOrder forces moved: true even when raw.moved is false or omitted
    expect(cleanOrderDraft(s1, { order: ['care', 'stock', 'rules'], moved: false })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: true,
    });
    expect(cleanOrderDraft(s1, { order: ['care', 'stock', 'rules'] })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: true,
    });
    expect(cleanOrderDraft(s2, { order: ['care', 'stock', 'rules'], moved: false })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: true,
    });

    // Rejects non-boolean truthy values when order matches sentOrder
    for (const badMoved of ['true', 1, {}, [], 'yes']) {
      expect(cleanOrderDraft(s2, { order: [...INITIAL_ORDER], moved: badMoved })).toEqual({
        order: [...INITIAL_ORDER],
        moved: false,
      });
    }

    // Legacy screens without sentOrder stay backward-compatible
    const legacyS1: OrderScreen = { ...s1 };
    delete legacyS1.sentOrder;
    expect(cleanOrderDraft(legacyS1, { order: ['care', 'stock', 'rules'], moved: false })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: false,
    });
    expect(cleanOrderDraft(legacyS1, { order: ['care', 'stock', 'rules'], moved: true })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: true,
    });
  });

  it('treats Send with a different order and moved: false at sends === 1 or 2 as a fresh Send 1 (prevents bogus Send 2 cache hits)', () => {
    // 1. Frozen sample via player & direct RPC
    const player = createOrderPlayer();
    expect(player.screen.sentOrder).toBeNull();

    // Send 1 on opening order ['stock', 'rules', 'care']
    player.act({ type: 'send' }, { order: ['stock', 'rules', 'care'], moved: false });
    expect(player.screen.sends).toBe(1);
    expect(player.screen.sentOrder).toEqual(['stock', 'rules', 'care']);

    // Direct Send with optimal order ['rules', 'care', 'stock'] and moved: false MUST restart at Send 1
    player.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });
    expect(player.screen.sends).toBe(1);
    expect(player.screen.sentOrder).toEqual(['rules', 'care', 'stock']);
    expect(player.screen.sentLine).toBe(FIRST_SENT_LINE);
    expect(player.screen.fromCache).toBeNull();
    expect(player.screen.secondCodes).toBeNull();
    expect(player.screen.reply?.closing).toBeNull();
    expect(player.completed).toBe(false);

    // Now sending the same optimal order produces Send 2 cleanly
    player.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });
    expect(player.screen.sends).toBe(2);
    expect(player.screen.sentOrder).toEqual(['rules', 'care', 'stock']);
    expect(player.completed).toBe(true);
    expect(sortedIds(player.screen.fromCache)).toEqual(['care', 'rules', 'tools']);

    // partsOnScreen hides stale cache tags & secondCodes if draft.order differs from sentOrder even with moved: false
    const mismatchedParts = partsOnScreen(player.screen, {
      order: ['stock', 'rules', 'care'],
      moved: false,
    });
    expect(mismatchedParts.every((p) => p.tag === null)).toBe(true);
    expect(mismatchedParts.find((p) => p.id === 'stock')?.code).toBe('Roses: 41');

    // Direct Send at sends === 2 with a different order and moved: false restarts at Send 1 (does not 400)
    player.act({ type: 'send' }, { order: ['care', 'stock', 'rules'], moved: false });
    expect(player.screen.sends).toBe(1);
    expect(player.screen.sentOrder).toEqual(['care', 'stock', 'rules']);
    expect(player.screen.sentLine).toBe(FIRST_SENT_LINE);
    expect(player.screen.fromCache).toBeNull();
    expect(player.completed).toBe(false);

    // Reset clears sentOrder back to null
    player.act({ type: 'reset' });
    expect(player.screen.sentOrder).toBeNull();

    // 2. Real Lesson 5.1.1 asset direct RPC reproduction (lost Send 1 reply -> move to optimal -> Send)
    let surface = openRealOrderSurface();
    // Send 1 on opening order ['pitches', 'rules', 'prices']
    surface = runOrderRpc(
      surface,
      { type: 'send' },
      { order: ['pitches', 'rules', 'prices'], moved: false },
      0
    );
    const screenAfter1 = (surface.state.lab as { screen: OrderScreen }).screen;
    expect(screenAfter1.sends).toBe(1);
    expect(screenAfter1.sentOrder).toEqual(['pitches', 'rules', 'prices']);

    // Direct RPC with optimal order ['rules', 'prices', 'pitches'] and moved: false at actionCount 1
    surface = runOrderRpc(
      surface,
      { type: 'send' },
      { order: ['rules', 'prices', 'pitches'], moved: false },
      1
    );
    const screenAfterMismatch = (surface.state.lab as { screen: OrderScreen }).screen;
    expect(screenAfterMismatch.sends).toBe(1);
    expect(screenAfterMismatch.sentOrder).toEqual(['rules', 'prices', 'pitches']);
    expect(screenAfterMismatch.sentLine).toBe(REAL_FIRST_SENT_LINE);
    expect(screenAfterMismatch.fromCache).toBeNull();
    expect(screenAfterMismatch.secondCodes).toBeNull();
    expect(screenAfterMismatch.reply?.closing).toBeNull();
    expect(surface.state.completed).toBe(false);
  });

  it('falls back to screen.sentOrder after Send 1 and Send 2 on a non-opening order and preserves reply, cache tags, and secondCodes', () => {
    const nonOpeningOrder = ['rules', 'care', 'stock'];
    const player = createOrderPlayer();
    const s0 = player.screen;

    player.act({ type: 'send' }, { order: [...nonOpeningOrder], moved: false });
    const s1 = player.screen;
    expect(s1.sends).toBe(1);
    expect(s1.sentOrder).toEqual(nonOpeningOrder);

    player.act({ type: 'send' }, { order: [...nonOpeningOrder], moved: false });
    const s2 = player.screen;
    expect(s2.sends).toBe(2);
    expect(s2.sentOrder).toEqual(nonOpeningOrder);

    // Missing, null, empty, or invalid raw.order falls back to screen.sentOrder with moved: false
    for (const screen of [s1, s2]) {
      for (const raw of [
        {},
        null,
        undefined,
        { order: [] },
        { order: ['bogus'] },
        { order: ['tools', 'question', 'bogus'] },
      ]) {
        expect(cleanOrderDraft(screen, raw)).toEqual({
          order: nonOpeningOrder,
          moved: false,
        });
      }

      // Partial raw.order fills missing movable ids in screen.sentOrder order
      expect(cleanOrderDraft(screen, { order: ['rules'] })).toEqual({
        order: ['rules', 'care', 'stock'],
        moved: false,
      });
      expect(cleanOrderDraft(screen, { order: ['rules', 'bogus', 'rules'] })).toEqual({
        order: ['rules', 'care', 'stock'],
        moved: false,
      });
      expect(cleanOrderDraft(screen, { order: ['care'] })).toEqual({
        order: ['care', 'rules', 'stock'],
        moved: true,
      });
      expect(cleanOrderDraft(screen, { order: ['stock'] })).toEqual({
        order: ['stock', 'rules', 'care'],
        moved: true,
      });

      // Explicit moved: true is still preserved while filling order from sentOrder
      expect(cleanOrderDraft(screen, { moved: true })).toEqual({
        order: nonOpeningOrder,
        moved: true,
      });
    }

    // partsOnScreen keeps Send 2 order, cache tags, and secondCodes intact when draft is empty/invalid
    for (const rawDraft of [{}, null, { order: [] }, { order: ['bogus'] }] as unknown[]) {
      const parts = partsOnScreen(s2, rawDraft as OrderDraft);
      expect(parts.map((p) => p.id)).toEqual(['tools', 'rules', 'care', 'stock', 'question']);
      expect(parts.map((p) => p.tag)).toEqual(['cache', 'cache', 'cache', 'again', 'again']);
      expect(parts.find((p) => p.id === 'stock')?.code).toBe('Roses: 38');
      expect(parts.find((p) => p.id === 'question')?.code).toBe('How often do roses need water?');
    }

    // Tutor summary and learner draft merge keep reply, sentLine, closing, and cache tags intact
    const summaryAfterEmptyDraft = summarizeOrderForTutor({
      screen: s2,
      draft: {} as unknown as OrderDraft,
      completed: true,
    });
    expect(summaryAfterEmptyDraft.sent).toBe(SECOND_SENT_LINE);
    expect(summaryAfterEmptyDraft.closing).toBe(BEST_CLOSING);
    expect(JSON.stringify(summaryAfterEmptyDraft)).toContain('Read from cache');
    expect(JSON.stringify(summaryAfterEmptyDraft)).toContain('Read again');

    let surface = openOrderSurface();
    surface = runOrderRpc(surface, { type: 'send' }, { order: [...nonOpeningOrder] }, 0);
    // Empty labDraft on Send 2 RPC preserves sentOrder and completes Send 2 instead of restarting at Send 1
    surface = runOrderRpc(surface, { type: 'send' }, {}, 1);
    const screenAfterEmptyRpc = (surface.state.lab as { screen: OrderScreen }).screen;
    expect(screenAfterEmptyRpc.sends).toBe(2);
    expect(screenAfterEmptyRpc.sentOrder).toEqual(nonOpeningOrder);
    expect(surface.state.completed).toBe(true);

    const mergedAfterSend2 = applyLearnerDraftMerge(surface.publicSnapshot, { labDraft: {} });
    expect(extractSurfaceState(mergedAfterSend2).labDraft).toEqual({
      order: nonOpeningOrder,
      moved: false,
    });

    const recoveredTutorSummary = summarizeLabForTutor('request_lab', {
      ...surface.state,
      labDraft: {},
    });
    expect(recoveredTutorSummary.sent).toBe(SECOND_SENT_LINE);
    expect(recoveredTutorSummary.closing).toBe(BEST_CLOSING);
    expect(JSON.stringify(recoveredTutorSummary)).toContain('Read from cache');

    // Falls back to opening movableIds when sends === 0 (even if sentOrder were present) or when sentOrder is null/undefined
    const s0WithStaleSentOrder: OrderScreen = { ...s0, sentOrder: [...nonOpeningOrder] };
    expect(cleanOrderDraft(s0, {})).toEqual({ order: [...INITIAL_ORDER], moved: false });
    expect(cleanOrderDraft(s0WithStaleSentOrder, {})).toEqual({
      order: [...INITIAL_ORDER],
      moved: false,
    });
    expect(cleanOrderDraft(s0WithStaleSentOrder, { order: ['care'] })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: false,
    });

    const nullSentS2: OrderScreen = { ...s2, sentOrder: null };
    const missingSentS2: OrderScreen = { ...s2 };
    delete missingSentS2.sentOrder;
    for (const fallbackScreen of [nullSentS2, missingSentS2]) {
      expect(cleanOrderDraft(fallbackScreen, {})).toEqual({
        order: [...INITIAL_ORDER],
        moved: false,
      });
      expect(cleanOrderDraft(fallbackScreen, { order: ['care'] })).toEqual({
        order: ['care', 'stock', 'rules'],
        moved: false,
      });
    }

    // Partial or malformed screen.sentOrder fills remaining movableIds cleanly in opening order
    const partialSentS2: OrderScreen = { ...s2, sentOrder: ['tools', 'care', 'bogus', 'care'] };
    expect(cleanOrderDraft(partialSentS2, {})).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: false,
    });
  });

  it('strips unknown extra keys', () => {
    const { 2: s2 } = screensBySends();
    const cleaned = cleanOrderDraft(s2, {
      order: ['care', 'rules', 'stock'],
      moved: true,
      extra: 'remove-me',
      fromCache: ['tools'],
      sends: 0,
    });
    expect(Object.keys(cleaned).sort()).toEqual(['moved', 'order']);
    expect(cleaned).toEqual({ order: ['care', 'rules', 'stock'], moved: true });
  });
});

// ---------------------------------------------------------------------------
// 4. tutorSummary & summarizeLabForTutor
// ---------------------------------------------------------------------------

describe('summarizeOrderForTutor and summarizeLabForTutor (#170)', () => {
  const SAMPLE_IDS = ['tools', 'stock', 'rules', 'care', 'question'] as const;

  it('summarizes open, 1st Send, 2nd Send (non-best & best), and moved states in visible words without internal ids', () => {
    const player = createOrderPlayer();

    // 1. Open (sends: 0)
    const openSummary = summarizeOrderForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    const openJson = JSON.stringify(openSummary);
    expect(openJson.length).toBeLessThanOrEqual(3200);
    assertSummaryHasNoInternalIds(openSummary, SAMPLE_IDS);
    expectNamesInOrder(openJson, [
      'Tool definitions',
      'Plants in stock now',
      'Rules',
      'Care guide',
      "Customer's message",
    ]);
    expect(openJson).not.toContain('Read from cache');
    expect(openJson).not.toContain('Read again');
    expect(openJson).not.toContain(FIRST_SENT_LINE);
    expect(openJson).not.toContain(SECOND_SENT_LINE);
    expect(openJson).not.toContain('Roses: 38');

    // 2. After 1st Send (sends: 1)
    player.act({ type: 'send' }, { order: ['rules', 'stock', 'care'], moved: false });
    const firstSummary = summarizeOrderForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    const firstJson = JSON.stringify(firstSummary);
    expect(firstJson.length).toBeLessThanOrEqual(3200);
    assertSummaryHasNoInternalIds(firstSummary, SAMPLE_IDS);
    expectNamesInOrder(firstJson, [
      'Tool definitions',
      'Rules',
      'Plants in stock now',
      'Care guide',
      "Customer's message",
    ]);
    expect(firstJson).toContain('Claude read all five parts');
    expect(firstJson).not.toContain('Read from cache');
    expect(firstJson).not.toContain('Read again');
    expect(firstJson).not.toContain(SECOND_SENT_LINE);
    expect(firstJson).not.toContain('Roses: 38');

    // 3. After 2nd Send (sends: 2, non-best order)
    player.act({ type: 'send' }, { order: ['rules', 'stock', 'care'], moved: false });
    const secondNonBest = summarizeOrderForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    const secondNonBestJson = JSON.stringify(secondNonBest);
    expect(secondNonBestJson.length).toBeLessThanOrEqual(3200);
    assertSummaryHasNoInternalIds(secondNonBest, SAMPLE_IDS);
    expectNamesInOrder(secondNonBestJson, [
      'Tool definitions',
      'Rules',
      'Plants in stock now',
      'Care guide',
      "Customer's message",
    ]);
    expect(secondNonBestJson).toContain('Read from cache');
    expect(secondNonBestJson).toContain('Read again');
    expect(secondNonBestJson).toContain('The rules were reused.');
    expect(secondNonBestJson).not.toContain(BEST_CLOSING);

    // 4. After 2nd Send (sends: 2, best order with closing)
    const bestPlayer = createOrderPlayer();
    bestPlayer.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });
    bestPlayer.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });
    const secondBest = summarizeOrderForTutor({
      screen: bestPlayer.screen,
      draft: bestPlayer.draft,
      completed: true,
    });
    const secondBestJson = JSON.stringify(secondBest);
    expect(secondBestJson.length).toBeLessThanOrEqual(3200);
    assertSummaryHasNoInternalIds(secondBest, SAMPLE_IDS);
    expectNamesInOrder(secondBestJson, [
      'Tool definitions',
      'Rules',
      'Care guide',
      'Plants in stock now',
      "Customer's message",
    ]);
    expect(secondBestJson).toContain('Read from cache');
    expect(secondBestJson).toContain('Read again');
    expect(secondBestJson).toContain('The rules and the care guide were reused.');
    expect(secondBestJson).toContain(BEST_CLOSING);

    // 5. After moving when sends === 2 (moved: true) -> stale reply, tags, and closing are hidden
    const movedSummary = summarizeOrderForTutor({
      screen: bestPlayer.screen,
      draft: { order: ['care', 'stock', 'rules'], moved: true },
      completed: false,
    });
    const movedJson = JSON.stringify(movedSummary);
    expect(movedJson.length).toBeLessThanOrEqual(3200);
    assertSummaryHasNoInternalIds(movedSummary, SAMPLE_IDS);
    expectNamesInOrder(movedJson, [
      'Tool definitions',
      'Care guide',
      'Plants in stock now',
      'Rules',
      "Customer's message",
    ]);
    expect(movedJson).not.toContain('Read from cache');
    expect(movedJson).not.toContain('Read again');
    expect(movedJson).not.toContain(SECOND_SENT_LINE);
    expect(movedJson).not.toContain('The rules and the care guide were reused.');
    expect(movedJson).not.toContain(BEST_CLOSING);
    expect(movedJson).not.toContain('Roses: 38');
  });

  it('works through summarizeLabForTutor across full surface transitions and returns {} on unreadable state', () => {
    let surface = openOrderSurface();

    const open = summarizeLabForTutor('request_lab', surface.state);
    expect(open.completed).toBe(false);
    expect(JSON.stringify(open).length).toBeLessThanOrEqual(3200);
    assertSummaryHasNoInternalIds(open, SAMPLE_IDS);

    surface = runOrderRpc(surface, { type: 'send' }, { order: ['rules', 'care', 'stock'] }, 0);
    const afterOne = summarizeLabForTutor('request_lab', surface.state);
    expect(afterOne.completed).toBe(false);
    expect(JSON.stringify(afterOne)).toContain('Claude read all five parts');
    expect(JSON.stringify(afterOne).length).toBeLessThanOrEqual(3200);

    surface = runOrderRpc(surface, { type: 'send' }, { order: ['rules', 'care', 'stock'] }, 1);
    const afterTwo = summarizeLabForTutor('request_lab', surface.state);
    expect(afterTwo.completed).toBe(true);
    expect(JSON.stringify(afterTwo)).toContain('Read from cache');
    expect(JSON.stringify(afterTwo)).toContain('Read again');
    expect(JSON.stringify(afterTwo)).toContain(BEST_CLOSING);
    expect(JSON.stringify(afterTwo).length).toBeLessThanOrEqual(3200);
    assertSummaryHasNoInternalIds(afterTwo, SAMPLE_IDS);

    // Unreadable state returns empty object without throwing.
    expect(summarizeLabForTutor('request_lab', { broken: true })).toEqual({});
  });

  it('stays within 3,200 JSON characters on a maximal stress-test OrderScreen', () => {
    const partIds = [
      'p_one_id',
      'p_two_id',
      'p_three_id',
      'p_four_id',
      'p_five_id',
      'p_six_id',
      'p_seven_id',
    ] as const;

    const maxReplyCode = JSON.stringify({
      role: 'assistant',
      content: [{ type: 'text', text: 'R'.repeat(1940) }],
    });
    expect(maxReplyCode.length).toBeGreaterThanOrEqual(1990);
    expect(maxReplyCode.length).toBeLessThanOrEqual(2000);

    const maxScreen: OrderScreen = {
      goal: 'G'.repeat(400),
      intro: 'I'.repeat(400),
      parts: partIds.map((id, idx) => ({
        id,
        name: `Part ${idx + 1} ${'N'.repeat(150)}`.slice(0, 160),
        code: `Code ${idx + 1} ${'C'.repeat(70)}`.slice(0, 80),
        fixed: idx === 0 || idx === 5 || idx === 6,
      })),
      sends: 2,
      sentLine: 'S'.repeat(160),
      reply: {
        code: maxReplyCode,
        why: 'W'.repeat(400),
        closing: 'Z'.repeat(400),
      },
      secondCodes: {
        p_five_id: '2'.repeat(80),
        p_seven_id: '3'.repeat(80),
      },
      fromCache: ['p_one_id', 'p_two_id', 'p_three_id', 'p_four_id'],
    };

    const maxDraft: OrderDraft = {
      order: ['p_two_id', 'p_three_id', 'p_four_id', 'p_five_id'],
      moved: false,
    };

    const summary = summarizeOrderForTutor({
      screen: maxScreen,
      draft: maxDraft,
      completed: true,
    });
    const json = JSON.stringify(summary);
    expect(json.length).toBeLessThanOrEqual(3200);
    for (const id of partIds) {
      expect(json).not.toContain(id);
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Production QA dryRun & orderForm.dryRun
// ---------------------------------------------------------------------------

describe('runWidgetAssetQaDryRun and orderForm.dryRun (#170)', () => {
  it('passes runWidgetAssetQaDryRun on the frozen sample and plays all 6 permutations plus reset', () => {
    const sample = getOrderSample();
    const qa = runWidgetAssetQaDryRun(sample);

    expect(qa.ok).toBe(true);
    expect(qa.errors).toEqual([]);
    expect(qa.assetId).toBe('asset_ll_frozen_lab_order');
    expect(qa.widgetKind).toBe('request_lab');
    expect(qa.rpcExecuted.length).toBeGreaterThanOrEqual(6);
    for (const entry of qa.rpcExecuted) {
      expect(entry.startsWith('runRequestLab:')).toBe(true);
    }

    // Verify directly with a spy wrapper that dryRun executes all 6 permutations and a reset.
    const completedOrders = new Set<string>();
    let resetCalls = 0;

    const spyPlay = (): OrderPlayer => {
      const real = createOrderPlayer();
      return {
        get screen() {
          return real.screen;
        },
        get draft() {
          return real.draft;
        },
        get completed() {
          return real.completed;
        },
        act(action, draft) {
          if (action.type === 'reset') {
            resetCalls += 1;
          }
          real.act(action, draft);
          if (action.type === 'send' && real.screen.sends === 2) {
            completedOrders.add(real.draft.order.join('+'));
          }
        },
      };
    };

    const dry = orderForm.dryRun(sample.lab, spyPlay);
    expect(dry.problems).toEqual([]);
    expect(dry.played.length).toBeGreaterThanOrEqual(6);
    expect(completedOrders).toEqual(
      new Set(EXPECTED_PERMUTATIONS.map((row) => row.order.join('+')))
    );
    expect(resetCalls).toBeGreaterThanOrEqual(1);
  });

  it('reports problems when a mocked player returns wrong fromCache or fails to reject a 3rd Send', () => {
    const sample = getOrderSample();

    // Fault 1: mocked player returns wrong fromCache on Send 2.
    const wrongCachePlay = (): OrderPlayer => {
      const real = createOrderPlayer();
      return {
        get screen() {
          const s = real.screen;
          return s.fromCache === null ? s : { ...s, fromCache: [] };
        },
        get draft() {
          return real.draft;
        },
        get completed() {
          return real.completed;
        },
        act(action, draft) {
          real.act(action, draft);
        },
      };
    };
    const wrongCacheRes = orderForm.dryRun(sample.lab, wrongCachePlay);
    expect(wrongCacheRes.problems.length).toBeGreaterThan(0);

    // Fault 2: mocked player silently accepts a 3rd Send instead of rejecting it.
    const swallowThirdSendPlay = (): OrderPlayer => {
      const real = createOrderPlayer();
      return {
        get screen() {
          return real.screen;
        },
        get draft() {
          return real.draft;
        },
        get completed() {
          return real.completed;
        },
        act(action, draft) {
          const isMoved = draft?.moved ?? real.draft.moved;
          if (action.type === 'send' && real.screen.sends === 2 && !isMoved) {
            return;
          }
          real.act(action, draft);
        },
      };
    };
    const thirdSendRes = orderForm.dryRun(sample.lab, swallowThirdSendPlay);
    expect(thirdSendRes.problems.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 6. OrderView static SSR render checks
// ---------------------------------------------------------------------------

describe('OrderView static SSR rendering (#170)', () => {
  it('renders nothing when surface state is absent', () => {
    const context = makeOrderComponentContext(new DataModel({}));
    const html = renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        { value: TEST_CALLBACKS },
        React.createElement(OrderView, { context })
      )
    );
    expect(html).toBe('');
  });

  it('renders initial open state with 5 parts, movable Up/Down bounds, enabled Send, no reply/tags, and JSON-only highlighting on tools', () => {
    const player = createOrderPlayer();
    const html = renderOrderView({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });

    expect(html).toContain('data-testid="request-lab-widget"');
    expect(html).not.toMatch(/Request Lab|What-if Lab/);
    expect(html).not.toContain('data-testid="lab-size-line"');

    // Goal & intro
    expect(html).toContain('data-testid="lab-goal"');
    expect(html).toContain('Answer two customers, with as little as possible read again.');
    expect(html).toContain(
      'Prompt caching is switched on. Your program marks the end of each of the first four parts for it.'
    );

    // 5 parts in exact initial order
    expect(extractPartOrder(html)).toEqual(['tools', 'stock', 'rules', 'care', 'question']);

    // Fixed parts have no Up/Down controls
    const toolsSlice = extractPartSlice(html, 'tools');
    const questionSlice = extractPartSlice(html, 'question');
    expect(toolsSlice).not.toContain('lab-move-up');
    expect(toolsSlice).not.toContain('lab-move-down');
    expect(questionSlice).not.toContain('lab-move-up');
    expect(questionSlice).not.toContain('lab-move-down');

    // Movable parts: first has Up disabled, middle has both enabled, last has Down disabled
    const stockSlice = extractPartSlice(html, 'stock');
    expect(extractButtonTag(stockSlice, 'lab-move-up')).toContain('disabled=""');
    expect(extractButtonTag(stockSlice, 'lab-move-down')).not.toContain('disabled=');

    const rulesSlice = extractPartSlice(html, 'rules');
    expect(extractButtonTag(rulesSlice, 'lab-move-up')).not.toContain('disabled=');
    expect(extractButtonTag(rulesSlice, 'lab-move-down')).not.toContain('disabled=');

    const careSlice = extractPartSlice(html, 'care');
    expect(extractButtonTag(careSlice, 'lab-move-up')).not.toContain('disabled=');
    expect(extractButtonTag(careSlice, 'lab-move-down')).toContain('disabled=""');

    // Send enabled; no reply, Ask button, or cache tags yet
    const sendBtn = extractButtonTag(html, 'lab-act-button');
    expect(sendBtn).not.toContain('disabled=');
    expect(html).toContain('Send to Claude');
    expect(html).toContain('data-testid="lab-reset-button"');
    expect(html).not.toContain('data-testid="lab-claude-replies"');
    expect(html).not.toContain('Example reply');
    expect(html).not.toContain('data-testid="lab-ask-button"');
    expect(html).not.toContain('Read from cache');
    expect(html).not.toContain('Read again');
    expect(html).not.toContain(FIRST_SENT_LINE);
    expect(html).not.toContain('Roses: 38');

    // tools JSON is highlighted; plain-text parts have zero syntax-highlight spans
    const toolsCode = extractCodeInnerHtml(toolsSlice);
    expect(toolsCode).toContain('text-code-key');
    expect(toolsCode).toContain('text-code-string');

    for (const plainId of ['stock', 'rules', 'care', 'question'] as const) {
      const codeHtml = extractCodeInnerHtml(extractPartSlice(html, plainId));
      expect(codeHtml, `${plainId} should render as plain text without syntax spans`).not.toContain(
        '<span'
      );
    }
    expect(extractCodeInnerHtml(stockSlice)).toBe('Roses: 41');
    expect(extractCodeInnerHtml(questionSlice)).toBe('Do you have roses?');
  });

  it('renders cache tags, second-request codes, disabled Send, reply, and closing text after 2nd Send', () => {
    // Mixed order: [rules, stock, care]
    const mixed = createOrderPlayer();
    mixed.act({ type: 'send' }, { order: ['rules', 'stock', 'care'], moved: false });
    mixed.act({ type: 'send' }, { order: ['rules', 'stock', 'care'], moved: false });

    const mixedHtml = renderOrderView({
      screen: mixed.screen,
      draft: mixed.draft,
      completed: mixed.completed,
      actionCount: 2,
    });

    expect(extractPartOrder(mixedHtml)).toEqual(['tools', 'rules', 'stock', 'care', 'question']);
    expect(extractPartSlice(mixedHtml, 'tools')).toContain('Read from cache');
    expect(extractPartSlice(mixedHtml, 'tools')).not.toContain('Read again');
    expect(extractPartSlice(mixedHtml, 'rules')).toContain('Read from cache');
    expect(extractPartSlice(mixedHtml, 'rules')).not.toContain('Read again');
    expect(extractPartSlice(mixedHtml, 'stock')).toContain('Read again');
    expect(extractPartSlice(mixedHtml, 'stock')).not.toContain('Read from cache');
    expect(extractPartSlice(mixedHtml, 'care')).toContain('Read again');
    expect(extractPartSlice(mixedHtml, 'question')).toContain('Read again');

    expect(extractCodeInnerHtml(extractPartSlice(mixedHtml, 'stock'))).toBe('Roses: 38');
    expect(extractCodeInnerHtml(extractPartSlice(mixedHtml, 'question'))).toBe(
      'How often do roses need water?'
    );
    expect(extractButtonTag(mixedHtml, 'lab-act-button')).toContain('disabled=""');
    expect(mixedHtml).toContain(SECOND_SENT_LINE);
    expect(mixedHtml).toContain('data-testid="lab-claude-replies"');
    expect(mixedHtml).toContain('Example reply');
    expect(mixedHtml).toContain('Water them twice a week.');
    expect(mixedHtml).toContain('data-testid="lab-ask-button"');
    expect(mixedHtml).toContain('Ask about this');
    expect(mixedHtml).not.toContain(BEST_CLOSING);

    // Best order: [rules, care, stock] shows closing sentences
    const best = createOrderPlayer();
    best.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });
    best.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });

    const bestHtml = renderOrderView({
      screen: best.screen,
      draft: best.draft,
      completed: best.completed,
      actionCount: 2,
    });

    expect(extractPartOrder(bestHtml)).toEqual(['tools', 'rules', 'care', 'stock', 'question']);
    expect(extractPartSlice(bestHtml, 'tools')).toContain('Read from cache');
    expect(extractPartSlice(bestHtml, 'rules')).toContain('Read from cache');
    expect(extractPartSlice(bestHtml, 'care')).toContain('Read from cache');
    expect(extractPartSlice(bestHtml, 'stock')).toContain('Read again');
    expect(extractPartSlice(bestHtml, 'question')).toContain('Read again');
    expect(extractButtonTag(bestHtml, 'lab-act-button')).toContain('disabled=""');
    expect(bestHtml).toContain('Example reply');
    expect(bestHtml).toContain('Ask about this');
    expect(bestHtml).toContain(BEST_CLOSING);
  });

  it('hides tags and reply, restores Roses: 41, re-enables Send, and keeps plain-text formatting when moved: true after 2nd Send', () => {
    const player = createOrderPlayer();
    player.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });
    player.act({ type: 'send' }, { order: ['rules', 'care', 'stock'], moved: false });

    const movedHtml = renderOrderView({
      screen: player.screen,
      draft: { order: ['care', 'stock', 'rules'], moved: true },
      completed: player.completed,
      actionCount: 2,
    });

    expect(extractPartOrder(movedHtml)).toEqual(['tools', 'care', 'stock', 'rules', 'question']);

    // Tags, reply, sentLine, closing, and Ask button are all hidden
    expect(movedHtml).not.toContain('Read from cache');
    expect(movedHtml).not.toContain('Read again');
    expect(movedHtml).not.toContain('data-testid="lab-claude-replies"');
    expect(movedHtml).not.toContain('Example reply');
    expect(movedHtml).not.toContain('data-testid="lab-ask-button"');
    expect(movedHtml).not.toContain(SECOND_SENT_LINE);
    expect(movedHtml).not.toContain(BEST_CLOSING);
    expect(movedHtml).not.toContain('Roses: 38');

    // First-request text is restored and Send to Claude is re-enabled
    const stockSlice = extractPartSlice(movedHtml, 'stock');
    const questionSlice = extractPartSlice(movedHtml, 'question');
    expect(extractCodeInnerHtml(stockSlice)).toBe('Roses: 41');
    expect(extractCodeInnerHtml(questionSlice)).toBe('Do you have roses?');
    expect(extractButtonTag(movedHtml, 'lab-act-button')).not.toContain('disabled=');

    // Highlighting still applies only to JSON tools, never to plain-text parts
    const toolsCode = extractCodeInnerHtml(extractPartSlice(movedHtml, 'tools'));
    expect(toolsCode).toContain('text-code-key');
    expect(toolsCode).toContain('text-code-string');
    for (const plainId of ['care', 'stock', 'rules', 'question'] as const) {
      expect(extractCodeInnerHtml(extractPartSlice(movedHtml, plainId))).not.toContain('<span');
    }

    // Move button boundaries follow the new order: care is first movable, rules is last movable
    expect(extractButtonTag(extractPartSlice(movedHtml, 'care'), 'lab-move-up')).toContain(
      'disabled=""'
    );
    expect(extractButtonTag(extractPartSlice(movedHtml, 'care'), 'lab-move-down')).not.toContain(
      'disabled='
    );
    expect(extractButtonTag(extractPartSlice(movedHtml, 'rules'), 'lab-move-up')).not.toContain(
      'disabled='
    );
    expect(extractButtonTag(extractPartSlice(movedHtml, 'rules'), 'lab-move-down')).toContain(
      'disabled=""'
    );
  });
});

// ---------------------------------------------------------------------------
// 7. Real Lesson 5.1.1 Step 4 asset (asset_d5_t1_l1_cache_request)
// ---------------------------------------------------------------------------

const REAL_GOAL = 'Answer two guests, with as little as possible read again.';
const REAL_INTRO =
  'Prompt caching is switched on. Your program marks the end of each of the first four parts for it.';
const REAL_INITIAL_ORDER = ['pitches', 'rules', 'prices'] as const;
const REAL_PART_IDS = ['tools', 'pitches', 'rules', 'prices', 'message'] as const;
const REAL_PART_NAMES: Record<(typeof REAL_PART_IDS)[number], string> = {
  tools: 'Tool definitions',
  pitches: 'Free pitches now',
  rules: 'Rules',
  prices: 'Price list',
  message: "Guest's message",
};
const REAL_FIRST_SENT_LINE = 'First guest, 14:02';
const REAL_SECOND_SENT_LINE = 'Second guest, 14:04';
const REAL_FIRST_WHY = 'Claude read all five parts. The next request can reuse the start.';
const REAL_CLOSING = 'What never changes goes first. What changes with each request goes last.';

/**
 * Hand-derived expectations for all 6 permutations of `[pitches, rules, prices]` in Lesson 5.1.1
 * Step 4 from ticket #170 and official prompt-caching rules (never copied from YAML `results`).
 */
const REAL_EXPECTED_PERMUTATIONS: ReadonlyArray<{
  order: [string, string, string];
  fromCache: readonly string[];
  completed: boolean;
  closing: string | null;
  screenOrder: readonly [string, string, string, string, string];
  tags: readonly [
    'cache' | 'again',
    'cache' | 'again',
    'cache' | 'again',
    'cache' | 'again',
    'cache' | 'again',
  ];
  whyPatterns: readonly RegExp[];
}> = [
  {
    order: ['pitches', 'rules', 'prices'],
    fromCache: ['tools'],
    completed: false,
    closing: null,
    screenOrder: ['tools', 'pitches', 'rules', 'prices', 'message'],
    tags: ['cache', 'again', 'again', 'again', 'again'],
    whyPatterns: [/tool definitions/i, /reused/i, /pitches/i, /23/, /22/, /read[\s\S]*again/i],
  },
  {
    order: ['pitches', 'prices', 'rules'],
    fromCache: ['tools'],
    completed: false,
    closing: null,
    screenOrder: ['tools', 'pitches', 'prices', 'rules', 'message'],
    tags: ['cache', 'again', 'again', 'again', 'again'],
    whyPatterns: [/tool definitions/i, /reused/i, /pitches/i, /23/, /22/, /read[\s\S]*again/i],
  },
  {
    order: ['rules', 'pitches', 'prices'],
    fromCache: ['tools', 'rules'],
    completed: false,
    closing: null,
    screenOrder: ['tools', 'rules', 'pitches', 'prices', 'message'],
    tags: ['cache', 'cache', 'again', 'again', 'again'],
    whyPatterns: [/rules/i, /reused/i, /price list/i, /read[\s\S]*again/i],
  },
  {
    order: ['prices', 'pitches', 'rules'],
    fromCache: ['tools', 'prices'],
    completed: false,
    closing: null,
    screenOrder: ['tools', 'prices', 'pitches', 'rules', 'message'],
    tags: ['cache', 'cache', 'again', 'again', 'again'],
    whyPatterns: [/price list/i, /reused/i, /rules/i, /read[\s\S]*again/i],
  },
  {
    order: ['rules', 'prices', 'pitches'],
    fromCache: ['tools', 'rules', 'prices'],
    completed: true,
    closing: REAL_CLOSING,
    screenOrder: ['tools', 'rules', 'prices', 'pitches', 'message'],
    tags: ['cache', 'cache', 'cache', 'again', 'again'],
    whyPatterns: [/rules/i, /price list/i, /reused/i, /read[\s\S]*again/i],
  },
  {
    order: ['prices', 'rules', 'pitches'],
    fromCache: ['tools', 'rules', 'prices'],
    completed: true,
    closing: REAL_CLOSING,
    screenOrder: ['tools', 'prices', 'rules', 'pitches', 'message'],
    tags: ['cache', 'cache', 'cache', 'again', 'again'],
    whyPatterns: [/rules/i, /price list/i, /reused/i, /read[\s\S]*again/i],
  },
];

function getRealOrderAsset() {
  const asset = readLabAsset('asset_d5_t1_l1_cache_request');
  if (asset.widget_kind !== 'request_lab') {
    throw new Error('Expected request_lab asset for Lesson 5.1.1 Step 4');
  }
  const { lab } = asset;
  if (lab.form !== 'order') {
    throw new Error('Expected order Request Lab asset for Lesson 5.1.1 Step 4');
  }
  return { ...asset, lab };
}

function createRealOrderPlayer(): OrderPlayer {
  return createLabPlayer(getRealOrderAsset()) as unknown as OrderPlayer;
}

function openRealOrderSurface(): ProductionSurfaceRowInternal {
  const asset = getRealOrderAsset();
  const compiled = compileLabSurface({
    kind: 'request_lab',
    assetId: asset.asset_id,
    title: asset.title,
    lab: asset.lab,
  });
  return {
    sessionId: 'test_real_order_session',
    surfaceId: compiled.surfaceId,
    placement: 'stage',
    widgetKind: 'request_lab',
    title: compiled.title,
    revision: 1,
    publicSnapshot: compiled.createSurfaceMessage,
    state: extractSurfaceState(compiled.createSurfaceMessage),
    serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
    isActiveStageTab: true,
    displayOrder: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function parseAssistantReplyText(replyCode: string): string {
  const parsed = JSON.parse(replyCode) as {
    role?: unknown;
    content?: Array<{ type?: unknown; text?: unknown }>;
  };
  expect(parsed.role).toBe('assistant');
  expect(Array.isArray(parsed.content)).toBe(true);
  expect(parsed.content!.length).toBeGreaterThan(0);
  const firstBlock = parsed.content![0];
  expect(firstBlock.type).toBe('text');
  expect(typeof firstBlock.text).toBe('string');
  return firstBlock.text as string;
}

describe('Lesson 5.1.1 Step 4 real asset (asset_d5_t1_l1_cache_request) — table test & invariants (#170)', () => {
  it('opens with the 5 authored parts, Free pitches now above Rules, and zero secret leaks', () => {
    const asset = getRealOrderAsset();
    const compiled = compileLabSurface({
      kind: 'request_lab',
      assetId: asset.asset_id,
      title: asset.title,
      lab: asset.lab,
    });
    const publicJson = JSON.stringify(compiled.createSurfaceMessage);

    expect(compiled.serverSecrets).toEqual({ lab: asset.lab });
    expect(publicJson).not.toContain('What never changes goes first.');
    expect(publicJson).not.toContain(REAL_SECOND_SENT_LINE);
    expect(publicJson).not.toContain('Free pitches tonight: 22');
    for (const row of asset.lab.results) {
      expect(publicJson).not.toContain(row.why);
    }

    const player = createRealOrderPlayer();
    expect(player.screen.goal).toBe(REAL_GOAL);
    expect(player.screen.intro).toBe(REAL_INTRO);
    expect(player.screen.parts).toHaveLength(5);
    expect(player.screen.parts.map((p) => p.id)).toEqual([...REAL_PART_IDS]);
    expect(player.screen.parts.map((p) => p.name)).toEqual(
      REAL_PART_IDS.map((id) => REAL_PART_NAMES[id])
    );
    expect(player.screen.parts[0]).toMatchObject({
      id: 'tools',
      name: 'Tool definitions',
      fixed: true,
    });
    expect(player.screen.parts[0].code).toMatch(/^\s*\{.*"name"/);
    expect(player.screen.parts[4]).toMatchObject({
      id: 'message',
      name: "Guest's message",
      fixed: true,
    });
    expect(player.screen.parts.slice(1, 4).every((p) => !p.fixed)).toBe(true);
    expect(player.draft.order.indexOf('pitches')).toBeLessThan(player.draft.order.indexOf('rules'));
    expect(player.draft).toEqual({ order: [...REAL_INITIAL_ORDER], moved: false });

    const pitchesOpen = player.screen.parts.find((p) => p.id === 'pitches')!;
    expect(pitchesOpen.code).toContain('23');
    expect(pitchesOpen.code).not.toContain('22');

    expect(player.screen.sends).toBe(0);
    expect(player.screen.sentLine).toBeNull();
    expect(player.screen.reply).toBeNull();
    expect(player.screen.secondCodes).toBeNull();
    expect(player.screen.fromCache).toBeNull();
    expect(player.completed).toBe(false);

    const openScreenJson = JSON.stringify(player.screen);
    expect(openScreenJson).not.toContain('What never changes goes first.');
    expect(openScreenJson).not.toContain(REAL_SECOND_SENT_LINE);
    expect(openScreenJson).not.toContain('Free pitches tonight: 22');
    for (const row of asset.lab.results) {
      expect(openScreenJson).not.toContain(row.why);
    }

    const openParts = partsOnScreen(player.screen, player.draft);
    expect(openParts.map((p) => p.id)).toEqual([...REAL_PART_IDS]);
    expect(openParts.every((p) => p.tag === null)).toBe(true);
  });

  it.each(REAL_EXPECTED_PERMUTATIONS)(
    'plays open -> 1st Send -> 2nd Send for real order $order',
    (expected) => {
      const player = createRealOrderPlayer();
      const openingCodes = Object.fromEntries(player.screen.parts.map((p) => [p.id, p.code]));

      // --- 1st Send ---
      player.act({ type: 'send' }, { order: [...expected.order], moved: false });

      expect(player.screen.sends).toBe(1);
      expect(player.screen.sentLine).toBe(REAL_FIRST_SENT_LINE);
      expect(player.screen.reply).not.toBeNull();
      const firstReplyText = parseAssistantReplyText(player.screen.reply!.code);
      expect(firstReplyText).toContain('23');
      expect(player.screen.reply!.why).toBe(REAL_FIRST_WHY);
      expect(player.screen.reply!.closing).toBeNull();
      expect(player.screen.fromCache).toBeNull();
      expect(player.screen.secondCodes).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft).toEqual({ order: [...expected.order], moved: false });

      const firstScreenJson = JSON.stringify(player.screen);
      expect(firstScreenJson).not.toContain(REAL_SECOND_SENT_LINE);
      expect(firstScreenJson).not.toContain('Free pitches tonight: 22');
      expect(firstScreenJson).not.toContain('What never changes goes first.');

      const firstParts = partsOnScreen(player.screen, player.draft);
      expect(firstParts.map((p) => p.id)).toEqual([...expected.screenOrder]);
      expect(firstParts.find((p) => p.id === 'pitches')?.code).toContain('23');
      expect(firstParts.find((p) => p.id === 'pitches')?.code).not.toContain('22');
      expect(firstParts.every((p) => p.tag === null)).toBe(true);

      // --- 2nd Send ---
      player.act({ type: 'send' }, { order: [...expected.order], moved: false });

      expect(player.screen.sends).toBe(2);
      expect(player.screen.sentLine).toBe(REAL_SECOND_SENT_LINE);
      expect(player.screen.reply).not.toBeNull();
      const secondReplyText = parseAssistantReplyText(player.screen.reply!.code);
      expect(secondReplyText).toContain('22');
      expect(secondReplyText).toContain('$32');
      for (const pattern of expected.whyPatterns) {
        expect(player.screen.reply!.why).toMatch(pattern);
      }
      expect(player.screen.reply!.closing).toBe(expected.closing);

      expect(player.screen.secondCodes).not.toBeNull();
      expect(Object.keys(player.screen.secondCodes!).sort()).toEqual(['message', 'pitches']);
      expect(player.screen.secondCodes!.pitches).toContain('22');
      expect(player.screen.secondCodes!.message).not.toBe(openingCodes.message);
      expect(Object.hasOwn(player.screen.secondCodes!, 'tools')).toBe(false);
      expect(Object.hasOwn(player.screen.secondCodes!, 'rules')).toBe(false);
      expect(Object.hasOwn(player.screen.secondCodes!, 'prices')).toBe(false);

      expect(player.screen.fromCache).not.toBeNull();
      expect(sortedIds(player.screen.fromCache)).toEqual(sortedIds(expected.fromCache));
      expect(player.completed).toBe(expected.completed);
      expect(player.draft).toEqual({ order: [...expected.order], moved: false });

      const secondParts = partsOnScreen(player.screen, player.draft);
      expect(secondParts.map((p) => p.id)).toEqual([...expected.screenOrder]);
      expect(secondParts[0]).toMatchObject({ id: 'tools', fixed: true });
      expect(secondParts[4]).toMatchObject({ id: 'message', fixed: true });
      expect(secondParts.map((p) => p.tag)).toEqual([...expected.tags]);
      expect(secondParts.find((p) => p.id === 'pitches')?.code).toBe(
        player.screen.secondCodes!.pitches
      );
      expect(secondParts.find((p) => p.id === 'message')?.code).toBe(
        player.screen.secondCodes!.message
      );
      expect(secondParts.find((p) => p.id === 'tools')?.code).toBe(openingCodes.tools);
      expect(secondParts.find((p) => p.id === 'rules')?.code).toBe(openingCodes.rules);
      expect(secondParts.find((p) => p.id === 'prices')?.code).toBe(openingCodes.prices);
    }
  );
});

describe('Lesson 5.1.1 Step 4 real asset — edge cases, tutor summary, QA dryRun & SSR (#170)', () => {
  it('rejects a 3rd Send without moving (RpcValidationError 400)', () => {
    for (const order of [
      ['pitches', 'rules', 'prices'],
      ['rules', 'prices', 'pitches'],
    ] as const) {
      const player = createRealOrderPlayer();
      player.act({ type: 'send' }, { order: [...order], moved: false });
      player.act({ type: 'send' }, { order: [...order], moved: false });
      expect(player.screen.sends).toBe(2);

      let caught: unknown = null;
      try {
        player.act({ type: 'send' }, { order: [...order], moved: false });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(RpcValidationError);
      expect((caught as RpcValidationError).statusCode).toBe(400);
    }
  });

  it('restarts cleanly at Send 1 on move after Send 1, move after Send 2, and move-and-move-back', () => {
    // Move after Send 1
    const afterOne = createRealOrderPlayer();
    afterOne.act({ type: 'send' }, { order: ['pitches', 'rules', 'prices'], moved: false });
    expect(afterOne.screen.sends).toBe(1);
    afterOne.act({ type: 'send' }, { order: ['rules', 'pitches', 'prices'], moved: true });
    expect(afterOne.screen.sends).toBe(1);
    expect(afterOne.screen.sentLine).toBe(REAL_FIRST_SENT_LINE);
    expect(afterOne.screen.fromCache).toBeNull();
    expect(afterOne.screen.secondCodes).toBeNull();
    expect(afterOne.completed).toBe(false);
    expect(afterOne.draft).toEqual({ order: ['rules', 'pitches', 'prices'], moved: false });

    // Move after Send 2 (from optimal completed: true)
    const afterTwo = createRealOrderPlayer();
    afterTwo.act({ type: 'send' }, { order: ['rules', 'prices', 'pitches'], moved: false });
    afterTwo.act({ type: 'send' }, { order: ['rules', 'prices', 'pitches'], moved: false });
    expect(afterTwo.screen.sends).toBe(2);
    expect(afterTwo.completed).toBe(true);

    const movedParts = partsOnScreen(afterTwo.screen, {
      order: ['prices', 'pitches', 'rules'],
      moved: true,
    });
    expect(movedParts.find((p) => p.id === 'pitches')?.code).toContain('23');
    expect(movedParts.every((p) => p.tag === null)).toBe(true);

    afterTwo.act({ type: 'send' }, { order: ['prices', 'pitches', 'rules'], moved: true });
    expect(afterTwo.screen.sends).toBe(1);
    expect(afterTwo.screen.sentLine).toBe(REAL_FIRST_SENT_LINE);
    expect(afterTwo.screen.fromCache).toBeNull();
    expect(afterTwo.screen.secondCodes).toBeNull();
    expect(afterTwo.completed).toBe(false);
    expect(afterTwo.draft).toEqual({ order: ['prices', 'pitches', 'rules'], moved: false });

    // Move-and-move-back to the exact same order (moved: true) still restarts at Send 1
    const moveBack = createRealOrderPlayer();
    moveBack.act({ type: 'send' }, { order: ['pitches', 'rules', 'prices'], moved: false });
    moveBack.act({ type: 'send' }, { order: ['pitches', 'rules', 'prices'], moved: false });
    expect(moveBack.screen.sends).toBe(2);

    moveBack.act({ type: 'send' }, { order: ['pitches', 'rules', 'prices'], moved: true });
    expect(moveBack.screen.sends).toBe(1);
    expect(moveBack.screen.sentLine).toBe(REAL_FIRST_SENT_LINE);
    expect(moveBack.screen.fromCache).toBeNull();
    expect(moveBack.screen.secondCodes).toBeNull();
    expect(moveBack.completed).toBe(false);
    expect(moveBack.draft).toEqual({ order: ['pitches', 'rules', 'prices'], moved: false });
  });

  it('resets cleanly from Send 1 and from optimal Send 2 back to [pitches, rules, prices]', () => {
    const fromOne = createRealOrderPlayer();
    fromOne.act({ type: 'send' }, { order: ['prices', 'rules', 'pitches'], moved: false });
    expect(fromOne.screen.sends).toBe(1);
    fromOne.act({ type: 'reset' });
    expect(fromOne.screen.sends).toBe(0);
    expect(fromOne.screen.sentLine).toBeNull();
    expect(fromOne.screen.reply).toBeNull();
    expect(fromOne.screen.fromCache).toBeNull();
    expect(fromOne.screen.secondCodes).toBeNull();
    expect(fromOne.completed).toBe(false);
    expect(fromOne.draft).toEqual({ order: [...REAL_INITIAL_ORDER], moved: false });

    const fromOptimal = createRealOrderPlayer();
    fromOptimal.act({ type: 'send' }, { order: ['rules', 'prices', 'pitches'], moved: false });
    fromOptimal.act({ type: 'send' }, { order: ['rules', 'prices', 'pitches'], moved: false });
    expect(fromOptimal.screen.sends).toBe(2);
    expect(fromOptimal.completed).toBe(true);
    fromOptimal.act({ type: 'reset' });
    expect(fromOptimal.screen.sends).toBe(0);
    expect(fromOptimal.screen.sentLine).toBeNull();
    expect(fromOptimal.screen.reply).toBeNull();
    expect(fromOptimal.screen.fromCache).toBeNull();
    expect(fromOptimal.screen.secondCodes).toBeNull();
    expect(fromOptimal.completed).toBe(false);
    expect(fromOptimal.draft).toEqual({ order: [...REAL_INITIAL_ORDER], moved: false });
  });

  it('summarizes open, Send 1, Send 2 split, Send 2 optimal, and moved states for Tutor without internal IDs', () => {
    const player = createRealOrderPlayer();

    // 1. Open
    const openSummary = summarizeOrderForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    const openJson = JSON.stringify(openSummary);
    expect(openJson.length).toBeLessThanOrEqual(3200);
    expect(Object.keys(openSummary).sort()).toEqual(['goal', 'parts', 'status']);
    assertSummaryHasNoInternalIds(openSummary, REAL_PART_IDS);
    expectNamesInOrder(openJson, [
      'Tool definitions',
      'Free pitches now',
      'Rules',
      'Price list',
      "Guest's message",
    ]);
    expect(openJson).not.toContain('Read from cache');
    expect(openJson).not.toContain('Read again');
    expect(openJson).not.toContain(REAL_FIRST_SENT_LINE);
    expect(openJson).not.toContain('Free pitches tonight: 22');

    // 2. Send 1 ([rules, pitches, prices])
    player.act({ type: 'send' }, { order: ['rules', 'pitches', 'prices'], moved: false });
    const firstSummary = summarizeOrderForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    const firstJson = JSON.stringify(firstSummary);
    expect(firstJson.length).toBeLessThanOrEqual(3200);
    expect(Object.keys(firstSummary).sort()).toEqual([
      'goal',
      'parts',
      'reply',
      'sent',
      'status',
      'why',
    ]);
    assertSummaryHasNoInternalIds(firstSummary, REAL_PART_IDS);
    expect(firstSummary.sent).toBe(REAL_FIRST_SENT_LINE);
    expect(firstSummary.why).toBe(REAL_FIRST_WHY);
    expect(firstSummary.closing).toBeUndefined();
    expectNamesInOrder(firstJson, [
      'Tool definitions',
      'Rules',
      'Free pitches now',
      'Price list',
      "Guest's message",
    ]);
    expect(firstJson).not.toContain('Read from cache');
    expect(firstJson).not.toContain('Read again');

    // 3. Send 2 split ([rules, pitches, prices])
    player.act({ type: 'send' }, { order: ['rules', 'pitches', 'prices'], moved: false });
    const splitSummary = summarizeOrderForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    const splitJson = JSON.stringify(splitSummary);
    expect(splitJson.length).toBeLessThanOrEqual(3200);
    expect(Object.keys(splitSummary).sort()).toEqual([
      'goal',
      'parts',
      'reply',
      'sent',
      'status',
      'why',
    ]);
    assertSummaryHasNoInternalIds(splitSummary, REAL_PART_IDS);
    expect(splitSummary.sent).toBe(REAL_SECOND_SENT_LINE);
    expect(splitSummary.closing).toBeUndefined();
    expect(
      (splitSummary.parts as Array<{ name: string; cache?: string }>).map((p) => [p.name, p.cache])
    ).toEqual([
      ['Tool definitions', 'Read from cache'],
      ['Rules', 'Read from cache'],
      ['Free pitches now', 'Read again'],
      ['Price list', 'Read again'],
      ["Guest's message", 'Read again'],
    ]);

    // 4. Send 2 optimal ([rules, prices, pitches])
    const optimalPlayer = createRealOrderPlayer();
    optimalPlayer.act({ type: 'send' }, { order: ['rules', 'prices', 'pitches'], moved: false });
    optimalPlayer.act({ type: 'send' }, { order: ['rules', 'prices', 'pitches'], moved: false });
    const optimalSummary = summarizeOrderForTutor({
      screen: optimalPlayer.screen,
      draft: optimalPlayer.draft,
      completed: true,
    });
    const optimalJson = JSON.stringify(optimalSummary);
    expect(optimalJson.length).toBeLessThanOrEqual(3200);
    expect(Object.keys(optimalSummary).sort()).toEqual([
      'closing',
      'goal',
      'parts',
      'reply',
      'sent',
      'status',
      'why',
    ]);
    assertSummaryHasNoInternalIds(optimalSummary, REAL_PART_IDS);
    expect(optimalSummary.sent).toBe(REAL_SECOND_SENT_LINE);
    expect(optimalSummary.closing).toBe(REAL_CLOSING);
    expect(
      (optimalSummary.parts as Array<{ name: string; cache?: string }>).map((p) => [
        p.name,
        p.cache,
      ])
    ).toEqual([
      ['Tool definitions', 'Read from cache'],
      ['Rules', 'Read from cache'],
      ['Price list', 'Read from cache'],
      ['Free pitches now', 'Read again'],
      ["Guest's message", 'Read again'],
    ]);

    // 5. moved: true hides sent, reply, why, closing, and cache tags
    const movedSummary = summarizeOrderForTutor({
      screen: optimalPlayer.screen,
      draft: { order: ['prices', 'pitches', 'rules'], moved: true },
      completed: false,
    });
    const movedJson = JSON.stringify(movedSummary);
    expect(movedJson.length).toBeLessThanOrEqual(3200);
    expect(Object.keys(movedSummary).sort()).toEqual(['goal', 'parts', 'status']);
    assertSummaryHasNoInternalIds(movedSummary, REAL_PART_IDS);
    expect(movedSummary.sent).toBeUndefined();
    expect(movedSummary.reply).toBeUndefined();
    expect(movedSummary.why).toBeUndefined();
    expect(movedSummary.closing).toBeUndefined();
    expect(movedJson).not.toContain('Read from cache');
    expect(movedJson).not.toContain('Read again');
    expect(movedJson).not.toContain(REAL_SECOND_SENT_LINE);
    expect(movedJson).not.toContain(REAL_CLOSING);
    expect(movedJson).not.toContain('Free pitches tonight: 22');
    expectNamesInOrder(movedJson, [
      'Tool definitions',
      'Price list',
      'Free pitches now',
      'Rules',
      "Guest's message",
    ]);

    // 6. Through summarizeLabForTutor across full surface transitions
    let surface = openRealOrderSurface();
    const viaEngineOpen = summarizeLabForTutor('request_lab', surface.state);
    expect(viaEngineOpen.completed).toBe(false);
    expect(JSON.stringify(viaEngineOpen).length).toBeLessThanOrEqual(3200);
    assertSummaryHasNoInternalIds(viaEngineOpen, REAL_PART_IDS);

    surface = runOrderRpc(surface, { type: 'send' }, { order: ['rules', 'prices', 'pitches'] }, 0);
    surface = runOrderRpc(surface, { type: 'send' }, { order: ['rules', 'prices', 'pitches'] }, 1);
    const viaEngineOptimal = summarizeLabForTutor('request_lab', surface.state);
    expect(viaEngineOptimal.completed).toBe(true);
    expect(viaEngineOptimal.sent).toBe(REAL_SECOND_SENT_LINE);
    expect(viaEngineOptimal.closing).toBe(REAL_CLOSING);
    expect(JSON.stringify(viaEngineOptimal).length).toBeLessThanOrEqual(3200);
    assertSummaryHasNoInternalIds(viaEngineOptimal, REAL_PART_IDS);
  });

  it('passes runWidgetAssetQaDryRun on the real Lesson 5.1.1 Step 4 asset', () => {
    const asset = getRealOrderAsset();
    const qa = runWidgetAssetQaDryRun(asset, 'd5');
    expect(qa.ok).toBe(true);
    expect(qa.errors).toEqual([]);
    expect(qa.assetId).toBe('asset_d5_t1_l1_cache_request');
    expect(qa.widgetKind).toBe('request_lab');
    expect(qa.rpcExecuted.length).toBeGreaterThanOrEqual(6);
  });

  it('OrderView SSR highlights Tool definitions as JSON and renders the 4 prose parts with no highlight spans', () => {
    const asset = getRealOrderAsset();
    const player = createRealOrderPlayer();

    const openHtml = renderOrderView({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
      title: asset.title,
    });

    expect(openHtml).toContain('data-testid="request-lab-widget"');
    expect(openHtml).not.toMatch(/Request Lab|What-if Lab/);
    expect(openHtml).not.toContain('data-testid="lab-size-line"');
    expect(openHtml).toContain(REAL_GOAL);
    expect(openHtml).toContain(REAL_INTRO);
    expect(extractPartOrder(openHtml)).toEqual([...REAL_PART_IDS]);

    const toolsCode = extractCodeInnerHtml(extractPartSlice(openHtml, 'tools'));
    expect(toolsCode).toContain('text-code-key');
    expect(toolsCode).toContain('text-code-string');

    for (const plainId of ['pitches', 'rules', 'prices', 'message'] as const) {
      const codeHtml = extractCodeInnerHtml(extractPartSlice(openHtml, plainId));
      expect(codeHtml, `${plainId} must have no syntax-highlight spans`).not.toContain('<span');
    }

    // Also verify after Send 2 that second_code prose parts remain unhighlighted
    player.act({ type: 'send' }, { order: ['rules', 'prices', 'pitches'], moved: false });
    player.act({ type: 'send' }, { order: ['rules', 'prices', 'pitches'], moved: false });
    const secondHtml = renderOrderView({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
      actionCount: 2,
      title: asset.title,
    });
    expect(extractCodeInnerHtml(extractPartSlice(secondHtml, 'tools'))).toContain('text-code-key');
    expect(extractCodeInnerHtml(extractPartSlice(secondHtml, 'tools'))).toContain('text-code-string');
    for (const plainId of ['rules', 'prices', 'pitches', 'message'] as const) {
      expect(extractCodeInnerHtml(extractPartSlice(secondHtml, plainId))).not.toContain('<span');
    }
    expect(secondHtml).toContain(REAL_CLOSING);
  });
});
