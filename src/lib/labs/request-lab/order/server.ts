import { z } from 'zod';
import { LabActionError, type LabForm, type LabPlayer } from '../../shared/form';
import { listOrders, placeParts, readFromCache } from '../../shared/orders';
import { cleanOrderDraft, findOrderResult } from './evaluate';
import type { OrderLab, OrderRow } from './schema';
import { summarizeOrderForTutor } from './tutor-summary';
import type { OrderAction, OrderDraft, OrderScreen } from './types';

const OrderActionSchema: z.ZodType<OrderAction> = z.object({ type: z.literal('send') }).strict();

function buildSecondCodes(lab: OrderLab): Record<string, string> {
  const secondCodes: Record<string, string> = {};
  for (const part of lab.parts) {
    if (part.second_code !== undefined) {
      secondCodes[part.id] = part.second_code;
    }
  }
  return secondCodes;
}

function sameList(actual: readonly string[] | null, expected: readonly string[]): boolean {
  return (
    actual !== null &&
    actual.length === expected.length &&
    actual.every((item, index) => item === expected[index])
  );
}

function sameSortedList(actual: readonly string[] | null, expected: readonly string[]): boolean {
  if (actual === null || actual.length !== expected.length) return false;
  const sortedActual = [...actual].sort();
  const sortedExpected = [...expected].sort();
  return sortedActual.every((item, index) => item === sortedExpected[index]);
}

function sameRecord(
  actual: Record<string, string> | null,
  expected: Record<string, string>
): boolean {
  if (actual === null) return false;
  const actualKeys = Object.keys(actual);
  const expectedKeys = Object.keys(expected);
  return (
    actualKeys.length === expectedKeys.length &&
    expectedKeys.every((key) => Object.hasOwn(actual, key) && actual[key] === expected[key])
  );
}

