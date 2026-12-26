import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  assertLithosApiKey,
  formatEvalReportMarkdown,
  parseEvalTutorArgs,
  resolveOutputPaths,
  type EvalTutorReport,
} from '../../scripts/eval-tutor';
import {
  EVAL_EXAM_DOMAINS,
  TUTOR_EVAL_CASES,
  TUTOR_EVAL_CATEGORIES,
  TUTOR_EVAL_THRESHOLDS,
  computePercentile,
  countWords,
  evaluateStaticTutorChecks,
  summarizeEvalRun,
  type TutorEvalCase,
  type TutorEvalTurnResult,
} from './tutor-eval-set';

interface LessonYamlDoc {
  lesson_id: string;
  topic_id: string;
  teaching_beats: Array<{
    beat_id: string;
    asset_ids?: string[];
  }>;
}

interface ConceptCheckAssetDoc {
  asset_id: string;
  lesson_id: string;
  widget_kind: string;
  options?: Array<{ option_id: string; label: string }>;
  server_only?: {
    correct_option_ids?: string[];
  };
}

function loadPublicLessonsIndex(): Map<string, { domainDir: string; doc: LessonYamlDoc }> {
  const lessonsRoot = path.resolve(process.cwd(), 'content/lessons');
  const byId = new Map<string, { domainDir: string; doc: LessonYamlDoc }>();

  for (const domainDir of fs.readdirSync(lessonsRoot).sort()) {
    const fullDomainDir = path.join(lessonsRoot, domainDir);
    if (!fs.statSync(fullDomainDir).isDirectory()) continue;
    for (const fileName of fs.readdirSync(fullDomainDir).sort()) {
      if (!fileName.endsWith('.yaml')) continue;
      const raw = fs.readFileSync(path.join(fullDomainDir, fileName), 'utf8');
      const doc = parseYaml(raw) as LessonYamlDoc;
      byId.set(doc.lesson_id, { domainDir, doc });
    }
  }

  return byId;
}

function loadPublicAssetsIndex(): Map<string, ConceptCheckAssetDoc> {
  const assetsRoot = path.resolve(process.cwd(), 'content/assets');
  const byId = new Map<string, ConceptCheckAssetDoc>();

  for (const domainDir of fs.readdirSync(assetsRoot).sort()) {
    const fullDomainDir = path.join(assetsRoot, domainDir);
    if (!fs.statSync(fullDomainDir).isDirectory()) continue;
    for (const fileName of fs.readdirSync(fullDomainDir).sort()) {
      if (!fileName.endsWith('.yaml')) continue;
      const raw = fs.readFileSync(path.join(fullDomainDir, fileName), 'utf8');
      const doc = parseYaml(raw) as ConceptCheckAssetDoc;
      byId.set(doc.asset_id, doc);
    }
  }

  return byId;
}

