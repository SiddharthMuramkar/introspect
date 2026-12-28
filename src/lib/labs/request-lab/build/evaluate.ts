import { isRecord, LabActionError } from '../../shared/form';
import { PIECE_POSITION } from '../../shared/orders';
import type { BuildOutcome, BuildRound } from './schema';
import type { BuildDraft, BuildScreen } from './types';

/** Pure lookups for the "build" form (#161). The browser uses this file too: no zod here. */

/**
 * The table row for this order of pieces, with `{position:...}` filled in. See `PIECE_POSITION` in
 * `shared/orders.ts`.
 */
export function findBuildOutcome(round: BuildRound, pieces: readonly string[]): BuildOutcome {
  if (pieces.length === 0) {
    throw new LabActionError('Add at least one piece to the next message first.', 400);
  }
  const row = round.results.find((entry) =>
    entry.pieces.some(
      (order) => order.length === pieces.length && order.every((id, index) => id === pieces[index])
    )
  );
  if (!row) {
    throw new LabActionError('Those pieces do not match any result.', 400);
  }
  if (row.outcome.type === 'error') {
    const code = row.outcome.code.replace(PIECE_POSITION, (match, id: string) => {
      const idx = pieces.indexOf(id);
      return idx >= 0 ? String(idx) : match;
    });
    return { ...row.outcome, code };
  }
  return { ...row.outcome };
}

/** Indents every line of a piece's JSON block by 4 spaces and adds a trailing comma when needed. */
export function formatBuildPieceCode(code: string, trailingComma: boolean): string {
  const lines = code.split('\n').map((line) => `    ${line}`);
  if (trailingComma && lines.length > 0) {
    lines[lines.length - 1] = `${lines[lines.length - 1]},`;
  }
  return lines.join('\n');
}

/** The user message that holds these pieces, as JSON text for the list. */
export function composeNextMessage(
  pieces: ReadonlyArray<{ id: string; code: string }>,
  order: readonly string[]
): string {
  const byId = new Map(pieces.map((piece) => [piece.id, piece.code]));
  const seen = new Set<string>();
  const blocks: string[] = [];
  for (const id of order) {
    if (seen.has(id)) continue;
    const code = byId.get(id);
    if (code === undefined) continue;
    seen.add(id);
    blocks.push(code);
  }
  if (blocks.length === 0) {
    return '{\n  "role": "user",\n  "content": []\n}';
  }
  const body = blocks
    .map((code, index) => formatBuildPieceCode(code, index < blocks.length - 1))
    .join('\n');
  return `{\n  "role": "user",\n  "content": [\n${body}\n  ]\n}`;
}

/** See `LabForm.cleanDraft`. */
export function cleanBuildDraft(screen: BuildScreen, raw: unknown): BuildDraft {
  if (!isRecord(raw) || !Array.isArray(raw.pieces)) {
    return { pieces: [] };
  }
  const validIds = new Set(
    Array.isArray(screen?.pieces) ? screen.pieces.map((piece) => piece.id) : []
  );
  const seen = new Set<string>();
  const pieces: string[] = [];
  for (const item of raw.pieces) {
    if (typeof item !== 'string' || !validIds.has(item) || seen.has(item)) continue;
    seen.add(item);
    pieces.push(item);
  }
  return { pieces };
}
