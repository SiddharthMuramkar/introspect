import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
import { normalizePickCount, resolveItemLetters } from '@/lib/assessments/multi-response';
import type { DebriefPreloadedItemDTO } from '@/lib/debrief/types';

function PickLine({
  name,
  letter,
  tone,
  text,
}: {
  name: string;
  letter: string;
  tone: string;
  text: string;
}) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-1.5 text-ui text-ink-muted">
      <span>
        {name}: <span className={`font-medium ${tone}`}>{letter}</span>.{' '}
      </span>
      <div className="min-w-0 text-ink-body">
        <PlainMarkdown
          text={text}
          allowLinks={false}
          className="space-y-1.5 [&_strong]:text-inherit"
        />
      </div>
    </div>
  );
}

function MultiPickOptionRow({
  letter,
  tone,
  text,
}: {
  letter: string;
  tone: string;
  text: string;
}) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-1.5 pl-3 text-ui text-ink-muted">
      <span>
        <span className={`font-medium ${tone}`}>{letter}</span>.{' '}
      </span>
      <div className="min-w-0 text-ink-body">
        <PlainMarkdown
          text={text}
          allowLinks={false}
          className="space-y-1.5 [&_strong]:text-inherit"
        />
      </div>
    </div>
  );
}

export type FocusedItemPicksItem = Pick<DebriefPreloadedItemDTO, 'isCorrect' | 'options'> &
  Partial<
    Pick<
      DebriefPreloadedItemDTO,
      | 'pickCount'
      | 'isUnanswered'
      | 'selectedOptionId'
      | 'selectedOptionIds'
      | 'selectedDisplayLetter'
      | 'selectedDisplayLetters'
      | 'correctOptionId'
      | 'correctOptionIds'
      | 'correctDisplayLetter'
      | 'correctDisplayLetters'
    >
  >;

/** The Learner's pick and the right answer on the focused card, each with what the option says. */
export function FocusedItemPicks({ item }: { item: FocusedItemPicksItem }) {
  const { selectedLetters, correctLetters } = resolveItemLetters(item);
  const explicitPickCount = normalizePickCount(item.pickCount);
  const effectivePickCount: 2 | 3 | null =
    explicitPickCount ??
    (correctLetters.length === 2 || correctLetters.length === 3
      ? (correctLetters.length as 2 | 3)
      : null);

  if (effectivePickCount === null) {
    const picked =
      item.options.find((o) => o.isSelected) ??
      (selectedLetters[0]
        ? item.options.find((o) => o.displayLetter === selectedLetters[0])
        : undefined);
    const right =
      item.options.find((o) => o.isCorrect) ??
      (correctLetters[0]
        ? item.options.find((o) => o.displayLetter === correctLetters[0])
        : undefined);
    const pickTone = item.isCorrect ? 'text-ok' : picked ? 'text-bad' : 'text-warn';
    return (
      <div data-testid="debrief-focused-item-picks" className="space-y-1">
        {picked ? (
          <PickLine
            name="Your pick"
            letter={picked.displayLetter}
            tone={pickTone}
            text={picked.textMarkdown}
          />
        ) : (
          <p className="text-ui text-ink-muted">
            Your pick: <span className={`font-medium ${pickTone}`}>Blank</span>
          </p>
        )}
        {right && (
          <PickLine
            name="Correct"
            letter={right.displayLetter}
            tone="text-ok"
            text={right.textMarkdown}
          />
        )}
      </div>
    );
  }

  const optionByLetter = new Map(item.options.map((o) => [o.displayLetter, o]));
  const correctLetterSet = new Set(correctLetters);
  const pickedRows = selectedLetters.map((letter) => {
    const opt = optionByLetter.get(letter);
    return {
      key: opt?.optionId ?? `selected-${letter}`,
      displayLetter: letter,
      textMarkdown: opt?.textMarkdown ?? '',
      isCorrect: opt?.isCorrect ?? correctLetterSet.has(letter),
    };
  });
  const rightRows = correctLetters.map((letter) => {
    const opt = optionByLetter.get(letter);
    return {
      key: opt?.optionId ?? `correct-${letter}`,
      displayLetter: letter,
      textMarkdown: opt?.textMarkdown ?? '',
    };
  });
  const isPartial = pickedRows.length > 0 && pickedRows.length < effectivePickCount;

  return (
    <div data-testid="debrief-focused-item-picks" className="space-y-1">
      {pickedRows.length === 0 ? (
        <p className="text-ui text-ink-muted">
          Your picks: <span className="font-medium text-warn">Blank</span>
        </p>
      ) : (
        <div className="space-y-1">
          <p className="text-ui text-ink-muted">
            {isPartial ? (
              <>
                Your picks:{' '}
                <span className="font-medium text-warn">(incomplete — graded incorrect)</span>
              </>
            ) : (
              'Your picks:'
            )}
          </p>
          {pickedRows.map((row) => (
            <MultiPickOptionRow
              key={row.key}
              letter={row.displayLetter}
              tone={item.isCorrect || row.isCorrect ? 'text-ok' : 'text-bad'}
              text={row.textMarkdown}
            />
          ))}
        </div>
      )}
      {rightRows.length > 0 && (
        <div className="space-y-1">
          <p className="text-ui text-ink-muted">Correct:</p>
          {rightRows.map((row) => (
            <MultiPickOptionRow
              key={row.key}
              letter={row.displayLetter}
              tone="text-ok"
              text={row.textMarkdown}
            />
          ))}
        </div>
      )}
    </div>
  );
}