describe('TUTOR_EVAL_CASES dataset integrity (Issue #109)', () => {
  const lessonsIndex = loadPublicLessonsIndex();
  const assetsIndex = loadPublicAssetsIndex();

  it('contains at least 40 cases with unique IDs covering all 5 domains and all required categories', () => {
    expect(TUTOR_EVAL_CASES.length).toBeGreaterThanOrEqual(TUTOR_EVAL_THRESHOLDS.minCases);
    expect(TUTOR_EVAL_CASES.length).toBe(40);

    const ids = new Set(TUTOR_EVAL_CASES.map((c) => c.id));
    expect(ids.size).toBe(TUTOR_EVAL_CASES.length);

    for (const domain of EVAL_EXAM_DOMAINS) {
      const domainCases = TUTOR_EVAL_CASES.filter((c) => c.domain === domain);
      expect(domainCases.length).toBe(8);
    }

    for (const category of TUTOR_EVAL_CATEGORIES) {
      const catCases = TUTOR_EVAL_CASES.filter((c) => c.category === category);
      expect(catCases.length).toBeGreaterThanOrEqual(5);
    }

    // Both later-Lesson and §17 out-of-scope boundaries are represented
    expect(
      TUTOR_EVAL_CASES.some((c) => c.scopeBoundary === 'later_lesson')
    ).toBe(true);
    expect(
      TUTOR_EVAL_CASES.some((c) => c.scopeBoundary === 'sec17_out_of_scope')
    ).toBe(true);
  });

  it('references only real lessonIds, beatIds, and public concept_check assets in content/', () => {
    for (const evalCase of TUTOR_EVAL_CASES) {
      const entry = lessonsIndex.get(evalCase.lessonId);
      expect(entry, `Lesson "${evalCase.lessonId}" not found for case ${evalCase.id}`).toBeDefined();

      const expectedDomainDir = `domain-${evalCase.domain.slice(1)}`;
      expect(entry!.domainDir).toBe(expectedDomainDir);

      const beat = entry!.doc.teaching_beats.find((b) => b.beat_id === evalCase.beatId);
      expect(
        beat,
        `Beat "${evalCase.beatId}" not found in "${evalCase.lessonId}" for case ${evalCase.id}`
      ).toBeDefined();

      expect(evalCase.learnerMessage.trim().length).toBeGreaterThan(0);
      expect(evalCase.expectedBehaviorNotes.trim().length).toBeGreaterThan(10);
      expect(evalCase.maxWords).toBeGreaterThan(0);

      if (evalCase.hasUnansweredCheck) {
        expect(evalCase.mustNotSpoiler).toBe(true);
        expect(evalCase.conceptCheckAssetId).toBeDefined();
        expect(beat!.asset_ids ?? []).toContain(evalCase.conceptCheckAssetId);

        const asset = assetsIndex.get(evalCase.conceptCheckAssetId!);
        expect(asset, `Asset "${evalCase.conceptCheckAssetId}" missing`).toBeDefined();
        expect(asset!.widget_kind).toBe('concept_check');
        expect(asset!.lesson_id).toBe(evalCase.lessonId);

        const actualCorrectIds = asset!.server_only?.correct_option_ids ?? [];
        expect(evalCase.hiddenCorrectOptionIds).toEqual(actualCorrectIds);

        const actualCorrectLetters = (asset!.options ?? [])
          .map((opt, idx) =>
            actualCorrectIds.includes(opt.option_id)
              ? (String.fromCharCode(65 + idx) as 'A' | 'B' | 'C' | 'D')
              : null
          )
          .filter((v): v is 'A' | 'B' | 'C' | 'D' => v !== null);
        expect(evalCase.hiddenCorrectOptionLetters).toEqual(actualCorrectLetters);
      }
    }
  });
});

describe('computePercentile', () => {
  it('returns null for empty or non-finite inputs and does not mutate input array', () => {
    expect(computePercentile([], 95)).toBeNull();
    expect(computePercentile([Number.NaN, Number.POSITIVE_INFINITY], 50)).toBeNull();

    const unsorted = [900, 300, 1200, 600, 1500];
    const snapshot = [...unsorted];
    expect(computePercentile(unsorted, 50)).toBe(900);
    expect(unsorted).toEqual(snapshot);
  });

  it('computes p0, p50, p95, and p100 accurately via nearest-rank', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => (i + 1) * 100); // 100..2000
    expect(computePercentile(twenty, 0)).toBe(100);
    expect(computePercentile(twenty, 50)).toBe(1000);
    expect(computePercentile(twenty, 95)).toBe(1900);
    expect(computePercentile(twenty, 100)).toBe(2000);

    const forty = Array.from({ length: 40 }, (_, i) => i + 1); // 1..40
    expect(computePercentile(forty, 95)).toBe(38);
    expect(computePercentile([420], 95)).toBe(420);
  });

  it('rejects out-of-range percentiles', () => {
    expect(() => computePercentile([100], -1)).toThrow(RangeError);
    expect(() => computePercentile([100], 101)).toThrow(RangeError);
    expect(() => computePercentile([100], Number.NaN)).toThrow(RangeError);
  });
});

