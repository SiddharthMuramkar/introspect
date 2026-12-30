import { formatAccuracyPct } from '@/lib/mastery/types';
import { getScoreBarClass } from '@/lib/ui/score-bands';

export function ScoreMeter({
  accuracyPct,
  className = '',
}: {
  accuracyPct: number;
  className?: string;
}) {
  return (
    <div
      role="meter"
      aria-label="Correct answers"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={accuracyPct}
      aria-valuetext={formatAccuracyPct(accuracyPct)}
      className={`h-1.5 overflow-hidden rounded-full bg-raised-hover forced-colors:border forced-colors:border-[ButtonBorder] ${className}`}
    >
      <div
        className={`h-full rounded-full ${getScoreBarClass(accuracyPct)} forced-colors:border-b-4 forced-colors:border-[Highlight]`}
        style={{ width: `${accuracyPct}%` }}
      />
    </div>
  );
}
