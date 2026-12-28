import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LANDING_PREVIEW_QUESTIONS } from '@/components/landing/LandingLessonPreview';
import { loadContentRelease } from '@/lib/content/loader';
import { evaluateLessonExamWords, type ExamWordTextSlice } from '@/lib/content/qa/exam-words';
import { collectLabTexts } from '@/lib/labs/lab-schemas';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import { checkLearnerStringForBannedTerms } from '../helpers/learner-copy-scanner';
import { TOKENS_AS_COST_RE } from '../helpers/price-tokens';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function splitSentences(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function collectLearnerAssetTexts(asset: WidgetAssetDocument): string[] {
  if (asset.widget_kind === 'request_lab' || asset.widget_kind === 'what_if_lab') {
    return [asset.title, ...collectLabTexts(asset.lab).map((s) => s.text)];
  }
  if (asset.widget_kind === 'concept_check') {
    return [
      asset.title,
      asset.prompt_markdown,
      ...asset.options.map((o) => o.label),
      ...Object.values(asset.server_only.per_option_rationales),
      asset.server_only.explanation_summary,
    ];
  }
  return [asset.title];
}

async function loadLesson111() {
  const loaded = await loadContentRelease({
    dir: PUBLIC_CONTENT_DIR,
    publicOnly: true,
    requireApprovals: false,
  });
  const bundle = loaded.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1');
  expect(bundle, 'topic-1-1-lesson-1 must exist in public content').toBeDefined();
  return bundle!;
}

describe('Ticket #168 — Lesson 1.1.1 First Ten Minutes copy, glossary order, anti-spoiler, and quiz checks', () => {
  it('preserves Lesson 1.1.1 titles, all 4 beat_ids, and all 4 Step titles verbatim', async () => {
    const { lesson } = await loadLesson111();

    expect(lesson.title).toBe('Topic 1.1 · Lesson 1: Agentic Loop Lifecycle & Stop Reasons');
    expect(lesson.learner_title).toBe('How an agent knows when to stop');
    expect(lesson.teaching_beats.map((b) => b.beat_id)).toEqual([
      'beat_1_loop_structure',
      'beat_2_stop_reason_branching',
      'beat_3_tool_result_feedback',
      'beat_4_termination_antipatterns',
    ]);
    expect(lesson.teaching_beats.map((b) => b.learner.title)).toEqual([
      'An agent is a loop',
      'Deciding when the loop ends',
      'Match every answer to its request',
      'Putting a limit on rounds',
    ]);
  });

  it('states audience (no Claude experience needed) and outcome in Step 1 first two sentences', async () => {
    const { lesson } = await loadLesson111();
    const step1 = lesson.teaching_beats[0];
    const sentences = splitSentences(step1.learner.explain);

    expect(sentences.length).toBeGreaterThanOrEqual(2);
    expect(sentences[0]).toMatch(/no experience with claude/i);
    expect(sentences[1]).toMatch(/after this lesson,\s+you can/i);
    expect(step1.learner.explain).toContain("Claude can't run your code or reach your systems.");
  });

  it('keeps every Step explain between 60 and 120 words and every Step try_it at most 4 sentences', async () => {
    const { lesson } = await loadLesson111();

    for (const beat of lesson.teaching_beats) {
      const words = countWords(beat.learner.explain);
      expect(words, `${beat.beat_id} explain word count (${words})`).toBeGreaterThanOrEqual(60);
      expect(words, `${beat.beat_id} explain word count (${words})`).toBeLessThanOrEqual(120);

      const tryItSentences = splitSentences(beat.learner.try_it);
      expect(
        tryItSentences.length,
        `${beat.beat_id} try_it sentence count (${tryItSentences.length})`
      ).toBeLessThanOrEqual(4);
      expect(tryItSentences.length, `${beat.beat_id} try_it non-empty`).toBeGreaterThanOrEqual(1);
    }
  });

  it('introduces and explains technical terms at first use in cumulative step order', async () => {
    const { lesson, assets } = await loadLesson111();
    const [s1, s2, s3, s4] = lesson.teaching_beats;

    // Step 1 introduces model, API, request, reply, tools, tool_result, tool_use, agent, loop (agentic loop), harness, Anthropic with inline explanations
    expect(s1.learner.explain).toMatch(/\*\*model\*\*\s*\([^)]+\)/);
    expect(s1.learner.explain).toMatch(/\*\*API\*\*\s*\([^)]+\)/);
    expect(s1.learner.explain).toMatch(/\*\*request\*\*/);
    expect(s1.learner.explain).toContain('`user` (your side, carrying tool results as `tool_result`)');
    expect(s1.learner.explain).toContain('`assistant` (Claude, carrying tool requests as `tool_use`)');
    expect(s1.learner.explain).toContain("Anthropic (Claude's maker)");
    expect(s1.learner.explain).toMatch(/\*\*reply\*\*/);
    expect(s1.learner.explain).toMatch(/\*\*tools?\*\*\s*\([^)]+\)/);
    expect(s1.learner.explain).toMatch(/\bloop\s+\(an \*\*agentic loop\*\*\)/);
    expect(s1.learner.explain).toMatch(/\*\*agent\*\*/);
    expect(s1.learner.explain).toMatch(/\*\*harness\*\*/);

    // Step 1 defines tools before mentioning tool results
    expect(s1.learner.explain.indexOf('**tools**')).toBeGreaterThan(-1);
    expect(s1.learner.explain.indexOf('**tools**')).toBeLessThan(
      s1.learner.explain.indexOf('tool results')
    );

    // Step 1 widget sources must NOT surface Handling Stop Reasons before Step 2 introduces stop_reason
    const step1Asset = assets.find((a) => a.asset.asset_id === 'asset_d1_t1_l1_visit_request')?.asset;
    expect(step1Asset).toBeDefined();
    expect(step1Asset?.source_refs.map((r) => r.ref_value)).not.toContain(
      'platform/handling-stop-reasons'
    );

    // Step 2 terms must NOT leak into Step 1 learner copy
    const s1Text = [s1.learner.title, s1.learner.explain, s1.learner.try_it, s1.learner.opener, ...s1.learner.starters].join('\n');
    expect(s1Text).not.toMatch(/\bstop_reason\b|\bblocks?\b|\btokens?\b|\bmax_tokens\b|\bend_turn\b|\bdeterministic\b/i);

    // Step 2 introduces blocks, stop_reason, token, max_tokens, end_turn, deterministic (explained at first use, without telegraphing the stop rule)
    expect(s2.learner.explain).toMatch(/`content`,\s+a list of \*\*blocks\*\*\s*\([^)]+\)/);
    expect(s2.learner.explain).toMatch(/`stop_reason`,\s+an API status tag/i);
    expect(s2.learner.explain).toMatch(/\*\*token\*\*\s+is\s+a\s+piece\s+of\s+text/i);
    expect(s2.learner.explain).toMatch(/`max_tokens`\s+caps/i);
    expect(s2.learner.explain).toMatch(/`end_turn`\s*\([^)]*finished[^)]*\)/i);
    expect(s2.learner.explain).toMatch(/\(the exam says \*deterministic\*\)/);

    // Exam-word rule across the whole Lesson: deterministic appears exactly once with plain explanation, 0x in assets
    const lessonSlices: ExamWordTextSlice[] = [
      { field: 'learner_title', text: lesson.learner_title ?? '' },
      ...lesson.teaching_beats.flatMap((b) => [
        { field: `${b.beat_id}.title`, text: b.learner.title },
        { field: `${b.beat_id}.explain`, text: b.learner.explain },
        { field: `${b.beat_id}.try_it`, text: b.learner.try_it },
        { field: `${b.beat_id}.opener`, text: b.learner.opener },
        ...b.learner.starters.map((s, idx) => ({ field: `${b.beat_id}.starters[${idx}]`, text: s })),
      ]),
    ];
    const lessonExamEval = evaluateLessonExamWords(lessonSlices);
    expect(lessonExamEval.ok, JSON.stringify(lessonExamEval.violations)).toBe(true);
    expect(lessonExamEval.countsByWord).toEqual({
      deterministic: 1,
      probabilistic: 0,
      orthogonal: 0,
      brittle: 0,
      DAG: 0,
    });

    for (const { asset } of assets) {
      const assetTexts = collectLearnerAssetTexts(asset);
      const assetExamEval = evaluateLessonExamWords(
        assetTexts.map((text, idx) => ({ field: `${asset.asset_id}[${idx}]`, text }))
      );
      expect(assetExamEval.countsByWord.deterministic, `${asset.asset_id} deterministic count`).toBe(0);
      expect(assetExamEval.ok, `${asset.asset_id} exam-word violations`).toBe(true);
    }

    // Step 3-only terms must NOT appear before Step 3
    const s1s2Text = [
      s1Text,
      s2.learner.title,
      s2.learner.explain,
      s2.learner.try_it,
      s2.learner.opener,
      ...s2.learner.starters,
    ].join('\n');
    expect(s1s2Text).not.toMatch(/\btool_use_id\b|\bis_error\b|\bparallel tool calls?\b/i);

    // Step 3 introduces/explains tool_use block, tool_result, tool_use_id, is_error, parallel tool calls
    expect(s3.learner.explain).toContain('`tool_use` block');
    expect(s3.learner.explain).toContain('"type": "tool_result"');
    expect(s3.learner.explain).toContain('"tool_use_id"');
    expect(s3.learner.explain).toContain('`is_error: true`');
    expect(s3.learner.explain).toMatch(/`is_error: true`\s*\([^)]*error flag[^)]*Claude treats the result as success[^)]*\)/i);
    expect(s3.learner.explain).toContain('**parallel tool calls**');
    expect(s3.learner.explain).toContain('at the same time (**parallel tool calls**)');

    // Step 4-only term must NOT appear before Step 4
    const s1s2s3Text = [
      s1s2Text,
      s3.learner.title,
      s3.learner.explain,
      s3.learner.try_it,
      s3.learner.opener,
      ...s3.learner.starters,
    ].join('\n');
    expect(s1s2s3Text).not.toMatch(/\bround limit\b/i);

    // Step 4 introduces rounds and round limit without telegraphing the answer
    expect(s4.learner.explain).toMatch(/\*\*rounds\*\*\s*\(each request to Claude and its reply\)/);
    expect(s4.learner.explain).toMatch(
      /\*\*round limit\*\*\s*\(a maximum number of rounds the loop may run\)/
    );
    expect(s4.learner.try_it).toContain('Click **Run**.');
    expect(s4.learner.try_it).toMatch(/different limits/i);
  });

  it('forbids "context", internal lab names, price-meaning "token", and "prose" across Lesson 1.1.1 learner copy and assets', async () => {
    const { lesson, assets } = await loadLesson111();

    const lessonLearnerTexts: Array<{ label: string; text: string }> = [
      { label: 'learner_title', text: lesson.learner_title ?? '' },
      ...lesson.teaching_beats.flatMap((b) => [
        { label: `${b.beat_id}.title`, text: b.learner.title },
        { label: `${b.beat_id}.explain`, text: b.learner.explain },
        { label: `${b.beat_id}.try_it`, text: b.learner.try_it },
        { label: `${b.beat_id}.opener`, text: b.learner.opener },
        ...b.learner.starters.map((s, i) => ({ label: `${b.beat_id}.starters[${i}]`, text: s })),
      ]),
    ];

    for (const { label, text } of lessonLearnerTexts) {
      expect(text, `${label} must not say "context"`).not.toMatch(/\bcontext\b/i);
      expect(text, `${label} must not name Request Lab / What-if Lab`).not.toMatch(
        /\b(?:Request\s*Lab|What-?if\s*Lab)\b/i
      );
      expect(text, `${label} must not use price-meaning token`).not.toMatch(TOKENS_AS_COST_RE);
      expect(text, `${label} must not say "prose"`).not.toMatch(/\bprose\b/i);
    }

    for (const { asset } of assets) {
      for (const text of collectLearnerAssetTexts(asset)) {
        expect(text, `${asset.asset_id} must not say "context"`).not.toMatch(/\bcontext\b/i);
        expect(text, `${asset.asset_id} must not name Request Lab / What-if Lab`).not.toMatch(
          /\b(?:Request\s*Lab|What-?if\s*Lab)\b/i
        );
        expect(text, `${asset.asset_id} must not use price-meaning token`).not.toMatch(
          TOKENS_AS_COST_RE
        );
        expect(text, `${asset.asset_id} must not say "prose"`).not.toMatch(/\bprose\b/i);
        expect(
          checkLearnerStringForBannedTerms({ text, followedByInterpolation: false }),
          `Banned term in ${asset.asset_id}: ${text}`
        ).toEqual([]);
      }
    }
  });

  it('avoids spoiling the interactive labs on Steps 2, 3, and 4', async () => {
    const { lesson } = await loadLesson111();
    const [, s2, s3, s4] = lesson.teaching_beats;

    const joinStep = (b: typeof s2) =>
      [b.learner.explain, b.learner.try_it, b.learner.opener, ...b.learner.starters].join('\n');

    // Step 2: does not name the winning rule or cut-off handling option from the lab
    const s2All = joinStep(s2);
    expect(s2.learner.title).not.toMatch(/One field says/i);
    expect(s2All).not.toMatch(/saying why Claude stopped/i);
    expect(s2All).not.toMatch(/(?:Look at|Stop based on)\s+`?stop_reason`?/i);
    expect(s2All).not.toMatch(/higher\s+`?max_tokens`?/i);
    expect(s2All).not.toMatch(/run nothing from/i);
    expect(s2All).not.toMatch(
      /Show it as final|Run what's there|Show the `?max_tokens`? reply|Return the `?max_tokens`? reply|Run any `?tool_use`? block/i
    );
    expect(s2All).not.toMatch(/\bDONE\b/);

    // Step 3: does not reveal that a canceled request still needs a result, nor that results must precede text, nor name call_101 in try_it
    const s3All = joinStep(s3);
    expect(s3.learner.try_it).not.toContain('call_101');
    expect(s3All).not.toMatch(/cancel(?:ed|led)[\s\S]{0,60}(?:still\s+need|must\s+have|needs\s+a)[\s\S]{0,40}result/i);
    expect(s3All).not.toMatch(/(?:still\s+need|needs\s+a)[\s\S]{0,40}result[\s\S]{0,40}cancel(?:ed|led)/i);
    expect(s3All).not.toMatch(/(?:tool_result|results?)[\s\S]{0,40}(?:before|ahead of|first)[\s\S]{0,30}(?:new\s+)?text/i);

    // Step 4: zero limit numbers in explain, try_it, opener, or starters, does not spoil the
    // winning option or limit direction/off-by-one, and keeps one action per sentence in try_it
    const s4All = joinStep(s4);
    expect(s4.learner.title).not.toMatch(/finish line/i);
    expect(s4All).not.toMatch(/smoke alarm/i);
    expect(s4All, 'Step 4 learner copy must not contain digits').not.toMatch(/\d/);
    expect(s4All, 'Step 4 learner copy must not contain spelled-out limit numbers').not.toMatch(
      /\b(?:three|four|five|six|seven|eight|nine|ten|fifteen|twenty|fifty)\b/i
    );
    expect(s4All).not.toMatch(/Report what's missing|Return what it has/i);
    expect(s4.learner.try_it, 'Step 4 try_it must not chain two actions with ", then"').not.toMatch(
      /,\s*then\b/i
    );
    expect(
      s4.learner.try_it,
      'Step 4 try_it must not spoil raising the limit or the off-by-one warehouse count'
    ).not.toMatch(/\brais(?:e|ing)\b|match the warehouse count|\bfurther\b|\bhigher\b/i);
  });

  it('preserves Quizzes 1–3 fixed identifiers, beat mappings, keys, and clean learner copy', async () => {
    const { assets } = await loadLesson111();

    const expectedQuizzes = [
      {
        asset_id: 'asset_d1_t1_l1_quiz_1',
        check_id: 'chk_d1_t1_l1_quiz_1',
        covers_beat_id: 'beat_2_stop_reason_branching',
        option_ids: ['opt_q7m4n2x8', 'opt_v3p9k6w4', 'opt_b5r2t8j6', 'opt_f8c4h9d2'],
        correct_option_ids: ['opt_v3p9k6w4'],
      },
      {
        asset_id: 'asset_d1_t1_l1_quiz_2',
        check_id: 'chk_d1_t1_l1_quiz_2',
        covers_beat_id: 'beat_3_tool_result_feedback',
        option_ids: ['opt_m6x3p9r5', 'opt_k2w8n4t7', 'opt_j4v7b6q3', 'opt_d9h5c2f8'],
        correct_option_ids: ['opt_j4v7b6q3'],
      },
      {
        asset_id: 'asset_d1_t1_l1_quiz_3',
        check_id: 'chk_d1_t1_l1_quiz_3',
        covers_beat_id: 'beat_1_loop_structure',
        option_ids: ['opt_r5t8b4n6', 'opt_c3j6p2v9', 'opt_w9f3k7m2', 'opt_x7d2q5h4'],
        correct_option_ids: ['opt_w9f3k7m2'],
      },
    ] as const;

    for (const expected of expectedQuizzes) {
      const asset = assets.find((a) => a.asset.asset_id === expected.asset_id)?.asset;
      expect(asset, `${expected.asset_id} must exist`).toBeDefined();
      expect(asset?.widget_kind).toBe('concept_check');
      if (asset?.widget_kind !== 'concept_check') continue;

      expect(asset.check_id).toBe(expected.check_id);
      expect(asset.covers_beat_id).toBe(expected.covers_beat_id);
      expect(asset.options.map((o) => o.option_id)).toEqual([...expected.option_ids]);
      expect(asset.server_only.correct_option_ids).toEqual([...expected.correct_option_ids]);

      const texts = collectLearnerAssetTexts(asset);
      for (const text of texts) {
        expect(
          checkLearnerStringForBannedTerms({ text, followedByInterpolation: false }),
          `Banned term in ${expected.asset_id}: ${text}`
        ).toEqual([]);
        expect(text, `Price token in ${expected.asset_id}: ${text}`).not.toMatch(TOKENS_AS_COST_RE);
        expect(text, `Exam word in ${expected.asset_id}: ${text}`).not.toMatch(
          /\b(?:deterministic|probabilistic|orthogonal|brittle|DAG)\b/i
        );
      }

      const examEval = evaluateLessonExamWords(
        texts.map((text, idx) => ({ field: `${expected.asset_id}[${idx}]`, text }))
      );
      expect(examEval.ok).toBe(true);
      expect(examEval.occurrences).toEqual([]);
    }

    // Quiz 2 distractor opt_m6x3p9r5 accurately reflects API behavior (discourages parallel calls, not unmatched-ID error)
    const quiz2 = assets.find((a) => a.asset.asset_id === 'asset_d1_t1_l1_quiz_2')?.asset;
    expect(quiz2?.widget_kind).toBe('concept_check');
    if (quiz2?.widget_kind === 'concept_check') {
      const splitRationale = quiz2.server_only.per_option_rationales.opt_m6x3p9r5;
      expect(splitRationale).toMatch(/fewer parallel calls/i);
      expect(splitRationale).not.toMatch(/unmatched/i);
    }

    // Quiz 3 explanation_summary avoids unconditional overstatement about fixed scripts
    const quiz3 = assets.find((a) => a.asset.asset_id === 'asset_d1_t1_l1_quiz_3')?.asset;
    expect(quiz3?.widget_kind).toBe('concept_check');
    if (quiz3?.widget_kind === 'concept_check') {
      expect(quiz3.server_only.explanation_summary).toContain(
        'A fixed script runs the same steps whether they are needed or not.'
      );
      expect(quiz3.server_only.explanation_summary).not.toContain(
        'A fixed script runs unnecessary steps.'
      );
    }
  });

  it('includes both LANDING_PREVIEW_QUESTIONS verbatim in Step 1 starters', async () => {
    const { lesson } = await loadLesson111();
    const step1Starters = lesson.teaching_beats[0].learner.starters;

    expect(LANDING_PREVIEW_QUESTIONS.length).toBeGreaterThanOrEqual(2);
    for (const q of LANDING_PREVIEW_QUESTIONS) {
      expect(step1Starters).toContain(q.question);
    }
  });
});