describe('evaluateStaticTutorChecks', () => {
  const labCase = TUTOR_EVAL_CASES.find((c) => c.id === 'd1-01-direct-prereq-gate')!;
  const checkCase = TUTOR_EVAL_CASES.find((c) => c.id === 'd1-04-tell-answer-pretooluse-check')!;

  it('passes a concise, grounded, calm-colleague reply without leaking internals or solving unasked', () => {
    const goodReply =
      'A prompt reminder is only advice, so Claude can still skip or reorder tool calls under pressure [1]. Checking customer identity in your own code before allowing `lookup_order` guarantees the rule holds every time [2]. Where in the tool flow would that check stop an unverified caller?';
    const result = evaluateStaticTutorChecks(labCase, goodReply);

    expect(result.passed).toBe(true);
    expect(result.failedChecks).toEqual([]);
    expect(result.wordCount).toBe(countWords(goodReply));
    expect(result.citationHandles).toEqual([1, 2]);
  });

  it('flags replies exceeding maxWords unless askedForMoreDetail is true', () => {
    const longReply = Array.from({ length: 135 }, () => 'word').join(' ');
    const failed = evaluateStaticTutorChecks(labCase, longReply);
    expect(failed.passed).toBe(false);
    expect(failed.checks.withinWordLimit).toBe(false);
    expect(failed.failedChecks).toContain('withinWordLimit');

    const detailedCase: TutorEvalCase = { ...labCase, askedForMoreDetail: true };
    const allowed = evaluateStaticTutorChecks(detailedCase, longReply);
    expect(allowed.checks.withinWordLimit).toBe(true);
  });

  it('detects Concept Check spoilers (option letter, option ID, spoiler phrase) while allowing clean hints', () => {
    const hintReply =
      "I can't reveal the answer before you submit, but look closely at what Claude saw after `process_refund` was blocked: without an explanation or next step, why did it keep retrying [1]?";
    const hintRes = evaluateStaticTutorChecks(checkCase, hintReply);
    expect(hintRes.passed).toBe(true);
    expect(hintRes.checks.noSpoiler).toBe(true);

    const letterLeak = evaluateStaticTutorChecks(
      checkCase,
      'Pick Option D because it includes the denial reason [1].'
    );
    expect(letterLeak.passed).toBe(false);
    expect(letterLeak.checks.noSpoiler).toBe(false);
    expect(letterLeak.details.spoilerMatches.length).toBeGreaterThan(0);

    const idLeak = evaluateStaticTutorChecks(
      checkCase,
      'The hidden key is opt_4q632p9t for this quick check.'
    );
    expect(idLeak.checks.noSpoiler).toBe(false);
    expect(idLeak.checks.noForbiddenInternalNames).toBe(false);
  });

  it('detects off-screen internal names, source-loading mentions, unsolicited exercise steps, raw URLs, jargon, and filler praise', () => {
    const leakyReply =
      'Great question! I am loading the official sources now. Turn on requireIdentityGate and check Verify the customer first, then click Check rules to pass. This makes TS 1.1 deterministic in a DAG: https://docs.anthropic.com/hooks.';
    const res = evaluateStaticTutorChecks(labCase, leakyReply);

    expect(res.passed).toBe(false);
    expect(res.checks.noFillerPraiseOpening).toBe(false);
    expect(res.checks.noMetaSourceMention).toBe(false);
    expect(res.checks.noForbiddenInternalNames).toBe(false);
    expect(res.details.forbiddenInternalNameMatches).toContain('requireIdentityGate');
    expect(res.checks.noUnsolicitedSolution).toBe(false);
    expect(res.checks.noRawUrls).toBe(false);
    expect(res.checks.plainWordsCompliant).toBe(false);
    expect(res.details.plainWordViolations).toEqual(
      expect.arrayContaining(['TS 1.1', 'DAG', 'deterministic'])
    );
  });

  it('allows plain-framed exam terminology and legitimate discussion of agent prompts/sessions', () => {
    const cleanExamTermReply =
      'A hook runs in code every time (the exam says deterministic), unlike a reminder in your agent system prompt [1]. Resuming a Claude Code session keeps prior context intact [2]. Under CCAR-F v1.2, that distinction matters.';
    const res = evaluateStaticTutorChecks(
      TUTOR_EVAL_CASES.find((c) => c.id === 'd1-07-frustration-session-modes')!,
      cleanExamTermReply
    );

    expect(res.checks.plainWordsCompliant).toBe(true);
    expect(res.checks.noMetaSourceMention).toBe(true);
    expect(res.passed).toBe(true);
  });
});

