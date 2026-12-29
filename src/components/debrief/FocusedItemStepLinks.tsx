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
          <Link
            href={step.href}
            className="inline-flex min-h-11 max-w-full flex-wrap items-center gap-x-1.5 py-1.5 text-ui transition-colors sm:min-h-8 sm:py-0.5"
          >
            <span className="text-ink-muted">Review this:</span>
            <span className="font-medium text-accent underline underline-offset-4 hover:text-accent-hover">
              {step.stepTitle}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