export const orderForm: LabForm<OrderLab, OrderScreen, OrderDraft, OrderAction> = {
  form: 'order',
  actionSchema: OrderActionSchema,
  open(lab) {
    const parts = lab.parts.map((part) => ({
      id: part.id,
      name: part.name,
      code: part.code,
      fixed: part.fixed === true,
    }));
    const movableIds = parts.filter((part) => !part.fixed).map((part) => part.id);
    return {
      screen: {
        goal: lab.goal,
        intro: lab.intro,
        parts,
        sends: 0,
        sentOrder: null,
        sentLine: null,
        reply: null,
        secondCodes: null,
        fromCache: null,
      },
      draft: {
        order: movableIds,
        moved: false,
      },
    };
  },
  cleanDraft: cleanOrderDraft,
  act({ lab, screen, draft }) {
    const cleaned = cleanOrderDraft(screen, draft);

    if (screen.sends === 0 || cleaned.moved) {
      return {
        screen: {
          ...screen,
          sends: 1,
          sentOrder: [...cleaned.order],
          sentLine: lab.first_request.sent_line,
          reply: {
            code: lab.first_request.code,
            why: lab.first_request.why,
            closing: null,
          },
          secondCodes: null,
          fromCache: null,
        },
        draft: {
          order: [...cleaned.order],
          moved: false,
        },
        completed: false,
      };
    }

    if (screen.sends === 1) {
      const row = findOrderResult(lab, cleaned.order);
      return {
        screen: {
          ...screen,
          sends: 2,
          sentOrder: [...cleaned.order],
          sentLine: lab.second_request.sent_line,
          reply: {
            code: lab.second_request.code,
            why: row.why,
            closing: row.closing ?? null,
          },
          secondCodes: buildSecondCodes(lab),
          fromCache: [...row.from_cache],
        },
        draft: {
          order: [...cleaned.order],
          moved: false,
        },
        completed: Boolean(row.closing),
      };
    }

    throw new LabActionError('Move a part or press Reset before sending again.', 400);
  },
  tutorSummary: summarizeOrderForTutor,
  dryRun(lab, play) {
    const played: string[] = [];
    const problems: string[] = [];
    const movable = lab.parts.filter((part) => !part.fixed).map((part) => part.id);
    const expectedSecondCodes = buildSecondCodes(lab);

    const initial = play();
    if (
      initial.screen.sends !== 0 ||
      initial.screen.sentOrder !== null ||
      initial.screen.sentLine !== null ||
      initial.screen.reply !== null ||
      initial.screen.secondCodes !== null ||
      initial.screen.fromCache !== null ||
      initial.completed !== false ||
      !sameList(initial.draft.order, movable) ||
      initial.draft.moved !== false
    ) {
      problems.push('initial open state did not match expected empty order screen');
    }

    const allOrders = listOrders(movable);
    let probePlayer: LabPlayer<OrderScreen, OrderDraft, OrderAction> | null = null;

    for (const order of allOrders) {
      const label = order.join('+');
      let expectedRow: OrderRow;
      try {
        expectedRow = findOrderResult(lab, order);
      } catch (err) {
        problems.push(`${label}: ${err instanceof Error ? err.message : 'missing row in results'}`);
        continue;
      }

      const expectedCache = readFromCache(placeParts(lab.parts, order));
      const player = play();

      player.act({ type: 'send' }, { order, moved: false });
      if (
        player.screen.sends !== 1 ||
        !sameList(player.screen.sentOrder ?? null, order) ||
        player.screen.sentLine !== lab.first_request.sent_line ||
        player.screen.reply?.code !== lab.first_request.code ||
        player.screen.reply?.why !== lab.first_request.why ||
        player.screen.reply?.closing !== null ||
        player.screen.secondCodes !== null ||
        player.screen.fromCache !== null ||
        player.completed !== false ||
        !sameList(player.draft.order, order) ||
        player.draft.moved !== false
      ) {
        problems.push(`${label}: first send did not match first_request`);
      }

      player.act({ type: 'send' });
      const expectedClosing = expectedRow.closing ?? null;
      const expectedCompleted = Boolean(expectedRow.closing);
      if (
        player.screen.sends !== 2 ||
        !sameList(player.screen.sentOrder ?? null, order) ||
        player.screen.sentLine !== lab.second_request.sent_line ||
        player.screen.reply?.code !== lab.second_request.code ||
        player.screen.reply?.why !== expectedRow.why ||
        player.screen.reply?.closing !== expectedClosing ||
        !sameList(player.screen.fromCache, expectedRow.from_cache) ||
        !sameSortedList(player.screen.fromCache, expectedCache) ||
        !sameRecord(player.screen.secondCodes, expectedSecondCodes) ||
        player.completed !== expectedCompleted ||
        !sameList(player.draft.order, order) ||
        player.draft.moved !== false
      ) {
        problems.push(`${label}: second send did not match expected row and cache state`);
      }

      played.push(label);
      if (!probePlayer || (player.completed && !probePlayer.completed)) {
        probePlayer = player;
      }
    }

    if (probePlayer && allOrders.length > 0) {
      let blockedThirdSend = false;
      try {
        probePlayer.act({ type: 'send' });
      } catch {
        blockedThirdSend = true;
      }
      if (!blockedThirdSend) {
        problems.push('third send without moving did not throw');
      }

      probePlayer.act({ type: 'send' }, { order: allOrders[0], moved: true });
      if (
        probePlayer.screen.sends !== 1 ||
        !sameList(probePlayer.screen.sentOrder ?? null, allOrders[0]) ||
        probePlayer.screen.sentLine !== lab.first_request.sent_line ||
        probePlayer.screen.reply?.code !== lab.first_request.code ||
        probePlayer.screen.reply?.why !== lab.first_request.why ||
        probePlayer.screen.reply?.closing !== null ||
        probePlayer.screen.fromCache !== null ||
        probePlayer.screen.secondCodes !== null ||
        probePlayer.completed !== false ||
        !sameList(probePlayer.draft.order, allOrders[0]) ||
        probePlayer.draft.moved !== false
      ) {
        problems.push('send after moving a part did not restart at the first request');
      }

      if (allOrders.length > 1) {
        probePlayer.act({ type: 'send' }, { order: allOrders[1], moved: false });
        if (
          probePlayer.screen.sends !== 1 ||
          !sameList(probePlayer.screen.sentOrder ?? null, allOrders[1]) ||
          probePlayer.screen.sentLine !== lab.first_request.sent_line ||
          probePlayer.screen.fromCache !== null ||
          probePlayer.screen.secondCodes !== null ||
          probePlayer.completed !== false ||
          !sameList(probePlayer.draft.order, allOrders[1]) ||
          probePlayer.draft.moved !== false
        ) {
          problems.push('send with a different order than Send 1 did not restart at the first request');
        }
      }

      probePlayer.act({ type: 'reset' });
      if (
        probePlayer.screen.sends !== 0 ||
        probePlayer.screen.sentOrder !== null ||
        probePlayer.screen.sentLine !== null ||
        probePlayer.screen.reply !== null ||
        probePlayer.screen.fromCache !== null ||
        probePlayer.screen.secondCodes !== null ||
        !sameList(probePlayer.draft.order, movable) ||
        probePlayer.draft.moved !== false ||
        probePlayer.completed !== false
      ) {
        problems.push('reset did not restore the initial open state');
      }
      played.push('reset');
    }

    return { played, problems };
  },
};
