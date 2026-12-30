import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { loadContentRelease } from '@/lib/content/loader';
import {
  BANK_TOTAL_IDS,
  GUESSING_CHECK_MODE,
  LESSON_SET_IDS,
  MOCK_EXAM_FORM_IDS,
  TEACHING_STEP_CHECK_MODE,
  TOPIC_TEST_FORM_IDS,
  resolveGateMode,
  resolveLessonSetIdForTopic,
} from '@/lib/content/qa/gate-config';
import {
  BLIND_GUESSING_STRATEGIES,
  GUESSING_BANK_MAX_RATE,
  GUESSING_MOCK_EXAM_MAX_CORRECT,
  GUESSING_TOPIC_TEST_MAX_CORRECT,
  countAbsoluteWords,
  countJoiningPunctuation,
  evaluateQuestionSet,
  evaluateReleaseGuessingChecks,
  measureOptionLength,
  scoreQuestionByStrategy,
  scoreSetByAuthoredPosition,
  type GuessingQuestion,
} from '@/lib/content/qa/guessing-check';
import {
  formatSafeAggregateDraftPrMarkdown,
  toSafeAggregateDraftPrReport,
} from '@/lib/content/qa/safe-aggregate';
import { runDraftPrQaOnLoadedRelease, validateContentRelease } from '@/lib/content/qa/validator';
import { createFullCourseFixture } from './full-course-fixture';

function makeSyntheticQuestion(params: {
  id: string;
  setId?: string;
  shuffled?: boolean;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
}): GuessingQuestion {
  const optIds = ['opt_k7m2p9x4', 'opt_r4t8w2n6', 'opt_b9v3c5q8', 'opt_h6j2f7z3'];
  return {
    questionId: params.id,
    source: params.shuffled === false ? 'lesson_quiz' : 'topic_test',
    setId: params.setId ?? 'tt-1-1-end',
    shuffled: params.shuffled ?? true,
    options: params.options.map((text, idx) => ({
      optionId: optIds[idx],
      text,
    })),
    correctOptionIds: [optIds[params.correctIndex]],
  };
}

