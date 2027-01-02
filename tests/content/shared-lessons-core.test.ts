import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LessonDocument } from '@/lib/content/schemas';
import {
  CopyCheckedFactSchema,
  SharedLessonEntrySchema,
  SharedLessonExamAnswersDocumentSchema,
  SharedLessonsDocumentSchema,
  applySentencesToRuntimeBeats,
  applySentencesToRuntimeFacts,
  applySharedLessonSentences,
  buildCourseFitJson,
  computeSharedLessonApprovalSha256,
  normalizeSharedLessonExamAnswersMap,
  pruneUnavailableSharedSimulators,
  reconstructSharedLessonEntryFromRow,
  scanCopiedLessonExamMentions,
  scanDependentSharedLessonsOnDisk,
  stripHomeGuideFromCheckedFacts,
  validateSharedLessonExamAnswerCoverage,
} from '@/lib/content/shared-lessons';

function makeHomeLesson(overrides: Partial<LessonDocument> = {}): LessonDocument {
  return {
    lesson_id: 'topic-1-1-lesson-1',
    topic_id: 'topic-1-1',
    title: 'Agentic Loops',
    slug: 'agentic-loops',
    display_order: 1,
    is_lab: false,
    learning_goal: 'Drive the Messages API agentic loop from stop_reason.',
    summary: 'Covers Task Statement 1.1 from exam guide v1.2 for CCA-F.',
    task_statement_ids: ['1.1'],
    v1_2_flags: [],
    core_source_refs: [
      { ref_type: 'doc_slug', ref_value: 'exam-guide/ccar-f-v1.2', scope_constraint: 'standard' },
      { ref_type: 'doc_slug', ref_value: 'agent-sdk/overview', scope_constraint: 'standard' },
    ],
    out_of_scope_guardrails: [
      { rule_id: 'sec17_streaming_and_sse', guidance: 'Keep streaming out of scope for CCA-F.' },
    ],
    teaching_beats: [
      {
        beat_id: 'beat_1',
        title: 'Reading stop_reason',
        target_concept: 'On the exam, always branch on stop_reason rather than prose.',
        exam_traps: [
          'Exam says checking prose for DONE is unsafe.',
          'Forgetting tool_use_id breaks tool_result pairing.',
        ],
        check_goal: 'Verify the learner knows what the exam expects for loop termination.',
        asset_ids: ['sim_loop'],
        learner: {
          title: 'How the loop stops',
          explain:
            'In **the exam**, Claude signals tool calls with stop_reason. Check *the exam* guide when comparing loop exit reasons.',
          try_it: 'Run the loop step by step.',
          opener: 'Let us trace how Claude signals when a loop ends.',
          starters: [
            'What does the exam test about stop_reason?',
            'Why not parse DONE from prose?',
            'How does max_tokens affect tool calls?',
          ],
        },
      },
      {
        beat_id: 'beat_2',
        title: 'Handling tool errors',
        target_concept: 'Return structured is_error results so Claude can recover.',
        exam_traps: ['Crashing on tool errors loses recovery context.'],
        check_goal: 'Confirm structured error handling.',
        asset_ids: ['sim_loop'],
        learner: {
          title: 'Recovering from tool errors',
          explain: 'Return is_error: true with clear context so Claude can adjust.',
          try_it: 'Trigger a tool error.',
          opener: 'Now let us see what happens when a tool fails.',
          starters: [
            'When should a tool return is_error?',
            'How many retries should we allow?',
            'When should we escalate to a person?',
          ],
        },
      },
    ],
    widget_asset_ids: ['sim_loop'],
    quiz_asset_ids: ['quiz_1', 'quiz_2', 'quiz_3'],
    checked_facts: [
      {
        id: 'stop_reason_fact',
        wrong_belief: 'The exam calls text matching the primary loop exit check.',
        fact: 'The exam says response.stop_reason drives the loop.',
        sources: ['exam-guide/ccar-f-v1.2#ts-1-1', 'agent-sdk/overview#loop'],
        official_url:
          'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1796944047/Claude+Certified+Architect+-+Foundations+Exam+Guide+%28v1.2%29.pdf#page=5',
        steps: ['beat_1'],
      },
      {
        id: 'guide_only_fact',
        wrong_belief: 'Section 17 topics appear on CCA-F.',
        fact: 'Exam objective 1.1 is tested on CCA-F v1.2.',
        sources: ['exam-guide/ccar-f-v1.2#ts-1-1'],
        official_url:
          'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1796944047/Claude+Certified+Architect+-+Foundations+Exam+Guide+%28v1.2%29.pdf',
        steps: ['beat_1'],
      },
      {
        id: 'tool_error_fact',
        wrong_belief: 'Throwing an exception lets Claude retry automatically.',
        fact: 'Returning is_error: true lets Claude recover cleanly.',
        sources: ['agent-sdk/overview#errors'],
        steps: ['beat_2'],
      },
    ],
    ...overrides,
  };
}

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('shared-lessons schemas & canonical hashing', () => {
  it('accepts valid shared-lessons YAML and rejects same-exam or duplicate entries', () => {
    const valid = SharedLessonsDocumentSchema.parse({
      schema_version: 1,
      exam: 'DEMO-F',
      shared_lessons: [
        {
          lesson_id: 'topic-1-1-lesson-1',
          topic_id: 'demof-topic-1',
          display_order: 1,
          skills: ['demof-ts-1'],
          sentences: [
            {
              step: 'beat_1',
              home_says: 'In **the exam**',
              this_exam_says: 'In this exam',
              exam_answer: true,
              id: 'loop-exit',
            },
            {
              fact: 'guide_only_fact',
              leave_out: true,
            },
          ],
        },
      ],
    });
    expect(valid.shared_lessons).toHaveLength(1);

    // Same-exam home_exam_id rejected
    expect(() =>
      SharedLessonsDocumentSchema.parse({
        exam: 'demo-f',
        shared_lessons: [
          {
            lesson_id: 'demof-lesson-1',
            topic_id: 'demof-topic-1',
            display_order: 1,
            skills: ['demof-ts-1'],
            sentences: [],
          },
        ],
      })
    ).toThrow(/must differ from target exam/);

    // Duplicate lesson_id rejected
    expect(() =>
      SharedLessonsDocumentSchema.parse({
        exam: 'demo-f',
        shared_lessons: [
          {
            lesson_id: 'topic-1-1-lesson-1',
            topic_id: 'demof-topic-1',
            display_order: 1,
            skills: ['demof-ts-1'],
            sentences: [],
          },
          {
            lesson_id: 'topic-1-1-lesson-1',
            topic_id: 'demof-topic-2',
            display_order: 1,
            skills: ['demof-ts-2'],
            sentences: [],
          },
        ],
      })
    ).toThrow(/Duplicate shared lesson_id/);

    // Duplicate display_order in same topic rejected
    expect(() =>
      SharedLessonsDocumentSchema.parse({
        exam: 'demo-f',
        shared_lessons: [
          {
            lesson_id: 'topic-1-1-lesson-1',
            topic_id: 'demof-topic-1',
            display_order: 1,
            skills: ['demof-ts-1'],
            sentences: [],
          },
          {
            lesson_id: 'topic-1-1-lesson-2',
            topic_id: 'demof-topic-1',
            display_order: 1,
            skills: ['demof-ts-1'],
            sentences: [],
          },
        ],
      })
    ).toThrow(/Duplicate display_order/);
  });

  it('enforces exclusive sentence modes, forbids leave_out on starters, requires id on exam_answer step, and enforces unique effective entry IDs', () => {
    // leave_out forbidden on starters
    expect(() =>
      SharedLessonEntrySchema.parse({
        lesson_id: 'topic-1-1-lesson-1',
        topic_id: 'demof-topic-1',
        display_order: 1,
        skills: ['demof-ts-1'],
        sentences: [
          {
            step: 'beat_1',
            field: 'starters',
            home_says: 'the exam',
            leave_out: true,
          },
        ],
      })
    ).toThrow(/starters/);

    // Combining two modes on step rejected
    expect(() =>
      SharedLessonEntrySchema.parse({
        lesson_id: 'topic-1-1-lesson-1',
        topic_id: 'demof-topic-1',
        display_order: 1,
        skills: ['demof-ts-1'],
        sentences: [
          {
            step: 'beat_1',
            home_says: 'the exam',
            this_exam_says: 'this course',
            stays: true,
          },
        ],
      })
    ).toThrow();

    // exam_answer: true on step without id rejected
    expect(() =>
      SharedLessonEntrySchema.parse({
        lesson_id: 'topic-1-1-lesson-1',
        topic_id: 'demof-topic-1',
        display_order: 1,
        skills: ['demof-ts-1'],
        sentences: [
          {
            step: 'beat_1',
            home_says: 'the exam',
            this_exam_says: 'this exam',
            exam_answer: true,
          },
        ],
      })
    ).toThrow();

    // exam_answer: true on fact WITHOUT id allowed (defaults to fact_id)
    const parsedFactAnswer = SharedLessonEntrySchema.parse({
      lesson_id: 'topic-1-1-lesson-1',
      topic_id: 'demof-topic-1',
      display_order: 1,
      skills: ['demof-ts-1'],
      sentences: [
        {
          fact: 'stop_reason_fact',
          this_exam_says: 'stop_reason always controls the loop.',
          exam_answer: true,
        },
      ],
    });
    expect(parsedFactAnswer.sentences).toHaveLength(1);

    // Collision between step id and fact default id rejected
    expect(() =>
      SharedLessonEntrySchema.parse({
        lesson_id: 'topic-1-1-lesson-1',
        topic_id: 'demof-topic-1',
        display_order: 1,
        skills: ['demof-ts-1'],
        sentences: [
          {
            step: 'beat_1',
            home_says: 'the exam',
            this_exam_says: 'this exam',
            id: 'stop_reason_fact',
          },
          {
            fact: 'stop_reason_fact',
            stays: true,
          },
        ],
      })
    ).toThrow(/Duplicate effective sentence entry id/);

    // Fact with replacement + stays rejected
    expect(() =>
      SharedLessonEntrySchema.parse({
        lesson_id: 'topic-1-1-lesson-1',
        topic_id: 'demof-topic-1',
        display_order: 1,
        skills: ['demof-ts-1'],
        sentences: [
          {
            fact: 'stop_reason_fact',
            wrong_belief: 'updated belief',
            stays: true,
          },
        ],
      })
    ).toThrow();
  });

  it('produces identical canonical hashes across omitted vs empty guardrails and DB course_fit_json round-trip', () => {
    const entryA = SharedLessonEntrySchema.parse({
      lesson_id: 'topic-1-1-lesson-1',
      topic_id: 'demof-topic-1',
      display_order: 2,
      skills: ['demof-ts-1'],
      sentences: [],
    });
    const entryB = SharedLessonEntrySchema.parse({
      lesson_id: 'topic-1-1-lesson-1',
      topic_id: 'demof-topic-1',
      display_order: 2,
      skills: ['demof-ts-1'],
      out_of_scope_guardrails: [],
      sentences: [],
    });

    expect(computeSharedLessonApprovalSha256(entryA)).toBe(
      computeSharedLessonApprovalSha256(entryB)
    );

    const courseFit = buildCourseFitJson(entryB);
    expect('out_of_scope_guardrails' in courseFit).toBe(false);

    const reconstructed = reconstructSharedLessonEntryFromRow({
      lesson_id: entryB.lesson_id,
      topic_id: entryB.topic_id,
      display_order: entryB.display_order,
      course_fit_json: courseFit,
    });
    expect(computeSharedLessonApprovalSha256(reconstructed)).toBe(
      computeSharedLessonApprovalSha256(entryA)
    );
  });

  it('validates shared-lesson-exam-answers schema and normalizes sorted ID-only map', () => {
    const doc = SharedLessonExamAnswersDocumentSchema.parse({
      schema_version: 1,
      checked_date: '2026-12-30',
      entry_to_items: {
        'topic-1-1-lesson-1:stop_reason_fact': ['demof-q-loop-02', 'demof-q-loop-01'],
        'topic-1-1-lesson-1:a-step': ['demof-q-loop-03'],
      },
    });
    expect(normalizeSharedLessonExamAnswersMap(doc.entry_to_items)).toEqual({
      'topic-1-1-lesson-1:a-step': ['demof-q-loop-03'],
      'topic-1-1-lesson-1:stop_reason_fact': ['demof-q-loop-01', 'demof-q-loop-02'],
    });

    // Rejects duplicate item_ids and malformed keys
    expect(() =>
      SharedLessonExamAnswersDocumentSchema.parse({
        entry_to_items: {
          'topic-1-1-lesson-1:dup': ['demof-q-1', 'demof-q-1'],
        },
      })
    ).toThrow(/deduplicated/);

    expect(() =>
      SharedLessonExamAnswersDocumentSchema.parse({
        entry_to_items: {
          'missing-colon': ['demof-q-1'],
        },
      })
    ).toThrow(/<lesson_id>:<entry_id>/);
  });
});

