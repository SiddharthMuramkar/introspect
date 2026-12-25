import type { SupersedesReason } from './types';

export interface ItemLineageRecord {
  contentReleaseId: string;
  itemId: string;
  contentVersion: number;
  contentSha256: string;
  slotId: string | null;
  supersedesItemId: string | null;
  supersedesReason: SupersedesReason | null;
  supersedesConfirmedBy: string | null;
  supersedesConfirmedAt: string | null;
  publishedAt: string | null;
}

export interface ResolvedSlotCarryForward {
  slotId: string;
  activeItemId: string;
  /** Ordered from active item backwards through uninterrupted confirmed equivalent_refresh ancestors. */
  eligibleItemIds: string[];
  /** Non-null if the chain stopped because of objective_changed, invalid_key, or unconfirmed refresh. */
  brokenByReason: SupersedesReason | 'unconfirmed_refresh' | null;
  brokenAtItemId: string | null;
}

function isConfirmedEquivalentRefresh(record: ItemLineageRecord): boolean {
  return (
    record.supersedesItemId !== null &&
    record.supersedesReason === 'equivalent_refresh' &&
    typeof record.supersedesConfirmedBy === 'string' &&
    record.supersedesConfirmedBy.trim().length > 0 &&
    record.supersedesConfirmedAt !== null &&
    record.supersedesConfirmedAt.trim().length > 0
  );
}

/**
 * Selects the authoritative lineage edge for a given item_id across releases.
 *
 * - Prefers the active release record when it declares `supersedes_item_id`.
 * - Otherwise picks the most recent release record (highest `content_version`, then
 *   most recent `published_at`) for that `item_id` that declares a `supersedes_item_id`,
 *   falling back to the active/most-recent record if the item has no supersession metadata.
 * - If ANY release recorded `objective_changed` or `invalid_key` on `item_id`,
 *   that breaking edge is preserved so carry-forward can never silently reopen.
 */
function selectAuthoritativeNode(
  itemId: string,
  recordsByItemId: ReadonlyMap<string, ItemLineageRecord[]>,
  activeReleaseId: string
): ItemLineageRecord | null {
  const rows = recordsByItemId.get(itemId);
  if (!rows || rows.length === 0) return null;

  // Defensive fail-closed: if any release explicitly marked this item_id as a breaking supersession, honor it
  const breaking = rows.find(
    (r) =>
      r.supersedesItemId !== null &&
      (r.supersedesReason === 'objective_changed' || r.supersedesReason === 'invalid_key')
  );
  if (breaking) return breaking;

  const activeRow = rows.find((r) => r.contentReleaseId === activeReleaseId);
  if (activeRow && activeRow.supersedesItemId !== null) {
    return activeRow;
  }

  const sorted = [...rows].sort((a, b) => {
    if (b.contentVersion !== a.contentVersion) return b.contentVersion - a.contentVersion;
    const pa = a.publishedAt ?? '';
    const pb = b.publishedAt ?? '';
    if (pb !== pa) return pb.localeCompare(pa);
    return b.contentReleaseId.localeCompare(a.contentReleaseId);
  });

  const withSupersedes = sorted.find((r) => r.supersedesItemId !== null);
  return withSupersedes ?? activeRow ?? sorted[0] ?? null;
}

/**
 * Indexes `ItemLineageRecord` rows by `itemId` once so callers resolving many active slots
 * avoid rebuilding the map on every slot (`O(slots + lineage)` instead of `O(slots * lineage)`).
 */
export function buildItemLineageIndex(
  records: readonly ItemLineageRecord[]
): Map<string, ItemLineageRecord[]> {
  const recordsByItemId = new Map<string, ItemLineageRecord[]>();
  for (const rec of records) {
    const list = recordsByItemId.get(rec.itemId) ?? [];
    list.push(rec);
    recordsByItemId.set(rec.itemId, list);
  }
  return recordsByItemId;
}

/**
 * Resolves the exact set of historical `item_id`s whose prior unassisted Topic Test
 * outcomes are eligible to carry forward onto an active `slot_id` (ADR-0003, ADR-0004):
 *
 * 1. Same `item_id` (including cosmetic bumps where `content_version`/`content_sha256`
 *    changed on the same `item_id`): ALWAYS eligible.
 * 2. Uninterrupted chain of reviewer-confirmed `equivalent_refresh` replacements
 *    (`supersedes_reason = 'equivalent_refresh'` with non-null `supersedes_confirmed_by`
 *    AND `supersedes_confirmed_at`), across arbitrary hops (`v1 -> v2 -> v3`):
 *    every ancestor in the uninterrupted confirmed chain is eligible.
 * 3. `objective_changed`, `invalid_key`, or an unconfirmed replacement:
 *    IMMEDIATELY breaks carry-forward; the superseded item and all earlier ancestors
 *    are excluded from `eligibleItemIds`.
 */
export function resolveEligibleItemIdsForSlot(params: {
  slotId: string;
  activeItemId: string;
  activeReleaseId: string;
  allLineageRecords: readonly ItemLineageRecord[];
  recordsByItemId?: ReadonlyMap<string, ItemLineageRecord[]>;
}): ResolvedSlotCarryForward {
  const { slotId, activeItemId, activeReleaseId, allLineageRecords } = params;

  const recordsByItemId =
    params.recordsByItemId ?? buildItemLineageIndex(allLineageRecords);

  const eligibleItemIds: string[] = [activeItemId];
  const visited = new Set<string>([activeItemId]);
  let brokenByReason: SupersedesReason | 'unconfirmed_refresh' | null = null;
  let brokenAtItemId: string | null = null;

  let currentItemId: string | null = activeItemId;
  while (currentItemId !== null) {
    const node = selectAuthoritativeNode(currentItemId, recordsByItemId, activeReleaseId);
    if (!node || !node.supersedesItemId) {
      break;
    }

    const parentItemId = node.supersedesItemId;
    if (isConfirmedEquivalentRefresh(node)) {
      if (visited.has(parentItemId)) {
        break;
      }
      visited.add(parentItemId);
      eligibleItemIds.push(parentItemId);
      currentItemId = parentItemId;
      continue;
    }

    // Carry-forward chain is broken (objective_changed, invalid_key, or unconfirmed refresh)
    if (node.supersedesReason === 'objective_changed' || node.supersedesReason === 'invalid_key') {
      brokenByReason = node.supersedesReason;
    } else {
      brokenByReason = 'unconfirmed_refresh';
    }
    brokenAtItemId = node.itemId;
    break;
  }

  return {
    slotId,
    activeItemId,
    eligibleItemIds,
    brokenByReason,
    brokenAtItemId,
  };
}
