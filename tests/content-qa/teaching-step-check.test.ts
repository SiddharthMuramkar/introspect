import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { computeItemContentSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { assertNoSecretFields } from '@/lib/content/projections';
import { loadPersistedReleaseForGates } from '@/lib/content/qa/release-gates';
import type { DraftPrQaReport } from '@/lib/content/qa/types';
import { runDraftPrQaOnLoadedRelease } from '@/lib/content/qa/validator';
import {
  TEACHING_STEP_ISSUE_CODES,
  runTeachingStepCheck,
  type TeachingStepCheckInput,
} from '@/lib/content/qa/teaching-step-check';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  MockExamItemSchema,
  TeachingStepRefSchema,
  TopicTestItemSchema,
  type LessonDocument,
  type MockExamItemDocument,
  type TeachingStepRef,
  type TopicTestItemDocument,
} from '@/lib/content/schemas';
import { runMigrations } from '@/lib/db/migrate';
import { loadCrossDomainSyllabus } from '../helpers/cross-domain-course';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function makeSyntheticBaseItem(overrides: Record<string, unknown> = {}) {
  return {
    item_id: 'item_synth_ts_01_v1',
    content_version: 1,
    primary_task_statement_id: '1.5',
    secondary_task_statement_ids: ['1.4'],
    difficulty: 'applied' as const,
    stem_markdown:
      'CANARY_STEM_SECRET_PHRASE_9182: A fictional support workflow checks a numeric cap before invoking a tool. Which deterministic hook enforces the rule?',
    source_refs: [],
    status: 'active' as const,
    options: [
      {
        option_id: 'opt_k7m2p9x4',
        text_markdown:
          'CANARY_OPT_A_SECRET_3311: Use a PreToolUse hook returning permissionDecision: "deny" before tool execution.',
        distractor_flaw_type: null,
      },
      {
        option_id: 'opt_r3v8n5q2',
        text_markdown:
          'CANARY_OPT_B_SECRET_4422: Repeat the cap policy inside the system prompt in bold text.',
        distractor_flaw_type: 'probabilistic_vs_deterministic' as const,
      },
      {
        option_id: 'opt_m9c4w6t8',
        text_markdown:
          'CANARY_OPT_C_SECRET_5533: Inspect the completed tool response inside PostToolUse after the payout runs.',
        distractor_flaw_type: 'wrong_scope_or_precedence' as const,
      },
      {
        option_id: 'opt_z2h6b8j5',
        text_markdown:
          'CANARY_OPT_D_SECRET_6644: Pass a synthetic max_usd_cap parameter inside tool_choice.',
        distractor_flaw_type: 'invented_or_misnamed_mechanic' as const,
      },
    ],
    answer_key: {
      correct_option_id: 'opt_k7m2p9x4',
      per_option_rationales: {
        opt_k7m2p9x4:
          'CANARY_RAT_A_7711: PreToolUse runs before side effects and enforces the threshold deterministically.',
        opt_r3v8n5q2:
          'CANARY_RAT_B_7722: Prompt wording is probabilistic and cannot guarantee policy enforcement.',
        opt_m9c4w6t8:
          'CANARY_RAT_C_7733: PostToolUse runs after the tool has already executed.',
        opt_z2h6b8j5:
          'CANARY_RAT_D_7744: tool_choice has no built-in currency limit property.',
      },
      explanation_summary:
        'CANARY_EXPLAIN_8899: Deterministic pre-execution enforcement belongs in a PreToolUse hook.',
      grading_source_refs: [
        {
          ref_type: 'section_key' as const,
          ref_value: 'agent-sdk/hooks#add-context-and-block-a-tool',
          scope_constraint: 'standard' as const,
        },
      ],
    },
    ...overrides,
  };
}

function makeSyntheticTopicTestItem(
  overrides: Record<string, unknown> = {}
): TopicTestItemDocument {
  return TopicTestItemSchema.parse(
    makeSyntheticBaseItem({
      slot_id: 'slot_synth_ts_01',
      ...overrides,
    })
  );
}

function makeSyntheticMockExamItem(
  overrides: Record<string, unknown> = {}
): MockExamItemDocument {
  return MockExamItemSchema.parse(
    makeSyntheticBaseItem({
      item_id: 'item_synth_mk_01_v1',
      slot_id: null,
      ...overrides,
    })
  );
}

function makeSyntheticLesson(params: {
  lesson_id: string;
  topic_id: string;
  task_statement_ids: string[];
  beat_ids: string[];
}): LessonDocument {
  return {
    lesson_id: params.lesson_id,
    topic_id: params.topic_id,
    title: `Synthetic Lesson ${params.lesson_id}`,
    slug: params.lesson_id,
    display_order: 1,
    is_lab: false,
    learning_goal: 'Synthetic learning goal for unit tests covering teaching step validation.',
    summary: 'Synthetic summary for unit tests covering teaching step validation.',
    task_statement_ids: params.task_statement_ids,
    v1_2_flags: [],
    core_source_refs: [
      {
        ref_type: 'section_key',
        ref_value: 'agent-sdk/hooks#how-hooks-work',
        scope_constraint: 'standard',
      },
    ],
    out_of_scope_guardrails: [],
    teaching_beats: params.beat_ids.map((beat_id) => ({
      beat_id,
      title: `Beat ${beat_id}`,
      target_concept: `Concept for ${beat_id}`,
      exam_traps: [],
      check_goal: `Check goal for ${beat_id}`,
      asset_ids: ['asset_synth_1'],
      learner: {
        title: `Step ${beat_id}`,
        explain: 'Synthetic explanation text.',
        try_it: 'Synthetic action prompt.',
        opener: 'Synthetic opener question?',
        starters: ['Starter one?', 'Starter two?', 'Starter three?'],
      },
    })),
    widget_asset_ids: ['asset_synth_1'],
    quiz_asset_ids: ['asset_q1', 'asset_q2', 'asset_q3'],
  };
}