describe('applySharedLessonSentences & exact-span exam-mention scanner', () => {
  it('applies step & fact replacements, excludes lesson.summary, and clears all exam mentions when fully addressed', () => {
    const home = makeHomeLesson();
    const applied = applySharedLessonSentences(home, [
      {
        step: 'beat_1',
        home_says: 'In **the exam**,',
        this_exam_says: 'In this exam,',
      },
      {
        step: 'beat_1',
        home_says: 'Check *the exam* guide when comparing loop exit reasons.',
        leave_out: true,
      },
      {
        step: 'beat_1',
        field: 'starters',
        home_says: 'the exam test',
        this_exam_says: 'this course check',
      },
      {
        step: 'beat_1',
        field: 'target_concept',
        home_says: 'On the exam, ',
        leave_out: true,
      },
      {
        step: 'beat_1',
        field: 'check_goal',
        home_says: 'what the exam expects',
        this_exam_says: 'the core rule',
      },
      {
        step: 'beat_1',
        field: 'exam_traps',
        home_says: 'Exam says checking prose for DONE is unsafe.',
        leave_out: true,
      },
      {
        fact: 'stop_reason_fact',
        wrong_belief: 'Parsing prose text is the primary loop exit check.',
        this_exam_says: 'The exam checks response.stop_reason to drive the loop.',
      },
      {
        fact: 'guide_only_fact',
        leave_out: true,
      },
    ]);

    expect(applied.errors).toEqual([]);
    expect(applied.lesson.teaching_beats[0].learner.explain).toBe(
      'In this exam, Claude signals tool calls with stop_reason.'
    );
    expect(applied.lesson.teaching_beats[0].learner.starters[0]).toBe(
      'What does this course check about stop_reason?'
    );
    expect(applied.lesson.teaching_beats[0].target_concept).toBe(
      'always branch on stop_reason rather than prose.'
    );
    expect(applied.lesson.teaching_beats[0].check_goal).toBe(
      'Verify the learner knows the core rule for loop termination.'
    );
    // Emptied exam_trap item removed while the remaining trap stays intact
    expect(applied.lesson.teaching_beats[0].exam_traps).toEqual([
      'Forgetting tool_use_id breaks tool_result pairing.',
    ]);
    expect(applied.leftOutFactIds).toEqual(['guide_only_fact']);
    expect(applied.retainedFacts.map((r) => r.fact.id)).toEqual([
      'stop_reason_fact',
      'tool_error_fact',
    ]);
    // Home lesson.summary still mentions Task Statement 1.1 / v1.2 / CCA-F and MUST be ignored by scanner
    expect(applied.lesson.summary).toContain('CCA-F');
    expect(scanCopiedLessonExamMentions(applied)).toEqual([]);
  });

  it('enforces exact-span stays suppression: second unaddressed mention in same field still fails', () => {
    const home = makeHomeLesson({
      teaching_beats: [
        {
          ...makeHomeLesson().teaching_beats[0],
          target_concept: 'Branch cleanly on stop_reason.',
          exam_traps: ['Keep tool_use_id aligned.'],
          check_goal: 'Confirm stop_reason handling.',
          learner: {
            ...makeHomeLesson().teaching_beats[0].learner,
            explain: 'First **the exam** checks stop_reason, and later *the exam* checks errors.',
            starters: ['Starter 1', 'Starter 2', 'Starter 3'],
          },
        },
      ],
      checked_facts: [
        {
          id: 'clean_fact',
          wrong_belief: 'Prose ends the loop.',
          fact: 'stop_reason ends the loop.',
          sources: ['agent-sdk/overview#loop'],
          steps: ['beat_1'],
        },
      ],
    });

    const applied = applySharedLessonSentences(home, [
      {
        step: 'beat_1',
        home_says: 'First **the exam**',
        stays: true,
      },
    ]);
    expect(applied.errors).toEqual([]);
    const violations = scanCopiedLessonExamMentions(applied);
    expect(violations).toHaveLength(1);
    expect(violations[0].target).toBe('step:beat_1:learner.explain');
    expect(violations[0].category).toBe('generic_exam_mention');
    expect(violations[0].matchedText.toLowerCase()).toBe('the exam');
  });

  it('catches Home-exam tokens leaking inside this_exam_says and replacement wrong_belief', () => {
    const home = makeHomeLesson({
      teaching_beats: [
        {
          ...makeHomeLesson().teaching_beats[0],
          target_concept: 'Clean target concept.',
          exam_traps: [],
          check_goal: 'Clean check goal.',
          learner: {
            ...makeHomeLesson().teaching_beats[0].learner,
            explain: 'Read the exam details carefully.',
            starters: ['S1', 'S2', 'S3'],
          },
        },
      ],
      checked_facts: [
        {
          id: 'fact_one',
          wrong_belief: 'Old wrong belief.',
          fact: 'Old fact about the exam.',
          sources: ['agent-sdk/overview#loop'],
          steps: ['beat_1'],
        },
      ],
    });

    const applied = applySharedLessonSentences(home, [
      {
        step: 'beat_1',
        home_says: 'the exam',
        this_exam_says: 'the CCA-F v1.2 Task Statement 1.1',
      },
      {
        fact: 'fact_one',
        wrong_belief: 'People assume §17 and Section 17 apply.',
        this_exam_says: 'Exam objective 1.1 is checked on CCAR-F.',
      },
    ]);
    expect(applied.errors).toEqual([]);
    const violations = scanCopiedLessonExamMentions(applied);
    const ids = new Set(violations.map((v) => v.patternId));
    expect(ids.has('home_cca_f')).toBe(true);
    expect(ids.has('home_v1_2')).toBe(true);
    expect(ids.has('home_task_statement')).toBe(true);
    expect(ids.has('home_sec_symbol_17')).toBe(true);
    expect(ids.has('home_section_17')).toBe(true);
    expect(ids.has('home_exam_objective')).toBe(true);
    expect(ids.has('home_ccar_f')).toBe(true);
  });

  it('whitelists both wrong_belief and fact when fact uses stays: true, and keeps unchanged half scanned on partial fact replacement', () => {
    const home = makeHomeLesson({
      teaching_beats: [
        {
          ...makeHomeLesson().teaching_beats[0],
          target_concept: 'Clean.',
          exam_traps: [],
          check_goal: 'Clean.',
          learner: {
            ...makeHomeLesson().teaching_beats[0].learner,
            explain: 'Clean explanation.',
            starters: ['S1', 'S2', 'S3'],
          },
        },
      ],
      checked_facts: [
        {
          id: 'fact_stays',
          wrong_belief: 'The exam says X about CCA-F.',
          fact: 'Exam guide v1.2 says Y.',
          sources: ['agent-sdk/overview#loop'],
          steps: ['beat_1'],
        },
        {
          id: 'fact_partial',
          wrong_belief: 'The exam calls this automatic.',
          fact: 'The exam expects explicit configuration.',
          sources: ['agent-sdk/overview#loop'],
          steps: ['beat_1'],
        },
      ],
    });

    const applied = applySharedLessonSentences(home, [
      { fact: 'fact_stays', stays: true },
      { fact: 'fact_partial', this_exam_says: 'Explicit configuration is required.' },
    ]);
    expect(applied.errors).toEqual([]);
    const violations = scanCopiedLessonExamMentions(applied);
    // fact_stays has 0 violations; fact_partial still flags its untouched wrong_belief
    expect(violations.every((v) => v.target === 'fact:fact_partial:wrong_belief')).toBe(true);
    expect(violations.length).toBeGreaterThan(0);
  });

  it('rejects non-unique home_says, missing home_says, emptied explain, and unknown step/fact in strict mode, while warning and falling back in runtime mode', () => {
    const home = makeHomeLesson();
    const strict = applySharedLessonSentences(
      home,
      [
        { step: 'beat_1', home_says: 'the exam', this_exam_says: 'this course' }, // appears twice in beat_1.learner.explain
        { step: 'beat_missing', home_says: 'foo', this_exam_says: 'bar' },
        { step: 'beat_2', home_says: 'Return is_error: true with clear context so Claude can adjust.', leave_out: true },
        { fact: 'unknown_fact', leave_out: true },
      ],
      { mode: 'strict' }
    );
    expect(strict.errors).toHaveLength(4);
    expect(strict.errors[0]).toMatch(/unknown step/);
    expect(strict.errors[1]).toMatch(/unknown checked_facts id/);
    expect(strict.errors[2]).toMatch(/matched more than once/);
    expect(strict.errors[3]).toMatch(/became empty/);

    const warned: string[] = [];
    const runtime = applySharedLessonSentences(
      home,
      [
        { step: 'beat_missing', home_says: 'foo', this_exam_says: 'bar' },
        { step: 'beat_1', home_says: 'not in pinned text', this_exam_says: 'bar' },
      ],
      { mode: 'runtime', onWarning: (m) => warned.push(m) }
    );
    expect(runtime.errors).toEqual([]);
    expect(runtime.warnings).toHaveLength(2);
    expect(warned).toHaveLength(2);
    expect(runtime.lesson.teaching_beats[0].learner.explain).toBe(
      home.teaching_beats[0].learner.explain
    );
  });

  it('applies runtime beats & facts helpers cleanly for pinned sessions', () => {
    const beatRes = applySentencesToRuntimeBeats(
      'topic-1-1-lesson-1',
      [
        {
          beatId: 'beat_1',
          targetConcept: 'On the exam, read stop_reason.',
          checkGoal: 'Know what the exam expects.',
          examTraps: ['The exam tests stop_reason.'],
          learner: {
            title: 'Loop exit',
            explain: 'Check the exam rule.',
            tryIt: 'Try it.',
            opener: 'Opener.',
            starters: ['What does the exam test?', 'S2', 'S3'],
          },
        },
      ],
      [
        { step: 'beat_1', home_says: 'the exam', this_exam_says: 'this course' },
        { step: 'beat_1', field: 'starters', home_says: 'the exam', this_exam_says: 'this course' },
        { step: 'beat_absent', home_says: 'x', this_exam_says: 'y' },
      ]
    );
    expect(beatRes.beats[0].learner?.explain).toBe('Check this course rule.');
    expect(beatRes.beats[0].learner?.starters[0]).toBe('What does this course test?');
    expect(beatRes.warnings).toHaveLength(1);

    const factRes = applySentencesToRuntimeFacts(
      'topic-1-1-lesson-1',
      [
        { id: 'f1', wrongBelief: 'Old WB', fact: 'Old F' },
        { id: 'f2', wrongBelief: 'Drop WB', fact: 'Drop F' },
      ],
      [
        { fact: 'f1', this_exam_says: 'New F' },
        { fact: 'f2', leave_out: true },
        { fact: 'f_missing', stays: true },
      ]
    );
    expect(factRes.facts).toEqual([{ id: 'f1', wrongBelief: 'Old WB', fact: 'New F' }]);
    expect(factRes.leftOutFactIds).toEqual(['f2']);
    expect(factRes.warnings).toHaveLength(1);
  });
});

