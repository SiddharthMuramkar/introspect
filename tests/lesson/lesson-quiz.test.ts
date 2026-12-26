import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { validateContentRelease } from '@/lib/content/qa/validator';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  ConceptCheckAssetSchema,
  LessonSchema,
} from '@/lib/content/schemas';
import type { ConceptCheckGradingResult, SessionStateResponse } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { computeLearnerMastery } from '@/lib/mastery';
import { getOpenReviewFlagsForLearner } from '@/lib/mocks/review-flags';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeValidBaseLesson() {
  return {
    lesson_id: 'topic-1-1-lesson-1',
    topic_id: 'topic-1-1',
    title: 'Topic 1.1 · Lesson 1: Agentic Loop Lifecycle & Stop Reasons',
    learner_title: 'How an agent knows when to stop',
    slug: 'topic-1-1-lesson-1-agentic-loop-stop-reasons',
    display_order: 1,
    is_lab: false,
    learning_goal: 'Design and implement a model-driven Claude agentic loop branching on stop_reason.',
    summary: 'Covers the Messages API tool loop and stop_reason handling.',
    task_statement_ids: ['1.1'],
    v1_2_flags: [],
    core_source_refs: [
      { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
    ],
    out_of_scope_guardrails: [],
    widget_asset_ids: ['asset_step_1', 'asset_step_2'],
    teaching_beats: [
      {
        beat_id: 'beat_1_loop',
        title: 'Loop Structure',
        target_concept: 'Agent loop cycle.',
        exam_traps: [],
        check_goal: 'Map the loop.',
        asset_ids: ['asset_step_1'],
        learner: {
          title: 'An agent is a loop',
          explain: 'Claude asks for tools and reads results in a loop until the task is done.',
          try_it: 'Trace the arrows below from start to finish.',
          opener: 'Which arrow sends the loop around again?',
          starters: ['What runs the loop?', 'Why not script steps?', 'When does it end?'],
        },
      },
      {
        beat_id: 'beat_2_stop',
        title: 'Stop Reasons',
        target_concept: 'Branch on stop_reason.',
        exam_traps: [],
        check_goal: 'Distinguish stop_reason values.',
        asset_ids: ['asset_step_2'],
        learner: {
          title: 'One field says what to do next',
          explain: 'Every reply carries stop_reason telling your loop whether to run tools or stop.',
          try_it: 'Find the bug in the stop check below.',
          opener: 'What value of stop_reason means Claude is finished?',
          starters: ['What is tool_use?', 'What is end_turn?', 'What is max_tokens?'],
        },
      },
    ],
  };
}

function makeValidQuizAsset(
  assetId: string,
  lessonId: string,
  coversBeatId?: string
): Record<string, unknown> {
  return {
    asset_id: assetId,
    lesson_id: lessonId,
    widget_kind: 'concept_check',
    title: `Quiz Question ${assetId}`,
    check_id: `chk_${assetId}`,
    check_kind: 'single_choice',
    ...(coversBeatId !== undefined ? { covers_beat_id: coversBeatId } : {}),
    task_statement_ids: ['1.5'],
    source_refs: [
      { ref_type: 'doc_slug', ref_value: 'agent-sdk/hooks', scope_constraint: 'standard' },
    ],
    prompt_markdown: `What happens in scenario ${assetId} when the rule triggers?`,
    options: [
      { option_id: 'opt_k8m3p5q2', label: `Option one for ${assetId}` },
      { option_id: 'opt_n4v7w9r3', label: `Option two for ${assetId}` },
      { option_id: 'opt_t2c6x8b5', label: `Option three for ${assetId}` },
      { option_id: 'opt_h5d9f4j7', label: `Option four for ${assetId}` },
    ],
    server_only: {
      correct_option_ids: ['opt_n4v7w9r3'],
      per_option_rationales: {
        opt_k8m3p5q2: 'Option one misses the required check before running the tool.',
        opt_n4v7w9r3: 'Option two enforces the rule cleanly before the tool executes.',
        opt_t2c6x8b5: 'Option three waits until after the side effect already happened.',
        opt_h5d9f4j7: 'Option four discards the request without reporting why.',
      },
      explanation_summary:
        'Enforce the check before running the tool so invalid actions never execute.',
      grading_source_refs: [
        { ref_type: 'doc_slug', ref_value: 'agent-sdk/hooks', scope_constraint: 'standard' },
      ],
    },
  };
}

describe('Ticket #63 Slice 1 — Lesson quiz schema, loader/QA validation & Lesson 1.1.1 quiz content', () => {
  it('requires quiz_asset_ids with exactly 3 unique IDs none of which appear in a step, and optional covers_beat_id on ConceptCheck', () => {
    const base = makeValidBaseLesson();

    // Without quiz_asset_ids -> rejected under strict v2 gate (#73)
    expect(LessonSchema.safeParse(base).success).toBe(false);

    // With 3 unique new quiz_asset_ids -> valid
    const withQuiz = LessonSchema.safeParse({
      ...base,
      quiz_asset_ids: ['asset_quiz_1', 'asset_quiz_2', 'asset_quiz_3'],
    });
    expect(withQuiz.success).toBe(true);
    if (withQuiz.success) {
      expect(withQuiz.data.quiz_asset_ids).toEqual([
        'asset_quiz_1',
        'asset_quiz_2',
        'asset_quiz_3',
      ]);
    }

    // Wrong length (2 or 4) -> rejected
    expect(
      LessonSchema.safeParse({
        ...base,
        quiz_asset_ids: ['asset_quiz_1', 'asset_quiz_2'],
      }).success
    ).toBe(false);
    expect(
      LessonSchema.safeParse({
        ...base,
        quiz_asset_ids: ['asset_quiz_1', 'asset_quiz_2', 'asset_quiz_3', 'asset_quiz_4'],
      }).success
    ).toBe(false);

    // Duplicate quiz asset IDs -> rejected
    expect(
      LessonSchema.safeParse({
        ...base,
        quiz_asset_ids: ['asset_quiz_1', 'asset_quiz_1', 'asset_quiz_3'],
      }).success
    ).toBe(false);

    // Overlap with a teaching beat asset_id -> rejected
    const overlapRes = LessonSchema.safeParse({
      ...base,
      quiz_asset_ids: ['asset_step_2', 'asset_quiz_2', 'asset_quiz_3'],
    });
    expect(overlapRes.success).toBe(false);

    // ConceptCheckAssetSchema accepts optional covers_beat_id
    const ccValid = ConceptCheckAssetSchema.safeParse(
      makeValidQuizAsset('asset_quiz_1', 'topic-1-1-lesson-1', 'beat_2_stop')
    );
    expect(ccValid.success).toBe(true);
    if (ccValid.success) {
      expect(ccValid.data.covers_beat_id).toBe('beat_2_stop');
    }
  });

  it('rejects non-concept-check quiz assets and missing or unknown covers_beat_id in content loader & QA validator', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t63-schema-'));
    try {
      await fs.cp(MILESTONE_1_DIR, tmpDir, { recursive: true });
      const lessonPath = path.join(tmpDir, 'lessons/topic-1-3-lesson-3.yaml');
      const manifestPath = path.join(tmpDir, 'release-manifest.yaml');

      const rawLesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as Record<string, unknown>;
      const rawManifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
        widget_assets: string[];
      };

      const quiz1 = makeValidQuizAsset(
        'asset_t63_quiz_1',
        'topic-1-3-lesson-3',
        'beat_1_identity_gate'
      );
      const quiz2 = makeValidQuizAsset(
        'asset_t63_quiz_2',
        'topic-1-3-lesson-3',
        'beat_2_post_tool_normalization'
      );
      const quiz3 = makeValidQuizAsset(
        'asset_t63_quiz_3',
        'topic-1-3-lesson-3',
        'beat_3_pre_tool_denial'
      );

      await fs.writeFile(path.join(tmpDir, 'assets/asset_t63_quiz_1.yaml'), stringifyYaml(quiz1));
      await fs.writeFile(path.join(tmpDir, 'assets/asset_t63_quiz_2.yaml'), stringifyYaml(quiz2));
      await fs.writeFile(path.join(tmpDir, 'assets/asset_t63_quiz_3.yaml'), stringifyYaml(quiz3));

      const oldQuizIds = new Set((rawLesson.quiz_asset_ids as string[]) ?? []);
      rawManifest.widget_assets = rawManifest.widget_assets.filter(
        (rel) => !oldQuizIds.has(path.basename(rel, '.yaml'))
      );
      rawManifest.widget_assets.push(
        'assets/asset_t63_quiz_1.yaml',
        'assets/asset_t63_quiz_2.yaml',
        'assets/asset_t63_quiz_3.yaml'
      );
      await fs.writeFile(manifestPath, stringifyYaml(rawManifest));

      rawLesson.quiz_asset_ids = ['asset_t63_quiz_1', 'asset_t63_quiz_2', 'asset_t63_quiz_3'];
      await fs.writeFile(lessonPath, stringifyYaml(rawLesson));

      // Valid 3-question quiz with valid covers_beat_id passes public QA cleanly
      const validReport = await validateContentRelease({ publicDir: tmpDir, publicOnly: true });
      expect(validReport.ok).toBe(true);
      expect(validReport.blockers).toHaveLength(0);

      // Unknown covers_beat_id -> rejected
      await fs.writeFile(
        path.join(tmpDir, 'assets/asset_t63_quiz_3.yaml'),
        stringifyYaml({ ...quiz3, covers_beat_id: 'beat_does_not_exist' })
      );
      const badBeatReport = await validateContentRelease({ publicDir: tmpDir, publicOnly: true });
      expect(badBeatReport.ok).toBe(false);
      expect(badBeatReport.blockers.some((b) => /covers_beat_id/i.test(b.message))).toBe(true);

      // Missing covers_beat_id on quiz asset -> rejected
      const quiz3MissingBeat = makeValidQuizAsset('asset_t63_quiz_3', 'topic-1-3-lesson-3');
      await fs.writeFile(
        path.join(tmpDir, 'assets/asset_t63_quiz_3.yaml'),
        stringifyYaml(quiz3MissingBeat)
      );
      const missingBeatReport = await validateContentRelease({
        publicDir: tmpDir,
        publicOnly: true,
      });
      expect(missingBeatReport.ok).toBe(false);
      expect(missingBeatReport.blockers.some((b) => /covers_beat_id/i.test(b.message))).toBe(true);

      // Non-concept-check asset referenced in quiz_asset_ids -> rejected
      const archAsset = {
        asset_id: 'asset_t63_quiz_3',
        lesson_id: 'topic-1-3-lesson-3',
        widget_kind: 'architecture_diagram',
        title: 'Not a concept check',
        task_statement_ids: ['1.5'],
        source_refs: [
          { ref_type: 'doc_slug', ref_value: 'agent-sdk/hooks', scope_constraint: 'standard' },
        ],
        layout: 'dag_tb',
        nodes: [
          { id: 'n1', label: 'Start', role: 'user' },
          { id: 'n2', label: 'End', role: 'agent' },
        ],
        edges: [{ from: 'n1', to: 'n2', label: 'Next', kind: 'data' }],
      };
      await fs.writeFile(
        path.join(tmpDir, 'assets/asset_t63_quiz_3.yaml'),
        stringifyYaml(archAsset)
      );
      const nonCheckReport = await validateContentRelease({
        publicDir: tmpDir,
        publicOnly: true,
      });
      expect(nonCheckReport.ok).toBe(false);
      expect(nonCheckReport.blockers.some((b) => /concept_check/i.test(b.message))).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('loads and validates Lesson 1.1.1 with its 3 authored quiz Concept Checks, step links, and per-option rationales', async () => {
    const loaded = await loadContentRelease({
      dir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
    });
    const lesson111 = loaded.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1');
    expect(lesson111).toBeDefined();

    const quizIds = lesson111!.lesson.quiz_asset_ids;
    expect(quizIds).toEqual([
      'asset_d1_t1_l1_quiz_1',
      'asset_d1_t1_l1_quiz_2',
      'asset_d1_t1_l1_quiz_3',
    ]);

    const stepAssetIds = new Set(lesson111!.lesson.teaching_beats.flatMap((b) => b.asset_ids));
    for (const qid of quizIds!) {
      expect(stepAssetIds.has(qid)).toBe(false);
    }

    const q1 = lesson111!.assets.find((a) => a.asset.asset_id === 'asset_d1_t1_l1_quiz_1')?.asset;
    const q2 = lesson111!.assets.find((a) => a.asset.asset_id === 'asset_d1_t1_l1_quiz_2')?.asset;
    const q3 = lesson111!.assets.find((a) => a.asset.asset_id === 'asset_d1_t1_l1_quiz_3')?.asset;

    expect(q1?.widget_kind).toBe('concept_check');
    expect(q2?.widget_kind).toBe('concept_check');
    expect(q3?.widget_kind).toBe('concept_check');

    if (
      q1?.widget_kind === 'concept_check' &&
      q2?.widget_kind === 'concept_check' &&
      q3?.widget_kind === 'concept_check'
    ) {
      expect(q1.covers_beat_id).toBe('beat_2_stop_reason_branching');
      expect(q1.prompt_markdown).toContain('stop_reason: "max_tokens"');
      const q1Correct = q1.options.find((o) => o.option_id === q1.server_only.correct_option_ids[0]);
      expect(q1Correct?.label).toBe(
        'Drop the cut-off reply, then send the same request again with a higher limit'
      );

      expect(q2.covers_beat_id).toBe('beat_3_tool_result_feedback');
      expect(q2.prompt_markdown).toContain('two tools in one reply');
      const q2Correct = q2.options.find((o) => o.option_id === q2.server_only.correct_option_ids[0]);
      expect(q2Correct?.label).toBe(
        "Claude's message has its text, but its two `tool_use` blocks are gone"
      );

      expect(q3.covers_beat_id).toBe('beat_1_loop_structure');
      expect(q3.prompt_markdown).toContain('decide which tools to run');
      const q3Correct = q3.options.find((o) => o.option_id === q3.server_only.correct_option_ids[0]);
      expect(q3Correct?.label).toBe(
        'Send each tool result back to Claude so it chooses the next tool or finishes the reply'
      );
    }

    const qaReport = await validateContentRelease({
      publicDir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
    });
    expect(qaReport.ok).toBe(true);
    expect(qaReport.blockers).toHaveLength(0);
  });
});

// ============================================================================
// Slice 2 — Real-Postgres HTTP Seam for Lesson Quiz Lifecycle
// ============================================================================

const QUIZ_TEST_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/agent-loop#overview#000',
    score: null,
    chunkText:
      'An agentic loop repeatedly sends messages and tool schemas to Claude until stop_reason is end_turn.',
    headingPath: 'Agent SDK > The Agent Loop',
    sectionKey: 'agent-sdk/agent-loop#overview',
    docSlug: 'agent-sdk/agent-loop',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
    symbols: ['stop_reason', 'tool_use'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#overview',
    docTitle: 'Agent loop',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
  {
    id: 'platform/handling-stop-reasons#values#000',
    score: null,
    chunkText:
      'Every response includes stop_reason: tool_use runs tools, end_turn means finished, and max_tokens means truncated.',
    headingPath: 'Messages API > Handling stop reasons',
    sectionKey: 'platform/handling-stop-reasons#values',
    docSlug: 'platform/handling-stop-reasons',
    sourcePortal: 'platform_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1'],
    productArea: 'anthropic-api',
    scopeStatus: 'in_scope',
    symbols: ['stop_reason', 'end_turn', 'max_tokens'],
    citationUrl:
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#values',
    docTitle: 'Handling stop reasons',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: null,
    chunkText: 'PreToolUse hooks return permissionDecision deny to block tools.',
    headingPath: 'Agent SDK > Hooks',
    sectionKey: 'agent-sdk/hooks#outputs',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
    symbols: ['PreToolUse'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
    docTitle: 'Agent SDK Hooks',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

// Lesson 1.1.1 Quiz Option IDs from content/assets/domain-1/asset_d1_t1_l1_quiz_*.yaml
const Q1_SURFACE_ID = 'inline_asset_d1_t1_l1_quiz_1';
const Q2_SURFACE_ID = 'inline_asset_d1_t1_l1_quiz_2';
const Q3_SURFACE_ID = 'inline_asset_d1_t1_l1_quiz_3';
const Q1_CORRECT = 'opt_v3p9k6w4';
const Q1_WRONG = 'opt_q7m4n2x8';
const Q2_CORRECT = 'opt_j4v7b6q3';
const Q2_WRONG = 'opt_m6x3p9r5';
const Q3_CORRECT = 'opt_w9f3k7m2';
const Q3_WRONG = 'opt_r5t8b4n6';

async function createQuizCombinedFixture(): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t63-fixture-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });

  const syllabusPath = path.join(dir, 'syllabus.yaml');
  const syllabus = parseYaml(await fs.readFile(syllabusPath, 'utf8')) as {
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
  };
  syllabus.task_statements.unshift({
    task_statement_id: '1.1',
    domain_id: 'd1',
    title: 'Design and implement agentic loops for autonomous task execution',
    description: 'Model-driven tool loops branching on stop_reason.',
    exam_guide_version: '1.2',
    is_v1_2_addition: false,
    display_order: 1,
  });
  syllabus.topics.unshift({
    topic_id: 'topic-1-1',
    domain_id: 'd1',
    title: 'Topic 1.1: Agentic Loop Architecture',
    learner_title: 'How agent loops work',
    summary: 'How Claude asks for tools and decides when to stop.',
    task_statement_ids: ['1.1'],
    display_order: 1,
  });
  await fs.writeFile(syllabusPath, stringifyYaml(syllabus), 'utf8');

  // Copy Lesson 1.1.1 AND Lesson 1.1.2 with all their authored step + quiz assets
  await fs.copyFile(
    path.join(PUBLIC_CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-1.yaml'),
    path.join(dir, 'lessons/topic-1-1-lesson-1.yaml')
  );
  await fs.copyFile(
    path.join(PUBLIC_CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-2.yaml'),
    path.join(dir, 'lessons/topic-1-1-lesson-2.yaml')
  );
  for (const assetFile of [
    'asset_d1_t1_l1_loop_arch.yaml',
    'asset_d1_t1_l1_stop_reason_check.yaml',
    'asset_d1_t1_l1_limit_check.yaml',
    'asset_d1_t1_l1_quiz_1.yaml',
    'asset_d1_t1_l1_quiz_2.yaml',
    'asset_d1_t1_l1_quiz_3.yaml',
    'asset_d1_t1_l2_loop_sim.yaml',
    'asset_d1_t1_l2_recovery_check.yaml',
    'asset_d1_t1_l2_quiz_1.yaml',
    'asset_d1_t1_l2_quiz_2.yaml',
    'asset_d1_t1_l2_quiz_3.yaml',
  ]) {
    await fs.copyFile(
      path.join(PUBLIC_CONTENT_DIR, 'assets/domain-1', assetFile),
      path.join(dir, 'assets', assetFile)
    );
  }

  // Add an end-of-topic Topic Test for topic-1-1 so Lesson 1.1.2 (last in topic-1-1) points to it
  const tt11 = {
    form_id: 'tt-1-1-end',
    stable_form_id: 'tt-1-1-end',
    form_kind: 'topic_test',
    form_role: 'end_of_topic',
    topic_id: 'topic-1-1',
    title: 'Topic 1.1 Test: Agentic Loop Architecture',
    slug: 'topic-1-1-test',
    display_order: 1,
    description: 'End-of-topic test for Topic 1.1.',
    items: [
      {
        item_id: 'item_tt11_001',
        content_version: 1,
        slot_id: 'slot_tt11_001',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'foundational',
        stem_markdown:
          'Your harness receives stop_reason === "tool_use" from the Messages API. What must the harness do next?',
        source_refs: [
          { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
        ],
        status: 'active',
        options: [
          {
            option_id: 'opt_tt11_x4m2p9q7',
            text_markdown: 'Execute the requested tools and send matching tool_result blocks.',
          },
          {
            option_id: 'opt_tt11_r6v3k8w2',
            text_markdown: 'Stop the loop immediately and print the raw JSON.',
            distractor_flaw_type: 'wrong_scope_or_precedence',
          },
          {
            option_id: 'opt_tt11_b9c5j2n4',
            text_markdown: 'Clear conversation history and restart from the first user prompt.',
            distractor_flaw_type: 'context_sla_or_isolation_mismatch',
          },
          {
            option_id: 'opt_tt11_h7d4f6t8',
            text_markdown: 'Parse the text for the word DONE before running any tools.',
            distractor_flaw_type: 'probabilistic_vs_deterministic',
          },
        ],
        answer_key: {
          correct_option_id: 'opt_tt11_x4m2p9q7',
          per_option_rationales: {
            opt_tt11_x4m2p9q7: 'Correct: tool_use signals the harness to run tools and send tool_result blocks.',
            opt_tt11_r6v3k8w2: 'Incorrect: stopping on tool_use abandons the requested work.',
            opt_tt11_b9c5j2n4: 'Incorrect: clearing history discards context and breaks tool_use_id matching.',
            opt_tt11_h7d4f6t8: 'Incorrect: prose parsing is unreliable compared to stop_reason.',
          },
          explanation_summary:
            'When stop_reason is tool_use, execute the requested tools and append matching tool_result blocks.',
          grading_source_refs: [
            { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
          ],
        },
      },
    ],
  };
  await fs.writeFile(path.join(dir, 'topic-tests/tt-1-1-end.yaml'), stringifyYaml(tt11), 'utf8');

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    lessons: string[];
    widget_assets: string[];
    topic_tests: string[];
  };
  manifest.lessons.unshift('lessons/topic-1-1-lesson-1.yaml', 'lessons/topic-1-1-lesson-2.yaml');
  manifest.widget_assets.unshift(
    'assets/asset_d1_t1_l1_loop_arch.yaml',
    'assets/asset_d1_t1_l1_stop_reason_check.yaml',
    'assets/asset_d1_t1_l1_limit_check.yaml',
    'assets/asset_d1_t1_l1_quiz_1.yaml',
    'assets/asset_d1_t1_l1_quiz_2.yaml',
    'assets/asset_d1_t1_l1_quiz_3.yaml',
    'assets/asset_d1_t1_l2_loop_sim.yaml',
    'assets/asset_d1_t1_l2_recovery_check.yaml',
    'assets/asset_d1_t1_l2_quiz_1.yaml',
    'assets/asset_d1_t1_l2_quiz_2.yaml',
    'assets/asset_d1_t1_l2_quiz_3.yaml'
  );
  manifest.topic_tests.unshift('topic-tests/tt-1-1-end.yaml');
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    approvals: Array<Record<string, unknown>>;
  };

  for (const lessonId of ['topic-1-1-lesson-1', 'topic-1-1-lesson-2']) {
    const bundle = loaded.lessons.find((l) => l.lesson.lesson_id === lessonId)!;
    const hash = computeLessonBundleSha256(
      bundle.lesson as unknown as Record<string, unknown>,
      bundle.assets.map((a) => a.asset)
    );
    approvals.approvals.push({
      target_type: 'lesson',
      target_id: lessonId,
      content_sha256: hash,
      approved_by: 'test-reviewer@introspect.test',
      approved_at: '2026-12-25T00:00:00Z',
      adjudications: [],
    });
  }
  approvals.approvals.push({
    target_type: 'item',
    target_id: 'item_tt11_001',
    content_sha256: loaded.itemHashes.get('item_tt11_001'),
    approved_by: 'test-reviewer@introspect.test',
    approved_at: '2026-12-25T00:00:00Z',
    adjudications: [],
  });

  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

function assertNoQuizSecretsBeforeGrading(payload: unknown, label: string): void {
  const serialized = JSON.stringify(payload);
  expect(serialized, `${label}: leaked correctOptionId`).not.toContain('correctOptionId');
  expect(serialized, `${label}: leaked correct_option_ids`).not.toContain('correct_option_ids');
  expect(serialized, `${label}: leaked perOptionRationales`).not.toContain('perOptionRationales');
  expect(serialized, `${label}: leaked server_only`).not.toContain('server_only');
  expect(serialized, `${label}: leaked Q1 rationale`).not.toContain(
    "Don't run it or leave it unmatched in the history"
  );
  expect(serialized, `${label}: leaked Q2 rationale`).not.toContain(
    "The loop saved Claude's text and dropped the requests"
  );
  expect(serialized, `${label}: leaked Q3 rationale`).not.toContain(
    'your harness runs each tool Claude asks for'
  );
}

describe('Ticket #63 Slice 2 — Real-Postgres HTTP seam for quiz lifecycle, secret isolation, reload survival, retake & Mastery neutrality', () => {
  let db: IsolatedTestDatabase;
  let fixture: { dir: string; cleanup: () => Promise<void> };
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t63_quiz');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    fixture = await createQuizCombinedFixture();

    await publishRelease({
      dir: fixture.dir,
      releaseId: 'rel-t63-v1',
      namespace: 'ns-t63-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t63-v1',
      namespace: 'ns-t63-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    if (fixture) await fixture.cleanup();
    await db.drop();
  });

  it('opens quiz with zero LithosAI calls, withholds answer keys & rationales until graded, persists answers across reloads, and cleanly resets on retake', async () => {
    let lithosCalls = 0;
    setLithosAdapter({
      fetch: async () => {
        lithosCalls += 1;
        throw new Error('LithosAI MUST NOT be called during Lesson Quiz');
      },
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(QUIZ_TEST_CHUNKS, { namespace: 'ns-t63-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t63_lifecycle',
      email: 'lifecycle@example.com',
    });

    // 1. Open Lesson 1.1.1 -> returns quizQuestions metadata (step mappings) + nextStep (Lesson 1.1.2), zero secrets!
    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(openRes.status).toBe(200);
    const opened = (await openRes.json()) as SessionStateResponse;
    assertNoQuizSecretsBeforeGrading(opened, 'initial session open');

    expect(opened.lessonView).toBe('step');
    expect(opened.quizQuestionIndex).toBe(0);
    expect(opened.quizQuestions).toHaveLength(3);
    expect(opened.quizQuestions?.map((q) => [q.assetId, q.coversBeatIndex])).toEqual([
      ['asset_d1_t1_l1_quiz_1', 1],
      ['asset_d1_t1_l1_quiz_2', 2],
      ['asset_d1_t1_l1_quiz_3', 0],
    ]);
    expect(opened.quizQuestions?.[0].coversStepTitle).toBe('One field says what to do next');
    expect(opened.quizQuestions?.[1].coversStepTitle).toBe('Match every answer to its request');
    expect(opened.topicId).toBe('topic-1-1');
    expect(opened.topicTitle).toBe('How agent loops work');
    expect(opened.lessonPositionInTopic).toBe(1);
    expect(opened.topicLessonCount).toBe(2);
    expect(opened.nextStep).toMatchObject({
      kind: 'next_lesson',
      href: '/lessons/topic-1-1-lesson-2',
      label: 'Next lesson',
      lessonId: 'topic-1-1-lesson-2',
    });
    expect(opened.nextStep?.title).toBeTruthy();
    expect(opened.nextStep?.title).not.toMatch(/^Next lesson:/);
    expect(lithosCalls).toBe(0);

    // 2. Start quiz -> opens 3 ConceptCheck surfaces with zero secrets & zero model calls
    const startQuizRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: opened.sessionId, action: 'start_quiz' }),
      })
    );
    expect(startQuizRes.status).toBe(200);
    const startedQuiz = (await startQuizRes.json()) as {
      ok: boolean;
      lessonView: string;
      quizQuestionIndex: number;
      surfaces: SessionStateResponse['surfaces'];
    };
    assertNoQuizSecretsBeforeGrading(startedQuiz, 'start_quiz response');
    expect(startedQuiz.lessonView).toBe('quiz');
    expect(startedQuiz.quizQuestionIndex).toBe(0);
    expect(startedQuiz.surfaces.some((s) => s.surfaceId === Q1_SURFACE_ID)).toBe(true);
    expect(startedQuiz.surfaces.some((s) => s.surfaceId === Q2_SURFACE_ID)).toBe(true);
    expect(startedQuiz.surfaces.some((s) => s.surfaceId === Q3_SURFACE_ID)).toBe(true);
    expect(lithosCalls).toBe(0);

    // 3. Submit WRONG answer to Q1 via existing ConceptCheck RPC
    const q1RpcRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          surfaceId: Q1_SURFACE_ID,
          submissionId: 'sub_q1_wrong',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: Q1_WRONG },
        }),
      })
    );
    expect(q1RpcRes.status).toBe(200);
    const q1Rpc = (await q1RpcRes.json()) as { result: ConceptCheckGradingResult };
    expect(q1Rpc.result.isCorrect).toBe(false);
    expect(q1Rpc.result.correctOptionId).toBe(Q1_CORRECT);
    expect(q1Rpc.result.excludedFromMastery).toBe(true);
    expect(Object.keys(q1Rpc.result.perOptionRationales ?? {})).toHaveLength(4);
    expect(lithosCalls).toBe(0);

    // 4. Reload mid-quiz -> Q1 grading survives reload, while Q2 & Q3 secrets STILL never leak!
    const reloadMidRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reloadMidRes.status).toBe(200);
    const reloadedMid = (await reloadMidRes.json()) as SessionStateResponse;
    expect(reloadedMid.lessonView).toBe('quiz');
    expect(reloadedMid.quizQuestionIndex).toBe(0);
    const q1Surface = reloadedMid.surfaces.find((s) => s.surfaceId === Q1_SURFACE_ID);
    const q2Surface = reloadedMid.surfaces.find((s) => s.surfaceId === Q2_SURFACE_ID);
    const q3Surface = reloadedMid.surfaces.find((s) => s.surfaceId === Q3_SURFACE_ID);
    expect((q1Surface?.state?.grading as ConceptCheckGradingResult | undefined)?.isCorrect).toBe(
      false
    );
    expect(q2Surface?.state?.grading).toBeNull();
    expect(q3Surface?.state?.grading).toBeNull();
    assertNoQuizSecretsBeforeGrading([q2Surface, q3Surface], 'ungraded Q2 & Q3 on reload');

    // 5. Attempting complete_lesson before answering all 3 questions -> rejected (400 QUIZ_INCOMPLETE)
    const prematureFinishRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: opened.sessionId, action: 'complete_lesson' }),
      })
    );
    expect(prematureFinishRes.status).toBe(400);
    const prematureErr = (await prematureFinishRes.json()) as { code?: string };
    expect(prematureErr.code).toBe('QUIZ_INCOMPLETE');

    // 6. Move to Q2, answer right, move to Q3, answer right, finish quiz!
    const toQ2 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          action: 'go_to_quiz_question',
          questionIndex: 1,
        }),
      })
    );
    expect(toQ2.status).toBe(200);

    await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          surfaceId: Q2_SURFACE_ID,
          submissionId: 'sub_q2_right',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: Q2_CORRECT },
        }),
      })
    );

    const toQ3 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          action: 'go_to_quiz_question',
          questionIndex: 2,
        }),
      })
    );
    expect(toQ3.status).toBe(200);

    await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          surfaceId: Q3_SURFACE_ID,
          submissionId: 'sub_q3_right',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: Q3_CORRECT },
        }),
      })
    );

    const finishRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: opened.sessionId, action: 'complete_lesson' }),
      })
    );
    expect(finishRes.status).toBe(200);
    const finished = (await finishRes.json()) as {
      progress: { status: string; completedAt: string | null };
      lessonView: string;
    };
    expect(finished.progress.status).toBe('completed');
    expect(finished.progress.completedAt).toBeTruthy();
    expect(finished.lessonView).toBe('complete');
    expect(lithosCalls).toBe(0);

    // 7. Retake quiz -> resets all 3 quiz surfaces to fresh ungraded state, keeps lesson completed, survives reload
    const retakeRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: opened.sessionId, action: 'retake_quiz' }),
      })
    );
    expect(retakeRes.status).toBe(200);
    const retaken = (await retakeRes.json()) as {
      progress: { status: string };
      lessonView: string;
      quizQuestionIndex: number;
      surfaces: SessionStateResponse['surfaces'];
    };
    assertNoQuizSecretsBeforeGrading(retaken, 'retake_quiz response');
    expect(retaken.progress.status).toBe('completed');
    expect(retaken.lessonView).toBe('quiz');
    expect(retaken.quizQuestionIndex).toBe(0);
    for (const qSid of [Q1_SURFACE_ID, Q2_SURFACE_ID, Q3_SURFACE_ID]) {
      const s = retaken.surfaces.find((x) => x.surfaceId === qSid);
      expect(s).toBeDefined();
      expect(s?.revision).toBe(3);
      expect(s?.state?.grading).toBeNull();
      expect(s?.state?.selectedOptionId).toBeNull();
    }

    // Confirm fresh Q1 submission works cleanly after retake
    const retakeQ1Res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          surfaceId: Q1_SURFACE_ID,
          submissionId: 'sub_q1_retake_right',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: Q1_CORRECT },
        }),
      })
    );
    expect(retakeQ1Res.status).toBe(200);
    const retakeQ1 = (await retakeQ1Res.json()) as { result: ConceptCheckGradingResult };
    expect(retakeQ1.result.isCorrect).toBe(true);
    expect(lithosCalls).toBe(0);
  });

  it('completes the Lesson at any score (0/3, 1/3, 2/3, 3/3) and never changes Mastery or review suggestions', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(QUIZ_TEST_CHUNKS, { namespace: 'ns-t63-v1' }));
    const pool = await getDbPool();

    const scoreCases = [
      { label: '0/3', answers: [Q1_WRONG, Q2_WRONG, Q3_WRONG], expectedCorrect: 0 },
      { label: '1/3', answers: [Q1_CORRECT, Q2_WRONG, Q3_WRONG], expectedCorrect: 1 },
      { label: '2/3', answers: [Q1_CORRECT, Q2_CORRECT, Q3_WRONG], expectedCorrect: 2 },
      { label: '3/3', answers: [Q1_CORRECT, Q2_CORRECT, Q3_CORRECT], expectedCorrect: 3 },
    ];

    for (const sc of scoreCases) {
      const token = mintTestSessionToken({
        workosUserId: `wos_t63_score_${sc.expectedCorrect}`,
        email: `score${sc.expectedCorrect}@example.com`,
      });

      const openRes = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
          headers: { Cookie: cookieHeader(token) },
        })
      );
      expect(openRes.status).toBe(200);
      const opened = (await openRes.json()) as SessionStateResponse;

      // Seed an open review flag on Task Statement 1.1 for the 0/3 and 3/3 learners to prove zero interference
      if (sc.expectedCorrect === 0 || sc.expectedCorrect === 3) {
        await pool.query(
          `INSERT INTO attempts (
             id, learner_id, form_id, form_kind, topic_id,
             pinned_content_release_id, pinned_corpus_namespace, status, started_at, submitted_at
           ) VALUES ($1, $2, 'mock-1-fixture', 'mock_exam', NULL, 'rel-t63-v1', 'ns-t63-v1', 'submitted', now(), now())`,
          [`att_seed_${sc.expectedCorrect}`, opened.learnerId]
        );
        await pool.query(
          `INSERT INTO review_flags (
             learner_id, task_statement_id, topic_id, domain_id, status,
             last_correct, last_total, last_accuracy_pct,
             source_attempt_id, source_stable_form_id, raised_at, updated_at
           ) VALUES ($1, '1.1', 'topic-1-1', 'd1', 'open', 1, 3, 33.33, $2, 'mock-1-fixture', now(), now())`,
          [opened.learnerId, `att_seed_${sc.expectedCorrect}`]
        );
      }

      const masteryBefore = await computeLearnerMastery(pool, opened.learnerId, {
        contentReleaseId: 'rel-t63-v1',
      });
      const flagsBefore = await getOpenReviewFlagsForLearner(pool, opened.learnerId);

      // Start quiz & answer all 3 questions
      await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({ sessionId: opened.sessionId, action: 'start_quiz' }),
        })
      );

      const surfaceIds = [Q1_SURFACE_ID, Q2_SURFACE_ID, Q3_SURFACE_ID];
      let actualCorrect = 0;
      for (let i = 0; i < 3; i++) {
        const res = await rpcPost(
          new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: APP_ORIGIN,
              Cookie: cookieHeader(token),
            },
            body: JSON.stringify({
              sessionId: opened.sessionId,
              surfaceId: surfaceIds[i],
              submissionId: `sub_sc_${sc.expectedCorrect}_q${i}`,
              fn: 'checkConceptAnswer',
              args: { selectedOptionId: sc.answers[i] },
            }),
          })
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as { result: ConceptCheckGradingResult };
        if (body.result.isCorrect) actualCorrect += 1;
      }
      expect(actualCorrect).toBe(sc.expectedCorrect);

      const finishRes = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({ sessionId: opened.sessionId, action: 'complete_lesson' }),
        })
      );
      expect(finishRes.status).toBe(200);
      const finished = (await finishRes.json()) as {
        progress: { status: string; completedAt: string | null };
        lessonView: string;
      };
      expect(finished.progress.status, `Score ${sc.label} must complete Lesson`).toBe('completed');
      expect(finished.lessonView).toBe('complete');

      const masteryAfter = await computeLearnerMastery(pool, opened.learnerId, {
        contentReleaseId: 'rel-t63-v1',
      });
      const flagsAfter = await getOpenReviewFlagsForLearner(pool, opened.learnerId);
      expect(masteryAfter).toEqual(masteryBefore);
      expect(flagsAfter).toEqual(flagsBefore);
    }
  });

  it('resolves the Topic Test after the last Lesson in a Topic and completes Lesson 1.1.2 via its 3-question quiz', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(QUIZ_TEST_CHUNKS, { namespace: 'ns-t63-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t63_last_in_topic',
      email: 'lastintopic@example.com',
    });

    // Lesson 1.1.2 is the last Lesson in topic-1-1 with 3 quiz questions -> nextStep is tt-1-1-end
    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-2`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(openRes.status).toBe(200);
    const opened = (await openRes.json()) as SessionStateResponse;
    expect(opened.topicId).toBe('topic-1-1');
    expect(opened.topicTitle).toBe('How agent loops work');
    expect(opened.lessonPositionInTopic).toBe(2);
    expect(opened.topicLessonCount).toBe(2);
    expect(opened.quizQuestions).toHaveLength(3);
    expect(opened.nextStep).toMatchObject({
      kind: 'topic_test',
      href: '/topics/topic-1-1/tests/tt-1-1-end',
      formId: 'tt-1-1-end',
    });

    // Attempting complete_lesson before answering the 3 quiz questions -> 400 QUIZ_INCOMPLETE
    const earlyComplete = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: opened.sessionId, action: 'complete_lesson' }),
      })
    );
    expect(earlyComplete.status).toBe(400);
    expect(((await earlyComplete.json()) as { code?: string }).code).toBe('QUIZ_INCOMPLETE');

    // Start quiz and answer all 3 quiz questions
    const startQuizRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: opened.sessionId, action: 'start_quiz' }),
      })
    );
    expect(startQuizRes.status).toBe(200);

    const quizAnswers = [
      { surfaceId: opened.quizQuestions![0].surfaceId, optionId: 'opt_b7k3m9p4' },
      { surfaceId: opened.quizQuestions![1].surfaceId, optionId: 'opt_j3v7p6m2' },
      { surfaceId: opened.quizQuestions![2].surfaceId, optionId: 'opt_p9t3g7d2' },
    ];
    for (let i = 0; i < quizAnswers.length; i++) {
      const rpcRes = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId: opened.sessionId,
            surfaceId: quizAnswers[i].surfaceId,
            submissionId: `sub_t63_l112_q${i + 1}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: quizAnswers[i].optionId },
          }),
        })
      );
      expect(rpcRes.status).toBe(200);
    }

    const completeRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: opened.sessionId, action: 'complete_lesson' }),
      })
    );
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as {
      progress: { status: string };
      lessonView: string;
    };
    expect(completed.progress.status).toBe('completed');
    expect(completed.lessonView).toBe('complete');

    const reloadedRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-2`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const reloaded = (await reloadedRes.json()) as SessionStateResponse;
    expect(reloaded.lessonView).toBe('complete');
    expect(reloaded.quizQuestions).toHaveLength(3);
    expect(reloaded.nextStep?.href).toBe('/topics/topic-1-1/tests/tt-1-1-end');
  });

  it('keeps complete_lesson and retake_quiz atomic under concurrency, aborts partial retake non-destructively, preserves lessonView on stale advance_beat, and returns pinnedContentReleaseId (mastery-grading-F3 / multi-tab-races-F3 / release-migration-F7)', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(QUIZ_TEST_CHUNKS, { namespace: 'ns-t63-v1' }));
    const pool = await getDbPool();
    const token = mintTestSessionToken({
      workosUserId: 'wos_t63_atomic_quiz',
      email: 'atomic-quiz@example.com',
    });

    const opened = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
          headers: { Cookie: cookieHeader(token) },
        })
      )
    ).json()) as SessionStateResponse;

    const startQuizRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: opened.sessionId, action: 'start_quiz' }),
      })
    );
    expect(startQuizRes.status).toBe(200);
    const startQuizBody = (await startQuizRes.json()) as {
      pinnedContentReleaseId?: string;
      lessonView: string;
    };
    expect(startQuizBody.pinnedContentReleaseId).toBe('rel-t63-v1');
    expect(startQuizBody.lessonView).toBe('quiz');

    // Stale advance_beat while already in lessonView = 'quiz' MUST NOT regress lessonView back to 'step'
    const staleAdvRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: opened.sessionId, action: 'advance_beat', beatIndex: 0 }),
      })
    );
    expect(staleAdvRes.status).toBe(200);
    const staleAdvBody = (await staleAdvRes.json()) as { lessonView: string };
    expect(staleAdvBody.lessonView).toBe('quiz');

    // Grade all 3 quiz questions
    const answers = [
      { surfaceId: Q1_SURFACE_ID, optionId: Q1_CORRECT },
      { surfaceId: Q2_SURFACE_ID, optionId: Q2_CORRECT },
      { surfaceId: Q3_SURFACE_ID, optionId: Q3_CORRECT },
    ];
    for (let i = 0; i < 3; i += 1) {
      const r = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId: opened.sessionId,
            surfaceId: answers[i].surfaceId,
            submissionId: `sub_atomic_${i}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: answers[i].optionId },
          }),
        })
      );
      expect(r.status).toBe(200);
    }

    // 1. Non-destructive partial compile failure on retake_quiz:
    //    Temporarily hide 1 of 3 quiz assets and verify ALL 3 existing graded surfaces stay intact!
    const removedAsset = await pool.query<{
      content_release_id: string;
      lesson_id: string;
      asset_id: string;
      widget_kind: string;
      title: string;
      asset_json: unknown;
      content_sha256: string;
      display_order: number;
    }>(
      `DELETE FROM lesson_assets
        WHERE content_release_id = 'rel-t63-v1'
          AND lesson_id = 'topic-1-1-lesson-1'
          AND asset_id = 'asset_d1_t1_l1_quiz_3'
       RETURNING content_release_id, lesson_id, asset_id, widget_kind, title, asset_json, content_sha256, display_order`
    );
    try {
      const failedRetake = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({ sessionId: opened.sessionId, action: 'retake_quiz' }),
        })
      );
      expect(failedRetake.status).toBe(200);
      const failedRetakeBody = (await failedRetake.json()) as {
        surfaces: Array<{ surfaceId: string; state?: Record<string, unknown> }>;
        widgetErrors?: Array<{ assetId: string }>;
      };
      expect(failedRetakeBody.widgetErrors?.length).toBeGreaterThanOrEqual(1);
      // All 3 previously graded surfaces MUST still exist and remain graded!
      for (const sid of [Q1_SURFACE_ID, Q2_SURFACE_ID, Q3_SURFACE_ID]) {
        const s = failedRetakeBody.surfaces.find((row) => row.surfaceId === sid);
        expect(s).toBeTruthy();
        expect(s?.state?.grading).toBeTruthy();
      }
    } finally {
      const r = removedAsset.rows[0];
      if (r) {
        await pool.query(
          `INSERT INTO lesson_assets (
             content_release_id, lesson_id, asset_id, widget_kind, title, asset_json, content_sha256, display_order
           ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
          [
            r.content_release_id,
            r.lesson_id,
            r.asset_id,
            r.widget_kind,
            r.title,
            JSON.stringify(r.asset_json),
            r.content_sha256,
            r.display_order,
          ]
        );
      }
    }

    // 2. Race concurrent retake_quiz and complete_lesson across 3 rounds:
    //    NEVER end in { lessonView: 'complete', gradedQuizCount < 3 }!
    for (let round = 0; round < 3; round += 1) {
      // Ensure all 3 are graded before racing
      const checkSess = (await (
        await sessionGet(
          new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
            headers: { Cookie: cookieHeader(token) },
          })
        )
      ).json()) as SessionStateResponse;
      for (let i = 0; i < 3; i += 1) {
        const s = checkSess.surfaces.find((x) => x.surfaceId === answers[i].surfaceId);
        if (!s?.state?.grading) {
          const g = await rpcPost(
            new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Origin: APP_ORIGIN,
                Cookie: cookieHeader(token),
              },
              body: JSON.stringify({
                sessionId: opened.sessionId,
                surfaceId: answers[i].surfaceId,
                submissionId: `sub_race_r${round}_q${i}`,
                fn: 'checkConceptAnswer',
                args: { selectedOptionId: answers[i].optionId },
              }),
            })
          );
          expect(g.status).toBe(200);
        }
      }

      const [retakeRes, completeRes] = await Promise.all([
        progressPost(
          new Request(`${APP_ORIGIN}/api/lesson/progress`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: APP_ORIGIN,
              Cookie: cookieHeader(token),
            },
            body: JSON.stringify({ sessionId: opened.sessionId, action: 'retake_quiz' }),
          })
        ),
        progressPost(
          new Request(`${APP_ORIGIN}/api/lesson/progress`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: APP_ORIGIN,
              Cookie: cookieHeader(token),
            },
            body: JSON.stringify({ sessionId: opened.sessionId, action: 'complete_lesson' }),
          })
        ),
      ]);

      expect(retakeRes.status).toBe(200);
      expect([200, 400]).toContain(completeRes.status);

      const postRace = (await (
        await sessionGet(
          new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
            headers: { Cookie: cookieHeader(token) },
          })
        )
      ).json()) as SessionStateResponse;
      const gradedAfter = [Q1_SURFACE_ID, Q2_SURFACE_ID, Q3_SURFACE_ID].filter((sid) =>
        Boolean(postRace.surfaces.find((x) => x.surfaceId === sid)?.state?.grading)
      ).length;
      if (postRace.lessonView === 'complete') {
        expect(gradedAfter).toBe(3);
      }
    }
  });
});