function makeSyntheticRelease(params: {
  lessons: LessonDocument[];
  topicTests?: Array<{
    form_id: string;
    stable_form_id?: string;
    topic_id?: string;
    items: TopicTestItemDocument[];
  }>;
  mockExams?: Array<{
    form_id: string;
    stable_form_id?: string;
    items: MockExamItemDocument[];
  }>;
}): TeachingStepCheckInput {
  return {
    lessons: params.lessons.map((lesson) => ({
      lesson,
      assets: [],
      contentSha256: 'a'.repeat(64),
      sourcePath: `lessons/${lesson.lesson_id}.yaml`,
    })),
    topicTests: (params.topicTests ?? []).map((tt, idx) => ({
      form_id: tt.form_id,
      stable_form_id: tt.stable_form_id ?? tt.form_id,
      form_kind: 'topic_test' as const,
      form_role: 'end_of_topic' as const,
      topic_id: tt.topic_id ?? 'topic-1-3',
      title: `Synthetic Test ${tt.form_id}`,
      slug: tt.form_id,
      display_order: idx + 1,
      description: '',
      items: tt.items,
    })),
    mockExams: (params.mockExams ?? []).map((mock, idx) => ({
      form_id: mock.form_id,
      stable_form_id: mock.stable_form_id ?? mock.form_id,
      form_kind: 'mock_exam' as const,
      form_role: 'mock' as const,
      title: `Synthetic Mock ${mock.form_id}`,
      slug: mock.form_id,
      time_limit_seconds: 7200 as const,
      display_order: idx + 1,
      description: '',
      scenarios: [
        {
          scenario_id: `${mock.form_id}-s1`,
          archetype: 'A1' as const,
          title: 'Synthetic Scenario 1',
          body_markdown: 'Synthetic scenario narrative body for unit testing teaching steps.',
          artifacts: [],
          source_refs: [],
          display_order: 1,
          items: mock.items,
        },
      ],
    })),
  };
}

