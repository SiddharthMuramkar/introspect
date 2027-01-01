import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { makeInlineSurfaceId, makeStageSurfaceId } from '@/lib/a2ui/surface-ids';
import {
  buildTaskStatementDomainMap,
  getDefaultCcarFContract,
  getExamContract,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { examOfId, normalizeExamCode } from '@/lib/content/exam-registry';
import { computeCanonicalSha256 } from '@/lib/content/hash';
import {
  ContentValidationError,
  loadContentRelease,
  type LoadedContentRelease,
} from '@/lib/content/loader';
import {
  SECTION_17_EXCLUSION_PATTERNS,
  scanSection17Exclusions,
} from '@/lib/content/qa/section17-scanner';
import {
  runDraftPrQaOnLoadedRelease,
  runGuideDifferencesAndExamWordsQaCheck,
  validateContentRelease,
} from '@/lib/content/qa/validator';
import {
  DISTRACTOR_FLAW_TYPES,
  GuideDifferenceEntrySchema,
  RequestLabAssetSchema,
  SyllabusSchema,
  TaskStatementIdSchema,
  WhatIfLabAssetSchema,
  WidgetAssetSchema,
  normalizeGuideDifferenceDomainId,
  validateEntityIdForExam,
  validateWidgetSurfaceKeyLength,
  type ConceptCheckAssetDocument,
} from '@/lib/content/schemas';
import {
  OUT_OF_SCOPE_SUBTREE_RULES,
  detectOutOfScopeSubtree,
  isAllowedOfficialUrl,
} from '@/lib/lesson/official-urls';
import { compileAuthoredWidgetAsset } from '@/lib/lesson/step-widgets';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEMO_F_FIXTURE_DIR = path.join(REPO_ROOT, 'tests/fixtures/demo-f');
const PUBLIC_CONTENT_DIR = path.join(REPO_ROOT, 'content');

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function withNodeEnv<T>(
  value: string | undefined,
  fn: () => T | Promise<T>
): Promise<T> {
  const env = process.env as Record<string, string | undefined>;
  const prev = env.NODE_ENV;
  if (value === undefined) {
    delete env.NODE_ENV;
  } else {
    env.NODE_ENV = value;
  }
  try {
    return await fn();
  } finally {
    if (prev === undefined) {
      delete env.NODE_ENV;
    } else {
      env.NODE_ENV = prev;
    }
  }
}

async function writeYaml(filePath: string, data: unknown): Promise<void> {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  await fsPromises.writeFile(filePath, stringifyYaml(data), 'utf8');
}

function makeMinimalConceptCheck(
  overrides: Partial<ConceptCheckAssetDocument> & {
    asset_id: string;
    lesson_id: string;
    task_statement_ids: string[];
  }
): Record<string, unknown> {
  return {
    asset_id: overrides.asset_id,
    lesson_id: overrides.lesson_id,
    widget_kind: 'concept_check',
    title: overrides.title ?? 'Quick Check Title',
    task_statement_ids: overrides.task_statement_ids,
    source_refs: overrides.source_refs ?? [
      { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
    ],
    check_id: overrides.check_id ?? 'chk_sample_01',
    check_kind: overrides.check_kind ?? 'single_choice',
    ...(overrides.covers_beat_id ? { covers_beat_id: overrides.covers_beat_id } : {}),
    prompt_markdown:
      overrides.prompt_markdown ??
      'Which approach keeps tool errors structured when a downstream lookup fails?',
    options: overrides.options ?? [
      { option_id: 'opt_k7m2p9x4', label: 'Return a structured tool_result with is_error set to true.' },
      { option_id: 'opt_r3v8n5q1', label: 'Return an empty string and ignore the failure.' },
      { option_id: 'opt_w9c4j2t6', label: 'Drop the conversation history and restart.' },
      { option_id: 'opt_b6f1z8h3', label: 'Append an unformatted stack trace into the system prompt.' },
    ],
    server_only: overrides.server_only ?? {
      correct_option_ids: ['opt_k7m2p9x4'],
      per_option_rationales: {
        opt_k7m2p9x4: 'Structured tool_result payloads with is_error true tell the model what failed.',
        opt_r3v8n5q1: 'Empty strings hide errors and leave the caller guessing why data is missing.',
        opt_w9c4j2t6: 'Dropping the whole conversation discards useful context unnecessarily.',
        opt_b6f1z8h3: 'System prompts hold steady instructions rather than runtime tool error traces.',
      },
      explanation_summary:
        'Return structured tool_result blocks with is_error true so callers can recover cleanly.',
      grading_source_refs: [
        { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
      ],
    },
  };
}

/**
 * Builds a complete public-only subset release directory for any registered prefixed exam
 * (`ccdv-f`, `ccar-p`, `ccdv-p`, or test-only `demo-f`), with customizable prose, source_refs,
 * and out_of_scope_rules.
 */
async function createPrefixedSubsetReleaseDir(params: {
  examCodeRaw: string;
  prefixStem: 'ccdvf' | 'ccarp' | 'ccdvp' | 'demof';
  domainCount: 7 | 8;
  lessonSummary?: string;
  extraCoreSourceRefs?: Array<{ ref_type: 'doc_slug' | 'section_key'; ref_value: string }>;
  outOfScopeRules?: Array<{
    rule_id: string;
    title: string;
    section_ref: string;
    description: string;
    redirect_concept: string;
    keywords: string[];
  }>;
  checkedFacts?: Array<{
    id: string;
    wrong_belief: string;
    fact: string;
    sources: string[];
    official_url?: string;
    steps: string[];
  }>;
}): Promise<string> {
  const dir = await makeTempDir(`introspect-${params.prefixStem}-`);
  const p = params.prefixStem;
  const weights =
    params.domainCount === 7 ? [15, 15, 14, 14, 14, 14, 14] : [14, 12, 14, 12, 12, 12, 12, 12];

  const exam_domains = weights.map((w, idx) => ({
    domain_id: `${p}-d${idx + 1}`,
    title: `Domain ${idx + 1}`,
    weight_percent: w,
    display_order: idx + 1,
  }));
  const task_statements = weights.map((_, idx) => ({
    task_statement_id: `${p}-ts-${idx + 1}`,
    domain_id: `${p}-d${idx + 1}`,
    title: `Objective ${idx + 1} for ${params.examCodeRaw}`,
    learner_label: `Plain skill summary for objective ${idx + 1}`,
    description: `Detailed competency statement ${idx + 1}.`,
    exam_guide_version: '1.0',
    display_order: idx + 1,
  }));
  const topics = weights.map((_, idx) => ({
    topic_id: `${p}-topic-${idx + 1}`,
    domain_id: `${p}-d${idx + 1}`,
    title: `Topic ${idx + 1}`,
    summary: `Covers objective ${idx + 1}.`,
    task_statement_ids: [`${p}-ts-${idx + 1}`],
    display_order: idx + 1,
  }));
  const topic_study_order = [
    topics[0].topic_id,
    topics[topics.length - 1].topic_id,
    ...topics.slice(1, -1).map((t) => t.topic_id),
  ];

  const lessonId = `${p}-lesson-core-1`;
  const diagramAssetId = `${p}_core_diagram`;
  const checkAssetId = `${p}_core_check`;
  const quiz1Id = `${p}_quiz_01`;
  const quiz2Id = `${p}_quiz_02`;
  const quiz3Id = `${p}_quiz_03`;

  await writeYaml(path.join(dir, 'release-manifest.yaml'), {
    schema_version: 1,
    version_label: `${p}-subset-v1`,
    pinecone_namespace: `${p}-ns-v1`,
    syllabus: 'syllabus.yaml',
    lessons: [`lessons/${lessonId}.yaml`],
    widget_assets: [
      `assets/${diagramAssetId}.yaml`,
      `assets/${checkAssetId}.yaml`,
      `assets/${quiz1Id}.yaml`,
      `assets/${quiz2Id}.yaml`,
      `assets/${quiz3Id}.yaml`,
    ],
    topic_tests: [],
    mock_exams: [],
    approvals: 'approvals.yaml',
  });

  await writeYaml(path.join(dir, 'syllabus.yaml'), {
    syllabus_scope: 'subset',
    course_id: `${p}-course-v1.0`,
    title: `${params.examCodeRaw} Subset Course`,
    exam_code: params.examCodeRaw,
    exam_guide_version: '1.0',
    summary: `Subset syllabus for ${params.examCodeRaw}.`,
    exam_domains,
    task_statements,
    topics,
    topic_study_order,
    out_of_scope_rules: params.outOfScopeRules ?? [],
  });

  const coreSourceRefs = [
    { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
    ...(params.extraCoreSourceRefs ?? []).map((r) => ({
      ...r,
      scope_constraint: 'standard',
    })),
  ];

  await writeYaml(path.join(dir, `lessons/${lessonId}.yaml`), {
    lesson_id: lessonId,
    topic_id: `${p}-topic-1`,
    title: `${params.examCodeRaw} Core Workflow Lesson`,
    learner_title: 'Build reliable API calls',
    slug: `${p}-lesson-core-1`,
    display_order: 1,
    is_lab: false,
    learning_goal: 'Apply clean request structure and inspect runtime responses safely.',
    summary:
      params.lessonSummary ??
      'Walk through core API structure and check understanding with a quick check.',
    task_statement_ids: [`${p}-ts-1`],
    v1_2_flags: [],
    core_source_refs: coreSourceRefs,
    out_of_scope_guardrails: [],
    teaching_beats: [
      {
        beat_id: 'step_overview',
        title: 'Inspect request layout',
        target_concept: 'Top-level parameters stay separate from conversation turns.',
        exam_traps: ['Mixing steady guidance into user turns.'],
        check_goal: 'Identify required request fields.',
        asset_ids: [diagramAssetId],
        learner: {
          title: 'Inspect the request layout',
          explain: 'Keep steady policy text in system and put each turn in messages.',
          try_it: 'Trace each block in the diagram from request body down to content.',
          opener: 'Look at the diagram on screen. Which fields sit at the top level?',
          starters: [
            'Why is system kept outside messages?',
            'What fields are required on every call?',
            'How are content blocks organized?',
          ],
        },
      },
      {
        beat_id: 'step_check',
        title: 'Verify request fields',
        target_concept: 'Required fields must be present before sending a call.',
        exam_traps: ['Omitting max_tokens on short prompts.'],
        check_goal: 'Select the valid request setup.',
        asset_ids: [checkAssetId],
        learner: {
          title: 'Check your understanding',
          explain: 'Verify which request structure is accepted by the endpoint.',
          try_it: 'Select the best answer in the quick check below.',
          opener: 'Try the quick check below to confirm the request layout.',
          starters: [
            'Why does max_tokens always need a number?',
            'Can system appear as a message role?',
            'What happens when a required field is missing?',
          ],
        },
      },
    ],
    widget_asset_ids: [diagramAssetId, checkAssetId],
    quiz_asset_ids: [quiz1Id, quiz2Id, quiz3Id],
    ...(params.checkedFacts ? { checked_facts: params.checkedFacts } : {}),
  });

  await writeYaml(path.join(dir, `assets/${diagramAssetId}.yaml`), {
    asset_id: diagramAssetId,
    lesson_id: lessonId,
    widget_kind: 'architecture_diagram',
    title: 'Core Request Flow',
    task_statement_ids: [`${p}-ts-1`],
    source_refs: coreSourceRefs,
    layout: 'dag_lr',
    nodes: [
      { id: 'client_app', label: 'Client App', role: 'user' },
      { id: 'messages_api', label: 'Messages API', role: 'agent' },
    ],
    edges: [{ from: 'client_app', to: 'messages_api', label: 'Sends payload', kind: 'data' }],
  });

  await writeYaml(
    path.join(dir, `assets/${checkAssetId}.yaml`),
    makeMinimalConceptCheck({
      asset_id: checkAssetId,
      lesson_id: lessonId,
      task_statement_ids: [`${p}-ts-1`],
      check_id: 'chk_step_01',
      prompt_markdown: 'Where should steady application policy instructions be placed in a Messages API payload?',
    })
  );
  await writeYaml(
    path.join(dir, `assets/${quiz1Id}.yaml`),
    makeMinimalConceptCheck({
      asset_id: quiz1Id,
      lesson_id: lessonId,
      task_statement_ids: [`${p}-ts-1`],
      check_id: 'chk_quiz_01',
      covers_beat_id: 'step_overview',
      prompt_markdown: 'Which top-level integer parameter must accompany every Messages API call to cap output length?',
    })
  );
  await writeYaml(
    path.join(dir, `assets/${quiz2Id}.yaml`),
    makeMinimalConceptCheck({
      asset_id: quiz2Id,
      lesson_id: lessonId,
      task_statement_ids: [`${p}-ts-1`],
      check_id: 'chk_quiz_02',
      covers_beat_id: 'step_check',
      prompt_markdown: 'How should a failing tool execution report its error back inside a tool_result content block?',
    })
  );
  await writeYaml(
    path.join(dir, `assets/${quiz3Id}.yaml`),
    makeMinimalConceptCheck({
      asset_id: quiz3Id,
      lesson_id: lessonId,
      task_statement_ids: [`${p}-ts-1`],
      check_id: 'chk_quiz_03',
      covers_beat_id: 'step_overview',
      prompt_markdown: 'Why does separating steady instructions from user messages improve prompt clarity?',
    })
  );

  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsPromises.rm(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 1. Prefixed ID rules, exact placeholder regexes & 7-/8-area syllabus checks
// ============================================================================
describe('Prefixed ID rules, placeholder regexes & clash checks (#204)', () => {
  it('enforces exact ccar-f bare ID rules and rejects typos and reserved prefixes', async () => {
    expect(validateEntityIdForExam('domain', 'd1', 'ccar-f')).toBeNull();
    expect(validateEntityIdForExam('domain', 'd5', 'ccar-f')).toBeNull();
    expect(validateEntityIdForExam('domain', 'd0', 'ccar-f')).not.toBeNull();
    expect(validateEntityIdForExam('domain', 'd6', 'ccar-f')).not.toBeNull();
    expect(validateEntityIdForExam('domain', 'ccdvf-d1', 'ccar-f')).not.toBeNull();

    expect(validateEntityIdForExam('task_statement', '1.1', 'ccar-f')).toBeNull();
    expect(validateEntityIdForExam('task_statement', '5.9', 'ccar-f')).toBeNull();
    expect(validateEntityIdForExam('task_statement', '6.1', 'ccar-f')).not.toBeNull();
    expect(validateEntityIdForExam('task_statement', '1.0', 'ccar-f')).not.toBeNull();
    expect(validateEntityIdForExam('task_statement', '1.10', 'ccar-f')).not.toBeNull();
    expect(validateEntityIdForExam('task_statement', 'ccdvf-ts-1', 'ccar-f')).not.toBeNull();

    // Reserved prefixes are rejected on ccar-f even outside NODE_ENV === 'test'
    await withNodeEnv('production', () => {
      for (const prefix of [
        'ccdvf-',
        'ccdvf_',
        'ccarp-',
        'ccarp_',
        'ccdvp-',
        'ccdvp_',
        'demof-',
        'demof_',
      ]) {
        expect(validateEntityIdForExam('lesson', `${prefix}lesson-1`, 'ccar-f')).not.toBeNull();
        expect(validateEntityIdForExam('widget_asset', `${prefix}widget`, 'ccar-f')).not.toBeNull();
      }
    });

    // Existing bare ccar-f IDs pass untouched
    expect(validateEntityIdForExam('topic', 'topic-1-1', 'ccar-f')).toBeNull();
    expect(validateEntityIdForExam('lesson', 'topic-1-1-lesson-1', 'ccar-f')).toBeNull();
    expect(validateEntityIdForExam('topic_test', 'tt-1-1-end', 'ccar-f')).toBeNull();
    expect(validateEntityIdForExam('mock_exam', 'mock-exam-1', 'ccar-f')).toBeNull();
    expect(validateEntityIdForExam('widget_asset', 'asset_d1_t1_l1_next_message', 'ccar-f')).toBeNull();
  });

  it('enforces exact placeholder regexes for 7-area (ccar-p) and 8-area (ccdv-f, ccdv-p, demo-f) exams', () => {
    const cases: Array<['ccdv-f' | 'ccar-p' | 'ccdv-p' | 'demo-f', string]> = [
      ['ccdv-f', 'ccdvf'],
      ['ccar-p', 'ccarp'],
      ['ccdv-p', 'ccdvp'],
      ['demo-f', 'demof'],
    ];

    for (const [exam, p] of cases) {
      // Domains: <p>-d1 .. <p>-d8
      for (let d = 1; d <= 8; d++) {
        expect(validateEntityIdForExam('domain', `${p}-d${d}`, exam)).toBeNull();
      }
      expect(validateEntityIdForExam('domain', `${p}-d0`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('domain', `${p}-d9`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('domain', 'd1', exam)).not.toBeNull();

      // Hyphen <slug>: task_statement, topic, lesson, exam_word, guide_difference, scenario
      for (const kind of [
        'task_statement',
        'topic',
        'lesson',
        'exam_word',
        'guide_difference',
        'scenario',
      ] as const) {
        expect(validateEntityIdForExam(kind, `${p}-core-api-01`, exam)).toBeNull();
        expect(validateEntityIdForExam(kind, `${p}-a`, exam)).toBeNull();
        expect(validateEntityIdForExam(kind, `${p}-Bad-Case`, exam)).not.toBeNull();
        expect(validateEntityIdForExam(kind, `${p}-double--dash`, exam)).not.toBeNull();
        expect(validateEntityIdForExam(kind, `${p}-under_score`, exam)).not.toBeNull();
        expect(validateEntityIdForExam(kind, `${p}-`, exam)).not.toBeNull();
        expect(validateEntityIdForExam(kind, 'bare-slug', exam)).not.toBeNull();
      }

      // Topic Test: <p>-tt-<slug>
      expect(validateEntityIdForExam('topic_test', `${p}-tt-core-end`, exam)).toBeNull();
      expect(validateEntityIdForExam('topic_test', `${p}-core-end`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('topic_test', `${p}-tt-`, exam)).not.toBeNull();

      // Mock Exam: <p>-mock-<N> (N >= 1, no leading zeros)
      expect(validateEntityIdForExam('mock_exam', `${p}-mock-1`, exam)).toBeNull();
      expect(validateEntityIdForExam('mock_exam', `${p}-mock-12`, exam)).toBeNull();
      expect(validateEntityIdForExam('mock_exam', `${p}-mock-0`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('mock_exam', `${p}-mock-01`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('mock_exam', `${p}-mock-one`, exam)).not.toBeNull();

      // Graded question: <p>-q-<slug>-<NN> (<NN> = [0-9]{2,})
      expect(validateEntityIdForExam('item', `${p}-q-messages-01`, exam)).toBeNull();
      expect(validateEntityIdForExam('item', `${p}-q-messages-api-100`, exam)).toBeNull();
      expect(validateEntityIdForExam('item', `${p}-q-messages-1`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('item', `${p}-q-01`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('item', `${p}-q-messages-01-v2`, exam)).not.toBeNull();

      // Active question slot: <p>-slot-<slug>-<NN>
      expect(validateEntityIdForExam('slot', `${p}-slot-messages-01`, exam)).toBeNull();
      expect(validateEntityIdForExam('slot', `${p}-slot-api-70`, exam)).toBeNull();
      expect(validateEntityIdForExam('slot', `${p}-slot-messages-1`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('slot', `${p}-slot-01`, exam)).not.toBeNull();

      // Widget asset: <p>_<slug> (lowercase, digits, single underscores; NO hyphens)
      expect(validateEntityIdForExam('widget_asset', `${p}_request_lab_1`, exam)).toBeNull();
      expect(validateEntityIdForExam('widget_asset', `${p}-request-lab`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('widget_asset', `${p}_request-lab`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('widget_asset', `${p}_bad__slug`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('widget_asset', `${p}_BadCase`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('widget_asset', `${p}_`, exam)).not.toBeNull();
      expect(validateEntityIdForExam('widget_asset', 'bare_widget', exam)).not.toBeNull();
    }

    // Cross-exam clash check
    expect(validateEntityIdForExam('lesson', 'ccdvf-lesson-1', 'demo-f')).not.toBeNull();
    expect(validateEntityIdForExam('widget_asset', 'ccarp_widget', 'ccdv-f')).not.toBeNull();
    expect(examOfId('ccdvf-ts-1')).toBe('ccdv-f');
    expect(examOfId('demof_lab')).toBe('demo-f');
    expect(normalizeExamCode('  ccar-f-v1.2  ')).toBe('ccar-f');
  });

  it('rejects unknown exam_code and demof- prefixes outside NODE_ENV=test', async () => {
    const rawDemoSyllabus = parseYaml(
      await fsPromises.readFile(path.join(DEMO_F_FIXTURE_DIR, 'syllabus.yaml'), 'utf8')
    ) as Record<string, unknown>;

    // Unknown exam_code never falls back to ccar-f
    const unknownRes = SyllabusSchema.safeParse({
      ...rawDemoSyllabus,
      exam_code: 'UNKNOWN-X',
    });
    expect(unknownRes.success).toBe(false);

    // demo-f and demof- are rejected outside NODE_ENV === 'test'
    await withNodeEnv('production', () => {
      expect(SyllabusSchema.safeParse(rawDemoSyllabus).success).toBe(false);
      expect(TaskStatementIdSchema.safeParse('demof-ts-1').success).toBe(false);
      expect(() => normalizeGuideDifferenceDomainId('demof-d1')).toThrow();
    });
  });

  it('accepts full 7-area ccar-p and 8-area ccdv-f syllabuses without forcing 5 domains or 30 ccar-f objectives', () => {
    const makeFull = (examCode: string, p: string, count: 7 | 8) => {
      const weights = count === 7 ? [15, 15, 14, 14, 14, 14, 14] : [14, 12, 14, 12, 12, 12, 12, 12];
      return {
        syllabus_scope: 'full',
        course_id: `${p}-v1.0`,
        title: `${examCode} Full`,
        exam_code: examCode,
        exam_guide_version: '1.0',
        summary: 'Full syllabus test',
        exam_domains: weights.map((w, i) => ({
          domain_id: `${p}-d${i + 1}`,
          title: `Area ${i + 1}`,
          weight_percent: w,
          display_order: i + 1,
        })),
        task_statements: weights.map((_, i) => ({
          task_statement_id: `${p}-ts-${i + 1}`,
          domain_id: `${p}-d${i + 1}`,
          title: `Skill ${i + 1}`,
          learner_label: `Plain label ${i + 1}`,
          description: `Desc ${i + 1}`,
          exam_guide_version: '1.0',
          display_order: i + 1,
        })),
        topics: weights.map((_, i) => ({
          topic_id: `${p}-topic-${i + 1}`,
          domain_id: `${p}-d${i + 1}`,
          title: `Topic ${i + 1}`,
          summary: `Summary ${i + 1}`,
          task_statement_ids: [`${p}-ts-${i + 1}`],
          display_order: i + 1,
        })),
        out_of_scope_rules: [],
      };
    };

    expect(SyllabusSchema.safeParse(makeFull('CCAR-P', 'ccarp', 7)).success).toBe(true);
    expect(SyllabusSchema.safeParse(makeFull('CCDV-F', 'ccdvf', 8)).success).toBe(true);
  });
});

// ============================================================================
// 2. Schema extensions: topic_study_order, empty out_of_scope_rules, learner_label & byte-identical ccar-f hashes
// ============================================================================
describe('Syllabus schema extensions & zero-default hash preservation (#204)', () => {
  it('preserves ccar-f syllabus parsed shape with NO default topic_study_order or learner_label keys', async () => {
    const rawCcarF = parseYaml(
      await fsPromises.readFile(path.join(PUBLIC_CONTENT_DIR, 'syllabus.yaml'), 'utf8')
    ) as Record<string, unknown>;
    const parsed = SyllabusSchema.parse(rawCcarF);

    expect('topic_study_order' in parsed).toBe(false);
    expect(parsed.topic_study_order).toBeUndefined();
    for (const ts of parsed.task_statements) {
      expect('learner_label' in ts).toBe(false);
      expect(ts.learner_label).toBeUndefined();
    }

    // Also verify empty out_of_scope_rules is STILL rejected on ccar-f
    const emptyRulesCcarF = SyllabusSchema.safeParse({
      ...rawCcarF,
      out_of_scope_rules: [],
    });
    expect(emptyRulesCcarF.success).toBe(false);

    // Hash stays stable and deterministic
    const h1 = computeCanonicalSha256(parsed);
    const h2 = computeCanonicalSha256(SyllabusSchema.parse(rawCcarF));
    expect(h1).toBe(h2);
  });

  it('validates topic_study_order exhaustiveness (every topic_id listed once, no duplicates or unknowns)', async () => {
    const rawDemo = parseYaml(
      await fsPromises.readFile(path.join(DEMO_F_FIXTURE_DIR, 'syllabus.yaml'), 'utf8')
    ) as Record<string, unknown>;
    const order = rawDemo.topic_study_order as string[];

    expect(SyllabusSchema.safeParse(rawDemo).success).toBe(true);

    // Omitting topic_study_order is allowed (optional, no default)
    const { topic_study_order: _omitted, ...withoutOrder } = rawDemo;
    const parsedWithout = SyllabusSchema.parse(withoutOrder);
    expect('topic_study_order' in parsedWithout).toBe(false);

    // Missing one topic_id fails
    expect(
      SyllabusSchema.safeParse({ ...rawDemo, topic_study_order: order.slice(1) }).success
    ).toBe(false);

    // Duplicate topic_id fails
    expect(
      SyllabusSchema.safeParse({ ...rawDemo, topic_study_order: [...order, order[0]] }).success
    ).toBe(false);

    // Unknown topic_id fails
    expect(
      SyllabusSchema.safeParse({
        ...rawDemo,
        topic_study_order: [...order.slice(0, -1), 'demof-topic-unknown'],
      }).success
    ).toBe(false);
  });

  it('accepts a missing learner_label (the contract may carry it, #232) but rejects a blank or multi-line one', async () => {
    const rawDemo = parseYaml(
      await fsPromises.readFile(path.join(DEMO_F_FIXTURE_DIR, 'syllabus.yaml'), 'utf8')
    ) as { task_statements: Array<Record<string, unknown>> };

    // Missing learner_label parses: content QA then requires it on the contract or in the syllabus
    const missing = structuredClone(rawDemo);
    delete missing.task_statements[0].learner_label;
    expect(SyllabusSchema.safeParse(missing).success).toBe(true);

    // Whitespace-only fails
    const blank = structuredClone(rawDemo);
    blank.task_statements[0].learner_label = '   ';
    expect(SyllabusSchema.safeParse(blank).success).toBe(false);

    // Multiline fails (both \n and \r)
    const multilineLf = structuredClone(rawDemo);
    multilineLf.task_statements[0].learner_label = 'Line one\nLine two';
    expect(SyllabusSchema.safeParse(multilineLf).success).toBe(false);

    const multilineCr = structuredClone(rawDemo);
    multilineCr.task_statements[0].learner_label = 'Line one\rLine two';
    expect(SyllabusSchema.safeParse(multilineCr).success).toBe(false);
  });
});

// ============================================================================
// 3. Widened TaskStatementIdSchema on Request Lab, What-if Lab & Guide Differences
// ============================================================================
describe('Widened Task Statement IDs on Labs & Guide Differences (#204)', () => {
  it('parses both Request Lab and What-if Lab assets with prefixed task_statement_ids', async () => {
    // What-if Lab from demo-f fixture
    const rawWhatIf = parseYaml(
      await fsPromises.readFile(
        path.join(DEMO_F_FIXTURE_DIR, 'assets/demof_stop_choice_lab.yaml'),
        'utf8'
      )
    );
    const parsedWhatIf = WhatIfLabAssetSchema.parse(rawWhatIf);
    expect(parsedWhatIf.task_statement_ids).toEqual(['demof-ts-1']);

    // Request Lab (build form) with ccdvf- prefixed task_statement_ids
    const rawRequestLab = parseYaml(
      await fsPromises.readFile(
        path.join(PUBLIC_CONTENT_DIR, 'assets/domain-1/asset_d1_t1_l1_next_message.yaml'),
        'utf8'
      )
    ) as Record<string, unknown>;
    const parsedRequestLab = RequestLabAssetSchema.parse({
      ...rawRequestLab,
      asset_id: 'ccdvf_messages_build_lab',
      lesson_id: 'ccdvf-messages-lesson-1',
      task_statement_ids: ['ccdvf-api-requests'],
    });
    expect(parsedRequestLab.task_statement_ids).toEqual(['ccdvf-api-requests']);
    expect(WidgetAssetSchema.parse(parsedRequestLab).widget_kind).toBe('request_lab');

    // Distractor flaw types stay locked at the 6 canonical tags
    expect(DISTRACTOR_FLAW_TYPES).toHaveLength(6);
  });
});

// ============================================================================
// 4. 60-character widget key cap & release-wide surface-key collision rejection
// ============================================================================
describe('60-character widget surface-key cap & collision rejection (#204)', () => {
  it('keeps surface-key generation unchanged and rejects asset_ids whose stage_ or inline_ key exceeds 60 chars', () => {
    expect(makeStageSurfaceId('demof_lab')).toBe('stage_demof_lab');
    expect(makeInlineSurfaceId('demof_check')).toBe('inline_demof_check');

    // Exact boundary: 53-char asset_id -> stage_=59, inline_=60 (PASSES)
    const id53 = `demof_${'a'.repeat(47)}`;
    expect(id53.length).toBe(53);
    expect(`stage_${id53}`.length).toBe(59);
    expect(`inline_${id53}`.length).toBe(60);
    expect(validateWidgetSurfaceKeyLength(id53)).toBeNull();
    expect(
      WidgetAssetSchema.safeParse(
        makeMinimalConceptCheck({
          asset_id: id53,
          lesson_id: 'demof-core-requests-lesson-1',
          task_statement_ids: ['demof-ts-1'],
        })
      ).success
    ).toBe(true);

    // 54-char asset_id -> stage_=60, inline_=61 (REJECTED)
    const id54 = `demof_${'a'.repeat(48)}`;
    expect(id54.length).toBe(54);
    expect(`inline_${id54}`.length).toBe(61);
    expect(validateWidgetSurfaceKeyLength(id54)).not.toBeNull();
    expect(
      WidgetAssetSchema.safeParse(
        makeMinimalConceptCheck({
          asset_id: id54,
          lesson_id: 'demof-core-requests-lesson-1',
          task_statement_ids: ['demof-ts-1'],
        })
      ).success
    ).toBe(false);
  });

  it('rejects colliding widget surface keys across a release in both loader and validator', async () => {
    // Two distinct ccar-f asset_ids ('asset_same-key' and 'asset_same_key') collapse to identical
    // stage_asset_same_key / inline_asset_same_key surface IDs.
    const dir = await makeTempDir('introspect-collision-');
    const ccarFSyllabus = parseYaml(
      await fsPromises.readFile(path.join(PUBLIC_CONTENT_DIR, 'fixtures/milestone-1/syllabus.yaml'), 'utf8')
    );

    await writeYaml(path.join(dir, 'release-manifest.yaml'), {
      schema_version: 1,
      version_label: 'collision-test-v1',
      pinecone_namespace: 'collision-ns',
      syllabus: 'syllabus.yaml',
      lessons: ['lessons/topic-1-1-lesson-1.yaml'],
      widget_assets: [
        'assets/asset_same-key.yaml',
        'assets/asset_same_key.yaml',
        'assets/quiz_1.yaml',
        'assets/quiz_2.yaml',
        'assets/quiz_3.yaml',
      ],
      topic_tests: [],
      mock_exams: [],
      approvals: 'approvals.yaml',
    });
    await writeYaml(path.join(dir, 'syllabus.yaml'), ccarFSyllabus);

    const makeDiag = (assetId: string) => ({
      asset_id: assetId,
      lesson_id: 'topic-1-1-lesson-1',
      widget_kind: 'architecture_diagram',
      title: `Diagram ${assetId}`,
      task_statement_ids: ['1.1'],
      source_refs: [{ ref_type: 'doc_slug', ref_value: 'agent-sdk/overview', scope_constraint: 'standard' }],
      layout: 'dag_lr',
      nodes: [
        { id: 'n1', label: 'A', role: 'user' },
        { id: 'n2', label: 'B', role: 'agent' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: 'calls', kind: 'data' }],
    });
    await writeYaml(path.join(dir, 'assets/asset_same-key.yaml'), makeDiag('asset_same-key'));
    await writeYaml(path.join(dir, 'assets/asset_same_key.yaml'), makeDiag('asset_same_key'));
    for (const [idx, beat] of ['step_one', 'step_two', 'step_one'].entries()) {
      await writeYaml(
        path.join(dir, `assets/quiz_${idx + 1}.yaml`),
        makeMinimalConceptCheck({
          asset_id: `quiz_${idx + 1}`,
          lesson_id: 'topic-1-1-lesson-1',
          task_statement_ids: ['1.1'],
          check_id: `chk_q_${idx + 1}`,
          covers_beat_id: beat,
          prompt_markdown: `Distinct quiz question number ${idx + 1} checking agentic loop stop reasons cleanly?`,
        })
      );
    }

    await writeYaml(path.join(dir, 'lessons/topic-1-1-lesson-1.yaml'), {
      lesson_id: 'topic-1-1-lesson-1',
      topic_id: 'topic-1-1',
      title: 'Collision Test Lesson',
      slug: 'topic-1-1-lesson-1',
      display_order: 1,
      learning_goal: 'Verify widget surface-key collision rejection on load.',
      summary: 'Two widgets with distinct IDs that normalize to the same surface key must fail.',
      task_statement_ids: ['1.1'],
      core_source_refs: [{ ref_type: 'doc_slug', ref_value: 'agent-sdk/overview', scope_constraint: 'standard' }],
      teaching_beats: [
        {
          beat_id: 'step_one',
          title: 'Step one',
          target_concept: 'Concept one',
          check_goal: 'Goal one',
          asset_ids: ['asset_same-key'],
          learner: {
            title: 'Step one',
            explain: 'Explain one.',
            try_it: 'Try one.',
            opener: 'Open one.',
            starters: ['S1', 'S2', 'S3'],
          },
        },
        {
          beat_id: 'step_two',
          title: 'Step two',
          target_concept: 'Concept two',
          check_goal: 'Goal two',
          asset_ids: ['asset_same_key'],
          learner: {
            title: 'Step two',
            explain: 'Explain two.',
            try_it: 'Try two.',
            opener: 'Open two.',
            starters: ['S1', 'S2', 'S3'],
          },
        },
      ],
      widget_asset_ids: ['asset_same-key', 'asset_same_key'],
      quiz_asset_ids: ['quiz_1', 'quiz_2', 'quiz_3'],
    });

    await expect(
      loadContentRelease({ dir, publicOnly: true, requireApprovals: false })
    ).rejects.toThrow(/surface key collision/i);

    // Also test defense-in-depth collision check directly in runDraftPrQaOnLoadedRelease
    const loadedDemo = await loadContentRelease({
      dir: DEMO_F_FIXTURE_DIR,
      publicOnly: true,
      requireApprovals: false,
    });
    const mutated = structuredClone(loadedDemo);
    const clonedAsset = structuredClone(mutated.lessons[0].assets[0]);
    clonedAsset.asset.asset_id = `stage_${mutated.lessons[0].assets[0].asset.asset_id}`;
    mutated.lessons[0].assets.push(clonedAsset);
    const qaReport = runDraftPrQaOnLoadedRelease(mutated, { publicOnly: true });
    expect(qaReport.ok).toBe(false);
    expect(qaReport.blockers.some((b) => b.code === 'WIDGET_SURFACE_KEY_COLLISION')).toBe(true);
  });
});

// ============================================================================
// 5. Explicit area lookup (zero '1.1' / 'D1' / 'd1' fallbacks)
// ============================================================================
describe('Explicit area lookup without 1.1 / D1 / d1 fallbacks (#204)', () => {
  it('compileAuthoredWidgetAsset defaults to (ccar-f, 1.2) -> D1-D5, supports explicit non-ccar-f verbatim domains, and throws on missing/unknown IDs', () => {
    const ccarFAsset = WidgetAssetSchema.parse(
      makeMinimalConceptCheck({
        asset_id: 'asset_d3_check',
        lesson_id: 'topic-3-1-lesson-1',
        task_statement_ids: ['3.4'],
      })
    ) as ConceptCheckAssetDocument;

    // Omitted lookup defaults to ('ccar-f', '1.2') and emits 'D3'
    const compiledCcarF = compileAuthoredWidgetAsset({
      asset: ccarFAsset,
      sessionId: 'sess_test_1',
      citationIndices: [1],
    });
    const ccarFComp = (
      compiledCcarF.createSurfaceMessage.createSurface as {
        components: Array<{ examDomain: string; taskStatement: string }>;
      }
    ).components[0];
    expect(ccarFComp.examDomain).toBe('D3');
    expect(ccarFComp.taskStatement).toBe('3.4');

    // Explicit demo-f lookup (Map and plain Record) emits verbatim 'demof-d8'
    const demoFAsset = WidgetAssetSchema.parse(
      makeMinimalConceptCheck({
        asset_id: 'demof_guardrails_check',
        lesson_id: 'demof-core-requests-lesson-1',
        task_statement_ids: ['demof-ts-8'],
      })
    ) as ConceptCheckAssetDocument;
    const demoMap = buildTaskStatementDomainMap(getExamContract('demo-f', '1.0'));
    const compiledDemoMap = compileAuthoredWidgetAsset({
      asset: demoFAsset,
      sessionId: 'sess_test_2',
      citationIndices: [1],
      taskStatementToDomain: demoMap,
    });
    const demoComp = (
      compiledDemoMap.createSurfaceMessage.createSurface as {
        components: Array<{ examDomain: string; taskStatement: string }>;
      }
    ).components[0];
    expect(demoComp.examDomain).toBe('demof-d8');
    expect(demoComp.taskStatement).toBe('demof-ts-8');

    const compiledDemoRecord = compileAuthoredWidgetAsset({
      asset: demoFAsset,
      sessionId: 'sess_test_3',
      citationIndices: [1],
      taskStatementToDomain: { 'demof-ts-8': 'demof-d8' },
    });
    expect(
      (
        compiledDemoRecord.createSurfaceMessage.createSurface as {
          components: Array<{ examDomain: string }>;
        }
      ).components[0].examDomain
    ).toBe('demof-d8');

    // Omitted lookup rejects non-ccar-f ID (no 'D1' fallback!)
    expect(() =>
      compileAuthoredWidgetAsset({
        asset: demoFAsset,
        sessionId: 'sess_test_4',
        citationIndices: [1],
      })
    ).toThrow(/unknown task_statement_id/i);

    // Omitted lookup rejects '1.9' (not in canonical 30 ccar-f v1.2 objectives — no leading-digit fallback!)
    const unknownNumericAsset: ConceptCheckAssetDocument = {
      ...ccarFAsset,
      task_statement_ids: ['1.9'],
    };
    expect(() =>
      compileAuthoredWidgetAsset({
        asset: unknownNumericAsset,
        sessionId: 'sess_test_5',
        citationIndices: [1],
      })
    ).toThrow(/unknown task_statement_id/i);

    // Missing task_statement_id throws (no '1.1' fallback!)
    const missingTsAsset: ConceptCheckAssetDocument = {
      ...ccarFAsset,
      task_statement_ids: [],
    };
    expect(() =>
      compileAuthoredWidgetAsset({
        asset: missingTsAsset,
        sessionId: 'sess_test_6',
        citationIndices: [1],
      })
    ).toThrow(/missing a task_statement_id/i);

    // Explicit ccar-f contract map emits D1-D5 for all 30 canonical objectives
    const ccarFMap = buildTaskStatementDomainMap(getDefaultCcarFContract());
    expect(ccarFMap.size).toBe(30);
    const compiledD5 = compileAuthoredWidgetAsset({
      asset: { ...ccarFAsset, task_statement_ids: ['5.6'] },
      sessionId: 'sess_test_7',
      citationIndices: [1],
      taskStatementToDomain: ccarFMap,
    });
    expect(
      (
        compiledD5.createSurfaceMessage.createSurface as {
          components: Array<{ examDomain: string }>;
        }
      ).components[0].examDomain
    ).toBe('D5');
  });

  it('normalizeGuideDifferenceDomainId & guide-difference QA use explicit syllabus lookup with zero d1 fallback', async () => {
    expect(normalizeGuideDifferenceDomainId('d2')).toBe('d2');
    expect(normalizeGuideDifferenceDomainId('domain-5')).toBe('d5');
    expect(normalizeGuideDifferenceDomainId('demof-d8')).toBe('demof-d8');
    expect(normalizeGuideDifferenceDomainId('ccdvf-d7')).toBe('ccdvf-d7');

    // Zero 'd1' fallback on unknown values
    expect(() => normalizeGuideDifferenceDomainId('d6')).toThrow();
    expect(() => normalizeGuideDifferenceDomainId('domain-6')).toThrow();
    expect(() => normalizeGuideDifferenceDomainId('unknown')).toThrow();
    expect(() => normalizeGuideDifferenceDomainId('demof-d9')).toThrow();

    // GuideDifferenceEntrySchema accepts prefixed domain_id + exam_objective
    const validDemoDiff = GuideDifferenceEntrySchema.parse({
      id: 'demof-diff-streaming',
      domain_id: 'demof-d5',
      exam_objective: 'demof-ts-5',
      situation: 'Reading final stop reason during streaming',
      exam_guide_says: 'Wait for message_delta before reading stop_reason.',
      today_says: 'message_delta carries the final stop_reason right before message_stop.',
      lesson_id: 'demof-core-requests-lesson-1',
      lesson_title: 'Core Messages Request Anatomy and Streaming Flow',
      beat_id: 'step_streaming_flow',
      step_number: 4,
      doc_title: 'Messages API Streaming',
      doc_url: 'https://platform.claude.com/docs/en/build-with-claude/streaming',
      doc_slug: 'platform/streaming',
      checked_date: '2026-12-29',
    });
    expect(validDemoDiff.domain_id).toBe('demof-d5');

    // runGuideDifferencesAndExamWordsQaCheck resolves domain from syllabus (passes on match, flags mismatch)
    const loadedDemo = await loadContentRelease({
      dir: DEMO_F_FIXTURE_DIR,
      publicOnly: true,
      requireApprovals: false,
    });
    const okFindings = runGuideDifferencesAndExamWordsQaCheck({
      ...loadedDemo,
      guideDifferences: [validDemoDiff],
    });
    expect(okFindings.filter((f) => f.severity === 'blocker')).toEqual([]);

    const mismatchFindings = runGuideDifferencesAndExamWordsQaCheck({
      ...loadedDemo,
      guideDifferences: [{ ...validDemoDiff, domain_id: 'demof-d1' }],
    });
    expect(mismatchFindings.some((f) => f.code === 'GUIDE_DIFFERENCE_DOMAIN_MISMATCH')).toBe(true);
  });
});

// ============================================================================
// 6. Closed entity-ID clash guards & nested-ID exemptions on load
// ============================================================================
describe('Closed entity-ID clash guards & nested-ID exemptions on load (#204)', () => {
  it('rejects unprefixed or wrong-exam IDs on load while allowing exempt nested/internal IDs', async () => {
    const dir = await createPrefixedSubsetReleaseDir({
      examCodeRaw: 'CCDV-F',
      prefixStem: 'ccdvf',
      domainCount: 8,
    });

    // Valid release with exempt bare beat_id, opaque option_id, widget check_id, diagram node ids, etc. passes!
    const validLoaded = await loadContentRelease({
      dir,
      publicOnly: true,
      requireApprovals: false,
    });
    expect(validLoaded.lessons[0].lesson.teaching_beats[0].beat_id).toBe('step_overview');

    // Break closed entity ID: cross-exam lesson_id prefix (ccarp- inside ccdv-f release)
    const lessonPath = path.join(dir, 'lessons/ccdvf-lesson-core-1.yaml');
    const lessonDoc = parseYaml(await fsPromises.readFile(lessonPath, 'utf8')) as Record<
      string,
      unknown
    >;
    await writeYaml(lessonPath, { ...lessonDoc, lesson_id: 'ccarp-lesson-wrong' });
    await expect(
      loadContentRelease({ dir, publicOnly: true, requireApprovals: false })
    ).rejects.toThrow(ContentValidationError);

    // Restore lesson_id, then break widget_asset with hyphen instead of underscore
    await writeYaml(lessonPath, lessonDoc);
    const badAssetPath = path.join(dir, 'assets/ccdvf_core_diagram.yaml');
    const diagDoc = parseYaml(await fsPromises.readFile(badAssetPath, 'utf8')) as Record<
      string,
      unknown
    >;
    await writeYaml(badAssetPath, { ...diagDoc, asset_id: 'ccdvf-bad-hyphen' });
    await expect(
      loadContentRelease({ dir, publicOnly: true, requireApprovals: false })
    ).rejects.toThrow(ContentValidationError);

    // Restore diagram, then verify Topic Test, Mock Exam, Scenario, Item, Slot, Guide Diff, Exam Word
    // prefixed entity IDs PASS with exempt internal IDs (option_id, artifact_id, beat_id, rule_id, slug, course_id)
    // and FAIL when any closed entity ID lacks the exam prefix or mismatches!
    await writeYaml(badAssetPath, diagDoc);
    const manifestPath = path.join(dir, 'release-manifest.yaml');
    const manifestDoc = parseYaml(await fsPromises.readFile(manifestPath, 'utf8')) as Record<
      string,
      unknown
    >;
    const makeGradedItem = (itemId: string, slotId: string) => ({
      item_id: itemId,
      slot_id: slotId,
      primary_task_statement_id: 'ccdvf-ts-1',
      secondary_task_statement_ids: ['ccdvf-ts-2'],
      difficulty: 'applied',
      stem_markdown: 'Which top-level field carries steady application instructions in a Messages API payload?',
      source_refs: [{ ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' }],
      teaching_steps: [{ lesson_id: 'ccdvf-lesson-core-1', beat_id: 'step_overview' }],
      options: [
        { option_id: 'opt_k7m2p9x4', text_markdown: 'Top-level system parameter.', distractor_flaw_type: null },
        { option_id: 'opt_r3v8n5q1', text_markdown: 'A custom role inside messages.', distractor_flaw_type: 'invented_or_misnamed_mechanic' },
        { option_id: 'opt_w9c4j2t6', text_markdown: 'A local HTTP trace header.', distractor_flaw_type: 'wrong_scope_or_precedence' },
        { option_id: 'opt_b6f1z8h3', text_markdown: 'A separate batch config file.', distractor_flaw_type: 'over_engineering' },
      ],
      answer_key: {
        correct_option_id: 'opt_k7m2p9x4',
        per_option_rationales: {
          opt_k7m2p9x4: 'Steady guidance belongs in the top-level system field.',
          opt_r3v8n5q1: 'Messages only accept user and assistant roles.',
          opt_w9c4j2t6: 'Custom HTTP headers are not interpreted as system instructions.',
          opt_b6f1z8h3: 'Batch config files do not replace top-level system prompts.',
        },
        explanation_summary: 'Pass steady application instructions via the top-level system field.',
        grading_source_refs: [
          { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
        ],
      },
    });

    await writeYaml(path.join(dir, 'topic-tests/ccdvf-tt-core.yaml'), {
      form_id: 'ccdvf-tt-core-end',
      stable_form_id: 'ccdvf-tt-core-end',
      form_kind: 'topic_test',
      form_role: 'end_of_topic',
      topic_id: 'ccdvf-topic-1',
      title: 'Core Topic Test',
      slug: 'core-topic-test', // exempt URL slug (bare!)
      display_order: 1,
      items: [makeGradedItem('ccdvf-q-core-01', 'ccdvf-slot-core-01')],
    });
    await writeYaml(path.join(dir, 'mock-exams/ccdvf-mock-1.yaml'), {
      form_id: 'ccdvf-mock-1',
      stable_form_id: 'ccdvf-mock-1',
      form_kind: 'mock_exam',
      form_role: 'mock',
      title: 'Mock Exam 1',
      slug: 'mock-exam-one', // exempt URL slug (bare!)
      time_limit_seconds: 7200,
      display_order: 1,
      scenarios: [
        {
          scenario_id: 'ccdvf-scen-support',
          archetype: 'A1',
          title: 'Support API Migration',
          body_markdown: 'A support team migrates its backend integration to the Messages API.',
          artifacts: [
            {
              artifact_id: 'request_sample_01', // exempt internal artifact_id (bare!)
              title: 'Request JSON',
              kind: 'json',
              content: '{"model":"claude-sonnet-4-6","max_tokens":512}',
            },
          ],
          display_order: 1,
          items: [makeGradedItem('ccdvf-q-mock-01', 'ccdvf-slot-mock-01')],
        },
      ],
    });
    await writeYaml(path.join(dir, 'guide-differences.yaml'), {
      schema_version: 1,
      differences: [
        {
          id: 'ccdvf-diff-system-field',
          domain_id: 'ccdvf-d1',
          exam_objective: 'ccdvf-ts-1',
          situation: 'Sending system rules in Messages API',
          exam_guide_says: 'Pass system at the top level.',
          today_says: 'Pass system at the top level as text or typed blocks.',
          lesson_id: 'ccdvf-lesson-core-1',
          lesson_title: 'CCDV-F Core Workflow Lesson',
          beat_id: 'step_overview',
          step_number: 1,
          doc_title: 'How Tool Use Works',
          doc_url: 'https://platform.claude.com/docs/en/build-with-claude/tool-use',
          doc_slug: 'platform/how-tool-use-works',
          checked_date: '2026-12-29',
        },
      ],
    });
    await writeYaml(path.join(dir, 'exam-words.yaml'), {
      entries: [
        {
          id: 'ccdvf-word-content-block',
          word: 'content block',
          plain_sentence: 'One typed piece of text or tool data inside a message.',
          lesson_id: 'ccdvf-lesson-core-1',
          lesson_title: 'CCDV-F Core Workflow Lesson',
          beat_id: 'step_overview',
          step_number: 1,
          doc_url: 'https://platform.claude.com/docs/en/build-with-claude/tool-use',
        },
      ],
    });
    await writeYaml(path.join(dir, 'question-differences.yaml'), {
      schema_version: 1,
      item_to_diff: {
        'ccdvf-q-core-01': 'ccdvf-diff-system-field',
      },
    });
    await writeYaml(manifestPath, {
      ...manifestDoc,
      topic_tests: ['topic-tests/ccdvf-tt-core.yaml'],
      mock_exams: ['mock-exams/ccdvf-mock-1.yaml'],
      guide_differences: 'guide-differences.yaml',
      exam_words: 'exam-words.yaml',
      question_differences: 'question-differences.yaml',
    });

    const ccdvContractOverride: ExamContract = {
      ...getExamContract('demo-f', '1.0'),
      examCode: 'ccdv-f',
      guideVersion: '1.0',
      mockShape: {
        ...getExamContract('demo-f', '1.0').mockShape,
        scenariosEnabled: true,
        timeLimitMinutes: 120,
      },
    };
    const fullLoaded = await loadContentRelease({
      dir,
      publicOnly: false,
      requireApprovals: false,
      examContractOverride: ccdvContractOverride,
    });
    expect(fullLoaded.topicTests).toHaveLength(1);
    expect(fullLoaded.mockExams).toHaveLength(1);
    expect(fullLoaded.guideDifferences).toHaveLength(1);
    expect(fullLoaded.examWords).toHaveLength(1);

    // Unprefixed slot_id or bad mock_exam form_id fails load!
    const badTtPath = path.join(dir, 'topic-tests/ccdvf-tt-core.yaml');
    const ttDoc = parseYaml(await fsPromises.readFile(badTtPath, 'utf8')) as {
      items: Array<Record<string, unknown>>;
    };
    ttDoc.items[0].slot_id = 'bare-slot-01';
    await writeYaml(badTtPath, ttDoc);
    await expect(
      loadContentRelease({
        dir,
        publicOnly: false,
        requireApprovals: false,
        examContractOverride: ccdvContractOverride,
      })
    ).rejects.toThrow(ContentValidationError);
  });
});

// ============================================================================
// 7. Test-only tests/fixtures/demo-f/ fixture end-to-end validation
// ============================================================================
describe('Test-only demo-f fixture outside content/ (#204)', () => {
  it('loads and passes public-only Draft PR validation with zero blockers', async () => {
    const loaded = await loadContentRelease({
      dir: DEMO_F_FIXTURE_DIR,
      publicOnly: true,
      requireApprovals: false,
    });

    expect(loaded.syllabus.syllabus_scope).toBe('subset');
    expect(loaded.syllabus.exam_domains).toHaveLength(8);
    expect(loaded.syllabus.exam_domains.reduce((sum, d) => sum + d.weight_percent, 0)).toBe(100);
    expect(loaded.syllabus.task_statements).toHaveLength(8);
    expect(loaded.syllabus.task_statements.every((ts) => Boolean(ts.learner_label))).toBe(true);
    expect(loaded.syllabus.out_of_scope_rules).toEqual([]);
    expect(loaded.syllabus.topic_study_order).toHaveLength(8);
    // Cross-area study order differs from demof-d1..demof-d8 domain order
    expect(loaded.syllabus.topic_study_order).not.toEqual(
      loaded.syllabus.topics.map((t) => t.topic_id)
    );
    expect(loaded.topicTests).toEqual([]);
    expect(loaded.mockExams).toEqual([]);
    expect(loaded.lessons).toHaveLength(1);
    expect(loaded.lessons[0].lesson.teaching_beats).toHaveLength(4);
    expect(
      loaded.lessons[0].assets.some((a) => a.asset.widget_kind === 'what_if_lab')
    ).toBe(true);
    expect(
      loaded.lessons[0].assets.some((a) => a.asset.widget_kind === 'concept_check')
    ).toBe(true);

    const report = await validateContentRelease({
      publicDir: DEMO_F_FIXTURE_DIR,
      publicOnly: true,
    });
    expect(report.blockers).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.summary.widgetDryRunsExecuted).toBe(10);
  });
});

// ============================================================================
// 8. Draft validation gating + zero-import official-urls.ts + normal-shell validation
// ============================================================================
describe('Draft validation gating & zero-import official-urls.ts (#204)', () => {
  it('keeps src/lib/lesson/official-urls.ts strictly zero-import and preserves direct helper defaults', async () => {
    const source = await fsPromises.readFile(
      path.join(REPO_ROOT, 'src/lib/lesson/official-urls.ts'),
      'utf8'
    );
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\s*\(/);

    // Under #211 Part 1 / Part 2 split, Part 1 outer allowlist keeps only site-wide
    // authored_content_forbidden, while ccar-f's 8 §17 subtree rules live on the ccar-f contract!
    const ccarfSubtreeRules = getDefaultCcarFContract().offLimitsPolicy.excludedUrlSubtreeRules;
    expect(
      detectOutOfScopeSubtree('https://platform.claude.com/docs/en/build-with-claude/streaming', undefined, {
        examScopedRules: ccarfSubtreeRules,
      }).excluded
    ).toBe(true);
    expect(
      isAllowedOfficialUrl('https://platform.claude.com/docs/en/build-with-claude/streaming', {
        examScopedRules: ccarfSubtreeRules,
      })
    ).toBe(false);
    expect(
      detectOutOfScopeSubtree('https://platform.claude.com/docs/en/build-with-claude/streaming')
        .excluded
    ).toBe(false);
    expect(
      isAllowedOfficialUrl('https://platform.claude.com/docs/en/build-with-claude/streaming')
    ).toBe(true);

    // Site-wide authored_content_forbidden STILL blocks even when includeExamScopedRules: false
    expect(
      detectOutOfScopeSubtree('https://code.claude.com/docs/en/answer_keys/mock-1.yaml', undefined, {
        includeExamScopedRules: false,
      })
    ).toMatchObject({ excluded: true, ruleId: 'authored_content_forbidden' });
    expect(
      isAllowedOfficialUrl('https://code.claude.com/docs/en/answer_keys/mock-1.yaml', {
        includeExamScopedRules: false,
      })
    ).toBe(false);

    // Direct scanSection17Exclusions default still catches all 8 built-in ccar-f rules
    const directHits = scanSection17Exclusions([
      {
        targetType: 'lesson',
        targetId: 'l1',
        field: 'summary',
        text: 'Use Messages API streaming with content_block_delta and OAuth 2.0 for CCAR-P.',
      },
    ]);
    expect(directHits.map((h) => h.ruleId)).toEqual(
      expect.arrayContaining([
        'sec17_streaming_and_sse',
        'sec17_oauth_and_mcp_hosting',
        'sec17_non_ccaf_exams',
      ])
    );
  });

  it('passes public-only ccdv-f, ccar-p, ccdv-p, and ccar-f subsets in a normal shell (NODE_ENV unset, no contract entry for non-ccar-f) while demo-f fails', async () => {
    const ccdvfDir = await createPrefixedSubsetReleaseDir({
      examCodeRaw: 'CCDV-F',
      prefixStem: 'ccdvf',
      domainCount: 8,
      lessonSummary:
        'Use Messages API streaming (text/event-stream, content_block_delta) with OAuth 2.0 clients alongside CCAR-P guidance and https://platform.claude.com/docs/en/build-with-claude/streaming.',
      extraCoreSourceRefs: [
        { ref_type: 'doc_slug', ref_value: 'platform/streaming' },
        { ref_type: 'doc_slug', ref_value: 'platform/oauth' },
        { ref_type: 'doc_slug', ref_value: 'exam-guide/ccar-p-v1.1' },
      ],
      checkedFacts: [
        {
          id: 'streaming_delta_order',
          wrong_belief: 'Stop reason arrives in message_start.',
          fact: 'Stop reason arrives in message_delta right before message_stop.',
          sources: [],
          official_url: 'https://platform.claude.com/docs/en/build-with-claude/streaming',
          steps: ['step_overview'],
        },
      ],
    });

    const ccarpDir = await createPrefixedSubsetReleaseDir({
      examCodeRaw: 'CCAR-P',
      prefixStem: 'ccarp',
      domainCount: 7,
      lessonSummary:
        'Prepare for CCAR-P enterprise OAuth 2.0 and Amazon Bedrock deployments with SSE streaming.',
      extraCoreSourceRefs: [
        { ref_type: 'doc_slug', ref_value: 'exam-guide/ccar-p-v1.1' },
        { ref_type: 'doc_slug', ref_value: 'platform/amazon-bedrock' },
      ],
    });

    const ccdvpDir = await createPrefixedSubsetReleaseDir({
      examCodeRaw: 'CCDV-P',
      prefixStem: 'ccdvp',
      domainCount: 7,
      lessonSummary:
        'Build production streaming pipelines with OAuth 2.0 and vision APIs for CCDV-P workloads.',
      extraCoreSourceRefs: [
        { ref_type: 'doc_slug', ref_value: 'platform/streaming' },
        { ref_type: 'doc_slug', ref_value: 'platform/vision' },
      ],
    });

    // Normal shell: NODE_ENV unset (and no contract entry exists for ccdv-f, ccar-p, or ccdv-p!)
    await withNodeEnv(undefined, async () => {
      const ccdvfReport = await validateContentRelease({
        publicDir: ccdvfDir,
        publicOnly: true,
      });
      expect(ccdvfReport.blockers).toEqual([]);
      expect(ccdvfReport.ok).toBe(true);

      const ccarpReport = await validateContentRelease({
        publicDir: ccarpDir,
        publicOnly: true,
      });
      expect(ccarpReport.blockers).toEqual([]);
      expect(ccarpReport.ok).toBe(true);

      const ccdvpReport = await validateContentRelease({
        publicDir: ccdvpDir,
        publicOnly: true,
      });
      expect(ccdvpReport.blockers).toEqual([]);
      expect(ccdvpReport.ok).toBe(true);

      const ccarfReport = await validateContentRelease({
        publicDir: path.join(PUBLIC_CONTENT_DIR, 'fixtures/milestone-1'),
        publicOnly: true,
      });
      expect(ccarfReport.blockers).toEqual([]);
      expect(ccarfReport.ok).toBe(true);

      // Direct contract lookups still throw on unregistered pairs
      expect(() => getExamContract('ccdv-f', '1.0')).toThrow();
      expect(() => getExamContract('ccar-p', '1.0')).toThrow();
      expect(() => getExamContract('ccdv-p', '1.0')).toThrow();

      // Test-only demo-f fails validation outside NODE_ENV === 'test'
      const demofReport = await validateContentRelease({
        publicDir: DEMO_F_FIXTURE_DIR,
        publicOnly: true,
      });
      expect(demofReport.ok).toBe(false);
    });
  });

  it('still blocks non-ccar-f exams on syllabus.out_of_scope_rules AND site-wide authored_content_forbidden (source_refs and URLs in text)', async () => {
    // 1. syllabus.out_of_scope_rules keyword blocks non-ccar-f
    const ruleDir = await createPrefixedSubsetReleaseDir({
      examCodeRaw: 'CCDV-F',
      prefixStem: 'ccdvf',
      domainCount: 8,
      lessonSummary: 'Avoid quantum widget deployment in this lesson.',
      outOfScopeRules: [
        {
          rule_id: 'ccdvf_no_quantum_widgets',
          title: 'Quantum widgets excluded',
          section_ref: 'Guide §9',
          description: 'Quantum widget deployment is not tested.',
          redirect_concept: 'Focus on Messages API requests.',
          keywords: ['quantum widget'],
        },
      ],
    });
    const ruleReport = await validateContentRelease({ publicDir: ruleDir, publicOnly: true });
    expect(ruleReport.ok).toBe(false);
    expect(
      ruleReport.blockers.some(
        (b) =>
          b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
          b.detail?.ruleId === 'ccdvf_no_quantum_widgets'
      )
    ).toBe(true);

    // 2. site-wide authored_content_forbidden in source_refs blocks non-ccar-f
    const refDir = await createPrefixedSubsetReleaseDir({
      examCodeRaw: 'CCDV-F',
      prefixStem: 'ccdvf',
      domainCount: 8,
      extraCoreSourceRefs: [{ ref_type: 'doc_slug', ref_value: 'answer_keys/mock-1' }],
    });
    const refReport = await validateContentRelease({ publicDir: refDir, publicOnly: true });
    expect(refReport.ok).toBe(false);
    expect(
      refReport.blockers.some(
        (b) =>
          b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
          b.detail?.ruleId === 'authored_content_forbidden'
      )
    ).toBe(true);

    // 3. site-wide authored_content_forbidden URL embedded in prose text blocks non-ccar-f
    const urlTextDir = await createPrefixedSubsetReleaseDir({
      examCodeRaw: 'CCDV-F',
      prefixStem: 'ccdvf',
      domainCount: 8,
      lessonSummary:
        'See https://code.claude.com/docs/en/answer_keys/mock-1.yaml for raw keys.',
    });
    const urlTextReport = await validateContentRelease({ publicDir: urlTextDir, publicOnly: true });
    expect(urlTextReport.ok).toBe(false);
    expect(
      urlTextReport.blockers.some(
        (b) =>
          b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
          b.detail?.ruleId === 'authored_content_forbidden'
      )
    ).toBe(true);
  });

  it('still rejects all 8 built-in ccar-f text exclusions and all 8 exam-scoped URL-subtree rules on ccar-f', async () => {
    const baseLoaded: LoadedContentRelease = await loadContentRelease({
      dir: path.join(PUBLIC_CONTENT_DIR, 'fixtures/milestone-1'),
      publicOnly: true,
      requireApprovals: false,
    });

    // All 8 built-in text exclusion patterns trigger SECTION_17_EXCLUSION_VIOLATION on ccar-f
    const textSamples: Array<[string, string]> = [
      ['sec17_third_party_cloud_providers', 'Deploy on Amazon Bedrock for production.'],
      ['sec17_voice_and_audio', 'Enable Claude Code Voice dictation mode.'],
      ['sec17_admin_enterprise_iam_sso_billing', 'Configure Enterprise SSO and SAML 2.0 provisioning.'],
      ['sec17_non_ccaf_exams', 'This objective belongs on CCAR-P certification.'],
      ['sec17_streaming_and_sse', 'Parse content_block_delta frames from text/event-stream.'],
      ['sec17_vision_multimodal_computer_use', 'Call the computer use tool via Vision API.'],
      ['sec17_embeddings_and_finetuning', 'Run fine-tuning and store text embeddings in a vector database.'],
      ['sec17_oauth_and_mcp_hosting', 'Configure OAuth 2.0 for remote MCP server hosting.'],
    ];
    expect(textSamples.map(([id]) => id)).toEqual(
      SECTION_17_EXCLUSION_PATTERNS.map((r) => r.ruleId)
    );

    for (const [ruleId, text] of textSamples) {
      const cloned = structuredClone(baseLoaded);
      cloned.lessons[0].lesson.summary = text;
      const report = runDraftPrQaOnLoadedRelease(cloned, { publicOnly: true });
      expect(
        report.blockers.some(
          (b) => b.code === 'SECTION_17_EXCLUSION_VIOLATION' && b.detail?.ruleId === ruleId
        ),
        `Expected ccar-f text rule ${ruleId} to block`
      ).toBe(true);
    }

    // All 8 exam-scoped URL-subtree rules trigger SECTION_17_EXCLUSION_VIOLATION on ccar-f (source_refs + text URLs)
    const examScopedSubtreeSamples: Array<[string, string, string]> = [
      ['sec17_third_party_cloud_providers', 'platform/amazon-bedrock', 'https://platform.claude.com/docs/en/amazon-bedrock'],
      ['sec17_voice_and_audio', 'claude-code/voice-dictation', 'https://code.claude.com/docs/en/voice-dictation'],
      ['sec17_admin_enterprise_iam_sso_billing', 'platform/oauth', 'https://platform.claude.com/docs/en/oauth'],
      ['sec17_non_ccaf_exams', 'exam-guide/ccar-p-v1.1', 'https://platform.claude.com/docs/en/ccar-p-guide'],
      ['sec17_streaming_and_sse', 'platform/streaming', 'https://platform.claude.com/docs/en/streaming'],
      ['sec17_vision_multimodal_computer_use', 'platform/vision', 'https://platform.claude.com/docs/en/vision'],
      ['sec17_embeddings_and_finetuning', 'platform/embeddings', 'https://platform.claude.com/docs/en/embeddings'],
      ['sec17_remote_mcp_hosting', 'mcp/remote-mcp-hosting', 'https://modelcontextprotocol.io/remote-mcp-hosting'],
    ];
    expect(OUT_OF_SCOPE_SUBTREE_RULES.map((r) => r.ruleId)).toEqual([
      'authored_content_forbidden',
    ]);
    expect(examScopedSubtreeSamples.map(([id]) => id)).toEqual(
      getDefaultCcarFContract().offLimitsPolicy.excludedUrlSubtreeRules.map((r) => r.ruleId)
    );

    for (const [ruleId, refSlug, urlInText] of examScopedSubtreeSamples) {
      const clonedRef = structuredClone(baseLoaded);
      clonedRef.lessons[0].lesson.core_source_refs.push({
        ref_type: 'doc_slug',
        ref_value: refSlug,
        scope_constraint: 'standard',
      });
      const refReport = runDraftPrQaOnLoadedRelease(clonedRef, { publicOnly: true });
      expect(
        refReport.blockers.some(
          (b) => b.code === 'SECTION_17_EXCLUSION_VIOLATION' && b.detail?.ruleId === ruleId
        ),
        `Expected ccar-f source_ref rule ${ruleId} to block`
      ).toBe(true);

      const clonedText = structuredClone(baseLoaded);
      clonedText.lessons[0].lesson.summary = `Reference docs at ${urlInText} for details.`;
      const textReport = runDraftPrQaOnLoadedRelease(clonedText, { publicOnly: true });
      expect(
        textReport.blockers.some(
          (b) => b.code === 'SECTION_17_EXCLUSION_VIOLATION' && b.detail?.ruleId === ruleId
        ),
        `Expected ccar-f URL-in-text rule ${ruleId} to block`
      ).toBe(true);
    }
  });

  it('Issue #221: validates prefixed multiple-response items on demo-f and fails closed on unregistered non-ccar-f exams', async () => {
    // demo-f content fixture with demof-tt-multi (allowsMultipleResponse: true) loads cleanly
    const demoLoaded = await loadContentRelease({
      dir: path.join(PUBLIC_CONTENT_DIR, 'fixtures/demo-f'),
      requireApprovals: true,
    });
    const multiTest = demoLoaded.topicTests.find((t) => t.form_id === 'demof-tt-multi');
    expect(multiTest?.items[0].item_id).toBe('demof-q-multi-01');
    expect(multiTest?.items[0].pick_count).toBe(2);

    // Unregistered production exam (e.g. ccdv-f, no contract registered) MUST fail closed
    const ccdvDir = await createPrefixedSubsetReleaseDir({
      examCodeRaw: 'CCDV-F',
      prefixStem: 'ccdvf',
      domainCount: 8,
    });
    await fsPromises.mkdir(path.join(ccdvDir, 'topic-tests'), { recursive: true });
    await writeYaml(path.join(ccdvDir, 'topic-tests/ccdvf-tt-mr.yaml'), {
      form_id: 'ccdvf-tt-mr',
      stable_form_id: 'ccdvf-tt-mr',
      form_kind: 'topic_test',
      form_role: 'end_of_topic',
      topic_id: 'ccdvf-topic-1',
      title: 'Topic Test: Multi Response Contract Check',
      slug: 'ccdvf-tt-mr',
      display_order: 1,
      description: 'Verifies fail-closed multiple-response contract gate.',
      items: [
        {
          item_id: 'ccdvf-q-mr-01',
          content_version: 1,
          slot_id: 'ccdvf-slot-mr-01',
          primary_task_statement_id: 'ccdvf-ts-1',
          secondary_task_statement_ids: [],
          difficulty: 'applied',
          pick_count: 2,
          stem_markdown:
            'Which two practices keep streamed responses accurate when assembling text chunks? Choose two.',
          source_refs: [],
          status: 'active',
          options: [
            { option_id: 'opt_k7m2p9x4', text_markdown: 'Append each text delta cleanly.', distractor_flaw_type: null },
            { option_id: 'opt_r3v8n5q2', text_markdown: 'Skip error frames silently.', distractor_flaw_type: 'broken_error_or_escalation_handling' },
            { option_id: 'opt_m9c4w6t8', text_markdown: 'Finish reading on message_stop.', distractor_flaw_type: null },
            { option_id: 'opt_z2h6b8j5', text_markdown: 'Parse frames via invented opcode.', distractor_flaw_type: 'invented_or_misnamed_mechanic' },
          ],
          answer_key: {
            correct_option_id: 'opt_k7m2p9x4',
            correct_option_ids: ['opt_k7m2p9x4', 'opt_m9c4w6t8'],
            per_option_rationales: {
              opt_k7m2p9x4: 'Appending each delta preserves ordered response text.',
              opt_r3v8n5q2: 'Skipping error frames drops stream failures.',
              opt_m9c4w6t8: 'message_stop marks stream completion cleanly.',
              opt_z2h6b8j5: 'No such invented opcode exists on SSE streams.',
            },
            explanation_summary: 'Append deltas in order and finish cleanly on message_stop.',
            grading_source_refs: [
              { ref_type: 'doc_slug', ref_value: 'platform/messages-streaming', scope_constraint: 'standard' },
            ],
          },
        },
      ],
    });
    const rawManifest = parseYaml(
      await fsPromises.readFile(path.join(ccdvDir, 'release-manifest.yaml'), 'utf8')
    ) as Record<string, unknown>;
    rawManifest.topic_tests = ['topic-tests/ccdvf-tt-mr.yaml'];
    await writeYaml(path.join(ccdvDir, 'release-manifest.yaml'), rawManifest);

    await expect(
      loadContentRelease({ dir: ccdvDir, requireApprovals: false })
    ).rejects.toThrow(/allowsMultipleResponse/i);
  });
});
