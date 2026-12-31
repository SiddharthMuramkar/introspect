import { formatAccuracyPct } from '@/lib/mastery/types';
import { getScoreBarClass } from '@/lib/ui/score-bands';

export function ScoreMeter({
  accuracyPct,
  className = 'w-44',
  tone = 'score',
  showTargetTick = true,
  ariaLabel = 'Correct answers',
}: {
  accuracyPct: number;
  className?: string;
  tone?: 'score' | 'neutral';
  showTargetTick?: boolean;
  ariaLabel?: string;
}) {
  const clampedPct = Number.isFinite(accuracyPct)
    ? Math.max(0, Math.min(100, accuracyPct))
    : 0;
  const fillClass = tone === 'neutral' ? 'bg-accent-fill' : getScoreBarClass(accuracyPct);

  return (
    <div
      role="meter"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={accuracyPct}
      aria-valuetext={formatAccuracyPct(accuracyPct)}
      className={`relative h-2 max-w-[12.5rem] overflow-hidden rounded-full bg-raised forced-colors:border forced-colors:border-[ButtonBorder] ${className}`}
    >
      <div
        className={`h-full rounded-full ${fillClass} forced-colors:border-b-4 forced-colors:border-[Highlight]`}
        style={{ width: `${clampedPct}%` }}
      />
      {showTargetTick && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-px bg-line-strong forced-colors:bg-[ButtonText]"
          style={{ left: '80%' }}
        />
      )}
    </div>
  );
}