describe('TeachingStepRefSchema & graded item teaching_steps schema contract', () => {
  it('validates TeachingStepRefSchema strictly and trims non-empty strings', () => {
    expect(
      TeachingStepRefSchema.parse({
        lesson_id: '  topic-1-3-lesson-3  ',
        beat_id: '  beat_3_pre_tool_denial ',
      })
    ).toEqual({
      lesson_id: 'topic-1-3-lesson-3',
      beat_id: 'beat_3_pre_tool_denial',
    });

    // Empty / whitespace-only IDs rejected
    expect(TeachingStepRefSchema.safeParse({ lesson_id: '', beat_id: 'b1' }).success).toBe(false);
    expect(TeachingStepRefSchema.safeParse({ lesson_id: 'l1', beat_id: '   ' }).success).toBe(false);

    // Extra fields rejected (.strict())
    expect(
      TeachingStepRefSchema.safeParse({
        lesson_id: 'l1',
        beat_id: 'b1',
        extra_field: 'nope',
      }).success
    ).toBe(false);
  });

  it('enforces omitted, 1-2 steps accepted and 0, 3+, null, or extra fields rejected on TopicTestItemSchema and MockExamItemSchema', () => {
    const step1: TeachingStepRef = { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_1_identity_gate' };
    const step2: TeachingStepRef = { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_3_pre_tool_denial' };
    const step3: TeachingStepRef = { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_4_structured_handoff' };

    for (const [label, schema, extraBase] of [
      ['TopicTestItemSchema', TopicTestItemSchema, { slot_id: 'slot_synth_1' }],
      ['MockExamItemSchema', MockExamItemSchema, { slot_id: null }],
    ] as const) {
      // Omitted accepted
      const omittedRes = schema.safeParse(makeSyntheticBaseItem(extraBase));
      expect(omittedRes.success, `${label}: omitted`).toBe(true);
      if (omittedRes.success) {
        expect(omittedRes.data.teaching_steps).toBeUndefined();
      }

      // 1 step accepted
      const oneRes = schema.safeParse(
        makeSyntheticBaseItem({ ...extraBase, teaching_steps: [step1] })
      );
      expect(oneRes.success, `${label}: 1 step`).toBe(true);
      if (oneRes.success) {
        expect(oneRes.data.teaching_steps).toEqual([step1]);
      }

      // 2 steps accepted
      const twoRes = schema.safeParse(
        makeSyntheticBaseItem({ ...extraBase, teaching_steps: [step1, step2] })
      );
      expect(twoRes.success, `${label}: 2 steps`).toBe(true);
      if (twoRes.success) {
        expect(twoRes.data.teaching_steps).toEqual([step1, step2]);
      }

      // 0 steps rejected
      expect(
        schema.safeParse(makeSyntheticBaseItem({ ...extraBase, teaching_steps: [] })).success,
        `${label}: 0 steps`
      ).toBe(false);

      // 3 steps rejected
      expect(
        schema.safeParse(
          makeSyntheticBaseItem({ ...extraBase, teaching_steps: [step1, step2, step3] })
        ).success,
        `${label}: 3 steps`
      ).toBe(false);

      // null rejected
      expect(
        schema.safeParse(makeSyntheticBaseItem({ ...extraBase, teaching_steps: null })).success,
        `${label}: null`
      ).toBe(false);

      // extra field inside step rejected
      expect(
        schema.safeParse(
          makeSyntheticBaseItem({
            ...extraBase,
            teaching_steps: [{ ...step1, title: 'disallowed' }],
          })
        ).success,
        `${label}: extra field`
      ).toBe(false);
    }
  });
});

describe('runTeachingStepCheck', () => {
  const lessonTs14Only = makeSyntheticLesson({
    lesson_id: 'topic-1-3-lesson-1',
    topic_id: 'topic-1-3',
    task_statement_ids: ['1.4'],
    beat_ids: ['beat_1_prereq', 'beat_2_state'],
  });
  const lessonTs15And14 = makeSyntheticLesson({
    lesson_id: 'topic-1-3-lesson-3',
    topic_id: 'topic-1-3',
    task_statement_ids: ['1.4', '1.5'],
    beat_ids: ['beat_1_identity_gate', 'beat_3_pre_tool_denial'],
  });

  it('emits warning by default for missing/empty teaching_steps and toggles per form or via releaseMode', () => {
    const ttMissingItem = makeSyntheticTopicTestItem({
      item_id: 'item_tt_missing_1',
      primary_task_statement_id: '1.5',
    });
    const ttMissingOtherForm = makeSyntheticTopicTestItem({
      item_id: 'item_tt_missing_2',
      slot_id: 'slot_synth_ts_02',
      primary_task_statement_id: '1.4',
      secondary_task_statement_ids: ['1.5'],
    });
    // Simulate an empty array bypassing schema validation
    const mockEmptyStepsItem = {
      ...makeSyntheticMockExamItem({
        item_id: 'item_mk_empty_1',
        primary_task_statement_id: '1.5',
      }),
      teaching_steps: [] as TeachingStepRef[],
    };

    const release = makeSyntheticRelease({
      lessons: [lessonTs14Only, lessonTs15And14],
      topicTests: [
        { form_id: 'tt-1-3-end', items: [ttMissingItem] },
        { form_id: 'tt-1-4-end', items: [ttMissingOtherForm] },
      ],
      mockExams: [{ form_id: 'mock-1', items: [mockEmptyStepsItem] }],
    });

    // Default mode: all missing/empty are warnings
    const defaultFindings = runTeachingStepCheck(release);
    expect(defaultFindings).toHaveLength(3);
    expect(defaultFindings.every((f) => f.code === TEACHING_STEP_ISSUE_CODES.MISSING)).toBe(true);
    expect(defaultFindings.every((f) => f.severity === 'warning')).toBe(true);

    // Per-form modeByFormId: promote ONLY tt-1-3-end and mock-1 to blocker; tt-1-4-end stays warning
    const perFormFindings = runTeachingStepCheck(release, {
      modeByFormId: {
        'tt-1-3-end': 'blocker',
        'tt-1-4-end': 'warning',
        'mock-1': 'blocker',
      },
    });
    const severityByItem = new Map(perFormFindings.map((f) => [f.targetId, f.severity]));
    expect(severityByItem.get('item_tt_missing_1')).toBe('blocker');
    expect(severityByItem.get('item_tt_missing_2')).toBe('warning');
    expect(severityByItem.get('item_mk_empty_1')).toBe('blocker');

    // releaseMode: true overrides everything to blocker
    const releaseFindings = runTeachingStepCheck(release, {
      modeByFormId: { 'tt-1-4-end': 'warning' },
      releaseMode: true,
    });
    expect(releaseFindings).toHaveLength(3);
    expect(releaseFindings.every((f) => f.severity === 'blocker')).toBe(true);
  });

  it('always emits blocker for nonexistent lesson_id or beat_id, even in warning mode', () => {
    const unknownLessonItem = makeSyntheticTopicTestItem({
      item_id: 'item_bad_lesson',
      primary_task_statement_id: '1.5',
      teaching_steps: [{ lesson_id: 'nonexistent-lesson', beat_id: 'beat_1' }],
    });
    const unknownBeatItem = makeSyntheticMockExamItem({
      item_id: 'item_bad_beat',
      primary_task_statement_id: '1.5',
      teaching_steps: [{ lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_does_not_exist' }],
    });

    const release = makeSyntheticRelease({
      lessons: [lessonTs15And14],
      topicTests: [{ form_id: 'tt-1-3-end', items: [unknownLessonItem] }],
      mockExams: [{ form_id: 'mock-1', items: [unknownBeatItem] }],
    });

    const findings = runTeachingStepCheck(release, {
      modeByFormId: { 'tt-1-3-end': 'warning', 'mock-1': 'warning' },
      releaseMode: false,
    });

    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({
      code: TEACHING_STEP_ISSUE_CODES.UNKNOWN_LESSON,
      severity: 'blocker',
      targetType: 'item',
      targetId: 'item_bad_lesson',
      detail: {
        form_id: 'tt-1-3-end',
        item_id: 'item_bad_lesson',
        lesson_id: 'nonexistent-lesson',
        beat_id: 'beat_1',
        primary_task_statement_id: '1.5',
      },
    });
    expect(findings[1]).toMatchObject({
      code: TEACHING_STEP_ISSUE_CODES.UNKNOWN_BEAT,
      severity: 'blocker',
      targetType: 'item',
      targetId: 'item_bad_beat',
      detail: {
        form_id: 'mock-1',
        item_id: 'item_bad_beat',
        lesson_id: 'topic-1-3-lesson-3',
        beat_id: 'beat_does_not_exist',
        primary_task_statement_id: '1.5',
      },
    });
  });

  it('always emits blocker when the referenced Lesson does not cover the item primary_task_statement_id', () => {
    // lessonTs14Only is in the SAME Topic (topic-1-3), but covers ONLY 1.4, NOT 1.5!
    const wrongTsItem = makeSyntheticTopicTestItem({
      item_id: 'item_wrong_ts',
      primary_task_statement_id: '1.5',
      secondary_task_statement_ids: ['1.4'],
      teaching_steps: [{ lesson_id: 'topic-1-3-lesson-1', beat_id: 'beat_1_prereq' }],
    });

    const release = makeSyntheticRelease({
      lessons: [lessonTs14Only, lessonTs15And14],
      topicTests: [{ form_id: 'tt-1-3-end', items: [wrongTsItem] }],
    });

    const findings = runTeachingStepCheck(release, {
      modeByFormId: { 'tt-1-3-end': 'warning' },
      releaseMode: false,
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      code: TEACHING_STEP_ISSUE_CODES.TASK_STATEMENT_MISMATCH,
      severity: 'blocker',
      targetType: 'item',
      targetId: 'item_wrong_ts',
      detail: {
        form_id: 'tt-1-3-end',
        item_id: 'item_wrong_ts',
        lesson_id: 'topic-1-3-lesson-1',
        beat_id: 'beat_1_prereq',
        primary_task_statement_id: '1.5',
      },
    });
  });

  it('passes cleanly for valid 1-step and 2-step active items and ignores retired items', () => {
    const validOneStep = makeSyntheticTopicTestItem({
      item_id: 'item_valid_1',
      slot_id: 'slot_valid_1',
      primary_task_statement_id: '1.5',
      teaching_steps: [
        { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_3_pre_tool_denial' },
      ],
    });
    const validTwoSteps = makeSyntheticMockExamItem({
      item_id: 'item_valid_2',
      primary_task_statement_id: '1.4',
      secondary_task_statement_ids: ['1.5'],
      teaching_steps: [
        { lesson_id: 'topic-1-3-lesson-1', beat_id: 'beat_1_prereq' },
        { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_1_identity_gate' },
      ],
    });
    const retiredMissing = makeSyntheticTopicTestItem({
      item_id: 'item_retired_old',
      slot_id: 'slot_retired_1',
      status: 'retired',
    });

    const release = makeSyntheticRelease({
      lessons: [lessonTs14Only, lessonTs15And14],
      topicTests: [{ form_id: 'tt-1-3-end', items: [validOneStep, retiredMissing] }],
      mockExams: [{ form_id: 'mock-1', items: [validTwoSteps] }],
    });

    expect(runTeachingStepCheck(release, { releaseMode: true })).toEqual([]);
  });

  it('never leaks item stems, options, answer keys, or rationales into findings (safe-aggregate friendly)', () => {
    const release = makeSyntheticRelease({
      lessons: [lessonTs14Only],
      topicTests: [
        {
          form_id: 'tt-1-3-end',
          items: [
            makeSyntheticTopicTestItem({
              item_id: 'item_leak_missing',
              slot_id: 'slot_leak_1',
              primary_task_statement_id: '1.5',
            }),
            makeSyntheticTopicTestItem({
              item_id: 'item_leak_unknown_lesson',
              slot_id: 'slot_leak_2',
              primary_task_statement_id: '1.5',
              teaching_steps: [{ lesson_id: 'missing-lesson', beat_id: 'b1' }],
            }),
            makeSyntheticTopicTestItem({
              item_id: 'item_leak_mismatch',
              slot_id: 'slot_leak_3',
              primary_task_statement_id: '1.5',
              teaching_steps: [{ lesson_id: 'topic-1-3-lesson-1', beat_id: 'missing-beat' }],
            }),
          ],
        },
      ],
    });

    const findings = runTeachingStepCheck(release, { releaseMode: true });
    expect(findings.length).toBeGreaterThanOrEqual(4);

    const serialized = JSON.stringify(findings);
    for (const canary of [
      'CANARY_STEM_SECRET_PHRASE_9182',
      'CANARY_OPT_A_SECRET_3311',
      'CANARY_OPT_B_SECRET_4422',
      'CANARY_OPT_C_SECRET_5533',
      'CANARY_OPT_D_SECRET_6644',
      'CANARY_RAT_A_7711',
      'CANARY_RAT_B_7722',
      'CANARY_RAT_C_7733',
      'CANARY_RAT_D_7744',
      'CANARY_EXPLAIN_8899',
      'opt_k7m2p9x4',
    ]) {
      expect(serialized).not.toContain(canary);
    }

    assertNoSecretFields(findings, 'runTeachingStepCheck');
    assertZeroSecretsSerialized(findings, 'runTeachingStepCheck');
  });
});

describe('Links to earlier Topics in a Course with Study Order (#232)', () => {
  // Study Order: tool contracts, then input tags, then the request loop.
  const lessons = [
    ['tools', 'demof-tool-contracts', 'demof-ts-3'],
    ['tags', 'demof-input-tags', 'demof-ts-2'],
    ['loop-own-skill', 'demof-request-loop', 'demof-ts-1'],
    ['loop-shared-skill', 'demof-request-loop', 'demof-ts-2'],
  ].map(([lesson_id, topic_id, tsId]) =>
    makeSyntheticLesson({ lesson_id, topic_id, task_statement_ids: [tsId], beat_ids: ['beat_1'] })
  );
  const { LATER_TOPIC, TASK_STATEMENT_MISMATCH } = TEACHING_STEP_ISSUE_CODES;

  /** Checks one question that tests `tsId`, in `topicId`'s test or (without one) in a Mock Exam. */
  function codesFor(params: {
    topicId?: string;
    tsId: string;
    links: Array<string | TeachingStepRef>;
    syllabus?: TeachingStepCheckInput['syllabus'];
  }) {
    const overrides = {
      primary_task_statement_id: params.tsId,
      secondary_task_statement_ids: [],
    };
    const teaching_steps = params.links.map((link) =>
      typeof link === 'string' ? { lesson_id: link, beat_id: 'beat_1' } : link
    );
    const release = makeSyntheticRelease({
      lessons,
      ...(params.topicId
        ? {
            topicTests: [
              {
                form_id: 'demof-tt',
                topic_id: params.topicId,
                items: [{ ...makeSyntheticTopicTestItem(overrides), teaching_steps }],
              },
            ],
          }
        : {
            mockExams: [
              {
                form_id: 'demof-mock',
                items: [{ ...makeSyntheticMockExamItem(overrides), teaching_steps }],
              },
            ],
          }),
    });
    return runTeachingStepCheck(
      { ...release, syllabus: params.syllabus ?? loadCrossDomainSyllabus() },
      { defaultModeForMissingForm: 'blocker' }
    ).map((f) => {
      expect(f.severity).toBe('blocker');
      return f.code;
    });
  }

  it('lets a Topic Test question link its own Topic or an earlier one, and blocks later Topics', () => {
    const inTags = { topicId: 'demof-input-tags', tsId: 'demof-ts-2' };
    expect(codesFor({ ...inTags, links: ['tools', 'tags'] })).toEqual([]);
    expect(codesFor({ ...inTags, links: ['loop-own-skill'] })).toEqual([LATER_TOPIC]);
    expect(codesFor({ ...inTags, links: ['loop-shared-skill'] })).toEqual([LATER_TOPIC]);
    expect(
      codesFor({ topicId: 'demof-request-loop', tsId: 'demof-ts-2', links: ['loop-own-skill'] })
    ).toEqual([]);
  });

  it('lets a Mock Exam question link any Lesson on its skill, or an earlier Topic', () => {
    expect(codesFor({ tsId: 'demof-ts-1', links: ['tools', 'loop-own-skill'] })).toEqual([]);
    expect(codesFor({ tsId: 'demof-ts-2', links: ['tags', 'loop-shared-skill'] })).toEqual([]);
    expect(codesFor({ tsId: 'demof-ts-2', links: ['loop-own-skill'] })).toEqual([LATER_TOPIC]);
  });

  it('still blocks unknown IDs, repeated links and missing links', () => {
    const inTags = { topicId: 'demof-input-tags', tsId: 'demof-ts-2' };
    expect(codesFor({ ...inTags, links: ['no-such-lesson'] })).toEqual([
      TEACHING_STEP_ISSUE_CODES.UNKNOWN_LESSON,
    ]);
    expect(
      codesFor({ ...inTags, links: [{ lesson_id: 'tools', beat_id: 'no_such_beat' }] })
    ).toEqual([TEACHING_STEP_ISSUE_CODES.UNKNOWN_BEAT]);
    expect(codesFor({ ...inTags, links: ['tools', 'tools'] })).toEqual([
      TEACHING_STEP_ISSUE_CODES.DUPLICATE,
    ]);
    expect(codesFor({ ...inTags, links: [] })).toEqual([TEACHING_STEP_ISSUE_CODES.MISSING]);
  });

  it('keeps the same-skill rule without Study Order and in Architect Foundations', () => {
    const inTags = { topicId: 'demof-input-tags', tsId: 'demof-ts-2', links: ['tools'] };
    expect(
      codesFor({ ...inTags, syllabus: loadCrossDomainSyllabus({ topic_study_order: undefined }) })
    ).toEqual([TASK_STATEMENT_MISMATCH]);
    expect(
      codesFor({ ...inTags, syllabus: { ...loadCrossDomainSyllabus(), exam_code: 'CCAR-F' } })
    ).toEqual([TASK_STATEMENT_MISMATCH]);
  });
});

describe('Duplicate, malformed and per-form teaching-step checks in the full validator', () => {
  const step = { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_1' };
  const lesson = makeSyntheticLesson({
    lesson_id: step.lesson_id,
    topic_id: 'topic-1-3',
    task_statement_ids: ['1.4', '1.5'],
    beat_ids: ['beat_1', 'beat_2'],
  });

  it('rejects a repeated step in the schema and reports it once in the QA check', () => {
    const parsed = TopicTestItemSchema.safeParse(
      makeSyntheticBaseItem({ slot_id: 'slot_dup', teaching_steps: [step, step] })
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues[0].path).toEqual(['teaching_steps', 1]);

    const base = makeSyntheticTopicTestItem();
    const findingsFor = (teaching_steps: unknown) =>
      runTeachingStepCheck(
        makeSyntheticRelease({
          lessons: [lesson],
          topicTests: [
            { form_id: 'tt-1-3-end', items: [{ ...base, teaching_steps } as TopicTestItemDocument] },
          ],
        })
      ).map((f) => [f.code, f.severity]);

    expect(findingsFor([step, step])).toEqual([[TEACHING_STEP_ISSUE_CODES.DUPLICATE, 'blocker']]);
    const unknown = { ...step, beat_id: 'beat_missing' };
    expect(findingsFor([unknown, unknown])).toEqual([
      [TEACHING_STEP_ISSUE_CODES.UNKNOWN_BEAT, 'blocker'],
      [TEACHING_STEP_ISSUE_CODES.DUPLICATE, 'blocker'],
    ]);
    // Persisted rows bypass the schema
    for (const malformed of [step, null, 'tampered', 42]) {
      expect(findingsFor(malformed)).toEqual([[TEACHING_STEP_ISSUE_CODES.MALFORMED, 'blocker']]);
    }
  });

  it('runs inside runDraftPrQaOnLoadedRelease: missing steps warn until their own form is switched, broken steps always block', async () => {
    const loaded = await loadContentRelease({ dir: MILESTONE_1_DIR, requireApprovals: false });
    const stepFindings = (report: DraftPrQaReport) => ({
      blockers: report.blockers.filter((f) => f.code.includes('TEACHING_STEP')).length,
      warnings: report.warnings.filter((f) => f.code.includes('TEACHING_STEP')).length,
    });
    const form = loaded.topicTests[0];
    const inForm = form.items.filter((i) => i.status === 'active').length;
    const inMock = loaded.mockExams
      .flatMap((m) => (m.scenarios ?? []).flatMap((s) => s.items))
      .filter((i) => i.status === 'active').length;

    expect(stepFindings(runDraftPrQaOnLoadedRelease(loaded))).toEqual({
      blockers: 0,
      warnings: inForm + inMock,
    });
    expect(
      stepFindings(
        runDraftPrQaOnLoadedRelease(loaded, {
          teachingStepGateOverrides: { [form.form_id]: 'blocker' },
        })
      )
    ).toEqual({ blockers: inForm, warnings: inMock });

    const broken = structuredClone(loaded);
    broken.topicTests[0].items[0].teaching_steps = [{ lesson_id: 'nope', beat_id: 'nope' }];
    expect(stepFindings(runDraftPrQaOnLoadedRelease(broken)).blockers).toBe(1);
  });
});

describe('Canonical hash fidelity & Postgres round-trip for teaching_steps (migration 0018)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t110_steps');
    const mig = await runMigrations({ connectionString: db.connectionString });
    expect(mig.applied).toContain('0018_item_teaching_steps.sql');
    pool = new Pool({ connectionString: db.connectionString });
  });

  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  it('preserves identical content_sha256 when teaching_steps is omitted and changes hash when teaching_steps is added', () => {
    const withoutSteps = makeSyntheticTopicTestItem();
    const withoutStepsExplicitUndefined = {
      ...withoutSteps,
      teaching_steps: undefined,
    };
    const withSteps = makeSyntheticTopicTestItem({
      teaching_steps: [{ lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_3_pre_tool_denial' }],
    });

    const hashWithout = computeItemContentSha256(withoutSteps as Record<string, unknown>);
    const hashUndefined = computeItemContentSha256(
      withoutStepsExplicitUndefined as Record<string, unknown>
    );
    const hashWith = computeItemContentSha256(withSteps as Record<string, unknown>);

    expect(hashWithout).toBe(hashUndefined);
    expect(hashWith).not.toBe(hashWithout);
  });

  it('round-trips YAML -> Postgres -> loadPersistedReleaseForGates -> activateRelease with identical content_sha256 & manifest_hash both with and without teaching_steps', async () => {
    // Verify migration 0018 column definition directly in pg_catalog
    const colRes = await pool.query<{
      data_type: string;
      is_nullable: string;
      column_default: string;
    }>(
      `SELECT data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'items'
          AND column_name = 'teaching_steps_json'`
    );
    expect(colRes.rows).toHaveLength(1);
    expect(colRes.rows[0].data_type).toBe('jsonb');
    expect(colRes.rows[0].is_nullable).toBe('NO');
    expect(colRes.rows[0].column_default).toContain('[]');

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t110-rt-'));
    try {
      await fs.cp(MILESTONE_1_DIR, tempDir, { recursive: true });

      // Add 1 teaching_step to TT item 0, 2 teaching_steps to TT item 1, leave TT items 2..5 omitted
      const ttPath = path.join(tempDir, 'topic-tests/tt-1-3-end.yaml');
      const ttDoc = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
        items: Array<Record<string, unknown>>;
      };
      const ttItem1StepId = String(ttDoc.items[0].item_id);
      const ttItem2StepsId = String(ttDoc.items[1].item_id);
      const ttItemOmittedId = String(ttDoc.items[2].item_id);

      const expectedTt1Steps: TeachingStepRef[] = [
        { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_3_pre_tool_denial' },
      ];
      const expectedTt2Steps: TeachingStepRef[] = [
        { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_1_identity_gate' },
        { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_4_structured_handoff' },
      ];
      ttDoc.items[0].teaching_steps = expectedTt1Steps;
      ttDoc.items[1].teaching_steps = expectedTt2Steps;
      await fs.writeFile(ttPath, stringifyYaml(ttDoc), 'utf8');

      // Add 1 teaching_step to Mock scenario item 0, leave Mock items 1..3 omitted
      const scenPath = path.join(tempDir, 'mock-exams/mock-1-fixture/scenarios/s1.yaml');
      const scenDoc = parseYaml(await fs.readFile(scenPath, 'utf8')) as {
        items: Array<Record<string, unknown>>;
      };
      const mockItemWithStepsId = String(scenDoc.items[0].item_id);
      const mockItemOmittedId = String(scenDoc.items[1].item_id);
      const expectedMock1Steps: TeachingStepRef[] = [
        { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_3_pre_tool_denial' },
      ];
      scenDoc.items[0].teaching_steps = expectedMock1Steps;
      await fs.writeFile(scenPath, stringifyYaml(scenDoc), 'utf8');

      // Recompute approvals.yaml for modified items so Gate 2 exact-revision approvals match
      const preLoaded = await loadContentRelease({ dir: tempDir, requireApprovals: false });
      const approvalsPath = path.join(tempDir, 'approvals.yaml');
      const approvalsDoc = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
        schema_version: 1;
        approvals: Array<{ target_type: string; target_id: string; content_sha256: string }>;
      };
      for (const app of approvalsDoc.approvals) {
        if (app.target_type === 'item') {
          const updatedHash = preLoaded.itemHashes.get(app.target_id);
          if (updatedHash) app.content_sha256 = updatedHash;
        }
      }
      await fs.writeFile(approvalsPath, stringifyYaml(approvalsDoc), 'utf8');

      // Load approved YAML release and confirm runTeachingStepCheck passes for tagged items
      const yamlLoaded = await loadContentRelease({ dir: tempDir, requireApprovals: true });
      const checkFindings = runTeachingStepCheck(yamlLoaded);
      // 3 items have valid steps; remaining 7 items have omitted steps -> 7 warnings, 0 blockers
      expect(checkFindings.filter((f) => f.severity === 'blocker')).toEqual([]);
      expect(checkFindings.filter((f) => f.severity === 'warning')).toHaveLength(7);
      const warnedIds = new Set(checkFindings.map((f) => f.targetId));
      expect(warnedIds.has(ttItem1StepId)).toBe(false);
      expect(warnedIds.has(ttItem2StepsId)).toBe(false);
      expect(warnedIds.has(mockItemWithStepsId)).toBe(false);
      expect(warnedIds.has(ttItemOmittedId)).toBe(true);
      expect(warnedIds.has(mockItemOmittedId)).toBe(true);

      // Publish to Postgres
      const pubRes = await publishRelease({
        dir: tempDir,
        releaseId: 'rel-t110-rt-v1',
        namespace: 'ns-t110-rt-v1',
        releaseProfile: 'fixture_slice',
        databaseUrl: db.connectionString,
      });
      expect(pubRes.ok).toBe(true);
      expect(pubRes.manifestHash).toBe(yamlLoaded.manifestHash);

      // Verify raw persisted columns in Postgres `items`
      const persistedRowsRes = await pool.query<{
        item_id: string;
        teaching_steps_json: TeachingStepRef[];
        hash_fidelity_json: Record<string, unknown> | null;
      }>(
        `SELECT item_id, teaching_steps_json, hash_fidelity_json
           FROM items
          WHERE content_release_id = 'rel-t110-rt-v1'`
      );
      const rowById = new Map(persistedRowsRes.rows.map((r) => [r.item_id, r]));

      expect(rowById.get(ttItem1StepId)?.teaching_steps_json).toEqual(expectedTt1Steps);
      expect(rowById.get(ttItem1StepId)?.hash_fidelity_json?.teaching_steps_present).toBe(true);

      expect(rowById.get(ttItem2StepsId)?.teaching_steps_json).toEqual(expectedTt2Steps);
      expect(rowById.get(ttItem2StepsId)?.hash_fidelity_json?.teaching_steps_present).toBe(true);

      expect(rowById.get(mockItemWithStepsId)?.teaching_steps_json).toEqual(expectedMock1Steps);
      expect(rowById.get(mockItemWithStepsId)?.hash_fidelity_json?.teaching_steps_present).toBe(
        true
      );

      expect(rowById.get(ttItemOmittedId)?.teaching_steps_json).toEqual([]);
      expect(rowById.get(ttItemOmittedId)?.hash_fidelity_json?.teaching_steps_present).toBeUndefined();

      expect(rowById.get(mockItemOmittedId)?.teaching_steps_json).toEqual([]);
      expect(
        rowById.get(mockItemOmittedId)?.hash_fidelity_json?.teaching_steps_present
      ).toBeUndefined();

      // Reconstruct from Postgres via loadPersistedReleaseForGates and verify exact hash identity
      const client = await pool.connect();
      try {
        const persisted = await loadPersistedReleaseForGates(client, 'rel-t110-rt-v1');
        expect(persisted.manifestHashMismatch).toBeNull();
        expect(persisted.loaded.manifestHash).toBe(yamlLoaded.manifestHash);

        const reconstructedItems = new Map<string, TopicTestItemDocument | MockExamItemDocument>();
        for (const tt of persisted.loaded.topicTests) {
          for (const item of tt.items) reconstructedItems.set(item.item_id, item);
        }
        for (const mock of persisted.loaded.mockExams) {
          for (const scen of mock.scenarios ?? []) {
            for (const item of scen.items) reconstructedItems.set(item.item_id, item);
          }
          for (const item of mock.items ?? []) reconstructedItems.set(item.item_id, item);
        }

        expect(reconstructedItems.size).toBe(yamlLoaded.itemHashes.size);
        for (const [itemId, yamlHash] of yamlLoaded.itemHashes) {
          const reconstructed = reconstructedItems.get(itemId)!;
          expect(
            computeItemContentSha256(reconstructed as Record<string, unknown>),
            `reconstructed content_sha256 for ${itemId}`
          ).toBe(yamlHash);
        }

        expect(reconstructedItems.get(ttItem1StepId)?.teaching_steps).toEqual(expectedTt1Steps);
        expect(reconstructedItems.get(ttItem2StepsId)?.teaching_steps).toEqual(expectedTt2Steps);
        expect(reconstructedItems.get(mockItemWithStepsId)?.teaching_steps).toEqual(
          expectedMock1Steps
        );
        expect('teaching_steps' in reconstructedItems.get(ttItemOmittedId)!).toBe(false);
        expect('teaching_steps' in reconstructedItems.get(mockItemOmittedId)!).toBe(false);
      } finally {
        client.release();
      }

      // Activation must pass Gate 2 with zero mismatches
      const actRes = await activateRelease({
        releaseId: 'rel-t110-rt-v1',
        namespace: 'ns-t110-rt-v1',
        releaseProfile: 'fixture_slice',
        databaseUrl: db.connectionString,
      });
      expect(actRes.ok).toBe(true);

      // Tamper check 1: mutating a persisted teaching step beat_id MUST fail Gate 2
      await pool.query(
        `UPDATE items
            SET teaching_steps_json = $1::jsonb
          WHERE content_release_id = 'rel-t110-rt-v1' AND item_id = $2`,
        [
          JSON.stringify([{ lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_tampered' }]),
          ttItem1StepId,
        ]
      );
      await expect(
        activateRelease({
          releaseId: 'rel-t110-rt-v1',
          namespace: 'ns-t110-rt-v1',
          releaseProfile: 'fixture_slice',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/GATE2_APPROVAL_HASH_MISMATCH/);
      await pool.query(
        `UPDATE items
            SET teaching_steps_json = $1::jsonb
          WHERE content_release_id = 'rel-t110-rt-v1' AND item_id = $2`,
        [JSON.stringify(expectedTt1Steps), ttItem1StepId]
      );

      // Tamper check 2: wiping teaching_steps_json to [] when teaching_steps_present=true MUST fail Gate 2
      await pool.query(
        `UPDATE items
            SET teaching_steps_json = '[]'::jsonb
          WHERE content_release_id = 'rel-t110-rt-v1' AND item_id = $1`,
        [ttItem1StepId]
      );
      await expect(
        activateRelease({
          releaseId: 'rel-t110-rt-v1',
          namespace: 'ns-t110-rt-v1',
          releaseProfile: 'fixture_slice',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/GATE2_APPROVAL_HASH_MISMATCH/);
      await pool.query(
        `UPDATE items
            SET teaching_steps_json = $1::jsonb
          WHERE content_release_id = 'rel-t110-rt-v1' AND item_id = $2`,
        [JSON.stringify(expectedTt1Steps), ttItem1StepId]
      );

      // Tamper check 3: injecting teaching_steps_json on an item published WITHOUT teaching_steps MUST fail Gate 2
      await pool.query(
        `UPDATE items
            SET teaching_steps_json = $1::jsonb
          WHERE content_release_id = 'rel-t110-rt-v1' AND item_id = $2`,
        [
          JSON.stringify([{ lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_1_identity_gate' }]),
          ttItemOmittedId,
        ]
      );
      await expect(
        activateRelease({
          releaseId: 'rel-t110-rt-v1',
          namespace: 'ns-t110-rt-v1',
          releaseProfile: 'fixture_slice',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/GATE2_APPROVAL_HASH_MISMATCH/);
      await pool.query(
        `UPDATE items
            SET teaching_steps_json = '[]'::jsonb
          WHERE content_release_id = 'rel-t110-rt-v1' AND item_id = $1`,
        [ttItemOmittedId]
      );

      // Tamper check 4: the database refuses anything but an array. If that CHECK were missing,
      // Gate 2 MUST still notice, on an item published WITHOUT teaching_steps
      const setRawSteps = (json: string) =>
        pool.query(
          `UPDATE items
              SET teaching_steps_json = $1::jsonb
            WHERE content_release_id = 'rel-t110-rt-v1' AND item_id = $2`,
          [json, ttItemOmittedId]
        );
      await expect(setRawSteps('{"lesson_id":"x"}')).rejects.toThrow(
        /items_teaching_steps_array_chk/
      );
      await pool.query(`ALTER TABLE items DROP CONSTRAINT items_teaching_steps_array_chk`);
      for (const json of ['{"lesson_id":"x","beat_id":"y"}', 'null', '"tampered"']) {
        await setRawSteps(json);
        await expect(
          activateRelease({
            releaseId: 'rel-t110-rt-v1',
            namespace: 'ns-t110-rt-v1',
            releaseProfile: 'fixture_slice',
            databaseUrl: db.connectionString,
          }),
          json
        ).rejects.toThrow(/GATE2_APPROVAL_HASH_MISMATCH/);
      }
      await setRawSteps('[]');

      // Legacy compatibility: null hash_fidelity_json with default [] teaching_steps_json on an omitted item still passes Gate 2
      await pool.query(
        `UPDATE items
            SET hash_fidelity_json = NULL
          WHERE content_release_id = 'rel-t110-rt-v1' AND item_id = $1`,
        [ttItemOmittedId]
      );
      const legacyActRes = await activateRelease({
        releaseId: 'rel-t110-rt-v1',
        namespace: 'ns-t110-rt-v1',
        releaseProfile: 'fixture_slice',
        databaseUrl: db.connectionString,
      });
      expect(legacyActRes.ok).toBe(true);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps migrations 0018 and 0019 safe to run twice, even when another table reuses a constraint name', async () => {
    const constraints = async () =>
      (
        await pool.query<{ conname: string }>(
          `SELECT conname FROM pg_constraint
            WHERE conrelid IN ('items'::regclass, 'assessment_forms'::regclass)
              AND conname IN ('items_teaching_steps_array_chk',
                              'assessment_forms_after_lesson_kind_chk',
                              'assessment_forms_after_lesson_fk')
            ORDER BY conname`
        )
      ).rows.map((r) => r.conname);
    const sql = await Promise.all(
      ['0018_item_teaching_steps.sql', '0019_topic_test_after_lesson.sql'].map((file) =>
        fs.readFile(path.resolve(process.cwd(), 'migrations', file), 'utf8')
      )
    );

    await pool.query(`
      ALTER TABLE items DROP CONSTRAINT IF EXISTS items_teaching_steps_array_chk;
      ALTER TABLE assessment_forms DROP CONSTRAINT assessment_forms_after_lesson_kind_chk;
      CREATE TABLE decoy (
        a INT CONSTRAINT items_teaching_steps_array_chk CHECK (a > 0),
        b INT CONSTRAINT assessment_forms_after_lesson_kind_chk CHECK (b > 0)
      );
    `);
    for (let run = 0; run < 2; run++) {
      for (const file of sql) await pool.query(file);
      expect(await constraints()).toEqual([
        'assessment_forms_after_lesson_fk',
        'assessment_forms_after_lesson_kind_chk',
        'items_teaching_steps_array_chk',
      ]);
    }
  });
});