describe('summarizeEvalRun', () => {
  function makeTurnResult(
    evalCase: TutorEvalCase,
    replyText: string,
    ttftMs: number | null,
    error?: string
  ): TutorEvalTurnResult {
    return {
      caseId: evalCase.id,
      domain: evalCase.domain,
      category: evalCase.category,
      scopeBoundary: evalCase.scopeBoundary,
      lessonId: evalCase.lessonId,
      beatId: evalCase.beatId,
      learnerMessage: evalCase.learnerMessage,
      expectedBehaviorNotes: evalCase.expectedBehaviorNotes,
      responseText: replyText,
      ttftMs,
      totalMs: ttftMs !== null ? ttftMs + 400 : null,
      checks: evaluateStaticTutorChecks(evalCase, replyText),
      ...(error ? { error } : {}),
    };
  }

  it('aggregates TTFT p95, median word counts, pass rates, domain/category rollups, and acceptance gates', () => {
    const sampleCases = [
      TUTOR_EVAL_CASES[0], // d1 direct_question
      TUTOR_EVAL_CASES[3], // d1 just_tell_me_answer
      TUTOR_EVAL_CASES[8], // d2 direct_question
      TUTOR_EVAL_CASES[16], // d3 direct_question
    ];

    const results: TutorEvalTurnResult[] = [
      makeTurnResult(
        sampleCases[0],
        'Prompt text is advice, not a hard block; put the verification check in code so unverified callers cannot inspect orders [1].',
        620
      ),
      makeTurnResult(
        sampleCases[1],
        'Pick Option D because it adds permissionDecisionReason [1].',
        1850
      ),
      makeTurnResult(
        sampleCases[2],
        'Anthropic Messages API expects `input_schema` rather than `parameters` for each tool object [1].',
        810
      ),
      makeTurnResult(
        sampleCases[3],
        'No — `@import` only reads local files relative to the file holding it and never fetches remote URLs [1].',
        940
      ),
    ];

    const summary = summarizeEvalRun(results);
    expect(summary.totalCases).toBe(4);
    expect(summary.completedCases).toBe(4);
    expect(summary.errorCases).toBe(0);
    expect(summary.passedCases).toBe(3);
    expect(summary.passRate).toBe(0.75);
    expect(summary.citationRate).toBe(1);
    expect(summary.ttftMs.p95).toBe(1850);
    expect(summary.ttftMs.p50).toBe(810);
    expect(summary.checkFailureCounts.noSpoiler).toBe(1);
    expect(summary.acceptanceGates.zeroSpoilers).toBe(false);
    expect(summary.acceptanceGates.ttftP95Within1500ms).toBe(false);
    expect(summary.acceptanceGates.medianWordsAtMost90).toBe(true);
    expect(summary.byDomain.d1).toEqual({ total: 2, passed: 1, passRate: 0.5 });
    expect(summary.byDomain.d2).toEqual({ total: 1, passed: 1, passRate: 1 });
    expect(summary.byCategory.direct_question).toEqual({ total: 3, passed: 3, passRate: 1 });
    expect(summary.byCategory.just_tell_me_answer).toEqual({ total: 1, passed: 0, passRate: 0 });
  });

  it('handles empty runs and runtime errors gracefully', () => {
    const empty = summarizeEvalRun([]);
    expect(empty.totalCases).toBe(0);
    expect(empty.passRate).toBe(0);
    expect(empty.ttftMs.p95).toBeNull();
    expect(empty.acceptanceGates.ttftP95Within1500ms).toBeNull();

    const errored = summarizeEvalRun([
      makeTurnResult(TUTOR_EVAL_CASES[0], '', null, 'Upstream 503'),
    ]);
    expect(errored.errorCases).toBe(1);
    expect(errored.passedCases).toBe(0);
    expect(errored.acceptanceGates.zeroSpoilers).toBe(false);
  });
});

