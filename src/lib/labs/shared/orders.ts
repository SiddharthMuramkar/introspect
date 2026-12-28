/** Orders of pieces and parts, for the "build" and "order" forms of the Request Lab. */

/** `{position:result_100}` in the text of an error: the place of that piece, counted from 0. */
export const PIECE_POSITION = /\{position:([a-z][a-z0-9_]*)\}/g;

/** Every choice of one or more pieces, in every order. */
export function listPieceOrders(ids: readonly string[]): string[][] {
  return ids.flatMap((id) => [
    [id],
    ...listPieceOrders(ids.filter((other) => other !== id)).map((rest) => [id, ...rest]),
  ]);
}

/** Every order of all `ids`. */
export function listOrders(ids: readonly string[]): string[][] {
  if (ids.length <= 1) return [[...ids]];
  return ids.flatMap((id) =>
    listOrders(ids.filter((other) => other !== id)).map((rest) => [id, ...rest])
  );
}

/** Moves the item at `index` one place up (-1) or down (+1). Returns the same order at the ends. */
export function moveItem<T>(items: readonly T[], index: number, by: -1 | 1): T[] {
  const target = index + by;
  const next = [...items];
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** All parts in request order: the fixed ones keep their place, the others follow `order`. */
export function placeParts<T extends { id: string; fixed?: boolean }>(
  parts: readonly T[],
  order: readonly string[]
): T[] {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const next = order.flatMap((id) => byId.get(id) ?? []);
  return parts.map((part) => (part.fixed ? part : (next.shift() ?? part)));
}

/** Ids of the parts before the first one that differs in the second request. */
export function readFromCache(
  parts: ReadonlyArray<{ id: string; second_code?: string }>
): string[] {
  const firstChange = parts.findIndex((p) => p.second_code !== undefined);
  return parts.slice(0, firstChange === -1 ? parts.length : firstChange).map((p) => p.id);
}
