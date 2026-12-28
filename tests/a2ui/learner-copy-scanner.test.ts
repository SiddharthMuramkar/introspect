import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LAB_CHANGED_ELSEWHERE_MESSAGE } from '@/lib/labs/shared/form';
import {
  LEARNER_FACING_LIB_FILES,
  REPO_ROOT,
  checkLearnerStringForBannedTerms,
  extractLearnerLibStringsFromSource,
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
      checkLearnerStringForBannedTerms({
        text: 'fetched the gas heater guide (+3,500 tokens)',
        followedByInterpolation: false,
      })
    ).toContain('tokens-as-cost');
    expect(
      checkLearnerStringForBannedTerms({
        text: 'fetched the gas heater guide (about 3,500 tokens)',
        followedByInterpolation: false,
      })
    ).toEqual([]);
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
      checkLearnerStringForBannedTerms({ text: 'Try the Request Lab or What-if Lab here.', followedByInterpolation: false })
    ).toContain('internal-widget-class');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Open WhatIfLab now', followedByInterpolation: false })
    ).toContain('internal-widget-class');
    expect(
      checkLearnerStringForBannedTerms({ text: 'Open RequestLab now', followedByInterpolation: false })
    ).toContain('internal-widget-class');
    expect(
      checkLearnerStringForBannedTerms({ text: '/requestLab', followedByInterpolation: false })
    ).toEqual([]);
    expect(
      checkLearnerStringForBannedTerms({ text: 'runWhatIfLab', followedByInterpolation: false })
    ).toEqual([]);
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

  it('extracts and flags banned terms injected into format* helpers, CPN_AND_PEARSON_VUE_LOGISTICS, coversStepTitle, AUTH_MESSAGES, and auth actions', () => {
    const scanSnippet = (file: string, sourceText: string) => {
      expect(LEARNER_FACING_LIB_FILES).toContain(file);
      return extractLearnerLibStringsFromSource(file, sourceText).flatMap((entry) =>
        checkLearnerStringForBannedTerms(entry).map((rule) => ({ rule, text: entry.text }))
      );
    };

    // 1. formatExamDomainWeight & formatExamObjectiveLabel in src/lib/course/learner-copy.ts
    const learnerCopySrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/lib/course/learner-copy.ts'),
      'utf8'
    );
    const learnerCopyStrings = extractLearnerLibStringsFromSource(
      'src/lib/course/learner-copy.ts',
      learnerCopySrc
    ).map((e) => e.text);
    expect(learnerCopyStrings).toContain('% of the exam');
    expect(learnerCopyStrings).toContain('Exam objective ');

    const mutatedObjectiveSrc = learnerCopySrc.replace(
      'return `Exam objective ${taskStatementId}`;',
      'return `TS ${taskStatementId}`;'
    );
    expect(mutatedObjectiveSrc).not.toBe(learnerCopySrc);
    expect(
      scanSnippet('src/lib/course/learner-copy.ts', mutatedObjectiveSrc).map((v) => v.rule)
    ).toContain('TS 1.');

    const mutatedWeightSrc = learnerCopySrc.replace(
      'return `${weightPercent}% of the exam`;',
      'return `${weightPercent}% deterministic exam weight`;'
    );
    expect(mutatedWeightSrc).not.toBe(learnerCopySrc);
    expect(
      scanSnippet('src/lib/course/learner-copy.ts', mutatedWeightSrc).map((v) => v.rule)
    ).toContain('deterministic');

    // 2. CPN_AND_PEARSON_VUE_LOGISTICS (heading & details) in src/lib/course/blueprint.ts
    const blueprintSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/lib/course/blueprint.ts'),
      'utf8'
    );
    const blueprintStrings = extractLearnerLibStringsFromSource(
      'src/lib/course/blueprint.ts',
      blueprintSrc
    ).map((e) => e.text);
    expect(blueprintStrings).toContain('Claude Partner Network eligibility');
    expect(blueprintStrings.some((s) => s.includes('Pearson VUE via either online proctoring'))).toBe(
      true
    );

    const mutatedBlueprintHeading = blueprintSrc.replace(
      "heading: 'Claude Partner Network eligibility',",
      "heading: 'Deterministic Claude Partner Network eligibility',"
    );
    expect(mutatedBlueprintHeading).not.toBe(blueprintSrc);
    expect(
      scanSnippet('src/lib/course/blueprint.ts', mutatedBlueprintHeading).map((v) => v.rule)
    ).toContain('deterministic');

    const mutatedBlueprintDetails = blueprintSrc.replace(
      'Canceling on time starts an automatic refund (7–10 business days); late changes, late cancellations, or no-shows forfeit the exam fee.',
      'Topic Tests and Mock Exams fees are non-refundable.'
    );
    expect(mutatedBlueprintDetails).not.toBe(blueprintSrc);
    expect(
      scanSnippet('src/lib/course/blueprint.ts', mutatedBlueprintDetails).map((v) => v.rule)
    ).toContain('title-cased-assessment-plural');

    // 3. coversStepTitle in src/lib/lesson/quiz.ts
    const quizSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/lib/lesson/quiz.ts'), 'utf8');
    const quizStrings = extractLearnerLibStringsFromSource('src/lib/lesson/quiz.ts', quizSrc).map(
      (e) => e.text
    );
    expect(quizStrings).toContain('Step ');

    const mutatedQuizSrc = quizSrc.replace(
      '`Step ${resolvedIdx + 1}`',
      '`Concept Check ${resolvedIdx + 1}`'
    );
    expect(mutatedQuizSrc).not.toBe(quizSrc);
    expect(scanSnippet('src/lib/lesson/quiz.ts', mutatedQuizSrc).map((v) => v.rule)).toContain(
      'Concept Check'
    );

    // 4. AUTH_MESSAGES in src/lib/auth/form-state.ts
    const authFormStateSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/lib/auth/form-state.ts'),
      'utf8'
    );
    const mutatedAuthMessages = authFormStateSrc.replace(
      "invalid_credentials: 'Wrong email or password.',",
      "invalid_credentials: 'Deterministic auth failure.',"
    );
    expect(mutatedAuthMessages).not.toBe(authFormStateSrc);
    expect(
      scanSnippet('src/lib/auth/form-state.ts', mutatedAuthMessages).map((v) => v.rule)
    ).toContain('deterministic');

    // 5. src/app/(auth)/actions.ts learner-facing status messages
    const authActionsSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/app/(auth)/actions.ts'),
      'utf8'
    );
    const mutatedAuthActions = authActionsSrc.replace(
      'Password updated. Sign in with your new password.',
      'Password updated via A2UI flow.'
    );
    expect(mutatedAuthActions).not.toBe(authActionsSrc);
    expect(
      scanSnippet('src/app/(auth)/actions.ts', mutatedAuthActions).map((v) => v.rule)
    ).toContain('A2UI');

    // 6. Learner-visible syllabus.yaml fields only (skips internal task_statements/topic descriptions)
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

  it('extracts LAB_* learner-facing copy constants from src/lib/labs/shared/form.ts and flags banned terms', () => {
    const rel = 'src/lib/labs/shared/form.ts';
    expect(LEARNER_FACING_LIB_FILES).toContain(rel);

    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const extracted = extractLearnerLibStringsFromSource(rel, src).map((e) => e.text);
    expect(extracted.length).toBeGreaterThanOrEqual(1);
    expect(extracted).toContain(LAB_CHANGED_ELSEWHERE_MESSAGE);

    const mutated = src.replace(
      LAB_CHANGED_ELSEWHERE_MESSAGE,
      'Request Lab changed in another tab. This is the newest version.'
    );
    expect(mutated).not.toBe(src);
    const rules = extractLearnerLibStringsFromSource(rel, mutated).flatMap((entry) =>
      checkLearnerStringForBannedTerms(entry)
    );
    expect(rules).toContain('internal-widget-class');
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
