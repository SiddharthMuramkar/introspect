import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
import type { DebriefPreloadedItemDTO } from '@/lib/debrief/types';

function PickLine({ name, letter, tone, text }: {
  name: string;
  letter: string;
  tone: string;
  text: string;
}) {
  return (
    <div className="text-ink-muted">
      {name}: <span className={`font-medium ${tone}`}>{letter}</span>.{' '}
      <PlainMarkdown
        text={text}
        allowLinks={false}
        className="inline [&>p:first-child]:inline [&_strong]:text-inherit"
      />
    </div>
  );
}

/** The Learner's pick and the right answer on the focused card, each with what the option says. */
export function FocusedItemPicks({
  item,
}: {
  item: Pick<DebriefPreloadedItemDTO, 'isCorrect' | 'options'>;
}) {
  const picked = item.options.find((o) => o.isSelected);
  const right = item.options.find((o) => o.isCorrect);
  const pickTone = item.isCorrect ? 'text-ok' : 'text-bad';
  return (
    <div data-testid="debrief-focused-item-picks" className="space-y-0.5">
      {picked ? (
        <PickLine
          name="Your pick"
          letter={picked.displayLetter}
          tone={pickTone}
          text={picked.textMarkdown}
        />
      ) : (
        <p className="text-ink-muted">
          Your pick: <span className={`font-medium ${pickTone}`}>Blank</span>
        </p>
      )}
      {right && (
        <PickLine name="Correct" letter={right.displayLetter} tone="text-ok" text={right.textMarkdown} />
      )}
    </div>
  );
}
