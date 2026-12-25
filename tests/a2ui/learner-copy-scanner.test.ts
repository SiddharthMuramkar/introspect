import { describe, expect, it } from 'vitest';
import {
  LEARNER_FACING_LIB_FILES,
  checkLearnerStringForBannedTerms,
  extractLearnerStringsFromSyllabusYaml,
  scanAllLearnerVisibleStrings,
} from '../helpers/learner-copy-scanner';

/**
 * Ticket #64 AC 1 — App-wide learner-visible banned-string scanner.
 *
 * Exact scan scope (implemented in `tests/helpers/learner-copy-scanner.ts`):
 *   - 100% of UI source files in `src/components/**` and `src/app/**`
 *     (excluding server route handlers; zero prototype exclusions).
 *   - All learner-facing DTO / copy modules in `src/lib/**` and `src/app/(auth)/actions.ts`
 *     that produce text rendered directly inside Interactive Widgets or learner pages.
 *   - Authored learner-facing fields in `content/lessons/**`, `content/assets/**`,
 *     and `content/syllabus.yaml` (`exam_domains[].title` and `topics[].learner_title`).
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
    expect(
      checkLearnerStringForBannedTerms({ text: 'Task Statement 1.4', followedByInterpolation: false })
    ).toContain('Task Statement');
    expect(
      checkLearnerStringForBannedTerms({ text: 'probabilistic prompt rule', followedByInterpolation: false })
    ).toContain('probabilistic');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Three orthogonal streams', followedByInterpolation: false })
    ).toContain('orthogonal');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Brittle termination loop', followedByInterpolation: false })
    ).toContain('brittle');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Ex 1 Lab: Hooks', followedByInterpolation: false })
    ).toContain('Ex N Lab');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Concept Check: Loops', followedByInterpolation: false })
    ).toContain('Concept Check');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Failed to load A2UI surface', followedByInterpolation: false })
    ).toContain('A2UI');
    expect(
      checkLearnerStringForBannedTerms({ text: 'In ConfigInspector "foo"', followedByInterpolation: false })
    ).toContain('internal-widget-class');
    expect(
      checkLearnerStringForBannedTerms({
        text: 'Topic Tests, Mock Exams remain available.',
        followedByInterpolation: false,
      })
    ).toContain('title-cased-assessment-plural');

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

  it('covers all learner-facing lib modules, auth actions, and learner-visible syllabus.yaml fields', () => {
    expect(LEARNER_FACING_LIB_FILES).toEqual(
      expect.arrayContaining([
        'src/lib/course/learner-copy.ts',
        'src/lib/course/blueprint.ts',
        'src/lib/auth/form-state.ts',
        'src/lib/auth/guest.ts',
        'src/lib/lesson/step-openers.ts',
        'src/lib/lesson/step-widgets.ts',
        'src/lib/lesson/quiz.ts',
        'src/lib/limits/quotas.ts',
        'src/app/(auth)/actions.ts',
      ])
    );

    const extracted = extractLearnerStringsFromSyllabusYaml(
      'content/syllabus.yaml',
      `
exam_domains:
  - domain_id: d1
    title: "Agentic Architecture & Orchestration"
task_statements:
  - task_statement_id: "1.1"
    description: "Internal exam guide summary with deterministic and brittle terms."
topics:
  - topic_id: topic-1-1
    title: "Internal Topic Title"
    learner_title: "How agents loop"
    summary: "Internal topic summary mentioning deterministic loop guards."
`
    );
    expect(extracted.map((e) => e.text)).toEqual([
      'Agentic Architecture & Orchestration',
      'How agents loop',
    ]);
  });

  it('finds zero banned strings across 100% of UI components, pages, learner-facing DTO copy, and syllabus/lesson/asset YAML with zero prototype exclusions', () => {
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
