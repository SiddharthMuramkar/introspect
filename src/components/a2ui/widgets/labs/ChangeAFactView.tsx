'use client';

import { useEffect, useRef } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { cleanChangeAFactDraft } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { InlineText } from '../shared';
import { FeedbackBox, ResultBox } from './boxes';
import { ActionCards, firstFocusableInput, type ActionCard } from './controls';
import {
  ASK_ABOUT_RESULT,
  AskAboutButton,
  GoalLine,
  LabFrame,
  NextQuestionButton,
  PlainLine,
  ResetButton,
  plainLabText,
} from './LabFrame';
import { useLab } from './use-lab';

function replyPrefix(tone: 'right' | 'wrong' | 'neutral'): string | null {
  if (tone === 'right') return 'Correct.';
  if (tone === 'wrong') return 'Not quite.';
  return null;
}

function bestAnswerPhrase(screen: ChangeAFactScreen): string | null {
  if (!screen.bestAnswerId) return null;
  const index = screen.answers.findIndex((answer) => answer.id === screen.bestAnswerId);
  if (index < 0) return null;
  const letter = String.fromCharCode(65 + index);
  return `Best answer now: ${letter}, ${plainLabText(screen.answers[index].text)}`;
}

/** The "change_a_fact" form on screen (#164). Built from `useLab`, `LabFrame`, `boxes` and `controls`. */
export function ChangeAFactView({ context }: { context: ComponentContext }) {
  const goalRef = useRef<HTMLDivElement | null>(null);
  const caseRef = useRef<HTMLDivElement | null>(null);
  const replyRef = useRef<HTMLDivElement | null>(null);
  const answersRef = useRef<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const resetRef = useRef<HTMLButtonElement | null>(null);
  const prevPhaseRef = useRef<ChangeAFactScreen['phase'] | null>(null);

  const bestAnswerCard = (screen: ChangeAFactScreen): HTMLElement | null =>
    screen.bestAnswerId
      ? (answersRef.current?.querySelector<HTMLElement>(
          `[data-testid="lab-card-answer-${screen.bestAnswerId}"]`
        ) ?? null)
      : null;

  const factGroupEls = (): HTMLElement[] => [
    ...(caseRef.current?.querySelectorAll<HTMLElement>('[role="radiogroup"]') ?? []),
  ];

  const lab = useLab<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>(context, {
    kind: 'what_if_lab',
    cleanDraft: cleanChangeAFactDraft,
    afterAction(action, { screen: nextScreen }) {
      const prevPhase = prevPhaseRef.current;
      prevPhaseRef.current = nextScreen.phase;

      switch (action.type) {
        case 'reset':
          return {
            reveal: [goalRef.current, caseRef.current],
            focus: firstFocusableInput(caseRef.current),
            announce: `Started again. ${plainLabText(nextScreen.task)}`,
          };

        case 'click_sentence': {
          const reply = nextScreen.reply;
          const announce = reply
            ? [replyPrefix(reply.tone), plainLabText(reply.text)].filter(Boolean).join(' ')
            : undefined;
          return {
            reveal: nextScreen.solved
              ? [replyRef.current, nextRef.current]
              : [caseRef.current, replyRef.current],
            focus: nextScreen.solved
              ? nextRef.current
              : (caseRef.current?.querySelector<HTMLElement>(
                  `[data-testid="lab-card-${action.sentenceId}"] input:not(:disabled)`
                ) ?? null),
            announce,
          };
        }

        case 'switch_fact': {
          const enteredFree = prevPhase !== 'free' && nextScreen.phase === 'free';
          const best = bestAnswerPhrase(nextScreen);
          const announce =
            nextScreen.reply === null
              ? ['Fact reset.', best].filter(Boolean).join(' ')
              : [
                  replyPrefix(nextScreen.reply.tone),
                  plainLabText(nextScreen.reply.text),
                  best,
                  enteredFree ? plainLabText(nextScreen.task) : null,
                ]
                  .filter(Boolean)
                  .join(' ');
          return {
            reveal: [
              ...factGroupEls(),
              replyRef.current,
              bestAnswerCard(nextScreen),
              ...(nextScreen.phase !== 'free' && nextScreen.solved ? [nextRef.current] : []),
            ],
            focus:
              nextScreen.phase !== 'free' && nextScreen.solved
                ? nextRef.current
                : (caseRef.current?.querySelector<HTMLElement>(
                    `[data-testid="lab-card-${action.factId}-${action.to}"] input:not(:disabled)`
                  ) ?? null),
            announce,
          };
        }

        case 'pick_answer': {
          const enteredFree = prevPhase !== 'free' && nextScreen.phase === 'free';
          const reply = nextScreen.reply;
          const announce = [
            reply ? replyPrefix(reply.tone) : null,
            reply ? plainLabText(reply.text) : null,
            bestAnswerPhrase(nextScreen),
            enteredFree ? plainLabText(nextScreen.task) : null,
          ]
            .filter(Boolean)
            .join(' ');
          return {
            reveal:
              nextScreen.phase === 'free'
                ? [...factGroupEls(), replyRef.current, bestAnswerCard(nextScreen)]
                : [
                    replyRef.current,
                    bestAnswerCard(nextScreen),
                    answersRef.current,
                    ...(nextScreen.solved ? [nextRef.current] : []),
                  ],
            focus:
              nextScreen.phase !== 'free' && nextScreen.solved
                ? nextRef.current
                : firstFocusableInput(caseRef.current),
            announce: announce || undefined,
          };
        }

        case 'next':
          return {
            reveal: [
              goalRef.current,
              caseRef.current,
              ...(nextScreen.phase === 'trick' ? [answersRef.current] : []),
            ],
            focus:
              nextScreen.phase === 'trick'
                ? firstFocusableInput(answersRef.current)
                : firstFocusableInput(caseRef.current),
            announce: plainLabText(nextScreen.task),
          };
      }
    },
  });

  const currentPhase = lab?.screen.phase ?? null;
  const isBusy = lab?.busy ?? false;
  useEffect(() => {
    if (!isBusy && currentPhase !== null) {
      prevPhaseRef.current = currentPhase;
    }
  }, [isBusy, currentPhase]);

  if (!lab) return null;

  const { screen } = lab;
  const facts = screen.facts;
  const factsDisabled =
    lab.busy || screen.phase === 'trick' || (screen.phase === 'switch' && screen.solved);
  const answersDisabled = lab.busy || screen.phase !== 'trick' || screen.solved;
  const answerLetterById = new Map(
    screen.answers.map((answer, i) => [answer.id, String.fromCharCode(65 + i)])
  );
  const hasInteracted =
    screen.phase !== 'find' || screen.clickedSentenceId !== null || screen.reply !== null;
  const answersHint =
    screen.phase === 'find'
      ? 'Read only during this step'
      : screen.phase === 'switch' || screen.phase === 'free'
        ? 'Updates as facts change'
        : null;

  return (
    <LabFrame lab={lab} testId="what-if-lab-widget">
      <div ref={goalRef}>
        <GoalLine text={screen.task} />
      </div>

      <div ref={caseRef} className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-note font-medium text-ink-muted">
            {facts === null ? 'Case' : 'Facts'}
          </p>
          {facts !== null && factsDisabled && screen.phase === 'trick' && (
            <p className="text-note text-ink-faint">Locked for this question</p>
          )}
        </div>
        {facts === null ? (
          <ActionCards
            label="Case sentences"
            cards={screen.sentences.map(
              (sentence): ActionCard => ({
                id: sentence.id,
                text: sentence.text,
                checked: screen.clickedSentenceId === sentence.id,
                result:
                  screen.clickedSentenceId === sentence.id
                    ? screen.solved
                      ? 'right'
                      : 'wrong'
                    : undefined,
                disabled: lab.busy || screen.solved,
              })
            )}
            onChoose={(sentenceId, event) =>
              void lab.act({ type: 'click_sentence', sentenceId }, event)
            }
          />
        ) : (
          screen.sentences.map((sentence) => {
            if (!Object.hasOwn(facts, sentence.id)) {
              return <PlainLine key={sentence.id} text={sentence.text} />;
            }
            const fact = facts[sentence.id];
            return (
              <ActionCards
                key={sentence.id}
                columns
                readOnly={screen.phase === 'trick'}
                label={`Fact: ${plainLabText(fact.start)}`}
                cards={[
                  {
                    id: `${sentence.id}-start`,
                    text: fact.start,
                    checked: fact.state === 'start',
                    disabled: factsDisabled,
                  },
                  {
                    id: `${sentence.id}-other`,
                    text: fact.other,
                    checked: fact.state === 'other',
                    disabled: factsDisabled,
                  },
                ]}
                onChoose={(cardId, event) =>
                  void lab.act(
                    {
                      type: 'switch_fact',
                      factId: sentence.id,
                      to: cardId === `${sentence.id}-other` ? 'other' : 'start',
                    },
                    event
                  )
                }
              />
            );
          })
        )}
      </div>

      {screen.reply !== null &&
        (screen.reply.tone === 'right' ? (
          <FeedbackBox tone="right" title="Correct." boxRef={replyRef}>
            <InlineText text={screen.reply.text} />
          </FeedbackBox>
        ) : screen.reply.tone === 'wrong' ? (
          <FeedbackBox tone="wrong" title="Not quite." boxRef={replyRef}>
            <InlineText text={screen.reply.text} />
          </FeedbackBox>
        ) : (
          <ResultBox tone="neutral" line={screen.reply.text} boxRef={replyRef} />
        ))}

      <div ref={answersRef} className="flex min-w-0 flex-col gap-2 border-t border-line pt-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-note font-medium text-ink-muted">Answers</p>
          {answersDisabled && answersHint && (
            <p className="text-note text-ink-faint">{answersHint}</p>
          )}
        </div>
        <ActionCards
          label="Answers"
          readOnly={screen.phase !== 'trick' || screen.solved}
          cards={screen.answers.map((answer, i): ActionCard => {
            const letter = String.fromCharCode(65 + i);
            const isBest = screen.bestAnswerId === answer.id;
            const isWrongPick =
              screen.pickedAnswerId === answer.id &&
              screen.bestAnswerId !== null &&
              screen.bestAnswerId !== answer.id;
            return {
              id: `answer-${answer.id}`,
              letter,
              text: answer.text,
              checked: screen.pickedAnswerId === answer.id,
              result: isBest ? 'right' : isWrongPick ? 'wrong' : undefined,
              tag: isBest ? 'Best answer now' : isWrongPick ? 'Your selection' : undefined,
              disabled: answersDisabled,
            };
          })}
          onChoose={(cardId, event) =>
            void lab.act({ type: 'pick_answer', answerId: cardId.slice('answer-'.length) }, event)
          }
        />
      </div>

      {screen.summary && screen.summary.length > 0 && (
        <div className="space-y-2 border-t border-line pt-3">
          <p className="text-note font-medium text-ink-muted">When each answer fits</p>
          <ul
            data-testid="lab-summary"
            className="flex min-w-0 flex-col gap-1 text-ui break-words text-ink-muted"
          >
            {screen.summary.map((item) => {
              const letter = answerLetterById.get(item.answerId);
              return (
                <li key={item.answerId}>
                  {letter && <span className="font-medium text-ink">{letter}: </span>}
                  <InlineText text={item.fits} />
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="action-row gap-x-4 gap-y-1">
        {screen.phase !== 'free' && (
          <NextQuestionButton lab={lab} canGoOn={screen.solved} buttonRef={nextRef} />
        )}
        <ResetButton lab={lab} buttonRef={resetRef} />
        {hasInteracted && <AskAboutButton lab={lab} prompt={ASK_ABOUT_RESULT} />}
      </div>
    </LabFrame>
  );
}
