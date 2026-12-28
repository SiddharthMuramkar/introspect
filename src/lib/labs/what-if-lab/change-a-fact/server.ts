import { z } from 'zod';
import { LabActionError, type LabForm, type LabPlayer } from '../../shared/form';
import { listCombinations } from '../../shared/settings';
import { LabIdSchema } from '../../shared/text-schema';
import { cleanChangeAFactDraft, findBestAnswer } from './evaluate';
import type { CaseSentence, ChangeAFactLab } from './schema';
import { summarizeChangeAFactForTutor } from './tutor-summary';
import type { ChangeAFactAction, ChangeAFactDraft, ChangeAFactScreen, FactState } from './types';

const ChangeAFactActionSchema: z.ZodType<ChangeAFactAction> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('click_sentence'), sentenceId: LabIdSchema }).strict(),
  z
    .object({ type: z.literal('switch_fact'), factId: LabIdSchema, to: z.enum(['start', 'other']) })
    .strict(),
  z.object({ type: z.literal('pick_answer'), answerId: LabIdSchema }).strict(),
  z.object({ type: z.literal('next') }).strict(),
]);

type FactSentence = CaseSentence & { other: string };

function factSentences(lab: ChangeAFactLab): FactSentence[] {
  return lab.sentences.filter((s): s is FactSentence => typeof s.other === 'string');
}

function startFactStates(lab: ChangeAFactLab): Record<string, FactState> {
  return Object.fromEntries(factSentences(lab).map((s) => [s.id, 'start' as const]));
}

function buildFactsMap(
  lab: ChangeAFactLab,
  states: Record<string, FactState>
): NonNullable<ChangeAFactScreen['facts']> {
  return Object.fromEntries(
    factSentences(lab).map((s) => [
      s.id,
      {
        start: s.text,
        other: s.other,
        state: states[s.id] ?? 'start',
      },
    ])
  );
}

function extractFactStates(
  facts: NonNullable<ChangeAFactScreen['facts']>
): Record<string, FactState> {
  return Object.fromEntries(Object.entries(facts).map(([id, fact]) => [id, fact.state]));
}

function buildSummary(lab: ChangeAFactLab): NonNullable<ChangeAFactScreen['summary']> {
  return lab.answers
    .filter((a): a is typeof a & { fits: string } => typeof a.fits === 'string')
    .map((a) => ({ answerId: a.id, fits: a.fits }));
}

function flipState(state: FactState): FactState {
  return state === 'start' ? 'other' : 'start';
}

export const changeAFactForm: LabForm<
  ChangeAFactLab,
  ChangeAFactScreen,
  ChangeAFactDraft,
  ChangeAFactAction
