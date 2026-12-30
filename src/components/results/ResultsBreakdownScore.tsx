import { ScoreMeter } from '@/components/assessments/ScoreMeter';
import { formatAccuracyPct } from '@/lib/mastery/types';
import { getScoreTextClass } from '@/lib/ui/score-bands';

export function ResultsBreakdownScore({
  correct,
  total,
  accuracyPct,
  label,
}: {
  correct: number;
  total: number;
  accuracyPct: number;
  label: string;
}) {
  const tone = getScoreTextClass(accuracyPct);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-note tabular-nums md:shrink-0">
      <ScoreMeter accuracyPct={accuracyPct} className="w-14 sm:w-16" />
      <span className="min-w-12 text-right text-ink-muted">{correct} / {total}</span>
      <span className={`min-w-12 text-right font-semibold ${tone}`}>
        {formatAccuracyPct(accuracyPct)}
      </span>
      <span className={`min-w-22 font-medium ${tone}`}>{label}</span>
    </div>
  );
}
