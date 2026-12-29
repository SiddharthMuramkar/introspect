import { isRecord, LabActionError } from '../../shared/form';
import {
  cleanSettings,
  conditionHolds,
  findRow,
  sameSettings,
  settingsToValues,
  startSettings,
  type LabSettings,
} from '../../shared/settings';
import type { SizeLab, SizeRow } from './schema';
import type { SizeDraft, SizeRequest, SizeScreen } from './types';

/** Pure lookups for the "size" form (#169). The browser uses this file too: no zod here. */

/**
 * The parts and the size of the request with these settings. The view calls it on every change, so
 * the size line moves at once. `addedParts` are the ones of the current reply, if it still counts.
 */
export function buildSizeRequest(screen: SizeScreen, draft: SizeDraft): SizeRequest {
  const cleanedDraft = cleanSizeDraft(screen, draft);
  const values = settingsToValues(screen.controls, cleanedDraft.settings);
  if (!values) return { parts: [], totalTokens: 0 };

  const hasLimit = screen.limitTokens !== undefined;
  const parts: SizeRequest['parts'] = [];
  for (const part of screen.parts) {
    if (!conditionHolds(part.when, values)) continue;
    const activePieces = part.pieces.filter((piece) => conditionHolds(piece.when, values));
    parts.push({
      id: part.id,
      name: part.name,
      code: activePieces.map((piece) => piece.text).join(''),
      ...(hasLimit
        ? { tokens: activePieces.reduce((sum, piece) => sum + (piece.tokens ?? 0), 0) }
        : {}),
    });
  }

  if (screen.reply !== null && !cleanedDraft.changed && screen.reply.addedParts.length > 0) {
    for (const added of screen.reply.addedParts) {
      parts.push({
        id: added.id,
        name: added.name,
        code: added.code,
        ...(hasLimit && added.tokens !== undefined ? { tokens: added.tokens } : {}),
      });
    }
  }

  const totalTokens = hasLimit ? parts.reduce((sum, part) => sum + (part.tokens ?? 0), 0) : 0;
  return { parts, totalTokens };
}

/** The table row for these settings. */
export function findSizeResult(lab: SizeLab, settings: LabSettings): SizeRow {
  for (const control of lab.controls) {
    if (control.type === 'options') {
      const chosen = settings[control.id];
      if (typeof chosen !== 'string' || !control.options.some((o) => o.id === chosen)) {
        throw new LabActionError('Choose a setting for each control first.', 400);
      }
    }
  }
  const values = settingsToValues(lab.controls, settings);
  if (!values) {
    throw new LabActionError('Choose a setting for each control first.', 400);
  }
  try {
    return findRow(lab.results, values);
  } catch {
    throw new LabActionError('These settings do not match any reply.', 400);
  }
}

/** See `LabForm.cleanDraft`. */
export function cleanSizeDraft(screen: SizeScreen, raw: unknown): SizeDraft {
  const given = isRecord(raw) ? raw : {};
  const start = startSettings(screen.controls);
  const sent =
    screen.sentSettings != null
      ? cleanSettings(screen.controls, screen.sentSettings, start)
      : null;
  const fallback = sent ?? start;
  const settings = cleanSettings(screen.controls, given.settings, fallback);
  const differsFromSent =
    screen.reply !== null && sent !== null && !sameSettings(screen.controls, settings, sent);
  return {
    settings,
    changed: screen.reply !== null && (given.changed === true || differsFromSent),
  };
}