describe('exam_answer coverage, home-guide fact stripping & disk sibling scanner', () => {
  it('validates exam_answer: true coverage (warns hidden_course, blocks full_course, blocks unknown keys & invalid/mock items)', () => {
    const sharedLessons = [
      SharedLessonEntrySchema.parse({
        lesson_id: 'topic-1-1-lesson-1',
        topic_id: 'demof-topic-1',
        display_order: 1,
        skills: ['demof-ts-1'],
        sentences: [
          {
            step: 'beat_1',
            home_says: 'the exam',
            this_exam_says: 'this exam',
            exam_answer: true,
            id: 'loop-exit',
          },
          {
            fact: 'stop_reason_fact',
            this_exam_says: 'stop_reason governs loop termination.',
            exam_answer: true,
          },
        ],
      }),
    ];

    const activeTopicTestItemIds = new Set(['demof-q-loop-01', 'demof-q-loop-02']);

    // Uncovered warns under hidden_course
    const hiddenIssues = validateSharedLessonExamAnswerCoverage({
      sharedLessons,
      entryToItems: { 'topic-1-1-lesson-1:loop-exit': ['demof-q-loop-01'] },
      activeTopicTestItemIds,
      uncoveredSeverity: 'warning',
    });
    expect(hiddenIssues).toHaveLength(1);
    expect(hiddenIssues[0]).toMatchObject({
      code: 'SHARED_LESSON_EXAM_ANSWER_UNCOVERED',
      severity: 'warning',
      entryKey: 'topic-1-1-lesson-1:stop_reason_fact',
    });

    // Uncovered blocks under full_course / open-course
    const fullIssues = validateSharedLessonExamAnswerCoverage({
      sharedLessons,
      entryToItems: { 'topic-1-1-lesson-1:loop-exit': ['demof-q-loop-01'] },
      activeTopicTestItemIds,
      uncoveredSeverity: 'blocker',
    });
    expect(fullIssues).toHaveLength(1);
    expect(fullIssues[0].severity).toBe('blocker');

    // Unknown key & retired/mock-only item always block
    const badIssues = validateSharedLessonExamAnswerCoverage({
      sharedLessons,
      entryToItems: {
        'topic-1-1-lesson-1:loop-exit': ['demof-q-mock-only-01'],
        'topic-1-1-lesson-1:stop_reason_fact': ['demof-q-loop-02'],
        'topic-1-1-lesson-1:nonexistent': ['demof-q-loop-01'],
      },
      activeTopicTestItemIds,
      uncoveredSeverity: 'warning',
    });
    expect(badIssues.some((i) => i.code === 'SHARED_LESSON_EXAM_ANSWER_UNKNOWN_KEY' && i.severity === 'blocker')).toBe(true);
    expect(badIssues.some((i) => i.code === 'SHARED_LESSON_EXAM_ANSWER_INVALID_ITEM' && i.severity === 'blocker')).toBe(true);
    expect(badIssues.some((i) => i.code === 'SHARED_LESSON_EXAM_ANSWER_UNCOVERED')).toBe(true);

    // Fully covered passes cleanly
    const clean = validateSharedLessonExamAnswerCoverage({
      sharedLessons,
      entryToItems: {
        'topic-1-1-lesson-1:loop-exit': ['demof-q-loop-01'],
        'topic-1-1-lesson-1:stop_reason_fact': ['demof-q-loop-01', 'demof-q-loop-02'],
      },
      activeTopicTestItemIds,
      uncoveredSeverity: 'blocker',
    });
    expect(clean).toEqual([]);
  });

  it('strips Home-guide sources and official_url while keeping passage-less facts valid under CopyCheckedFactSchema', () => {
    const home = makeHomeLesson();
    const stripped = stripHomeGuideFromCheckedFacts(home.checked_facts!, {
      homeGuideDocSlug: 'exam-guide/ccar-f-v1.2',
      homeGuideUrl:
        'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1796944047/Claude+Certified+Architect+-+Foundations+Exam+Guide+%28v1.2%29.pdf',
    });

    expect(stripped[0].sources).toEqual(['agent-sdk/overview#loop']);
    expect(stripped[0].official_url).toBeUndefined();
    // guide_only_fact loses both sources and official_url yet stays valid under CopyCheckedFactSchema
    expect(stripped[1].sources).toEqual([]);
    expect(stripped[1].official_url).toBeUndefined();
    expect(CopyCheckedFactSchema.safeParse(stripped[1]).success).toBe(true);
  });

  it('scans sibling course folders on disk for edited Home Lessons and broken replacements with zero DB calls', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'shared-lessons-sibling-'));
    tempDirs.push(tmpRoot);

    const coursesDir = path.join(tmpRoot, 'courses');
    const demoDir = path.join(coursesDir, 'demo-f');
    await fs.mkdir(demoDir, { recursive: true });

    await fs.writeFile(
      path.join(demoDir, 'release-manifest.yaml'),
      [
        'schema_version: 1',
        'version_label: demo-f-v1',
        'pinecone_namespace: ns-demo',
        'syllabus: syllabus.yaml',
        'approvals: approvals.yaml',
        'shared_lessons: shared-lessons.yaml',
      ].join('\n'),
      'utf8'
    );

    await fs.writeFile(
      path.join(demoDir, 'shared-lessons.yaml'),
      [
        'schema_version: 1',
        'exam: demo-f',
        'shared_lessons:',
        '  - lesson_id: topic-1-1-lesson-1',
        '    topic_id: demof-topic-1',
        '    display_order: 1',
        '    skills:',
        '      - demof-ts-1',
        '    sentences:',
        '      - step: beat_1',
        '        home_says: "phrase that Home edited away"',
        '        this_exam_says: "replacement"',
        '      - fact: deleted_fact_id',
        '        leave_out: true',
      ].join('\n'),
      'utf8'
    );

    const home = makeHomeLesson();
    const res = await scanDependentSharedLessonsOnDisk({
      homeExamCode: 'ccar-f',
      homeLessons: [home],
      coursesDir,
      editedLessonIds: new Set(['topic-1-1-lesson-1']),
    });

    expect(res.scannedExams).toEqual(['demo-f']);
    expect(res.warnings.some((w) => w.code === 'SHARED_LESSON_DEPENDENT_EDITED')).toBe(true);
    expect(
      res.warnings.filter((w) => w.code === 'SHARED_LESSON_BROKEN_REPLACEMENT')
    ).toHaveLength(2);
  });

  it('prunes another_way_simulators missing from a borrowing course without mutating native lessons', () => {
    const sharedEffective = makeHomeLesson({
      teaching_beats: [
        {
          ...makeHomeLesson().teaching_beats[0],
          beat_id: 'beat_1',
          another_way_simulators: ['hook_lifecycle', 'agentic_loop'],
        },
        {
          ...makeHomeLesson().teaching_beats[0],
          beat_id: 'beat_2',
          another_way_simulators: ['validation_retry'],
        },
      ],
    });
    const nativeLesson = makeHomeLesson({
      lesson_id: 'demof-native-1',
      teaching_beats: [
        {
          ...makeHomeLesson().teaching_beats[0],
          beat_id: 'beat_native',
          another_way_simulators: ['validation_retry'],
        },
      ],
    });

    pruneUnavailableSharedSimulators([
      {
        assets: [{ asset: { widget_kind: 'simulation_lab', archetype: 'agentic_loop' } }],
        sharedCopy: { effectiveLesson: sharedEffective },
      },
      {
        assets: [],
      },
    ]);

    expect(sharedEffective.teaching_beats[0].another_way_simulators).toEqual(['agentic_loop']);
    expect(sharedEffective.teaching_beats[1].another_way_simulators).toBeUndefined();
    expect(nativeLesson.teaching_beats[0].another_way_simulators).toEqual(['validation_retry']);
  });
});
