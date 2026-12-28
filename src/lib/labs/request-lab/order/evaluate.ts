import { LabFormNotBuiltError } from '../../shared/form';
import type { OrderLab, OrderRow } from './schema';
import type { OrderDraft, OrderScreen } from './types';

/** Pure lookups for the "order" form (#170). The browser uses this file too: no zod here. */

/** The table row for this order of the parts that can move. */
export function findOrderResult(lab: OrderLab, order: readonly string[]): OrderRow {
  void lab;
  void order;
  throw new LabFormNotBuiltError('order', 'findOrderResult');
}

/** The five parts as the box shows them now: order, text of the current request, and tags. */
export function partsOnScreen(
  screen: OrderScreen,
  draft: OrderDraft
): Array<{ id: string; name: string; code: string; fixed: boolean; tag: 'cache' | 'again' | null }> {
  void screen;
  void draft;
  throw new LabFormNotBuiltError('order', 'partsOnScreen');
}

/** See `LabForm.cleanDraft`. */
export function cleanOrderDraft(screen: OrderScreen, raw: unknown): OrderDraft {
  void screen;
  void raw;
  throw new LabFormNotBuiltError('order', 'cleanOrderDraft');
}
