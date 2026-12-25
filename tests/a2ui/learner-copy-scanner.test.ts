import { describe, expect, it } from 'vitest';
import {
  checkLearnerStringForBannedTerms,
  scanAllLearnerVisibleStrings,
} from '../helpers/learner-copy-scanner';

/**
 * Ticket #64 AC 1 — App-wide learner-visible banned-string scanner.
 *
 * Exact scan scope (implemented in `tests/helpers/learner-copy-scanner.ts`):
 *   - All non-prototype UI source files in `src/components/**` and `src/app/**`
 *     (excluding server route handlers and the 3 v1 prototype files slated for
 *     deletion in #73: `src/app/prototype/lesson-1-3/page.tsx`,
 *     `src/components/lesson/LessonWorkspace.tsx`, and
 *     `src/components/lesson/TelemetryDrawer.tsx`).
 *   - All learner-facing DTO / copy modules in `src/lib/**` that produce text
 *     rendered directly inside Interactive Widgets or learner pages.
 */
describe('Ticket #64 AC 1 — Learner-visible banned-string scanner', () => {
  it('flags every required banned pattern (including dynamic TS and version interpolations) while allowing exam curriculum terms', () => {
    expect(
      checkLearnerStringForBannedTerms({ text: 'Step simulation ($0)', followedByInterpolation: false })
    ).toContain('$0');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Back to $0 Results', followedByInterpolation: false })
    ).toContain('$0');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Deterministic validator', followedByInterpolation: false })
    ).toContain('deterministic');
    expect(
      checkLearnerStringForBannedTerms({ text: 'DAG (Left → Right)', followedByInterpolation: false })
    ).toContain('DAG');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Agentic Loop (TS 1.1)', followedByInterpolation: false })
    ).toContain('TS 1.');
    expect(
      checkLearnerStringForBannedTerms({
        text: 'Review TS ',
        followedByInterpolation: true,
        interpolationHint: 'topic.openReviewFlags[0].taskStatementId',
      })
    ).toContain('TS 1.');
    expect(
      checkLearnerStringForBannedTerms({ text: '$0 tokens · 12ms', followedByInterpolation: false })
    ).toEqual(expect.arrayContaining(['$0', 'tokens-as-cost']));
    expect(
      checkLearnerStringForBannedTerms({
        text: 'prevent infinite token burn',
        followedByInterpolation: false,
      })
    ).toContain('tokens-as-cost');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Archetype A1', followedByInterpolation: false })
    ).toContain('archetype');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Simulation v1.0.0', followedByInterpolation: false })
    ).toContain('widget-version');
    expect(
      checkLearnerStringForBannedTerms({
        text: 'Table v',
        followedByInterpolation: true,
        interpolationHint: 'tableVersion',
      })
    ).toContain('widget-version');

    // Allowed curriculum terms (not cost/billing, not widget version numbers)
    expect(
      checkLearnerStringForBannedTerms({ text: 'What is max_tokens for?', followedByInterpolation: false })
    ).toEqual([]);
    expect(
      checkLearnerStringForBannedTerms({
        text: 'Healthy context window (6,400 / 32,768 tokens)',
        followedByInterpolation: false,
      })
    ).toEqual([]);
    expect(
      checkLearnerStringForBannedTerms({ text: 'CCAR-F v1.2', followedByInterpolation: false })
    ).toEqual([]);
    expect(
      checkLearnerStringForBannedTerms({ text: 'Refund cap is $500', followedByInterpolation: false })
    ).toEqual([]);
  });

  it('finds zero banned strings across all non-prototype UI components, pages, and learner-facing DTO copy', () => {
    const result = scanAllLearnerVisibleStrings();
    expect(result.filesScanned).toBeGreaterThan(30);
    expect(result.stringsScanned).toBeGreaterThan(200);

    if (result.violations.length > 0) {
      const formatted = result.violations
        .map((v) => `  - ${v.file}:${v.line} [${v.rule}] ${JSON.stringify(v.text)}`)
        .join('\n');
      expect.fail(
        `Found ${result.violations.length} banned learner-visible string(s):\n${formatted}`
      );
    }
  });
});