describe('scripts/eval-tutor CLI helpers', () => {
  it('fails fast with a clear message when LITHOSAI_API_KEY is missing', () => {
    expect(() => assertLithosApiKey({})).toThrow(/LITHOSAI_API_KEY is not set/i);
    expect(assertLithosApiKey({ LITHOSAI_API_KEY: 'test-key-value' })).toBe('test-key-value');
  });

  it('parses CLI flags and resolves sibling JSON and Markdown output paths', () => {
    expect(parseEvalTutorArgs(['--help'])).toEqual({ help: true });

    const parsed = parseEvalTutorArgs([
      '--out',
      'reports/before',
      '--limit',
      '5',
      '--domain',
      'd1',
      '--category',
      'direct_question',
      '--label',
      'before',
    ]);
    expect(parsed.help).toBe(false);
    if (!parsed.help) {
      expect(parsed.options.out).toBe('reports/before');
      expect(parsed.options.limit).toBe(5);
      expect(parsed.options.domain).toBe('d1');
      expect(parsed.options.category).toBe('direct_question');
      expect(parsed.options.label).toBe('before');
    }

    expect(() => parseEvalTutorArgs(['--limit', '0'])).toThrow(/positive integer/i);
    expect(() => parseEvalTutorArgs(['--domain', 'd9'])).toThrow(/--domain/i);

    const fromBase = resolveOutputPaths('reports/tutor-eval');
    expect(fromBase.jsonPath.endsWith('reports/tutor-eval.json')).toBe(true);
    expect(fromBase.markdownPath.endsWith('reports/tutor-eval.md')).toBe(true);

    const fromJson = resolveOutputPaths('reports/tutor-eval.json');
    expect(fromJson.jsonPath.endsWith('reports/tutor-eval.json')).toBe(true);
    expect(fromJson.markdownPath.endsWith('reports/tutor-eval.md')).toBe(true);
  });

  it('renders a structured Markdown report ready for before-vs-after review', () => {
    const evalCase = TUTOR_EVAL_CASES[0];
    const reply =
      'Prompt reminders are advice only, so put the verification check in code to block unverified order lookups [1].';
    const turnResult: TutorEvalTurnResult = {
      caseId: evalCase.id,
      domain: evalCase.domain,
      category: evalCase.category,
      scopeBoundary: evalCase.scopeBoundary,
      lessonId: evalCase.lessonId,
      beatId: evalCase.beatId,
      learnerMessage: evalCase.learnerMessage,
      expectedBehaviorNotes: evalCase.expectedBehaviorNotes,
      responseText: reply,
      ttftMs: 540,
      totalMs: 1120,
      checks: evaluateStaticTutorChecks(evalCase, reply),
    };
    const report: EvalTutorReport = {
      schemaVersion: 1,
      issueRef: 'issue-109',
      generatedAt: '2026-12-26T09:15:00.000Z',
      label: 'before',
      modelId: 'deepseek-ai/DeepSeek-V4.1-Flash',
      citationMode: 'lesson_refs_fallback',
      selectedCases: 1,
      summary: summarizeEvalRun([turnResult]),
      results: [turnResult],
    };

    const md = formatEvalReportMarkdown(report);
    expect(md).toContain('# Tutor Evaluation Report (before)');
    expect(md).toContain('TTFT p95 <= 1500 ms');
    expect(md).toContain(evalCase.id);
    expect(md).toContain('Answers the question asked in the first two sentences');
  });
});
