import { z } from 'zod';
import { isRecord, LabActionError, type LabForm } from '../../shared/form';
import type { LabMessage } from '../../shared/text-schema';
import { cleanTurnsDraft, findNextReply, listOnScreen } from './evaluate';
import type { TurnsLab, TurnsReply } from './schema';
import { summarizeTurnsForTutor } from './tutor-summary';
import type { TurnsAction, TurnsDraft, TurnsScreen } from './types';

const TurnsActionSchema: z.ZodType<TurnsAction> = z.object({ type: z.literal('send') }).strict();

type TurnsResult = NonNullable<TurnsReply['results']>[number];

interface FirstChoice {
  reply: TurnsReply;
  cardsFollow: LabMessage[];
  prefixChosenLabels: string[];
  prefixDepth: number;
}

interface TurnsPathStep {
  fromReply: TurnsReply;
  result: TurnsResult;
  toReply: TurnsReply;
}

interface TurnsPath {
  name: string;
  firstReply: TurnsReply;
  steps: TurnsPathStep[];
  terminalReply: TurnsReply;
}

function cloneMessage(message: LabMessage): LabMessage {
  return { name: message.name, code: message.code };
}

function mapCards(results: TurnsReply['results']): TurnsScreen['cards'] {
  return (results ?? []).map((result) => ({
    id: result.id,
    label: result.label,
    message: cloneMessage(result.message),
  }));
}

/**
 * Walks past any single-result turns from `first_reply` to the first reply where the Learner
 * actually chooses between two or more tool results.
 */
function findFirstChoice(lab: TurnsLab): FirstChoice {
  const byId = new Map(lab.replies.map((reply) => [reply.id, reply]));
  let current = byId.get(lab.first_reply);
  if (!current) {
    throw new LabActionError('This exercise has no starting reply.', 400);
  }

  const prefixMessages: LabMessage[] = lab.messages.map(cloneMessage);
  const prefixChosenLabels: string[] = [];
  const visited = new Set<string>([current.id]);

  while (current.results?.length === 1) {
    const only = current.results[0];
    const next = byId.get(only.next_reply);
    if (!next || visited.has(next.id)) break;
    visited.add(next.id);
    prefixMessages.push(
      { name: current.name_in_list ?? '', code: current.code },
      cloneMessage(only.message)
    );
    prefixChosenLabels.push(only.label);
    current = next;
  }

  return {
    reply: current,
    cardsFollow: [...prefixMessages, { name: current.name_in_list ?? '', code: current.code }],
    prefixChosenLabels,
    prefixDepth: prefixChosenLabels.length,
  };
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (isRecord(value)) {
    for (const entry of Object.values(value)) collectStrings(entry, out);
  }
  return out;
}

function verifyCards(
  actual: TurnsScreen['cards'],
  expected: readonly TurnsResult[],
  context: string,
  problems: string[]
): void {
  if (actual.length !== expected.length) {
    problems.push(`${context}: expected ${expected.length} cards, got ${actual.length}`);
    return;
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (actual[i].id !== expected[i].id || actual[i].label !== expected[i].label) {
      problems.push(
        `${context}: card ${i} expected "${expected[i].id}" ("${expected[i].label}"), got "${actual[i].id}" ("${actual[i].label}")`
      );
    }
  }
}

function enumeratePaths(lab: TurnsLab, problems: string[]): TurnsPath[] {
  const byId = new Map(lab.replies.map((reply) => [reply.id, reply]));
  const firstReply = byId.get(lab.first_reply);
  if (!firstReply) {
    problems.push(`Unknown first_reply "${lab.first_reply}"`);
    return [];
  }

  const paths: TurnsPath[] = [];
  const walk = (current: TurnsReply, steps: TurnsPathStep[], ancestors: Set<string>): void => {
    if (!current.results || current.results.length === 0) {
      paths.push({
        name: steps.map((step) => step.result.id).join('/') || current.id,
        firstReply,
        steps,
        terminalReply: current,
      });
      return;
    }
    for (const result of current.results) {
      const next = byId.get(result.next_reply);
      if (!next) {
        problems.push(
          `Reply "${current.id}" result "${result.id}" points to unknown reply "${result.next_reply}"`
        );
        continue;
      }
      if (ancestors.has(next.id)) {
        problems.push(
          `Cycle detected at reply "${next.id}" from "${current.id}" result "${result.id}"`
        );
        continue;
      }
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(next.id);
      walk(next, [...steps, { fromReply: current, result, toReply: next }], nextAncestors);
    }
  };

  walk(firstReply, [], new Set([firstReply.id]));
  return paths;
}