> = {
  form: 'change_a_fact',
  actionSchema: ChangeAFactActionSchema,

  open(lab) {
    const screen: ChangeAFactScreen = {
      phase: 'find',
      task: lab.first_task,
      sentences: lab.sentences.map(({ id, text }) => ({ id, text })),
      facts: null,
      answers: lab.answers.map(({ id, text }) => ({ id, text })),
      bestAnswerId: findBestAnswer(lab, startFactStates(lab)).best,
      reply: null,
      clickedSentenceId: null,
      pickedAnswerId: null,
      solved: false,
      round: null,
      roundStart: null,
      summary: null,
    };
    return { screen, draft: {} };
  },

  cleanDraft: cleanChangeAFactDraft,

  act({ lab, screen, action }) {
    switch (action.type) {
      case 'click_sentence': {
        if (screen.phase !== 'find') {
          throw new LabActionError('You cannot choose a sentence in this round.', 400);
        }
        if (screen.solved) {
          throw new LabActionError('Press Next question to go on.', 400);
        }
        const sentence = lab.sentences.find((s) => s.id === action.sentenceId);
        if (!sentence) {
          throw new LabActionError('That sentence is not part of this case.', 400);
        }
        if (sentence.decides === true) {
          return {
            screen: {
              ...screen,
              phase: 'find',
              facts: null,
              clickedSentenceId: sentence.id,
              reply: { tone: 'right', text: sentence.reply },
              solved: true,
            },
            draft: {},
            completed: false,
          };
        }
        return {
          screen: {
            ...screen,
            phase: 'find',
            facts: null,
            clickedSentenceId: sentence.id,
            reply: { tone: 'wrong', text: sentence.reply },
            solved: false,
          },
          draft: {},
          completed: false,
        };
      }

      case 'next': {
        if (screen.phase === 'free') {
          throw new LabActionError('All rounds are already finished.', 400);
        }
        if (!screen.solved) {
          throw new LabActionError('Finish this task before moving to the next question.', 400);
        }
        const nextRoundIndex = screen.phase === 'find' ? 0 : (screen.round ?? 0) + 1;
        if (screen.phase !== 'find' && screen.facts === null) {
          throw new LabActionError('This round cannot move on right now.', 400);
        }
        const currentStates =
          screen.phase === 'find' ? startFactStates(lab) : extractFactStates(screen.facts!);

        if (nextRoundIndex >= lab.rounds.length) {
          return {
            screen: {
              ...screen,
              phase: 'free',
              task: lab.free_task,
              facts: buildFactsMap(lab, currentStates),
              bestAnswerId: findBestAnswer(lab, currentStates).best,
              reply: screen.reply ? { tone: 'neutral', text: screen.reply.text } : null,
              clickedSentenceId: null,
              pickedAnswerId: null,
              solved: false,
              round: null,
              roundStart: null,
              summary: buildSummary(lab),
            },
            draft: {},
            completed: true,
          };
        }

        const round = lab.rounds[nextRoundIndex];
        if (round.type === 'switch') {
          return {
            screen: {
              ...screen,
              phase: 'switch',
              task: round.task,
              facts: buildFactsMap(lab, currentStates),
              bestAnswerId: findBestAnswer(lab, currentStates).best,
              reply: null,
              clickedSentenceId: null,
              pickedAnswerId: null,
              solved: false,
              round: nextRoundIndex,
              roundStart: { ...currentStates },
              summary: null,
            },
            draft: {},
            completed: false,
          };
        }

        const flippedStates: Record<string, FactState> = {
          ...currentStates,
          [round.switches]: flipState(currentStates[round.switches] ?? 'start'),
        };
        return {
          screen: {
            ...screen,
            phase: 'trick',
            task: round.task,
            facts: buildFactsMap(lab, flippedStates),
            bestAnswerId: null,
            reply: null,
            clickedSentenceId: null,
            pickedAnswerId: null,
            solved: false,
            round: nextRoundIndex,
            roundStart: { ...flippedStates },
            summary: null,
          },
          draft: {},
          completed: false,
        };
      }

      case 'switch_fact': {
        if (screen.phase === 'find') {
          throw new LabActionError('Find the deciding sentence first.', 400);
        }
        if (screen.phase === 'trick') {
          throw new LabActionError('Pick the best answer for this round.', 400);
        }
        if (screen.phase === 'switch' && screen.solved) {
          throw new LabActionError('Press Next question to go on.', 400);
        }
        if (screen.facts === null || !Object.hasOwn(screen.facts, action.factId)) {
          throw new LabActionError('That fact cannot be switched.', 400);
        }

        if (screen.phase === 'free') {
          const currentStates = extractFactStates(screen.facts);
          const nextStates: Record<string, FactState> = {
            ...currentStates,
            [action.factId]: action.to,
          };
          const row = findBestAnswer(lab, nextStates);
          return {
            screen: {
              ...screen,
              phase: 'free',
              task: lab.free_task,
              facts: buildFactsMap(lab, nextStates),
              bestAnswerId: row.best,
              reply: { tone: 'neutral', text: row.why },
              clickedSentenceId: null,
              pickedAnswerId: null,
              solved: false,
              round: null,
              roundStart: null,
              summary: screen.summary ?? buildSummary(lab),
            },
            draft: {},
            completed: true,
          };
        }

        const roundIndex = screen.round;
        const round = roundIndex !== null ? lab.rounds[roundIndex] : undefined;
        if (
          roundIndex === null ||
          !round ||
          round.type !== 'switch' ||
          screen.roundStart === null ||
          !Object.hasOwn(screen.roundStart, action.factId)
        ) {
          throw new LabActionError('This round cannot switch facts right now.', 400);
        }

        if (action.to === screen.roundStart[action.factId]) {
          const nextStates: Record<string, FactState> = { ...screen.roundStart };
          const bestAnswerId = findBestAnswer(lab, nextStates).best;
          return {
            screen: {
              ...screen,
              phase: 'switch',
              facts: buildFactsMap(lab, nextStates),
              bestAnswerId,
              reply: null,
              solved: false,
            },
            draft: {},
            completed: false,
          };
        }

        if (!Object.hasOwn(round.replies, action.factId)) {
          throw new LabActionError('That fact cannot be switched.', 400);
        }

        const nextStates: Record<string, FactState> = {
          ...screen.roundStart,
          [action.factId]: action.to,
        };
        const row = findBestAnswer(lab, nextStates);
        const replyText = round.replies[action.factId];
        const isSolved = row.best === round.target;

        if (!isSolved) {
          return {
            screen: {
              ...screen,
              phase: 'switch',
              facts: buildFactsMap(lab, nextStates),
              bestAnswerId: row.best,
              reply: { tone: 'wrong', text: replyText },
              solved: false,
            },
            draft: {},
            completed: false,
          };
        }

        const isLastRound = roundIndex === lab.rounds.length - 1;
        if (!isLastRound) {
          return {
            screen: {
              ...screen,
              phase: 'switch',
              facts: buildFactsMap(lab, nextStates),
              bestAnswerId: row.best,
              reply: { tone: 'right', text: replyText },
              solved: true,
            },
            draft: {},
            completed: false,
          };
        }

        return {
          screen: {
            ...screen,
            phase: 'free',
            task: lab.free_task,
            facts: buildFactsMap(lab, nextStates),
            bestAnswerId: row.best,
            reply: { tone: 'neutral', text: replyText },
            clickedSentenceId: null,
            pickedAnswerId: null,
            solved: false,
            round: null,
            roundStart: null,
            summary: buildSummary(lab),
          },
          draft: {},
          completed: true,
        };
      }

      case 'pick_answer': {
        if (screen.phase !== 'trick') {
          throw new LabActionError(
            'You can only pick an answer when the task asks which answer is best.',
            400
          );
        }
        if (screen.solved) {
          throw new LabActionError('Press Next question to go on.', 400);
        }
        if (!lab.answers.some((a) => a.id === action.answerId)) {
          throw new LabActionError('That answer is not part of this case.', 400);
        }
        const roundIndex = screen.round;
        const round = roundIndex !== null ? lab.rounds[roundIndex] : undefined;
        if (roundIndex === null || !round || round.type !== 'trick' || screen.facts === null) {
          throw new LabActionError('This round is not asking for an answer right now.', 400);
        }

        const currentStates = extractFactStates(screen.facts);
        const row = findBestAnswer(lab, currentStates);
        const isRight = action.answerId === row.best;
        const isLastRound = roundIndex === lab.rounds.length - 1;

        if (!isLastRound || !isRight) {
          return {
            screen: {
              ...screen,
              phase: 'trick',
              bestAnswerId: row.best,
              pickedAnswerId: action.answerId,
              reply: { tone: isRight ? 'right' : 'wrong', text: round.reply },
              solved: true,
            },
            draft: {},
            completed: false,
          };
        }

        return {
          screen: {
            ...screen,
            phase: 'free',
            task: lab.free_task,
            bestAnswerId: row.best,
            pickedAnswerId: null,
            reply: { tone: 'neutral', text: round.reply },
            clickedSentenceId: null,
            solved: false,
            round: null,
            roundStart: null,
            summary: buildSummary(lab),
          },
          draft: {},
          completed: true,
        };
      }

      default: {
        const exhaustive: never = action;
        void exhaustive;
        throw new LabActionError('That action is not allowed.', 400);
      }
    }
  },

  tutorSummary: summarizeChangeAFactForTutor,

  dryRun(lab, play) {
    const played: string[] = [];
    const problems: string[] = [];

    const check = (ok: boolean, message: string): void => {
      if (!ok) problems.push(message);
    };

    const safeAct = (
      player: LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>,
      action: ChangeAFactAction | { type: 'reset' },
      context: string
    ): boolean => {
      try {
        player.act(action);
        return true;
      } catch (err) {
        problems.push(`${context}: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    };

    const safeFindRow = (
      states: Record<string, FactState>,
      context: string
    ): ChangeAFactLab['results'][number] | null => {
      try {
        return findBestAnswer(lab, states);
      } catch (err) {
        problems.push(`${context}: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    };

    const facts = factSentences(lab);
    const factIds = facts.map((s) => s.id);
    const initialStates = startFactStates(lab);
    const startRow = safeFindRow(initialStates, 'open');
    const startBest = startRow?.best ?? null;
    const expectedSummary = buildSummary(lab);

    const sameFactStates = (
      a: Record<string, FactState>,
      b: Record<string, FactState>
    ): boolean => factIds.every((id) => a[id] === b[id]);

    const checkSummary = (screen: ChangeAFactScreen, context: string): void => {
      if (screen.summary === null) {
        problems.push(`${context}: expected summary to be present`);
        return;
      }
      const matches =
        screen.summary.length === expectedSummary.length &&
        expectedSummary.every(
          (exp, idx) =>
            screen.summary?.[idx]?.answerId === exp.answerId &&
            screen.summary?.[idx]?.fits === exp.fits
        );
      check(matches, `${context}: summary does not match answers with fits`);
    };

    let main: LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
    try {
      main = play();
    } catch (err) {
      problems.push(`open: ${err instanceof Error ? err.message : String(err)}`);
      return { played, problems };
    }

    played.push('open');
    check(main.screen.phase === 'find', `open: expected phase "find", got "${main.screen.phase}"`);
    check(main.screen.facts === null, 'open: expected facts to be null in phase "find"');
    check(main.screen.summary === null, 'open: expected summary to be null on open');
    check(main.screen.reply === null, 'open: expected reply to be null on open');
    check(main.screen.solved === false, 'open: expected solved to be false on open');
    check(main.completed === false, 'open: expected completed to be false on open');
    if (startBest !== null) {
      check(
        main.screen.bestAnswerId === startBest,
        `open: expected bestAnswerId "${startBest}", got "${String(main.screen.bestAnswerId)}"`
      );
    }

    const nonDeciding = lab.sentences.filter((s) => s.decides !== true);
    const deciding = lab.sentences.filter((s) => s.decides === true);

    for (const s of nonDeciding) {
      const label = `find:${s.id}`;
      played.push(label);
      if (safeAct(main, { type: 'click_sentence', sentenceId: s.id }, label)) {
        check(main.screen.phase === 'find', `${label}: expected phase "find"`);
        check(main.screen.solved === false, `${label}: expected solved false`);
        check(main.screen.facts === null, `${label}: expected facts null`);
        check(main.screen.clickedSentenceId === s.id, `${label}: clickedSentenceId mismatch`);
        check(main.screen.reply?.tone === 'wrong', `${label}: expected wrong reply tone`);
        check(main.screen.reply?.text === s.reply, `${label}: reply text mismatch`);
        check(main.completed === false, `${label}: expected completed false`);
      }
    }

    if (deciding.length === 0) {
      problems.push('find: lab has no deciding sentence');
      return { played, problems };
    }

    for (let d = 0; d < deciding.length; d++) {
      const s = deciding[d];
      const label = `find:${s.id}`;
      let player = main;
      if (d > 0) {
        try {
          player = play();
        } catch (err) {
          problems.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
      }
      played.push(label);
      if (safeAct(player, { type: 'click_sentence', sentenceId: s.id }, label)) {
        check(player.screen.phase === 'find', `${label}: expected phase "find"`);
        check(player.screen.solved === true, `${label}: expected solved true`);
        check(player.screen.facts === null, `${label}: expected facts null`);
        check(player.screen.clickedSentenceId === s.id, `${label}: clickedSentenceId mismatch`);
        check(player.screen.reply?.tone === 'right', `${label}: expected right reply tone`);
        check(player.screen.reply?.text === s.reply, `${label}: reply text mismatch`);
        check(player.completed === false, `${label}: expected completed false`);
      }
    }

    const replayActions: ChangeAFactAction[] = [
      { type: 'click_sentence', sentenceId: deciding[0].id },
    ];

    if (!safeAct(main, { type: 'next' }, 'find:next')) {
      return { played, problems };
    }
    replayActions.push({ type: 'next' });

    let trackedStates: Record<string, FactState> = { ...initialStates };

    for (let i = 0; i < lab.rounds.length; i++) {
      const round = lab.rounds[i];
      const isLastRound = i === lab.rounds.length - 1;

      if (round.type === 'switch') {
        const prefix = `round_${i}`;
        check(
          main.screen.phase === 'switch',
          `${prefix}: expected phase "switch", got "${main.screen.phase}"`
        );
        check(main.screen.round === i, `${prefix}: expected round ${i}, got ${String(main.screen.round)}`);
        check(main.screen.reply === null, `${prefix}: expected reply null at round start`);
        check(main.screen.solved === false, `${prefix}: expected solved false at round start`);
        check(main.completed === false, `${prefix}: expected completed false at round start`);

        if (main.screen.facts === null || main.screen.roundStart === null) {
          problems.push(`${prefix}: expected facts and roundStart to be present`);
          break;
        }

        const roundStart: Record<string, FactState> = { ...main.screen.roundStart };
        check(
          sameFactStates(roundStart, trackedStates),
          `${prefix}: roundStart does not match prior round end state`
        );
        const roundStartRow = safeFindRow(roundStart, `${prefix}:start`);
        if (roundStartRow) {
          check(
            main.screen.bestAnswerId === roundStartRow.best,
            `${prefix}: expected start bestAnswerId "${roundStartRow.best}", got "${String(main.screen.bestAnswerId)}"`
          );
        }

        const wrongFids: string[] = [];
        const solvingFids: string[] = [];
        for (const fid of factIds) {
          const flippedStates: Record<string, FactState> = {
            ...roundStart,
            [fid]: flipState(roundStart[fid]),
          };
          const row = safeFindRow(flippedStates, `${prefix}:lookup:${fid}`);
          if (!row) continue;
          if (row.best === round.target) {
            solvingFids.push(fid);
          } else {
            wrongFids.push(fid);
          }
        }

        let lastWrongFid: string | null = null;
        for (const fid of wrongFids) {
          const flippedTo = flipState(roundStart[fid]);
          const expectedStates: Record<string, FactState> = { ...roundStart, [fid]: flippedTo };
          const expectedRow = safeFindRow(expectedStates, `${prefix}:wrong:${fid}`);
          const label = `${prefix}:wrong:${fid}`;
          played.push(label);
          if (safeAct(main, { type: 'switch_fact', factId: fid, to: flippedTo }, label)) {
            lastWrongFid = fid;
            check(main.screen.phase === 'switch', `${label}: expected phase "switch"`);
            check(main.screen.solved === false, `${label}: expected solved false`);
            check(main.completed === false, `${label}: expected completed false`);
            check(main.screen.reply?.tone === 'wrong', `${label}: expected wrong reply tone`);
            check(main.screen.reply?.text === round.replies[fid], `${label}: reply text mismatch`);
            if (expectedRow) {
              check(
                main.screen.bestAnswerId === expectedRow.best,
                `${label}: expected bestAnswerId "${expectedRow.best}", got "${String(main.screen.bestAnswerId)}"`
              );
            }
            if (main.screen.facts !== null) {
              check(
                sameFactStates(extractFactStates(main.screen.facts), expectedStates),
                `${label}: expected only "${fid}" to change from roundStart`
              );
            } else {
              problems.push(`${label}: expected facts to be non-null`);
            }
          }
        }

        if (lastWrongFid !== null) {
          const revertLabel = `${prefix}:revert:${lastWrongFid}`;
          played.push(revertLabel);
          if (
            safeAct(
              main,
              { type: 'switch_fact', factId: lastWrongFid, to: roundStart[lastWrongFid] },
              revertLabel
            )
          ) {
            check(main.screen.phase === 'switch', `${revertLabel}: expected phase "switch"`);
            check(main.screen.solved === false, `${revertLabel}: expected solved false`);
            check(main.completed === false, `${revertLabel}: expected completed false`);
            check(main.screen.reply === null, `${revertLabel}: expected reply null after revert`);
            if (roundStartRow) {
              check(
                main.screen.bestAnswerId === roundStartRow.best,
                `${revertLabel}: expected bestAnswerId "${roundStartRow.best}", got "${String(main.screen.bestAnswerId)}"`
              );
            }
            if (main.screen.facts !== null) {
              check(
                sameFactStates(extractFactStates(main.screen.facts), roundStart),
                `${revertLabel}: expected facts to revert to roundStart`
              );
            } else {
              problems.push(`${revertLabel}: expected facts to be non-null`);
            }
          }
        }

        if (isLastRound ? solvingFids.length < 1 : solvingFids.length !== 1) {
          problems.push(
            isLastRound
              ? `${prefix}: expected at least 1 solving fact switch on final round, found ${solvingFids.length}`
              : `${prefix}: expected exactly 1 solving fact switch, found ${solvingFids.length}`
          );
          break;
        }

        const prefixActions = [...replayActions];
        const solvingFid = solvingFids[0];
        const solveTo = flipState(roundStart[solvingFid]);
        const solvedStates: Record<string, FactState> = { ...roundStart, [solvingFid]: solveTo };
        const solveLabel = `${prefix}:solve:${solvingFid}`;
        const solveAction: ChangeAFactAction = {
          type: 'switch_fact',
          factId: solvingFid,
          to: solveTo,
        };
        played.push(solveLabel);
        if (!safeAct(main, solveAction, solveLabel)) {
          break;
        }
        replayActions.push(solveAction);
        trackedStates = solvedStates;

        check(
          main.screen.bestAnswerId === round.target,
          `${solveLabel}: expected bestAnswerId "${round.target}", got "${String(main.screen.bestAnswerId)}"`
        );
        check(
          main.screen.reply?.text === round.replies[solvingFid],
          `${solveLabel}: reply text mismatch`
        );
        if (main.screen.facts !== null) {
          check(
            sameFactStates(extractFactStates(main.screen.facts), solvedStates),
            `${solveLabel}: unexpected fact states after solving`
          );
        } else {
          problems.push(`${solveLabel}: expected facts to be non-null`);
        }

        if (!isLastRound) {
          check(main.screen.phase === 'switch', `${solveLabel}: expected phase "switch"`);
          check(main.screen.solved === true, `${solveLabel}: expected solved true`);
          check(main.completed === false, `${solveLabel}: expected completed false`);
          check(main.screen.reply?.tone === 'right', `${solveLabel}: expected right reply tone`);
          if (!safeAct(main, { type: 'next' }, `${prefix}:next`)) {
            break;
          }
          replayActions.push({ type: 'next' });
        } else {
          check(
            main.screen.phase === 'free',
            `${solveLabel}: expected phase "free" after last round`
          );
          check(main.screen.solved === false, `${solveLabel}: expected solved false in phase "free"`);
          check(main.completed === true, `${solveLabel}: expected completed true after last round`);
          check(
            main.screen.reply?.tone === 'neutral',
            `${solveLabel}: expected neutral reply tone in phase "free"`
          );
          check(main.screen.round === null, `${solveLabel}: expected round null in phase "free"`);
          check(
            main.screen.roundStart === null,
            `${solveLabel}: expected roundStart null in phase "free"`
          );
          checkSummary(main.screen, solveLabel);

          for (const altFid of solvingFids.slice(1)) {
            const altTo = flipState(roundStart[altFid]);
            const altStates: Record<string, FactState> = { ...roundStart, [altFid]: altTo };
            const altLabel = `${prefix}:solve:${altFid}`;
            let altPlayer: LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction> | null =
              null;
            try {
              altPlayer = play();
            } catch (err) {
              problems.push(`${altLabel}: ${err instanceof Error ? err.message : String(err)}`);
              continue;
            }
            let replayedOk = true;
            for (const prevAction of prefixActions) {
              if (!safeAct(altPlayer, prevAction, `${altLabel}:replay`)) {
                replayedOk = false;
                break;
              }
            }
            played.push(altLabel);
            if (
              replayedOk &&
              safeAct(altPlayer, { type: 'switch_fact', factId: altFid, to: altTo }, altLabel)
            ) {
              check(
                altPlayer.screen.phase === 'free',
                `${altLabel}: expected phase "free" after last round`
              );
              check(
                altPlayer.screen.solved === false,
                `${altLabel}: expected solved false in phase "free"`
              );
              check(
                altPlayer.completed === true,
                `${altLabel}: expected completed true after last round`
              );
              check(
                altPlayer.screen.bestAnswerId === round.target,
                `${altLabel}: expected bestAnswerId "${round.target}", got "${String(altPlayer.screen.bestAnswerId)}"`
              );
              check(
                altPlayer.screen.reply?.tone === 'neutral',
                `${altLabel}: expected neutral reply tone in phase "free"`
              );
              check(
                altPlayer.screen.reply?.text === round.replies[altFid],
                `${altLabel}: reply text mismatch`
              );
              check(
                altPlayer.screen.round === null,
                `${altLabel}: expected round null in phase "free"`
              );
              check(
                altPlayer.screen.roundStart === null,
                `${altLabel}: expected roundStart null in phase "free"`
              );
              if (altPlayer.screen.facts !== null) {
                check(
                  sameFactStates(extractFactStates(altPlayer.screen.facts), altStates),
                  `${altLabel}: unexpected fact states after solving`
                );
              } else {
                problems.push(`${altLabel}: expected facts to be non-null`);
              }
              checkSummary(altPlayer.screen, altLabel);
            }
          }
        }
      } else {
        const prefix = `round_${i}`;
        const expectedFlipped: Record<string, FactState> = {
          ...trackedStates,
          [round.switches]: flipState(trackedStates[round.switches] ?? 'start'),
        };

        check(
          main.screen.phase === 'trick',
          `${prefix}: expected phase "trick", got "${main.screen.phase}"`
        );
        check(main.screen.round === i, `${prefix}: expected round ${i}, got ${String(main.screen.round)}`);
        check(main.screen.bestAnswerId === null, `${prefix}: expected bestAnswerId null before pick`);
        check(main.screen.reply === null, `${prefix}: expected reply null before pick`);
        check(main.screen.solved === false, `${prefix}: expected solved false before pick`);
        check(main.completed === false, `${prefix}: expected completed false before pick`);

        if (main.screen.facts !== null) {
          check(
            main.screen.facts[round.switches]?.state === expectedFlipped[round.switches],
            `${prefix}: expected "${round.switches}" to flip to "${expectedFlipped[round.switches]}"`
          );
          check(
            sameFactStates(extractFactStates(main.screen.facts), expectedFlipped),
            `${prefix}: unexpected fact states on entering trick round`
          );
        } else {
          problems.push(`${prefix}: expected facts to be non-null in trick round`);
        }

        trackedStates = expectedFlipped;
        const prefixActions = [...replayActions];
        const expectedRow = safeFindRow(expectedFlipped, `${prefix}:trick`);
        if (!expectedRow) break;
        const expectedBest = expectedRow.best;

        const rightLabel = `${prefix}:trick:right:${expectedBest}`;
        const rightAction: ChangeAFactAction = { type: 'pick_answer', answerId: expectedBest };
        played.push(rightLabel);
        if (safeAct(main, rightAction, rightLabel)) {
          replayActions.push(rightAction);
          check(
            main.screen.bestAnswerId === expectedBest,
            `${rightLabel}: expected bestAnswerId "${expectedBest}" restored`
          );
          check(main.screen.reply?.text === round.reply, `${rightLabel}: reply text mismatch`);

          if (!isLastRound) {
            check(main.screen.phase === 'trick', `${rightLabel}: expected phase "trick"`);
            check(
              main.screen.pickedAnswerId === expectedBest,
              `${rightLabel}: expected pickedAnswerId "${expectedBest}"`
            );
            check(main.screen.reply?.tone === 'right', `${rightLabel}: expected right reply tone`);
            check(main.screen.solved === true, `${rightLabel}: expected solved true`);
            check(main.completed === false, `${rightLabel}: expected completed false`);
            if (safeAct(main, { type: 'next' }, `${prefix}:next`)) {
              replayActions.push({ type: 'next' });
            } else {
              break;
            }
          } else {
            check(
              main.screen.phase === 'free',
              `${rightLabel}: expected phase "free" after last round`
            );
            check(main.screen.pickedAnswerId === null, `${rightLabel}: expected pickedAnswerId null`);
            check(
              main.screen.reply?.tone === 'neutral',
              `${rightLabel}: expected neutral reply tone in phase "free"`
            );
            check(main.screen.solved === false, `${rightLabel}: expected solved false`);
            check(main.completed === true, `${rightLabel}: expected completed true`);
            checkSummary(main.screen, rightLabel);
          }
        } else {
          break;
        }

        const wrongAnswer = lab.answers.find((a) => a.id !== expectedBest);
        if (wrongAnswer) {
          const wrongId = wrongAnswer.id;
          const wrongLabel = `${prefix}:trick:wrong:${wrongId}`;
          let wrongPlayer: LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction> | null =
            null;
          try {
            wrongPlayer = play();
          } catch (err) {
            problems.push(`${wrongLabel}: ${err instanceof Error ? err.message : String(err)}`);
          }

          if (wrongPlayer) {
            let replayedOk = true;
            for (const prevAction of prefixActions) {
              if (!safeAct(wrongPlayer, prevAction, `${wrongLabel}:replay`)) {
                replayedOk = false;
                break;
              }
            }
            played.push(wrongLabel);
            if (
              replayedOk &&
              safeAct(wrongPlayer, { type: 'pick_answer', answerId: wrongId }, wrongLabel)
            ) {
              check(
                wrongPlayer.screen.bestAnswerId === expectedBest,
                `${wrongLabel}: expected bestAnswerId "${expectedBest}" restored`
              );
              check(
                wrongPlayer.screen.pickedAnswerId === wrongId,
                `${wrongLabel}: expected pickedAnswerId "${wrongId}"`
              );
              check(
                wrongPlayer.screen.reply?.tone === 'wrong',
                `${wrongLabel}: expected wrong reply tone`
              );
              check(
                wrongPlayer.screen.reply?.text === round.reply,
                `${wrongLabel}: reply text mismatch`
              );
              check(wrongPlayer.screen.phase === 'trick', `${wrongLabel}: expected phase "trick"`);
              check(wrongPlayer.screen.solved === true, `${wrongLabel}: expected solved true`);
              check(wrongPlayer.completed === false, `${wrongLabel}: expected completed false`);
              if (isLastRound && safeAct(wrongPlayer, { type: 'next' }, `${wrongLabel}:next`)) {
                check(
                  wrongPlayer.screen.phase === 'free',
                  `${wrongLabel}:next: expected phase "free"`
                );
                check(
                  wrongPlayer.screen.solved === false,
                  `${wrongLabel}:next: expected solved false`
                );
                check(
                  wrongPlayer.screen.pickedAnswerId === null,
                  `${wrongLabel}:next: expected pickedAnswerId null`
                );
                check(
                  wrongPlayer.screen.bestAnswerId === expectedBest,
                  `${wrongLabel}:next: expected bestAnswerId "${expectedBest}"`
                );
                check(
                  wrongPlayer.screen.reply?.tone === 'neutral',
                  `${wrongLabel}:next: expected neutral reply tone`
                );
                check(
                  wrongPlayer.screen.reply?.text === round.reply,
                  `${wrongLabel}:next: reply text mismatch`
                );
                check(
                  wrongPlayer.screen.round === null,
                  `${wrongLabel}:next: expected round null`
                );
                check(
                  wrongPlayer.screen.roundStart === null,
                  `${wrongLabel}:next: expected roundStart null`
                );
                check(
                  wrongPlayer.completed === true,
                  `${wrongLabel}:next: expected completed true`
                );
                checkSummary(wrongPlayer.screen, `${wrongLabel}:next`);
              }
            }
          }
        }
      }
    }

    if (main.screen.phase !== 'free') {
      problems.push(`free: expected phase "free" after all rounds, got "${main.screen.phase}"`);
    } else {
      const domains: Array<[string, string[]]> = factIds.map((id) => [id, ['start', 'other']]);
      const combinations = listCombinations(domains);

      for (const combo of combinations) {
        const targetStates: Record<string, FactState> = Object.fromEntries(
          factIds.map((id) => [id, combo[id] as FactState])
        );
        const label = `free:${factIds.map((id) => `${id}=${targetStates[id]}`).join(',')}`;
        const current = main.screen.facts ? extractFactStates(main.screen.facts) : {};
        const diffs = factIds.filter((id) => current[id] !== targetStates[id]);

        let movedOk = true;
        if (diffs.length === 0) {
          const toggleId = factIds[0];
          if (toggleId) {
            const away = flipState(targetStates[toggleId]);
            movedOk =
              safeAct(main, { type: 'switch_fact', factId: toggleId, to: away }, `${label}:away`) &&
              safeAct(
                main,
                { type: 'switch_fact', factId: toggleId, to: targetStates[toggleId] },
                `${label}:back`
              );
          }
        } else {
          for (const fid of diffs) {
            if (!safeAct(main, { type: 'switch_fact', factId: fid, to: targetStates[fid] }, label)) {
              movedOk = false;
              break;
            }
          }
        }

        played.push(label);
        if (movedOk) {
          const expectedRow = safeFindRow(targetStates, label);
          check(main.screen.phase === 'free', `${label}: expected phase "free"`);
          check(main.completed === true, `${label}: expected completed true`);
          if (expectedRow) {
            check(
              main.screen.bestAnswerId === expectedRow.best,
              `${label}: expected bestAnswerId "${expectedRow.best}", got "${String(main.screen.bestAnswerId)}"`
            );
            check(main.screen.reply?.tone === 'neutral', `${label}: expected neutral reply tone`);
            check(
              main.screen.reply?.text === expectedRow.why,
              `${label}: reply text does not match row.why`
            );
          }
        }
      }

      checkSummary(main.screen, 'free:summary');
    }

    played.push('reset');
    if (safeAct(main, { type: 'reset' }, 'reset')) {
      check(main.screen.phase === 'find', `reset: expected phase "find", got "${main.screen.phase}"`);
      check(main.screen.facts === null, 'reset: expected facts to be null after reset');
      check(main.screen.summary === null, 'reset: expected summary to be null after reset');
      check(main.screen.reply === null, 'reset: expected reply to be null after reset');
      check(main.screen.solved === false, 'reset: expected solved to be false after reset');
      check(main.completed === false, 'reset: expected completed to be false after reset');
      if (startBest !== null) {
        check(
          main.screen.bestAnswerId === startBest,
          `reset: expected bestAnswerId "${startBest}", got "${String(main.screen.bestAnswerId)}"`
        );
      }
    }

    return { played, problems };
  },
};