describe('Issue #104 — gate-config.ts rollout configuration', () => {
  it('defines all 7 Lesson sets, 22 Topic Tests, and 4 Mock Exams, with every set a blocker', () => {
    expect(LESSON_SET_IDS).toEqual([
      'lessons_1_1_1_2',
      'lessons_1_3_1_4',
      'lessons_d2',
      'lessons_3_1_3_2',
      'lessons_3_3_3_4',
      'lessons_d4',
      'lessons_d5',
    ]);
    expect(TOPIC_TEST_FORM_IDS).toHaveLength(22);
    expect(MOCK_EXAM_FORM_IDS).toHaveLength(4);

    // Every set, form and total is a blocker, for guessing and for missing teaching steps
    const formIds = [...TOPIC_TEST_FORM_IDS, ...MOCK_EXAM_FORM_IDS];
    const allBlockers = (keys: readonly string[]) =>
      Object.fromEntries(keys.map((key) => [key, 'blocker']));
    expect(BANK_TOTAL_IDS).toEqual(['all_topic_tests', 'all_mock_exams', 'all_lesson_questions']);
    expect(GUESSING_CHECK_MODE).toEqual(
      allBlockers([...LESSON_SET_IDS, ...formIds, ...BANK_TOTAL_IDS])
    );
    expect(TEACHING_STEP_CHECK_MODE).toEqual(allBlockers(formIds));
  });

  it('maps all 19 canonical topics cleanly onto the 7 Lesson sets and resolves gate modes safely', () => {
    expect(resolveLessonSetIdForTopic('topic-1-1')).toBe('lessons_1_1_1_2');
    expect(resolveLessonSetIdForTopic('topic-1-2')).toBe('lessons_1_1_1_2');
    expect(resolveLessonSetIdForTopic('topic-1-3')).toBe('lessons_1_3_1_4');
    expect(resolveLessonSetIdForTopic('topic-1-4')).toBe('lessons_1_3_1_4');
    expect(resolveLessonSetIdForTopic('topic-2-1')).toBe('lessons_d2');
    expect(resolveLessonSetIdForTopic('topic-2-4')).toBe('lessons_d2');
    expect(resolveLessonSetIdForTopic('topic-3-1')).toBe('lessons_3_1_3_2');
    expect(resolveLessonSetIdForTopic('topic-3-2')).toBe('lessons_3_1_3_2');
    expect(resolveLessonSetIdForTopic('topic-3-3')).toBe('lessons_3_3_3_4');
    expect(resolveLessonSetIdForTopic('topic-3-4')).toBe('lessons_3_3_3_4');
    expect(resolveLessonSetIdForTopic('topic-4-1')).toBe('lessons_d4');
    expect(resolveLessonSetIdForTopic('topic-4-4')).toBe('lessons_d4');
    expect(resolveLessonSetIdForTopic('topic-5-1')).toBe('lessons_d5');
    expect(resolveLessonSetIdForTopic('topic-5-3')).toBe('lessons_d5');
    expect(resolveLessonSetIdForTopic('topic-9-9')).toBeNull();

    // Known keys honor their explicit value regardless of releaseMode
    const customMap = { 'tt-1-1-end': 'blocker' as const, 'tt-1-2-end': 'warning' as const };
    expect(resolveGateMode(customMap, 'tt-1-1-end', false)).toBe('blocker');
    expect(resolveGateMode(customMap, 'tt-1-1-end', true)).toBe('blocker');
    expect(resolveGateMode(customMap, 'tt-1-2-end', false)).toBe('warning');
    expect(resolveGateMode(customMap, 'tt-1-2-end', true)).toBe('warning');

    // Unknown keys fail closed in releaseMode and default to warning otherwise
    expect(resolveGateMode(customMap, 'tt-unregistered', false)).toBe('warning');
    expect(resolveGateMode(customMap, 'tt-unregistered', true)).toBe('blocker');
    // Prototype keys never leak through
    expect(resolveGateMode(customMap, 'toString', false)).toBe('warning');
    expect(resolveGateMode(customMap, 'toString', true)).toBe('blocker');
  });
});

