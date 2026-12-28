import { isRecord, LabActionError } from '../../shared/form';
import { placeParts } from '../../shared/orders';
import type { OrderLab, OrderRow } from './schema';
import type { OrderDraft, OrderScreen } from './types';

/** Pure lookups for the "order" form (#170). The browser uses this file too: no zod here. */

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** The table row for this order of the parts that can move. */
export function findOrderResult(lab: OrderLab, order: readonly string[]): OrderRow {
  const row = lab.results.find((candidate) =>
    candidate.orders.some((candidateOrder) => sameOrder(candidateOrder, order))
  );
  if (!row) {
    throw new LabActionError('This order has no result.', 400);
  }
  return row;
}

/** The parts as the box shows them now: order, text of the current request, and tags. */
export function partsOnScreen(
  screen: OrderScreen,
  draft: OrderDraft
): Array<{ id: string; name: string; code: string; fixed: boolean; tag: 'cache' | 'again' | null }> {
  const cleaned = cleanOrderDraft(screen, draft);
  const orderedParts = placeParts(screen.parts, cleaned.order);
  const secondCodes = !cleaned.moved ? screen.secondCodes : null;
  const fromCacheSet =
    !cleaned.moved && screen.fromCache !== null ? new Set(screen.fromCache) : null;

  return orderedParts.map((part) => {
    const code =
      secondCodes !== null && Object.hasOwn(secondCodes, part.id)
        ? secondCodes[part.id]
        : part.code;
    const tag: 'cache' | 'again' | null =
      fromCacheSet === null ? null : fromCacheSet.has(part.id) ? 'cache' : 'again';

    return {
      id: part.id,
      name: part.name,
      code,
      fixed: part.fixed,
      tag,
    };
  });
}

function cleanMovableOrder(
  rawOrder: unknown,
  fallback: readonly string[],
  allowed: ReadonlySet<string>
): string[] {
  const seen = new Set<string>();
  const order: string[] = [];

  if (Array.isArray(rawOrder)) {
    for (const item of rawOrder) {
      if (typeof item === 'string' && allowed.has(item) && !seen.has(item)) {
        seen.add(item);
        order.push(item);
      }
    }
  }

  for (const id of fallback) {
    if (!seen.has(id)) {
      seen.add(id);
      order.push(id);
    }
  }

  return order;
}

/** See `LabForm.cleanDraft`. */
export function cleanOrderDraft(screen: OrderScreen, raw: unknown): OrderDraft {
  const movableIds = screen.parts.filter((part) => !part.fixed).map((part) => part.id);
  const allowed = new Set(movableIds);
  const sentOrder =
    screen.sends > 0 && Array.isArray(screen.sentOrder)
      ? cleanMovableOrder(screen.sentOrder, movableIds, allowed)
      : null;
  const defaultOrder = sentOrder ?? movableIds;
  const order = cleanMovableOrder(isRecord(raw) ? raw.order : null, defaultOrder, allowed);

  const orderChangedSinceSend = sentOrder !== null && !sameOrder(order, sentOrder);
  const moved =
    screen.sends > 0 && ((isRecord(raw) && raw.moved === true) || orderChangedSinceSend);
  return { order, moved };
}
