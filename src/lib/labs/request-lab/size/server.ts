import { z } from 'zod';
import type { LabForm, LabPlayer } from '../../shared/form';
import {
  conditionHolds,
  findRow,
  listCombinations,
  publicControls,
  sameSettings,
  settingsForValues,
  startSettings,
  variableDomains,
} from '../../shared/settings';
import { buildSizeRequest, cleanSizeDraft, findSizeResult } from './evaluate';
import type { SizeLab, SizeRow } from './schema';
import { summarizeSizeForTutor } from './tutor-summary';
import type { SizeAction, SizeDraft, SizeRequest, SizeScreen } from './types';

const SizeActionSchema: z.ZodType<SizeAction> = z.object({ type: z.literal('send') }).strict();

type RequestPart = SizeRequest['parts'][number];

function sameParts(a: readonly RequestPart[], b: readonly RequestPart[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (part, i) =>
      part.id === b[i].id &&
      part.name === b[i].name &&
      part.code === b[i].code &&
      part.tokens === b[i].tokens
  );
}

export const sizeForm: LabForm<SizeLab, SizeScreen, SizeDraft, SizeAction> = {
  form: 'size',
  actionSchema: SizeActionSchema,
  open(lab) {
    return {
      screen: {
        goal: lab.goal,
        controls: publicControls(lab.controls),
        limitTokens: lab.limit_tokens,
        parts: lab.parts,
        reply: null,
      },
      draft: {
        settings: startSettings(lab.controls),
        changed: false,
      },
    };
  },
  cleanDraft: cleanSizeDraft,
  act({ lab, screen, draft, action }) {
    void action;
    const row = findSizeResult(lab, draft.settings);
    const addedParts = (row.adds_parts ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      code: p.code,
      tokens: p.tokens,
    }));
    return {
      screen: {
        ...screen,
        reply: {
          code: row.code,
          why: row.why,
          addedParts,
        },
      },
      draft: {
        settings: draft.settings,
        changed: false,
      },
      completed: false,
    };
  },
  tutorSummary: summarizeSizeForTutor,
  dryRun(lab, play) {
    const played: string[] = [];
    const problems: string[] = [];
    const start = startSettings(lab.controls);

    const initial = play();
    if (initial.screen.reply !== null) {
      problems.push('Initial screen should have reply === null before first send.');
    }
    if (initial.draft.changed !== false) {
      problems.push('Initial draft should have changed === false before first send.');
    }
    if (!sameSettings(lab.controls, initial.draft.settings, start)) {
      problems.push('Initial draft settings do not match startSettings.');
    }

    let resetPlayer: LabPlayer<SizeScreen, SizeDraft, SizeAction> | null = null;

    for (const values of listCombinations(variableDomains(lab.controls))) {
      const player = play();
      const settings = settingsForValues(lab.controls, values);
      const comboName = Object.entries(values)
        .map(([k, v]) => `${k}=${v}`)
        .join(',');

      let expected: SizeRow;
      try {
        expected = findRow(lab.results, values);
      } catch (err) {
        problems.push(
          `${comboName}: ${err instanceof Error ? err.message : 'No matching result row'}`
        );
        continue;
      }

      const expectedBaseParts: RequestPart[] = lab.parts
        .filter((part) => conditionHolds(part.when, values))
        .map((part) => {
          const activePieces = part.pieces.filter((piece) => conditionHolds(piece.when, values));
          return {
            id: part.id,
            name: part.name,
            code: activePieces.map((piece) => piece.text).join(''),
            tokens: activePieces.reduce((sum, piece) => sum + piece.tokens, 0),
          };
        });
      const expectedBaseTokens = expectedBaseParts.reduce((sum, part) => sum + part.tokens, 0);

      const beforeSend = buildSizeRequest(player.screen, { settings, changed: false });
      if (!sameParts(beforeSend.parts, expectedBaseParts)) {
        problems.push(`${comboName}: request parts before send did not match expected base parts.`);
      }
      if (beforeSend.totalTokens !== expectedBaseTokens) {
        problems.push(
          `${comboName}: tokens before send were ${beforeSend.totalTokens}, expected ${expectedBaseTokens}.`
        );
      }

      try {
        player.act({ type: 'send' }, { settings, changed: true });
      } catch (err) {
        problems.push(
          `${comboName}: send action failed: ${err instanceof Error ? err.message : String(err)}`
        );
        continue;
      }
      played.push(comboName);

      if (
        !resetPlayer ||
        (sameSettings(lab.controls, resetPlayer.draft.settings, start) &&
          !sameSettings(lab.controls, settings, start))
      ) {
        resetPlayer = player;
      }

      const reply = player.screen.reply;
      if (reply === null) {
        problems.push(`${comboName}: reply was null after send.`);
        continue;
      }
      if (reply.code !== expected.code) {
        problems.push(`${comboName}: reply code did not match row "${expected.id}".`);
      }
      if (reply.why !== expected.why) {
        problems.push(`${comboName}: reply explanation did not match row "${expected.id}".`);
      }

      const expectedAdded: RequestPart[] = (expected.adds_parts ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        code: p.code,
        tokens: p.tokens,
      }));
      if (!sameParts(reply.addedParts, expectedAdded)) {
        problems.push(`${comboName}: reply addedParts did not match row "${expected.id}".`);
      }
      if (player.draft.changed !== false) {
        problems.push(`${comboName}: draft.changed should be false right after send.`);
      }
      if (!sameSettings(lab.controls, player.draft.settings, settings)) {
        problems.push(`${comboName}: draft.settings after send did not match sent settings.`);
      }

      const afterSend = buildSizeRequest(player.screen, player.draft);
      const expectedAfterParts = [...expectedBaseParts, ...expectedAdded];
      const addedTokens = expectedAdded.reduce((sum, part) => sum + part.tokens, 0);
      const expectedAfterTokens = expectedBaseTokens + addedTokens;
      if (!sameParts(afterSend.parts, expectedAfterParts)) {
        problems.push(`${comboName}: request parts after send did not include expected addedParts.`);
      }
      if (afterSend.totalTokens !== expectedAfterTokens) {
        problems.push(
          `${comboName}: total tokens after send were ${afterSend.totalTokens}, expected ${expectedAfterTokens}.`
        );
      }
      if (afterSend.totalTokens > lab.limit_tokens) {
        problems.push(
          `${comboName}: total tokens ${afterSend.totalTokens} exceeded limit ${lab.limit_tokens}.`
        );
      }

      if (expectedAdded.length > 0) {
        const afterChange = buildSizeRequest(player.screen, { settings, changed: true });
        if (!sameParts(afterChange.parts, expectedBaseParts)) {
          problems.push(`${comboName}: changing a control should drop addedParts from request.`);
        }
        if (afterChange.totalTokens !== expectedBaseTokens) {
          problems.push(
            `${comboName}: tokens after changing a control were ${afterChange.totalTokens}, expected ${expectedBaseTokens}.`
          );
        }
      }
    }

    const playerToReset = resetPlayer ?? initial;
    try {
      playerToReset.act({ type: 'reset' });
      played.push('reset');
      if (playerToReset.screen.reply !== null) {
        problems.push('reset: reply should be null after reset.');
      }
      if (playerToReset.draft.changed !== false) {
        problems.push('reset: draft.changed should be false after reset.');
      }
      if (!sameSettings(lab.controls, playerToReset.draft.settings, start)) {
        problems.push('reset: draft.settings should return to startSettings after reset.');
      }
    } catch (err) {
      problems.push(`reset: reset action failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    return { played, problems };
  },
};
