import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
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

/** The Learner's pick and the right answer on the focused card, each with what the option says. */
export function FocusedItemPicks({
  item,
}: {
  item: Pick<DebriefPreloadedItemDTO, 'isCorrect' | 'options'>;
}) {
  const picked = item.options.find((o) => o.isSelected);
  const right = item.options.find((o) => o.isCorrect);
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
