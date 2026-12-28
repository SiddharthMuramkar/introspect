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
import { readLabSample } from './lab-samples';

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

  it('clamps moved to false when sends === 0, preserves boolean when sends > 0, and rejects truthy non-booleans', () => {
    const { 0: s0, 1: s1, 2: s2 } = screensBySends();

    // Clamped to false when sends === 0
    expect(cleanOrderDraft(s0, { order: ['care', 'stock', 'rules'], moved: true })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: false,
    });

    // Preserved boolean when sends > 0
    expect(cleanOrderDraft(s1, { order: ['care', 'stock', 'rules'], moved: true })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: true,
    });
    expect(cleanOrderDraft(s1, { order: ['care', 'stock', 'rules'], moved: false })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: false,
    });
    expect(cleanOrderDraft(s2, { order: ['care', 'stock', 'rules'], moved: true })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: true,
    });
    expect(cleanOrderDraft(s2, { order: ['care', 'stock', 'rules'], moved: false })).toEqual({
      order: ['care', 'stock', 'rules'],
      moved: false,
    });

    // Rejects non-boolean truthy values even when sends > 0
    for (const badMoved of ['true', 1, {}, [], 'yes']) {
      expect(cleanOrderDraft(s2, { order: ['rules', 'stock', 'care'], moved: badMoved })).toEqual({
        order: ['rules', 'stock', 'care'],
        moved: false,
      });
    }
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
    expect(toolsCode).toContain('text-role-user');
    expect(toolsCode).toContain('text-ok');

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
    expect(toolsCode).toContain('text-role-user');
    expect(toolsCode).toContain('text-ok');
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
