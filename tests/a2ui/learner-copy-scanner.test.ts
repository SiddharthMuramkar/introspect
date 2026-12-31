import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getExamContract } from '@/lib/content/exam-contracts';
import { LAB_CHANGED_ELSEWHERE_MESSAGE } from '@/lib/labs/shared/form';
import {
  LEARNER_FACING_LIB_FILES,
  REPO_ROOT,
  checkLearnerStringForBannedTerms,
  extractLearnerLibStringsFromSource,
  extractLearnerStringsFromAssetYaml,
  extractLearnerStringsFromSyllabusYaml,
  extractUiStringsFromSource,
  resolveCourseCopyRules,
  scanAllLearnerVisibleStrings,
  scanLessonYamlForBannedTerms,
} from '../helpers/learner-copy-scanner';
import {
  CCAR_F_COURSE_SWEEP_ENTRY,
  CCDV_F_COURSE_SWEEP_ENTRY,
  DEMO_F_COURSE_SWEEP_ENTRY,
  resolveSweepCourses,
} from '../helpers/course-registry';
import { TOKENS_AS_COST_RE } from '../helpers/price-tokens';

function withTempRepo(
  files: Record<string, string>,
  fn: (repoRoot: string) => void
): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-copy-scan-202-'));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const absPath = path.join(tmpDir, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, 'utf8');
    }
    fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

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

  it('finds zero banned strings across 100% of UI components, pages, learner-facing DTO copy, and every registered course syllabus/lesson/asset YAML with zero prototype exclusions', () => {
    const expectedSyllabi = resolveSweepCourses()
      .map((c) => c.syllabusRelPath)
      .sort();
    const result = scanAllLearnerVisibleStrings();
    expect(result.filesScanned).toBeGreaterThan(30);
    expect(result.stringsScanned).toBeGreaterThan(200);
    expect(result.syllabiScanned).toEqual(expectedSyllabi);

    if (result.violations.length > 0) {
      const formatted = result.violations
        .map((v) => `  - ${v.file}:${v.line} [${v.rule}] ${JSON.stringify(v.text)}`)
        .join('\n');
      expect.fail(
        `Found ${result.violations.length} banned learner-visible string(s):\n${formatted}`
      );
    }
  });

  it('scans every registered course syllabus (including tests/fixtures/demo-f/syllabus.yaml) and flags banned strings injected into any course syllabus (#210)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-copy-scan-210-'));
    try {
      const demofSyllabusPath = path.join(tmpDir, 'tests/fixtures/demo-f/syllabus.yaml');
      fs.mkdirSync(path.dirname(demofSyllabusPath), { recursive: true });
      fs.writeFileSync(
        demofSyllabusPath,
        `
exam_domains:
  - domain_id: demof-d1
    title: "Deterministic API Requests"
topics:
  - topic_id: demof-topic-requests
    learner_title: "Clean request structure"
`,
        'utf8'
      );

      const res = scanAllLearnerVisibleStrings({ repoRoot: tmpDir, examCode: 'demo-f' });
      expect(res.syllabiScanned).toEqual(['tests/fixtures/demo-f/syllabus.yaml']);
      expect(res.violations).toEqual([
        expect.objectContaining({
          file: 'tests/fixtures/demo-f/syllabus.yaml',
          rule: 'deterministic',
        }),
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Ticket #202 — Split token-concept copy check (strict UI vs API-economics content)', () => {
  const API_ECONOMICS_ALLOWED_PHRASES = [
    'Plan your token budget before adding long tool outputs.',
    'Track token usage across multi-turn requests.',
    'Stay under the context token limit for each request.',
    'Prompt caching lowers token cost on repeated system prompts.',
    'Input tokens cost less than output tokens on the Messages API.',
    'Compare tokens used before and after trimming old tool logs.',
    'Measure tokens per request when sizing a batch job.',
    'Trimming tool output cuts tokens per turn in half.',
    'Each completion token counts toward max_tokens.',
    'Cap completion tokens with max_tokens.',
    'Full repair history (12,000 tokens) crowds out recent facts.',
  ] as const;

  const STRICT_REJECTED_TOKEN_PHRASES = [
    'Plan your token budget before adding long tool outputs.',
    'Track token usage across multi-turn requests.',
    'Stay under the context token limit for each request.',
    'Prompt caching lowers token cost on repeated system prompts.',
    'Input tokens cost less than output tokens on the Messages API.',
    'Compare tokens used before and after trimming old tool logs.',
    'Trimming tool output cuts tokens per turn in half.',
    'Each completion token counts toward max_tokens.',
    'Cap completion tokens with max_tokens.',
    'Full repair history (12,000 tokens) crowds out recent facts.',
    'Step simulation ($0 tokens)',
    'Preview runs use 0 tokens.',
    'Zero tokens billed on your account.',
    'No tokens spent in practice mode.',
    'Prevent infinite token burn on our servers.',
    'You reached your daily token quota.',
  ] as const;

  const ALWAYS_REJECTED_TOKEN_CASES: ReadonlyArray<{ text: string; expectedRules: string[] }> = [
    { text: 'Step simulation ($0 tokens)', expectedRules: ['$0', 'tokens-as-cost'] },
    { text: 'Preview runs use 0 tokens.', expectedRules: ['tokens-as-cost'] },
    { text: 'Zero tokens billed on your account.', expectedRules: ['tokens-as-cost'] },
    { text: 'No tokens spent in practice mode.', expectedRules: ['tokens-as-cost'] },
    { text: 'Prevent infinite token burn on our servers.', expectedRules: ['tokens-as-cost'] },
    { text: 'You reached your daily token quota.', expectedRules: ['tokens-as-cost'] },
    { text: 'Billed tokens appear in the app footer.', expectedRules: ['tokens-as-cost'] },
    { text: 'Burn tokens in the sandbox.', expectedRules: ['tokens-as-cost'] },
    { text: 'Quota tokens reset nightly.', expectedRules: ['tokens-as-cost'] },
  ];

  const INTERNAL_JARGON_CASES: ReadonlyArray<{ text: string; expectedRule: string }> = [
    { text: 'Step simulation ($0)', expectedRule: '$0' },
    { text: 'Failed to load A2UI surface', expectedRule: 'A2UI' },
    { text: 'Covers Task Statement 1.1', expectedRule: 'Task Statement' },
    { text: 'Review TS 1.1 before moving on', expectedRule: 'TS 1.' },
    { text: 'Concept Check: stop reasons', expectedRule: 'Concept Check' },
    { text: 'Open the Request Lab below', expectedRule: 'internal-widget-class' },
    { text: 'Try the What-if Lab now', expectedRule: 'internal-widget-class' },
    { text: 'Edit ConfigInspector tabs', expectedRule: 'internal-widget-class' },
    { text: 'Walk through ScenarioWalkthrough', expectedRule: 'internal-widget-class' },
    { text: 'Pick archetype A1', expectedRule: 'archetype' },
    { text: 'Widget v1.0.0', expectedRule: 'widget-version' },
    { text: 'Topic Tests remain open.', expectedRule: 'title-cased-assessment-plural' },
    { text: 'Mock Exams stay timed.', expectedRule: 'title-cased-assessment-plural' },
    { text: 'Use a deterministic hook.', expectedRule: 'deterministic' },
    { text: 'Prompts are probabilistic.', expectedRule: 'probabilistic' },
    { text: 'Keep branches orthogonal.', expectedRule: 'orthogonal' },
    { text: 'Avoid brittle string matching.', expectedRule: 'brittle' },
    { text: 'Inspect the DAG layout.', expectedRule: 'DAG' },
  ];

  it('aligns TOKENS_AS_COST_RE with the API-economics rule (accepts API sizing/cost phrasing, rejects billing/quota/burn/$0/0 tokens)', () => {
    for (const allowed of [
      ...API_ECONOMICS_ALLOWED_PHRASES,
      'fetched the gas heater guide (+3,500 tokens)',
      'What is max_tokens for?',
      'Healthy context window (6,400 / 32,768 tokens)',
    ]) {
      expect(TOKENS_AS_COST_RE.test(allowed), `TOKENS_AS_COST_RE should accept: ${allowed}`).toBe(
        false
      );
    }

    for (const { text } of ALWAYS_REJECTED_TOKEN_CASES) {
      expect(TOKENS_AS_COST_RE.test(text), `TOKENS_AS_COST_RE should reject: ${text}`).toBe(true);
    }
  });

  it('applies the API-economics rule in scanLessonYamlForBannedTerms while still rejecting app-cost tokens, $0, internal jargon, and unexplained exam words', () => {
    const passingLessonYaml = `
learner_title: "Plan your token budget and token limit"
teaching_beats:
  - beat_id: beat_1
    learner:
      title: "Track token usage and token cost"
      explain: >-
        Input tokens cost less than output tokens on the Messages API.
        Compare tokens used, tokens per request, and tokens per turn after trimming tool logs.
      try_it: "Check how each completion token and completion tokens affect (12,000 tokens) in context."
      opener: "How does your token budget change when you trim tool output?"
      starters:
        - "Why do input tokens cost less?"
        - "How do completion tokens count toward max_tokens?"
        - "How many tokens per request does this prompt send?"
`;
    const passScan = scanLessonYamlForBannedTerms(
      'content/lessons/synthetic-api-economics.yaml',
      passingLessonYaml
    );
    expect(passScan.stringsScanned).toBeGreaterThanOrEqual(7);
    expect(passScan.violations).toEqual([]);

    for (const { text, expectedRules } of ALWAYS_REJECTED_TOKEN_CASES) {
      const badYaml = `
learner_title: "Sizing requests"
teaching_beats:
  - beat_id: beat_1
    learner:
      title: "Watch the limit"
      explain: ${JSON.stringify(text)}
`;
      const res = scanLessonYamlForBannedTerms('content/lessons/synthetic-bad-token.yaml', badYaml);
      expect(
        res.violations.map((v) => v.rule),
        `Lesson scan should reject ${JSON.stringify(text)}`
      ).toEqual(expect.arrayContaining(expectedRules));
    }

    for (const { text, expectedRule } of INTERNAL_JARGON_CASES) {
      const badYaml = `
learner_title: "Sizing requests"
teaching_beats:
  - beat_id: beat_1
    learner:
      title: "Watch the limit"
      explain: ${JSON.stringify(text)}
`;
      const res = scanLessonYamlForBannedTerms(
        'content/lessons/synthetic-bad-jargon.yaml',
        badYaml
      );
      expect(
        res.violations.map((v) => v.rule),
        `Lesson scan should reject ${JSON.stringify(text)}`
      ).toContain(expectedRule);
    }
  });

  it('applies the API-economics rule on the widget-asset YAML path of scanAllLearnerVisibleStrings (over extractLearnerStringsFromAssetYaml)', () => {
    const cleanAssetYaml = `
asset_id: asset_ccdvf_t1_l1_budget_check
widget_kind: concept_check
prompt: ${JSON.stringify(API_ECONOMICS_ALLOWED_PHRASES.slice(0, 4).join(' '))}
options:
  - id: opt_a
    label: ${JSON.stringify(API_ECONOMICS_ALLOWED_PHRASES.slice(4, 8).join(' '))}
  - id: opt_b
    label: ${JSON.stringify(API_ECONOMICS_ALLOWED_PHRASES.slice(8).join(' '))}
explanation_summary: "Compare token budget, token usage, token limit, token cost, tokens cost, tokens used, tokens per request, tokens per turn, completion token, completion tokens, and (12,000 tokens)."
finished_example:
  company_line: "Northwind API team"
  path: "src/client.ts"
  content: "const maxTokens = 4096;"
  annotations:
    - line: 1
      note: "Caps completion tokens to keep tokens per turn inside the token budget (12,000 tokens)."
`;
    const extracted = extractLearnerStringsFromAssetYaml(
      'content/assets/synthetic_budget_check.yaml',
      cleanAssetYaml
    );
    expect(extracted.length).toBeGreaterThanOrEqual(5);

    withTempRepo(
      { 'content/assets/synthetic_budget_check.yaml': cleanAssetYaml },
      (repoRoot) => {
        const result = scanAllLearnerVisibleStrings({ repoRoot, examCode: 'ccar-f' });
        expect(result.filesScanned).toBe(1);
        expect(result.stringsScanned).toBe(extracted.length);
        expect(result.violations).toEqual([]);
      }
    );

    const rejectedCases: ReadonlyArray<{ text: string; expectedRules: string[] }> = [
      ...ALWAYS_REJECTED_TOKEN_CASES,
      ...INTERNAL_JARGON_CASES.map(({ text, expectedRule }) => ({
        text,
        expectedRules: [expectedRule],
      })),
    ];

    for (const { text, expectedRules } of rejectedCases) {
      const badAssetYaml = `
asset_id: asset_ccdvf_bad
widget_kind: concept_check
prompt: ${JSON.stringify(text)}
`;
      withTempRepo({ 'content/assets/bad_asset.yaml': badAssetYaml }, (repoRoot) => {
        const result = scanAllLearnerVisibleStrings({ repoRoot, examCode: 'ccar-f' });
        expect(
          result.violations.map((v) => v.rule),
          `Asset YAML path in scanAllLearnerVisibleStrings should reject ${JSON.stringify(text)}`
        ).toEqual(expect.arrayContaining(expectedRules));
      });
    }
  });

  it('applies the API-economics rule on the syllabus YAML path of scanAllLearnerVisibleStrings (over extractLearnerStringsFromSyllabusYaml)', () => {
    const cleanSyllabusYaml = `
exam_domains:
  - domain_id: d1
    title: "Token budget, token usage, token limit, and token cost"
  - domain_id: d2
    title: "How tokens cost, tokens used, and tokens per request scale"
topics:
  - topic_id: topic-1-1
    title: "Internal title"
    learner_title: "Trimming tokens per turn and completion token caps"
  - topic_id: topic-1-2
    title: "Internal title"
    learner_title: "Controlling completion tokens in context (12,000 tokens)"
`;
    const extracted = extractLearnerStringsFromSyllabusYaml(
      'content/syllabus.yaml',
      cleanSyllabusYaml
    );
    expect(extracted).toHaveLength(4);

    withTempRepo({ 'content/syllabus.yaml': cleanSyllabusYaml }, (repoRoot) => {
      const result = scanAllLearnerVisibleStrings({ repoRoot, examCode: 'ccar-f' });
      expect(result.filesScanned).toBe(1);
      expect(result.stringsScanned).toBe(4);
      expect(result.violations).toEqual([]);
    });

    const rejectedCases: ReadonlyArray<{ text: string; expectedRules: string[] }> = [
      ...ALWAYS_REJECTED_TOKEN_CASES,
      ...INTERNAL_JARGON_CASES.map(({ text, expectedRule }) => ({
        text,
        expectedRules: [expectedRule],
      })),
    ];

    for (const { text, expectedRules } of rejectedCases) {
      const badSyllabusYaml = `
exam_domains:
  - domain_id: d1
    title: ${JSON.stringify(text)}
topics:
  - topic_id: topic-1-1
    learner_title: "Clean topic title"
`;
      withTempRepo({ 'content/syllabus.yaml': badSyllabusYaml }, (repoRoot) => {
        const result = scanAllLearnerVisibleStrings({ repoRoot, examCode: 'ccar-f' });
        expect(
          result.violations.map((v) => v.rule),
          `Syllabus YAML path in scanAllLearnerVisibleStrings should reject ${JSON.stringify(text)}`
        ).toEqual(expect.arrayContaining(expectedRules));
      });
    }
  });

  it('keeps checkLearnerStringForBannedTerms strictly rejecting every app-UI token and jargon pattern by default', () => {
    for (const phrase of STRICT_REJECTED_TOKEN_PHRASES) {
      const rules = checkLearnerStringForBannedTerms({
        text: phrase,
        followedByInterpolation: false,
      });
      expect(
        rules,
        `Default strict checkLearnerStringForBannedTerms should reject: ${phrase}`
      ).toContain('tokens-as-cost');
    }

    expect(
      checkLearnerStringForBannedTerms({
        text: 'Step simulation ($0 tokens)',
        followedByInterpolation: false,
      })
    ).toEqual(expect.arrayContaining(['$0', 'tokens-as-cost']));

    for (const { text, expectedRule } of INTERNAL_JARGON_CASES) {
      expect(
        checkLearnerStringForBannedTerms({ text, followedByInterpolation: false }),
        `Default strict checkLearnerStringForBannedTerms should reject: ${text}`
      ).toContain(expectedRule);
    }
  });

  it('keeps extractUiStringsFromSource and UI/Tutor chrome scans strictly rejecting all banned token and jargon patterns', () => {
    const allStrictUiCases: ReadonlyArray<{ text: string; expectedRules: string[] }> = [
      ...STRICT_REJECTED_TOKEN_PHRASES.map((text) => ({
        text,
        expectedRules: text.includes('$0') ? ['$0', 'tokens-as-cost'] : ['tokens-as-cost'],
      })),
      ...INTERNAL_JARGON_CASES.map(({ text, expectedRule }) => ({
        text,
        expectedRules: [expectedRule],
      })),
    ];

    for (const { text, expectedRules } of allStrictUiCases) {
      const uiSource = `
export function TutorChromeBanner() {
  const hint = ${JSON.stringify(text)};
  return <aside><p>{hint}</p></aside>;
}
`;
      const extracted = extractUiStringsFromSource('src/components/TutorChromeBanner.tsx', uiSource);
      expect(extracted.map((e) => e.text)).toContain(text);
      const directRules = extracted.flatMap((entry) => checkLearnerStringForBannedTerms(entry));
      expect(
        directRules,
        `extractUiStringsFromSource + strict check should reject ${JSON.stringify(text)}`
      ).toEqual(expect.arrayContaining(expectedRules));

      withTempRepo({ 'src/components/TutorChromeBanner.tsx': uiSource }, (repoRoot) => {
        const result = scanAllLearnerVisibleStrings({ repoRoot });
        expect(
          result.violations.map((v) => v.rule),
          `UI path in scanAllLearnerVisibleStrings should reject ${JSON.stringify(text)}`
        ).toEqual(expect.arrayContaining(expectedRules));
      });
    }

    // Also verify direct JSX text and template literals inside UI components / Tutor chrome
    const jsxAndTemplateSource = `
export function TutorUsageFooter({ remaining }: { remaining: number }) {
  const detail = \`Token usage left: \${remaining} completion tokens (12,000 tokens)\`;
  return (
    <footer>
      <span>Daily token budget</span>
      <span>{detail}</span>
    </footer>
  );
}
`;
    const extractedJsx = extractUiStringsFromSource(
      'src/components/TutorUsageFooter.tsx',
      jsxAndTemplateSource
    );
    expect(extractedJsx.map((e) => e.text)).toContain('Daily token budget');
    expect(
      extractedJsx.flatMap((entry) => checkLearnerStringForBannedTerms(entry))
    ).toContain('tokens-as-cost');
  });

  it('keeps extractLearnerLibStringsFromSource and learner-facing lib scans strictly rejecting all banned token and jargon patterns', () => {
    const libRelPath = 'src/lib/tutor/message-limits.ts';
    expect(LEARNER_FACING_LIB_FILES).toContain(libRelPath);

    const allStrictLibCases: ReadonlyArray<{ text: string; expectedRules: string[] }> = [
      ...STRICT_REJECTED_TOKEN_PHRASES.map((text) => ({
        text,
        expectedRules: text.includes('$0') ? ['$0', 'tokens-as-cost'] : ['tokens-as-cost'],
      })),
      ...INTERNAL_JARGON_CASES.map(({ text, expectedRule }) => ({
        text,
        expectedRules: [expectedRule],
      })),
    ];

    for (const { text, expectedRules } of allStrictLibCases) {
      const libSource = `
export function buildLimitNotice() {
  return {
    message: ${JSON.stringify(text)},
  };
}
`;
      const extracted = extractLearnerLibStringsFromSource(libRelPath, libSource);
      expect(extracted.map((e) => e.text)).toContain(text);
      const directRules = extracted.flatMap((entry) => checkLearnerStringForBannedTerms(entry));
      expect(
        directRules,
        `extractLearnerLibStringsFromSource + strict check should reject ${JSON.stringify(text)}`
      ).toEqual(expect.arrayContaining(expectedRules));

      withTempRepo({ [libRelPath]: libSource }, (repoRoot) => {
        const result = scanAllLearnerVisibleStrings({ repoRoot });
        expect(
          result.violations.map((v) => v.rule),
          `Learner lib path in scanAllLearnerVisibleStrings should reject ${JSON.stringify(text)}`
        ).toEqual(expect.arrayContaining(expectedRules));
      });
    }

    // Also verify format* helper template returns in learner-facing UI libs remain strict
    const formatHelperSource = `
export function formatTutorCap(limit: number) {
  return \`Remaining token limit: \${limit} tokens per turn\`;
}
`;
    const extractedFormat = extractLearnerLibStringsFromSource(libRelPath, formatHelperSource);
    expect(
      extractedFormat.flatMap((entry) => checkLearnerStringForBannedTerms(entry))
    ).toContain('tokens-as-cost');
  });
});

describe('Ticket #250 — bill and price copy on an exam that teaches API billing', () => {
  const BILLING_PHRASES = [
    'Claude Haiku 5.5 costs $0.10 for a million tokens of input.',
    'The saving is $0.80 a day.',
    'A cache read adds $0.05.',
    'Thinking tokens billed as output are 80% of this bill.',
    'Count the tokens spent on tries that failed.',
    'The cache read line shows 0 tokens.',
    'Find the token burn of the long run.',
  ] as const;

  /** A complete zero stays banned on every exam. */
  const BARE_ZERO_PHRASES = [
    'Step simulation ($0)',
    'Back to $0 Results',
    'This run costs $0.',
    'Preview: $0.00',
    'Step simulation ($0 tokens)',
  ] as const;

  const lessonYaml = (text: string) => `
learner_title: "Read the bill"
teaching_beats:
  - beat_id: beat_1
    learner:
      title: "Read the bill"
      explain: ${JSON.stringify(text)}
`;
  const assetYaml = (text: string) => `
asset_id: billing_copy_check
widget_kind: concept_check
prompt: ${JSON.stringify(text)}
`;
  const syllabusYaml = (text: string) => `
exam_domains:
  - domain_id: d1
    title: ${JSON.stringify(text)}
topics: []
`;

  const EXAMS = [CCAR_F_COURSE_SWEEP_ENTRY, CCDV_F_COURSE_SWEEP_ENTRY, DEMO_F_COURSE_SWEEP_ENTRY];

  it('takes the rule from the exam contract', () => {
    expect(getExamContract('ccdv-f', '1.1').teachesApiBilling).toBe(true);
    expect(getExamContract('ccar-f', '1.2').teachesApiBilling).toBeUndefined();
    expect(getExamContract('demo-f', '1.0').teachesApiBilling).toBeUndefined();
    expect(EXAMS.map((course) => resolveCourseCopyRules(course).tokenPolicy)).toEqual([
      'api-economics',
      'api-billing',
      'api-economics',
    ]);
  });

  it('tells a complete $0 from a decimal price', () => {
    const rulesOf = (text: string) =>
      checkLearnerStringForBannedTerms(
        { text, followedByInterpolation: false },
        { tokenPolicy: 'api-billing' }
      );
    for (const price of ['$0.80', '$0.05', '$0.125', '$0.10', 'from $0.50 to $2.50.']) {
      expect(rulesOf(price), price).toEqual([]);
    }
    for (const zero of ['$0', '$0.', '$0, then', '$0.0', '$0.00', '($0)', '$0 or $0.80']) {
      expect(rulesOf(zero), zero).toEqual(['$0']);
    }
  });

  it.each(EXAMS)('scans a $examCode Lesson, widget and syllabus by its own contract', (course) => {
    const billingAllowed = course.examCode === 'ccdv-f';
    const scan = (text: string) => {
      const byFile: Record<string, string[]> = {};
      const files = {
        [`${course.lessonsDirRel}/billing.yaml`]: lessonYaml(text),
        [`${course.assetsDirRel}/billing.yaml`]: assetYaml(text),
        [course.syllabusRelPath]: syllabusYaml(text),
      };
      withTempRepo(files, (repoRoot) => {
        const result = scanAllLearnerVisibleStrings({ repoRoot, examCode: course.examCode });
        expect(result.filesScanned).toBe(3);
        for (const file of Object.keys(files)) {
          byFile[file] = result.violations.filter((v) => v.file === file).map((v) => v.rule);
        }
      });
      return Object.values(byFile);
    };

    for (const text of BILLING_PHRASES) {
      for (const rules of scan(text)) {
        if (billingAllowed) expect(rules, text).toEqual([]);
        else expect(rules, text).toHaveLength(1);
      }
    }
    for (const text of BARE_ZERO_PHRASES) {
      for (const rules of scan(text)) expect(rules, text).toContain('$0');
    }
    for (const text of ['Failed to load A2UI surface', 'Covers Task Statement 1.1', 'Widget v1.0.0']) {
      for (const rules of scan(text)) expect(rules, text).toHaveLength(1);
    }
  });

  it('keeps each exam to its own rule when one run scans them all', () => {
    const text = 'Thinking tokens billed as output add $0.80.';
    withTempRepo(
      Object.fromEntries(
        EXAMS.flatMap((course) => [
          [`${course.lessonsDirRel}/billing.yaml`, lessonYaml(text)],
          [`${course.assetsDirRel}/billing.yaml`, assetYaml(text)],
        ])
      ),
      (repoRoot) => {
        const { violations } = scanAllLearnerVisibleStrings({ repoRoot, examCode: null });
        const rulesUnder = (dir: string) =>
          violations.filter((v) => v.file.startsWith(`${dir}/`)).map((v) => v.rule);
        for (const course of EXAMS) {
          const expected = course.examCode === 'ccdv-f' ? [] : ['$0', 'tokens-as-cost'];
          expect(rulesUnder(course.lessonsDirRel), course.examCode).toEqual(expected);
          expect(rulesUnder(course.assetsDirRel), course.examCode).toEqual(expected);
        }
      }
    );
  });

  it('keeps the app interface strict on every exam', () => {
    for (const text of [...BILLING_PHRASES.slice(0, 4), ...BARE_ZERO_PHRASES]) {
      const [entry] = extractUiStringsFromSource(
        'src/components/Bill.tsx',
        `export const Bill = () => <p>{${JSON.stringify(text)}}</p>;`
      );
      expect(checkLearnerStringForBannedTerms(entry), text).not.toEqual([]);
    }
  });
});