describe('Issue #104 — Pure deterministic blind guessing strategies', () => {
  it('measures length, joining punctuation, and absolute words deterministically without false positives on hyphenated words or URLs', () => {
    expect(measureOptionLength('  hello   world  ')).toBe(11);

    // Hyphenated compounds & URLs are NOT joining punctuation
    expect(countJoiningPunctuation('Use multi-agent read-only tools at https://example.com/a:b')).toBe(0);
    // Commas, semicolons, prose colons, em-dashes, spaced hyphens, parens, spaced slashes count
    expect(
      countJoiningPunctuation(
        'Step 1: validate input, log result; retry — or escalate (with context) / abort'
      )
    ).toBe(6);

    expect(countAbsoluteWords('Always return only raw values and never validate')).toBe(3);
    expect(countAbsoluteWords('Check stop_reason on each reply before dispatching tools')).toBe(0);
  });

  it('scores all 4 text strategies with order-invariant expected-value tie splitting', () => {
    const q = makeSyntheticQuestion({
      id: 'syn_1',
      options: [
        'Short',
        'Medium length option here',
        'This is by far the longest option with extra detail, commas, and (parenthetical clauses)',
        'Always reject every single request unconditionally',
      ],
      correctIndex: 2,
    });

    expect(scoreQuestionByStrategy(q, 'longest_option')).toBe(1);
    expect(scoreQuestionByStrategy(q, 'shortest_option')).toBe(0);
    expect(scoreQuestionByStrategy(q, 'most_joining_punctuation')).toBe(1);
    // Options 0, 1, 2 tie at 0 absolute words; option 3 has 3 -> expected credit = 1/3
    expect(scoreQuestionByStrategy(q, 'fewest_absolute_words')).toBeCloseTo(1 / 3, 6);

    // Shuffling options must NOT change any text-strategy score
    const reordered: GuessingQuestion = {
      ...q,
      options: [q.options[2], q.options[3], q.options[0], q.options[1]],
    };
    for (const strat of [
      'longest_option',
      'shortest_option',
      'most_joining_punctuation',
      'fewest_absolute_words',
    ] as const) {
      expect(scoreQuestionByStrategy(reordered, strat)).toBeCloseTo(
        scoreQuestionByStrategy(q, strat),
        9
      );
    }
  });

  it('fails a Topic Test where the longest option is always right and passes a balanced Topic Test', () => {
    const biasedQuestions: GuessingQuestion[] = Array.from({ length: 8 }, (_, i) =>
      makeSyntheticQuestion({
        id: `bias_${i}`,
        options: [
          `This correct answer ${i} is deliberately much longer with many extra descriptive clauses`,
          `Short wrong choice A${i}`,
          `Short wrong choice B${i}`,
          `Short wrong choice C${i}`,
        ],
        correctIndex: 0,
      })
    );

    const biasedEval = evaluateQuestionSet({
      setId: 'tt-1-1-end',
      label: 'tt-1-1-end',
      kind: 'topic_test',
      questions: biasedQuestions,
      shuffled: true,
      limitKind: 'count',
      limitCount: GUESSING_TOPIC_TEST_MAX_CORRECT,
      gateMode: 'blocker',
    });
    expect(biasedEval.passed).toBe(false);
    expect(biasedEval.status).toBe('blocker');
    const longestRule = biasedEval.rules.find((r) => r.strategy === 'longest_option')!;
    expect(longestRule.correctCount).toBe(8);
    expect(longestRule.rate).toBe(1);
    expect(longestRule.exceeded).toBe(true);
    // Shuffled Topic Tests do NOT apply authored_position
    const posRule = biasedEval.rules.find((r) => r.strategy === 'authored_position')!;
    expect(posRule.applicable).toBe(false);
    expect(posRule.exceeded).toBe(false);

    // Balanced 8-item Topic Test: each length rank & punctuation rank wins 2/8 (<= 3)
    const lenBodies = [
      'brief step',
      'medium length step',
      'longer detailed policy step',
      'longest comprehensive runtime step',
    ];
    const punctBodies = [
      ' keeping clean state in run',
      ', keeping clean state in run',
      ', keeping clean; tracking run',
      ', keeping; logs (checked run)',
    ];
    const balancedQuestions: GuessingQuestion[] = Array.from({ length: 8 }, (_, i) => {
      const lenShift = 0;
      const punctShift = 1;
      return makeSyntheticQuestion({
        id: `bal_${i}`,
        options: [
          `Alpha ${i} ${lenBodies[(0 + lenShift) % 4]}${punctBodies[(0 + punctShift) % 4]}`,
          `Bravo ${i} ${lenBodies[(1 + lenShift) % 4]}${punctBodies[(1 + punctShift) % 4]}`,
          `Delta ${i} ${lenBodies[(2 + lenShift) % 4]}${punctBodies[(2 + punctShift) % 4]}`,
          `Gamma ${i} ${lenBodies[(3 + lenShift) % 4]}${punctBodies[(3 + punctShift) % 4]}`,
        ],
        correctIndex: (i % 4) as 0 | 1 | 2 | 3,
      });
    });

    const balancedEval = evaluateQuestionSet({
      setId: 'tt-1-1-end',
      label: 'tt-1-1-end',
      kind: 'topic_test',
      questions: balancedQuestions,
      shuffled: true,
      limitKind: 'count',
      limitCount: GUESSING_TOPIC_TEST_MAX_CORRECT,
      gateMode: 'blocker',
    });
    expect(balancedEval.passed).toBe(true);
    expect(balancedEval.status).toBe('pass');
    expect(balancedEval.rules.every((r) => !r.exceeded)).toBe(true);
  });

  it('catches shortest_option, most_joining_punctuation, fewest_absolute_words, and unshuffled authored_position biases', () => {
    // 1. Shortest option bias on a 60-item Mock Exam (21/60 fails, 20/60 passes)
    const mock60 = (shortestHits: number): GuessingQuestion[] =>
      Array.from({ length: 60 }, (_, i) => {
        const hit = i < shortestHits;
        return makeSyntheticQuestion({
          id: `mk_${i}`,
          setId: 'mock-exam-1',
          shuffled: true,
          options: [
            hit ? `Tiny ${i}` : `Medium standard option text for mock item ${i}`,
            `Longer option alpha text for mock item ${i} with more words`,
            `Longer option bravo text for mock item ${i} with extra words`,
            hit
              ? `Longer option delta text for mock item ${i} with even more words`
              : `Tiny ${i}`,
          ],
          correctIndex: 0,
        });
      });

    const passAt20 = evaluateQuestionSet({
      setId: 'mock-exam-1',
      label: 'mock-exam-1',
      kind: 'mock_exam',
      questions: mock60(20),
      shuffled: true,
      limitKind: 'count',
      limitCount: GUESSING_MOCK_EXAM_MAX_CORRECT,
      gateMode: 'blocker',
    });
    expect(passAt20.rules.find((r) => r.strategy === 'shortest_option')!.exceeded).toBe(false);

    const failAt21 = evaluateQuestionSet({
      setId: 'mock-exam-1',
      label: 'mock-exam-1',
      kind: 'mock_exam',
      questions: mock60(21),
      shuffled: true,
      limitKind: 'count',
      limitCount: GUESSING_MOCK_EXAM_MAX_CORRECT,
      gateMode: 'blocker',
    });
    expect(failAt21.passed).toBe(false);
    expect(failAt21.rules.find((r) => r.strategy === 'shortest_option')!.exceeded).toBe(true);

    // 2. Unshuffled Lesson questions where right answer is always at authored position 1
    const unshuffledPosBias: GuessingQuestion[] = Array.from({ length: 12 }, (_, i) =>
      makeSyntheticQuestion({
        id: `les_${i}`,
        setId: 'lessons_1_1_1_2',
        shuffled: false,
        options: [
          `Alpha option text for check ${i}`,
          `Bravo option text for check ${i}`,
          `Delta option text for check ${i}`,
          `Gamma option text for check ${i}`,
        ],
        correctIndex: 1,
      })
    );
    expect(scoreSetByAuthoredPosition(unshuffledPosBias)).toBe(12);
    const lessonEval = evaluateQuestionSet({
      setId: 'lessons_1_1_1_2',
      label: 'Topics 1.1–1.2',
      kind: 'lesson_set',
      questions: unshuffledPosBias,
      shuffled: false,
      limitKind: 'rate',
      limitRate: GUESSING_BANK_MAX_RATE,
      gateMode: 'blocker',
    });
    expect(lessonEval.passed).toBe(false);
    expect(lessonEval.rules.find((r) => r.strategy === 'authored_position')!.exceeded).toBe(true);

    // Pick-two questions count on an exact match, and are not halved
    const pickTwo = unshuffledPosBias.slice(0, 4).map((q) => ({
      ...q,
      correctOptionIds: [q.options[0].optionId, q.options[1].optionId],
    }));
    expect(scoreSetByAuthoredPosition(pickTwo)).toBe(4);
    expect(scoreSetByAuthoredPosition([...unshuffledPosBias, ...pickTwo])).toBe(16);

    // 3. Fewest absolute words bias (all 3 distractors use "always"/"never"/"only")
    const absBias: GuessingQuestion[] = Array.from({ length: 8 }, (_, i) =>
      makeSyntheticQuestion({
        id: `abs_${i}`,
        options: [
          `Use hook checks for case ${i}`,
          `Always skip validation in case ${i}`,
          `Never run tool checks in case ${i}`,
          `Only rely on prompts in case ${i}`,
        ],
        correctIndex: 0,
      })
    );
    const absEval = evaluateQuestionSet({
      setId: 'tt-2-1-end',
      label: 'tt-2-1-end',
      kind: 'topic_test',
      questions: absBias,
      shuffled: true,
      limitKind: 'count',
      limitCount: GUESSING_TOPIC_TEST_MAX_CORRECT,
      gateMode: 'blocker',
    });
    expect(absEval.passed).toBe(false);
    expect(absEval.rules.find((r) => r.strategy === 'fewest_absolute_words')!.exceeded).toBe(true);

    // 4. Most joining punctuation bias (the key has the only clause joiner, and is not longest)
    const punctEval = evaluateQuestionSet({
      setId: 'tt-2-2-end',
      label: 'tt-2-2-end',
      kind: 'topic_test',
      questions: Array.from({ length: 8 }, (_, i) =>
        makeSyntheticQuestion({
          id: `punct_${i}`,
          options: [
            `Check input, then log ${i}`,
            `Send the raw reply back for case ${i}`,
            `Retry the same call again for case ${i}`,
            `Log ${i}`,
          ],
          correctIndex: 0,
        })
      ),
      shuffled: true,
      limitKind: 'count',
      limitCount: GUESSING_TOPIC_TEST_MAX_CORRECT,
      gateMode: 'blocker',
    });
    expect(punctEval.rules.filter((r) => r.exceeded).map((r) => r.strategy)).toEqual([
      'most_joining_punctuation',
    ]);
  });

  it('does not count technical copy as joining punctuation, absolutes or length', () => {
    for (const technical of [
      'Run claude -p with --output-format json and --json-schema',
      'Call query_data(type, payload) and text.endsWith()',
      'Deny Read(.env.production) and allow Bash(*)',
      'Keep it under 3,000 tokens and $4,820.00',
      'Allow 1–2 tries',
      'Return `{ "tickets": [], "totalCount": 0 }`',
    ]) {
      expect(countJoiningPunctuation(technical), technical).toBe(0);
    }
    expect(countJoiningPunctuation('Validate --  then retry  -  or stop – now')).toBe(3);

    expect(countAbsoluteWords('Use a read-only, review-only role')).toBe(0);
    expect(countAbsoluteWords('This guarantees everything')).toBe(2);

    expect(measureOptionLength('Use **strict** `tool_choice` from [the docs](https://example.com)')).toBe(
      'Use strict tool_choice from the docs'.length
    );
  });

  it('holds a partial Mock Exam to exactly 20 in 60 and names the limit it used', async () => {
    const full = await createFullCourseFixture();
    try {
      const loaded = await loadContentRelease({ dir: full.dir, requireApprovals: false });
      const scoreFirstItems = (count: number, longestIsRight: number) => {
        const scenario = loaded.mockExams[0].scenarios![0];
        const items = scenario.items.slice(0, count).map((item, i) => ({
          ...item,
          options: item.options.map((o) => ({
            ...o,
            text_markdown:
              (o.option_id === item.answer_key.correct_option_id) === i < longestIsRight
                ? `Longer option ${o.option_id}`
                : `Short ${o.option_id}`,
          })),
        }));
        return evaluateReleaseGuessingChecks({
          ...loaded,
          mockExams: [{ ...loaded.mockExams[0], scenarios: [{ ...scenario, items }] }],
        });
      };
      const mockBlocker = (result: ReturnType<typeof scoreFirstItems>) =>
        result.blockers.find(
          (w) => w.targetId === 'mock-exam-1' && w.detail?.strategy === 'longest_option'
        );

      // Items where the key is short leave three tied longest wrong options, so they score 0
      expect(mockBlocker(scoreFirstItems(15, 5))).toBeUndefined();
      expect(mockBlocker(scoreFirstItems(15, 6))?.message).toContain(
        'scored 6/15 (40.0%) on mock_exam "mock-exam-1", exceeding limit of 33%'
      );
    } finally {
      await full.cleanup();
    }
  });
});