export const turnsForm: LabForm<TurnsLab, TurnsScreen, TurnsDraft, TurnsAction> = {
  form: 'turns',
  actionSchema: TurnsActionSchema,
  open(lab) {
    return {
      screen: {
        goal: lab.goal,
        intro: lab.intro,
        choicesLabel: lab.choices_label,
        messages: lab.messages.map(cloneMessage),
        reply: null,
        cards: [],
        cardsFollow: [],
        cardsReplyId: null,
        pathEnded: false,
        chosenLabels: [],
        endedPaths: [],
        allPathsTaken: false,
        sentCount: 0,
        resendNote: null,
      },
      draft: { cardId: null },
    };
  },
  cleanDraft: cleanTurnsDraft,
  act({ lab, screen, draft }) {
    const nextReply = findNextReply(lab, screen, draft.cardId);
    const sentMessages = listOnScreen(screen, draft).map(cloneMessage);
    const isSecondOrLaterSend = screen.sentCount > 0;

    let cachedFirstChoice: FirstChoice | null = null;
    const getFirstChoice = (): FirstChoice => {
      if (cachedFirstChoice === null) cachedFirstChoice = findFirstChoice(lab);
      return cachedFirstChoice;
    };

    let chosenLabels: string[];
    if (screen.cardsReplyId === null) {
      chosenLabels = [];
    } else {
      const fromCard = screen.cards.find((card) => card.id === draft.cardId)?.label;
      const fromLab = lab.replies
        .find((reply) => reply.id === screen.cardsReplyId)
        ?.results?.find((result) => result.id === draft.cardId)?.label;
      const chosenLabel = fromCard ?? fromLab ?? '';
      chosenLabels = screen.pathEnded
        ? [...getFirstChoice().prefixChosenLabels, chosenLabel]
        : [...screen.chosenLabels, chosenLabel];
    }

    const hasResults = Boolean(nextReply.results && nextReply.results.length > 0);
    const pathEnded = !hasResults;
    const terminalIds = lab.replies
      .filter((reply) => !reply.results || reply.results.length === 0)
      .map((reply) => reply.id);
    const endedPaths =
      pathEnded && !screen.endedPaths.includes(nextReply.id)
        ? [...screen.endedPaths, nextReply.id]
        : [...screen.endedPaths];
    const allPathsTaken =
      terminalIds.length > 0 && terminalIds.every((id) => endedPaths.includes(id));

    let cards: TurnsScreen['cards'];
    let cardsFollow: LabMessage[];
    let cardsReplyId: string;
    let note: string | null;

    if (hasResults) {
      cards = mapCards(nextReply.results);
      cardsFollow = [
        ...sentMessages,
        { name: nextReply.name_in_list ?? '', code: nextReply.code },
      ];
      cardsReplyId = nextReply.id;
      note = nextReply.note ?? null;
    } else {
      const firstChoice = getFirstChoice();
      cards = mapCards(firstChoice.reply.results);
      cardsFollow = firstChoice.cardsFollow;
      cardsReplyId = firstChoice.reply.id;
      note = allPathsTaken ? lab.all_paths_note : (nextReply.note ?? null);
    }

    return {
      screen: {
        goal: lab.goal,
        intro: lab.intro,
        choicesLabel: lab.choices_label,
        messages: sentMessages,
        reply: {
          code: nextReply.code,
          note,
        },
        cards,
        cardsFollow,
        cardsReplyId,
        pathEnded,
        chosenLabels,
        endedPaths,
        allPathsTaken,
        sentCount: sentMessages.length,
        resendNote: isSecondOrLaterSend ? lab.resend_note : null,
      },
      draft: { cardId: null },
      completed: allPathsTaken,
    };
  },
  tutorSummary: summarizeTurnsForTutor,
  dryRun(lab, play) {
    const played: string[] = [];
    const problems: string[] = [];
    const paths = enumeratePaths(lab, problems);
    if (paths.length === 0) return { played, problems };
    if (paths.length < 2) {
      problems.push(`Expected at least 2 paths, found ${paths.length}`);
    }

    let firstChoice: FirstChoice;
    try {
      firstChoice = findFirstChoice(lab);
    } catch (err) {
      problems.push(`firstChoice: ${err instanceof Error ? err.message : String(err)}`);
      return { played, problems };
    }

    // 1. Play each root-to-leaf path independently in a fresh session.
    for (const path of paths) {
      try {
        const player = play();
        const ctx = `path "${path.name}"`;

        const init = player.screen;
        if (init.reply !== null) problems.push(`${ctx} open: expected reply to be null`);
        if (init.cards.length !== 0) {
          problems.push(`${ctx} open: expected 0 cards, got ${init.cards.length}`);
        }
        if (init.sentCount !== 0) {
          problems.push(`${ctx} open: expected sentCount 0, got ${init.sentCount}`);
        }
        if (init.resendNote !== null) {
          problems.push(`${ctx} open: expected resendNote to be null`);
        }
        if (player.completed) problems.push(`${ctx} open: expected completed to be false`);

        const initStrings = collectStrings(init);
        for (const reply of lab.replies) {
          if (initStrings.some((text) => text.includes(reply.code))) {
            problems.push(`${ctx} open: reply "${reply.id}" code leaked into initial screen`);
          }
        }
        if (initStrings.some((text) => text.includes(lab.all_paths_note))) {
          problems.push(`${ctx} open: all_paths_note leaked into initial screen`);
        }

        player.act({ type: 'send' });
        const afterFirst = player.screen;
        if (afterFirst.reply?.code !== path.firstReply.code) {
          problems.push(`${ctx} send 1: reply code did not match "${path.firstReply.id}"`);
        }
        if ((afterFirst.reply?.note ?? null) !== (path.firstReply.note ?? null)) {
          problems.push(`${ctx} send 1: reply note did not match "${path.firstReply.id}"`);
        }
        if (afterFirst.sentCount !== lab.messages.length) {
          problems.push(
            `${ctx} send 1: expected sentCount ${lab.messages.length}, got ${afterFirst.sentCount}`
          );
        }
        if (afterFirst.resendNote !== null) {
          problems.push(`${ctx} send 1: expected resendNote to be null`);
        }
        verifyCards(afterFirst.cards, path.firstReply.results ?? [], `${ctx} send 1`, problems);
        if (afterFirst.pathEnded) {
          problems.push(`${ctx} send 1: expected pathEnded to be false`);
        }
        if (player.completed) {
          problems.push(`${ctx} send 1: expected completed to be false`);
        }

        let prevCount = afterFirst.sentCount;
        for (let i = 0; i < path.steps.length; i += 1) {
          const step = path.steps[i];
          const stepCtx = `${ctx} step ${i + 1} (${step.result.id})`;
          const isLast = i === path.steps.length - 1;

          player.act({ type: 'send' }, { cardId: step.result.id });
          const next = player.screen;

          if (next.reply?.code !== step.toReply.code) {
            problems.push(`${stepCtx}: reply code did not match "${step.toReply.id}"`);
          }
          if (next.sentCount !== prevCount + 2) {
            problems.push(`${stepCtx}: expected sentCount ${prevCount + 2}, got ${next.sentCount}`);
          }
          if (next.resendNote !== lab.resend_note) {
            problems.push(`${stepCtx}: expected resendNote to equal lab.resend_note`);
          }
          if (next.pathEnded !== isLast) {
            problems.push(`${stepCtx}: expected pathEnded ${isLast}, got ${next.pathEnded}`);
          }
          const expectedCards = isLast
            ? (firstChoice.reply.results ?? [])
            : (step.toReply.results ?? []);
          verifyCards(next.cards, expectedCards, stepCtx, problems);

          if (!isLast || paths.length >= 2) {
            const expectedNote = step.toReply.note ?? null;
            if ((next.reply?.note ?? null) !== expectedNote) {
              problems.push(`${stepCtx}: reply note did not match "${step.toReply.id}"`);
            }
          }

          const expectedEnded = isLast ? [step.toReply.id] : [];
          if (
            next.endedPaths.length !== expectedEnded.length ||
            expectedEnded.some((id, idx) => next.endedPaths[idx] !== id)
          ) {
            problems.push(
              `${stepCtx}: expected endedPaths [${expectedEnded.join(', ')}], got [${next.endedPaths.join(', ')}]`
            );
          }
          if ((!isLast || paths.length >= 2) && player.completed) {
            problems.push(`${stepCtx}: expected completed to be false on single path`);
          }

          prevCount = next.sentCount;
        }

        played.push(path.name);
      } catch (err) {
        problems.push(`path "${path.name}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2. Combined multi-path walkthrough in one session, followed by reset.
    let combinedPlayer: ReturnType<typeof play> | null = null;
    try {
      combinedPlayer = play();
      combinedPlayer.act({ type: 'send' });

      for (let pIdx = 0; pIdx < paths.length; pIdx += 1) {
        const path = paths[pIdx];
        const startStep = pIdx === 0 ? 0 : firstChoice.prefixDepth;
        for (let sIdx = startStep; sIdx < path.steps.length; sIdx += 1) {
          combinedPlayer.act({ type: 'send' }, { cardId: path.steps[sIdx].result.id });
        }
        const isLastPath = pIdx === paths.length - 1;
        if (!combinedPlayer.screen.pathEnded) {
          problems.push(`all_paths after "${path.name}": expected pathEnded to be true`);
        }
        if (!isLastPath && combinedPlayer.completed) {
          problems.push(`all_paths after "${path.name}": completed before all paths were taken`);
        }
      }

      const finalScreen = combinedPlayer.screen;
      if (!finalScreen.allPathsTaken) {
        problems.push('all_paths: expected allPathsTaken to be true');
      }
      if (!combinedPlayer.completed) {
        problems.push('all_paths: expected completed to be true');
      }
      if (finalScreen.endedPaths.length !== paths.length) {
        problems.push(
          `all_paths: expected ${paths.length} endedPaths, got ${finalScreen.endedPaths.length}`
        );
      }
      if (finalScreen.reply?.note !== lab.all_paths_note) {
        problems.push('all_paths: expected reply.note to equal lab.all_paths_note');
      }
      played.push('all_paths');
    } catch (err) {
      problems.push(`all_paths: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (combinedPlayer) {
      try {
        combinedPlayer.act({ type: 'reset' });
        const resetScreen = combinedPlayer.screen;
        if (resetScreen.reply !== null) {
          problems.push('reset: expected reply to be null');
        }
        if (resetScreen.sentCount !== 0) {
          problems.push(`reset: expected sentCount 0, got ${resetScreen.sentCount}`);
        }
        if (resetScreen.endedPaths.length !== 0) {
          problems.push(`reset: expected 0 endedPaths, got ${resetScreen.endedPaths.length}`);
        }
        if (resetScreen.allPathsTaken) {
          problems.push('reset: expected allPathsTaken to be false');
        }
        if (combinedPlayer.completed) {
          problems.push('reset: expected completed to be false');
        }
        if (resetScreen.cards.length !== 0) {
          problems.push(`reset: expected 0 cards, got ${resetScreen.cards.length}`);
        }
        if (resetScreen.resendNote !== null) {
          problems.push('reset: expected resendNote to be null');
        }
        played.push('reset');
      } catch (err) {
        problems.push(`reset: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return { played, problems };
  },
};
