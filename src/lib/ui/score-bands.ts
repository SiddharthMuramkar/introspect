/**
 * Single source of truth for score and mastery status semantics across Course,
 * Topics, Assessments, Mocks, Results, Debrief, and Lesson Quiz views.
 *
 * Contract:
 * - Outcomes use ok (>=80% / mastered), warn (65-79% / developing), bad (<65% / needs_review).
 * - Never use `--color-accent` for score/mastery status tiers.
 * - Status `.tag` chips carry colour via text utility only (no full-box tinted washes).
 */

export type MasteryBandKey =
  | 'strong'
  | 'mastered'
  | 'developing'
  | 'needs_review'
  | 'not_started'
  | string;

export function getScoreTextClass(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || Number.isNaN(pct)) {
    return 'text-ink-muted';
  }
  if (pct >= 80) return 'text-ok';
  if (pct >= 65) return 'text-warn';
  return 'text-bad';
}

export function getScoreBarClass(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || Number.isNaN(pct)) {
    return 'bg-line-strong';
  }
  if (pct >= 80) return 'bg-ok';
  if (pct >= 65) return 'bg-warn';
  return 'bg-bad';
}

export function getScoreRailClass(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || Number.isNaN(pct)) {
    return 'border-l-line-strong';
  }
  if (pct >= 80) return 'border-l-ok';
  if (pct >= 65) return 'border-l-warn';
  return 'border-l-bad';
}

export function getScoreTagClass(pct: number | null | undefined): string {
  return `tag ${getScoreTextClass(pct)}`;
}

export function getMasteryTextClass(band: MasteryBandKey | null | undefined): string {
  switch (band) {
    case 'strong':
    case 'mastered':
      return 'text-ok';
    case 'developing':
      return 'text-warn';
    case 'needs_review':
      return 'text-bad';
    default:
      return 'text-ink-muted';
  }
}

export function getMasteryBarClass(band: MasteryBandKey | null | undefined): string {
  switch (band) {
    case 'strong':
    case 'mastered':
      return 'bg-ok';
    case 'developing':
      return 'bg-warn';
    case 'needs_review':
      return 'bg-bad';
    default:
      return 'bg-line-strong';
  }
}

export function getMasteryTagClass(band: MasteryBandKey | null | undefined): string {
  return `tag ${getMasteryTextClass(band)}`;
}

export function getScoreChipClass(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || Number.isNaN(pct)) {
    return 'bg-raised text-ink-muted';
  }
  if (pct >= 80) return 'bg-ok-soft text-ok';
  if (pct >= 65) return 'bg-warn-soft text-warn';
  return 'bg-bad-soft text-bad';
}

export function getScoreBandLabel(pct: number): 'Mastered' | 'Almost there' | 'Needs review' {
  if (pct >= 80) return 'Mastered';
  if (pct >= 65) return 'Almost there';
  return 'Needs review';
}