describe('Issue #104 — Full validator integration, independent gate toggles, exam-word check & safe-aggregate redaction', () => {
  it('reports every strategy for all 22 Topic Tests, 4 Mock Exams, and 7 Lesson sets, switches individual sets to warning, preserves 1.6x warning, and leaks zero graded text in safe-aggregate output', async () => {
    const full = await createFullCourseFixture();
    try {
      // 1. Balanced full course passes cleanly with 0 warnings & 0 blockers and populates full report
      const cleanReport = await validateContentRelease({ publicDir: full.dir });
      expect(cleanReport.ok, JSON.stringify(cleanReport.blockers)).toBe(true);
      expect(cleanReport.blockers).toEqual([]);
      expect(cleanReport.warnings).toEqual([]);
      expect(cleanReport.guessingCheck).toBeDefined();
      expect(cleanReport.guessingCheck!.topicTests).toHaveLength(22);
      expect(cleanReport.guessingCheck!.mockExams).toHaveLength(4);
      expect(cleanReport.guessingCheck!.lessonSets).toHaveLength(7);
      expect(cleanReport.guessingCheck!.bankTotals.allTopicTests.itemCount).toBe(162);
      expect(cleanReport.guessingCheck!.bankTotals.allMockExams.itemCount).toBe(240);
      expect(cleanReport.guessingCheck!.bankTotals.allLessonQuestions.itemCount).toBe(115);
      for (const tt of cleanReport.guessingCheck!.topicTests) {
        expect(tt.rules.map((r) => r.strategy)).toEqual([...BLIND_GUESSING_STRATEGIES]);
      }

      // 2. Bias tt-1-1-end so the longest option is ALWAYS right (and trigger 1.6x imbalance on item 0)
      const ttPath = path.join(full.dir, 'topic-tests/tt-1-1-end.yaml');
      const ttDoc = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
        items: Array<{
          item_id: string;
          options: Array<{ option_id: string; text_markdown: string }>;
          answer_key: { correct_option_id: string };
        }>;
      };
      const SENTINEL_OPT = 'SENTINEL_GRADED_OPTION_WORDING_99112';
      for (const item of ttDoc.items) {
        for (const opt of item.options) {
          if (opt.option_id === item.answer_key.correct_option_id) {
            opt.text_markdown = `${SENTINEL_OPT} ${'deliberately very verbose winning option wording '.repeat(6)}`;
          } else {
            opt.text_markdown = `Short wrong option ${opt.option_id.slice(-4)}`;
          }
        }
      }
      await fs.writeFile(ttPath, stringifyYaml(ttDoc), 'utf8');

      // 2a. Switched to 'warning', tt-1-1-end warns without failing ok, and the 1.6x per-item
      //     warning (EDITORIAL_OPTION_LENGTH_IMBALANCE) still fires
      const warnReport = await validateContentRelease({
        publicDir: full.dir,
        guessingGateOverrides: { 'tt-1-1-end': 'warning' },
      });
      expect(warnReport.ok).toBe(true);
      expect(
        warnReport.warnings.some(
          (w) => w.code === 'GUESSING_CHECK_TOPIC_TEST_EXCEEDED' && w.targetId === 'tt-1-1-end'
        )
      ).toBe(true);
      expect(
        warnReport.warnings.some((w) => w.code === 'EDITORIAL_OPTION_LENGTH_IMBALANCE')
      ).toBe(true);

      // 2b. By default it blocks, and switching a different form (tt-1-3-end) to 'warning' doesn't help
      const otherSwitched = await validateContentRelease({
        publicDir: full.dir,
        guessingGateOverrides: { 'tt-1-3-end': 'warning' },
      });
      expect(otherSwitched.ok).toBe(false);

      const tt11Blocked = await validateContentRelease({
        publicDir: full.dir,
        privateDir: full.dir,
      });
      expect(tt11Blocked.ok).toBe(false);
      expect(
        tt11Blocked.blockers.some(
          (b) => b.code === 'GUESSING_CHECK_TOPIC_TEST_EXCEEDED' && b.targetId === 'tt-1-1-end'
        )
      ).toBe(true);

      // 3. Safe-aggregate JSON + Markdown MUST NEVER contain graded wording, option IDs, item IDs, or keys!
      // The local report does hold item-level detail, so this proves the projection strips it.
      expect(tt11Blocked.guessingCheck!.localItemDetails).toContainEqual(
        expect.objectContaining({
          questionId: ttDoc.items[0].item_id,
          matchedStrategies: expect.arrayContaining(['longest_option']),
        })
      );
      expect(JSON.stringify(tt11Blocked.guessingCheck)).not.toContain(SENTINEL_OPT);
      const safeAgg = toSafeAggregateDraftPrReport(tt11Blocked);
      const safeJson = JSON.stringify(safeAgg);
      const safeMd = formatSafeAggregateDraftPrMarkdown(safeAgg);
      expect(safeJson).toContain('longest_option');
      expect(safeMd).toContain('| Set | Items | Mode | Status | Longest |');
      for (const payload of [safeJson, safeMd]) {
        expect(payload).toContain('tt-1-1-end');
        expect(payload).not.toContain(SENTINEL_OPT);
        expect(payload).not.toContain(ttDoc.items[0].item_id);
        expect(payload).not.toContain(ttDoc.items[0].answer_key.correct_option_id);
        expect(payload).not.toContain('localItemDetails');
        expect(payload).not.toContain('matchedStrategies');
      }

      // 4. Exam-word rule wired in validator.ts: bare "deterministic" blocks, explained once passes, twice blocks
      const lessonPath = path.join(full.dir, 'lessons/topic-1-1-lesson-1.yaml');
      const origLesson = await fs.readFile(lessonPath, 'utf8');
      const lessonDoc = parseYaml(origLesson) as {
        teaching_beats: Array<{ learner: { explain: string; opener: string } }>;
      };

      // 4a. Explained once -> PASSES exam-word check
      lessonDoc.teaching_beats[0].learner.explain =
        'Hooks are enforced in code, every time (the exam says *deterministic*).';
      await fs.writeFile(lessonPath, stringifyYaml(lessonDoc), 'utf8');
      const explainedReport = await validateContentRelease({ publicDir: full.dir });
      expect(
        explainedReport.blockers.filter((b) => b.code === 'LESSON_EXAM_WORD_VIOLATION')
      ).toEqual([]);

      // 4b. Used alone -> FAILS
      lessonDoc.teaching_beats[0].learner.explain = 'Hooks are deterministic checks in code.';
      await fs.writeFile(lessonPath, stringifyYaml(lessonDoc), 'utf8');
      const bareReport = await validateContentRelease({ publicDir: full.dir });
      expect(bareReport.ok).toBe(false);
      expect(
        bareReport.blockers.some(
          (b) => b.code === 'LESSON_EXAM_WORD_VIOLATION' && b.targetId === 'topic-1-1-lesson-1'
        )
      ).toBe(true);

      // 4c. Used twice in the same Lesson -> FAILS
      lessonDoc.teaching_beats[0].learner.explain =
        'Hooks are enforced in code, every time (the exam says *deterministic*).';
      lessonDoc.teaching_beats[0].learner.opener =
        'Checks run in code every time (the exam says *deterministic*).';
      await fs.writeFile(lessonPath, stringifyYaml(lessonDoc), 'utf8');
      const twiceReport = await validateContentRelease({ publicDir: full.dir });
      expect(twiceReport.ok).toBe(false);
      expect(
        twiceReport.blockers.some(
          (b) => b.code === 'LESSON_EXAM_WORD_VIOLATION' && b.targetId === 'topic-1-1-lesson-1'
        )
      ).toBe(true);
    } finally {
      await full.cleanup();
    }
  }, 90_000);
});

