import { z } from 'zod';
import { LabActionError, type LabForm } from '../../shared/form';
import { listPieceOrders } from '../../shared/orders';
import { cleanBuildDraft, composeNextMessage, findBuildOutcome } from './evaluate';
import type { BuildLab } from './schema';
import { summarizeBuildForTutor } from './tutor-summary';
import type { BuildAction, BuildDraft, BuildScreen } from './types';

const BuildActionSchema: z.ZodType<BuildAction> = z.object({ type: z.literal('send') }).strict();

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export const buildForm: LabForm<BuildLab, BuildScreen, BuildDraft, BuildAction> = {
  form: 'build',
  actionSchema: BuildActionSchema,
  open(lab) {
    const first = lab.rounds[0];
    return {
      screen: {
        goal: lab.goal,
        messages: lab.messages.map((m) => ({ name: m.name, code: m.code })),
        round: 0,
        piecesLabel: first.pieces_label,
        nextMessageName: first.next_message_name,
        pieces: first.pieces.map((p) => ({ id: p.id, label: p.label, code: p.code })),
        answer: null,
        finished: false,
      },
      draft: { pieces: [] },
    };
  },
  cleanDraft: cleanBuildDraft,
  act({ lab, screen, draft }) {
    if (screen.finished) {
      throw new LabActionError('This exercise is finished. Press Reset to start again.', 400);
    }
    const round = lab.rounds[screen.round];
    if (!round) {
      throw new LabActionError('This round is no longer active.', 400);
    }
    const pieces = cleanBuildDraft(screen, draft).pieces;
    if (pieces.length === 0) {
      throw new LabActionError('Add at least one piece to the next message first.', 400);
    }
    const outcome = findBuildOutcome(round, pieces);
    const labelById = new Map(round.pieces.map((p) => [p.id, p.label]));
    for (const p of screen.pieces) {
      if (!labelById.has(p.id)) labelById.set(p.id, p.label);
    }
    const sentLabels = pieces.map((id) => labelById.get(id) ?? id);

    switch (outcome.type) {
      case 'error':
      case 'reply':
        return {
          screen: {
            ...screen,
            answer: {
              type: outcome.type,
              code: outcome.code,
              why: outcome.why,
              sentLabels,
            },
            finished: false,
          },
          draft: { pieces: [...pieces] },
          completed: false,
        };
      case 'next_round': {
        const nextIdx = screen.round + 1;
        const nextRound = lab.rounds[nextIdx];
        if (!nextRound) {
          throw new LabActionError('No next round is available.', 400);
        }
        return {
          screen: {
            ...screen,
            messages: [
              ...screen.messages,
              { name: round.next_message_name, code: composeNextMessage(round.pieces, pieces) },
              { name: outcome.name_in_list, code: outcome.code },
            ],
            round: nextIdx,
            piecesLabel: nextRound.pieces_label,
            nextMessageName: nextRound.next_message_name,
            pieces: nextRound.pieces.map((p) => ({ id: p.id, label: p.label, code: p.code })),
            answer: {
              type: 'next_round',
              code: outcome.code,
              why: outcome.why ?? null,
              sentLabels,
            },
            finished: false,
          },
          draft: { pieces: [] },
          completed: false,
        };
      }
      case 'done':
        return {
          screen: {
            ...screen,
            answer: {
              type: 'done',
              code: outcome.code,
              why: outcome.why,
              sentLabels,
            },
            finished: true,
          },
          draft: { pieces: [...pieces] },
          completed: true,
        };
    }
  },
  tutorSummary: summarizeBuildForTutor,
  dryRun(lab, play) {
    const played: string[] = [];
    const problems: string[] = [];
    const pathToRound: string[][] = [];
    let reachedLastRound = true;

    for (let r = 0; r < lab.rounds.length; r += 1) {
      const round = lab.rounds[r];
      const orders = listPieceOrders(round.pieces.map((p) => p.id));

      for (const order of orders) {
        const tag = `${round.id}:${order.join('+')}`;
        played.push(tag);
        try {
          const player = play();
          let reached = true;
          for (let k = 0; k < pathToRound.length; k += 1) {
            player.act({ type: 'send' }, { pieces: pathToRound[k] });
            if (player.screen.round !== k + 1) {
              problems.push(
                `${tag}: prefix step ${k} did not advance to round ${k + 1} (got ${player.screen.round})`
              );
              reached = false;
              break;
            }
          }
          if (!reached) continue;
          if (player.screen.round !== r) {
            problems.push(`${tag}: expected round ${r} before send, got ${player.screen.round}`);
            continue;
          }

          const prevMessageCount = player.screen.messages.length;
          const expected = findBuildOutcome(round, order);
          player.act({ type: 'send' }, { pieces: order });

          const { screen, draft, completed } = player;
          const answer = screen.answer;
          const expectedWhy = expected.why ?? null;

          if (!answer) {
            problems.push(`${tag}: expected answer "${expected.type}", got null`);
          } else {
            if (answer.type !== expected.type) {
              problems.push(
                `${tag}: expected answer.type "${expected.type}", got "${answer.type}"`
              );
            }
            if (answer.code !== expected.code) {
              problems.push(`${tag}: answer.code did not match table row`);
            }
            if (answer.why !== expectedWhy) {
              problems.push(
                `${tag}: expected answer.why ${JSON.stringify(expectedWhy)}, got ${JSON.stringify(answer.why)}`
              );
            }
          }

          if (expected.type === 'error' || expected.type === 'reply') {
            if (screen.round !== r) {
              problems.push(`${tag}: expected round ${r}, got ${screen.round}`);
            }
            if (screen.finished !== false) {
              problems.push(`${tag}: expected finished=false, got ${String(screen.finished)}`);
            }
            if (completed !== false) {
              problems.push(`${tag}: expected completed=false, got ${String(completed)}`);
            }
            if (screen.messages.length !== prevMessageCount) {
              problems.push(
                `${tag}: expected ${prevMessageCount} messages, got ${screen.messages.length}`
              );
            }
            if (!sameStringList(draft.pieces, order)) {
              problems.push(
                `${tag}: expected draft.pieces [${order.join(', ')}], got [${draft.pieces.join(', ')}]`
              );
            }
          } else if (expected.type === 'next_round') {
            if (screen.round !== r + 1) {
              problems.push(`${tag}: expected round ${r + 1}, got ${screen.round}`);
            }
            if (screen.finished !== false) {
              problems.push(`${tag}: expected finished=false, got ${String(screen.finished)}`);
            }
            if (completed !== false) {
              problems.push(`${tag}: expected completed=false, got ${String(completed)}`);
            }
            if (screen.messages.length !== prevMessageCount + 2) {
              problems.push(
                `${tag}: expected ${prevMessageCount + 2} messages, got ${screen.messages.length}`
              );
            }
            if (draft.pieces.length !== 0) {
              problems.push(
                `${tag}: expected empty draft.pieces after next_round, got [${draft.pieces.join(', ')}]`
              );
            }
          } else {
            if (screen.round !== r) {
              problems.push(`${tag}: expected round ${r}, got ${screen.round}`);
            }
            if (screen.finished !== true) {
              problems.push(`${tag}: expected finished=true, got ${String(screen.finished)}`);
            }
            if (completed !== true) {
              problems.push(`${tag}: expected completed=true, got ${String(completed)}`);
            }
            if (screen.messages.length !== prevMessageCount) {
              problems.push(
                `${tag}: expected ${prevMessageCount} messages, got ${screen.messages.length}`
              );
            }
            if (!sameStringList(draft.pieces, order)) {
              problems.push(
                `${tag}: expected draft.pieces [${order.join(', ')}], got [${draft.pieces.join(', ')}]`
              );
            }
          }
        } catch (err) {
          problems.push(`${tag}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (r < lab.rounds.length - 1) {
        const nextRow = round.results.find((row) => row.outcome.type === 'next_round');
        if (!nextRow || nextRow.pieces.length === 0) {
          problems.push(
            `round "${round.id}": missing "next_round" row to advance to round ${r + 1}`
          );
          reachedLastRound = false;
          break;
        }
        pathToRound.push(nextRow.pieces[0]);
      }
    }

    played.push('reset');
    if (!reachedLastRound) {
      problems.push('reset: could not reach the last round');
    } else {
      const lastRound = lab.rounds[lab.rounds.length - 1];
      const doneRow = lastRound?.results.find((row) => row.outcome.type === 'done');
      if (!doneRow || doneRow.pieces.length === 0) {
        problems.push(`reset: last round "${lastRound?.id ?? 'unknown'}" has no "done" row`);
      } else {
        try {
          const player = play();
          for (const stepPieces of pathToRound) {
            player.act({ type: 'send' }, { pieces: stepPieces });
          }
          player.act({ type: 'send' }, { pieces: doneRow.pieces[0] });
          if (player.completed !== true) {
            problems.push(
              `reset: expected completed=true before reset, got ${String(player.completed)}`
            );
          }
          player.act({ type: 'reset' });
          if (player.screen.round !== 0) {
            problems.push(`reset: expected round 0, got ${player.screen.round}`);
          }
          if (player.screen.answer !== null) {
            problems.push('reset: expected answer=null');
          }
          if (player.screen.finished !== false) {
            problems.push(`reset: expected finished=false, got ${String(player.screen.finished)}`);
          }
          if (player.completed !== false) {
            problems.push(`reset: expected completed=false, got ${String(player.completed)}`);
          }
          if (player.draft.pieces.length !== 0) {
            problems.push(
              `reset: expected empty draft.pieces, got [${player.draft.pieces.join(', ')}]`
            );
          }
          if (player.screen.messages.length !== lab.messages.length) {
            problems.push(
              `reset: expected ${lab.messages.length} messages, got ${player.screen.messages.length}`
            );
          }
        } catch (err) {
          problems.push(`reset: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    return { played, problems };
  },
};
