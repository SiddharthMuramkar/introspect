import Link from 'next/link';
import type { DebriefPreloadedItemDTO } from '@/lib/debrief/types';

/** Links to the Lesson steps that teach a question the learner missed or left blank. */
export function FocusedItemStepLinks({
  item,
}: {
  item: Pick<DebriefPreloadedItemDTO, 'isCorrect' | 'teachingSteps'>;
}) {
  if (item.isCorrect || !item.teachingSteps?.length) return null;
  return (
    <ul data-testid="debrief-focused-item-steps" className="space-y-1 pt-0.5">
      {item.teachingSteps.map((step) => (
        <li key={`${step.lessonId}::${step.beatId}`} className="break-words">
          <span className="text-ink-faint">Review this:</span>{' '}
          <Link
            href={step.href}
            className="font-medium text-accent underline underline-offset-4 transition-colors hover:text-accent-hover"
          >
            {step.stepTitle}
          </Link>
        </li>
      ))}
    </ul>
  );
}