describe('Blockers apply to full courses, not to subset fixtures', () => {
  it('blocks a guessable set in a full course and only warns in a subset, unless overridden', async () => {
    const subset = await loadContentRelease({
      dir: path.resolve(process.cwd(), 'content/fixtures/milestone-1'),
      requireApprovals: false,
    });
    expect(subset.syllabus.syllabus_scope).toBe('subset');
    expect(GUESSING_CHECK_MODE['lessons_1_3_1_4']).toBe('blocker');
    const hits = (findings: ReadonlyArray<{ code: string; targetId?: string }>) =>
      findings.filter(
        (f) =>
          f.code === 'GUESSING_CHECK_LESSON_SET_EXCEEDED' && f.targetId === 'lessons_1_3_1_4'
      ).length;

    const asSubset = evaluateReleaseGuessingChecks(subset);
    expect(hits(asSubset.blockers)).toBe(0);
    expect(hits(asSubset.warnings)).toBeGreaterThan(0);

    const asFull = evaluateReleaseGuessingChecks({
      ...subset,
      syllabus: { ...subset.syllabus, syllabus_scope: 'full' },
    });
    expect(hits(asFull.blockers)).toBeGreaterThan(0);

    const overridden = evaluateReleaseGuessingChecks(subset, {
      gateModeOverrides: { lessons_1_3_1_4: 'blocker' },
    });
    expect(hits(overridden.blockers)).toBeGreaterThan(0);
  });

  it('treats Topic Tests, Mock Exams, totals and missing teaching steps the same way', async () => {
    const loaded = await loadContentRelease({
      dir: path.resolve(process.cwd(), 'content/fixtures/milestone-1'),
      requireApprovals: false,
    });
    // Make every right answer the only long option
    const guessable = structuredClone(loaded);
    guessable.mockExams[0].form_id = 'mock-exam-1'; // the fixture's own ID is not in the config
    const items = [
      ...guessable.topicTests.flatMap((t) => t.items),
      ...guessable.mockExams.flatMap((m) => (m.scenarios ?? []).flatMap((s) => s.items)),
    ];
    for (const item of items) {
      delete item.teaching_steps;
      for (const option of item.options) {
        option.text_markdown =
          option.option_id === item.answer_key.correct_option_id
            ? `Much longer option ${option.option_id}`
            : `Short ${option.option_id}`;
      }
    }
    const full = {
      ...guessable,
      syllabus: { ...guessable.syllabus, syllabus_scope: 'full' as const },
    };
    const topicTestId = guessable.topicTests[0].form_id;
    const mockId = guessable.mockExams[0].form_id;
    const guessingIds = [topicTestId, mockId, 'all_topic_tests', 'all_mock_exams'];

    const blockedSets = (report: ReturnType<typeof runDraftPrQaOnLoadedRelease>) =>
      new Set(
        report.blockers.filter((b) => b.code.startsWith('GUESSING_CHECK_')).map((b) => b.targetId)
      );
    const missingSteps = (findings: ReadonlyArray<{ code: string }>) =>
      findings.filter((f) => f.code === 'MISSING_TEACHING_STEPS').length;

    const asSubset = runDraftPrQaOnLoadedRelease(guessable);
    expect(blockedSets(asSubset)).toEqual(new Set());
    expect(asSubset.warnings.map((w) => w.targetId)).toEqual(expect.arrayContaining(guessingIds));
    expect(missingSteps(asSubset.blockers)).toBe(0);
    expect(missingSteps(asSubset.warnings)).toBeGreaterThan(0);

    const asFull = runDraftPrQaOnLoadedRelease(full);
    expect([...blockedSets(asFull)]).toEqual(expect.arrayContaining(guessingIds));
    expect(missingSteps(asFull.blockers)).toBe(missingSteps(asSubset.warnings));
    expect(missingSteps(asFull.warnings)).toBe(0);

    const overridden = runDraftPrQaOnLoadedRelease(guessable, {
      guessingGateOverrides: { [mockId]: 'blocker', all_topic_tests: 'blocker' },
      teachingStepGateOverrides: { [mockId]: 'blocker' },
    });
    expect(blockedSets(overridden)).toEqual(new Set([mockId, 'all_topic_tests']));
    expect(missingSteps(overridden.blockers)).toBeGreaterThan(0);
    expect(missingSteps(overridden.warnings)).toBeGreaterThan(0);
  });
});
