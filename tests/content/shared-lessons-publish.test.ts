import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import type { ExamContract } from '@/lib/content/exam-contracts';
import { DEMO_F_EXAM_GUIDE_PDF_URL } from '@/lib/content/exam-url-policy';
import {
  computeItemContentSha256,
  computeLessonBundleSha256,
} from '@/lib/content/hash';
import { loadLessonFacts } from '@/lib/content/lesson-facts';
import {
  computeScenarioContentSha256,
  loadContentRelease,
} from '@/lib/content/loader';
import {
  createSampleFingerprint,
  type SampleQuestionFingerprint,
} from '@/lib/content/qa/fingerprints';
import { runLessonFactsCheck } from '@/lib/content/qa/lesson-facts-check';
import {
  checkStepSources,
  loadPersistedReleaseForGates,
  ReleaseGateError,
} from '@/lib/content/qa/release-gates';
import { validateContentRelease } from '@/lib/content/qa/validator';
import {
  activateRelease,
  getReleaseStatus,
  openCourse,
  publishRelease,
  runContentCliDetailed,
} from '@/lib/content/release-cli';
import {
  DISTRACTOR_FLAW_TYPES,
  SyllabusSchema,
  type ApprovalsLedgerDocument,
  type ContentApprovalDocument,
  type LessonDocument,
  type MockExamItemDocument,
  type MockScenarioDocument,
  type SyllabusDocument,
  type TopicTestDocument,
  type TopicTestItemDocument,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import {
  computeSharedLessonApprovalSha256,
  type SharedLessonEntry,
} from '@/lib/content/shared-lessons';
import {
  EXAM_GUIDE_DOC_SLUG,
  selectStepSources,
  summarizeStepSources,
} from '@/lib/content/step-sources';
import { runMigrations } from '@/lib/db/migrate';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import type { GoldenRetrievalQuery } from '@/lib/pinecone/golden-queries';
import {
  createInMemoryPineconeAdapter,
  type PineconeTestAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const DEMO_F_GUIDE_DOC_SLUG = 'exam-guide/demo-f-v1.0';
const DEMO_F_GUIDE_URL = DEMO_F_EXAM_GUIDE_PDF_URL;
const DEMO_F_DOCS_SLUG_1 = 'platform/how-tool-use-works';
const DEMO_F_DOCS_SLUG_2 = 'platform/structured-outputs';
const HOME_GUIDE_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1796944047/Claude+Certified+Architect+-+Foundations+Exam+Guide+%28v1.2%29.pdf';

function makeOpaqueOptionId(seed: string): string {
  const alphabet = 'bcdfghjkmnpqrstvwxyz23456789';
  const digest = crypto.createHash('sha256').update(seed).digest();
  let token = '';
  for (let i = 0; i < 8; i++) {
    token += alphabet[digest[i] % alphabet.length];
  }
  return `opt_${token}`;
}

function makeSampleFingerprints(count: number): SampleQuestionFingerprint[] {
  return Array.from({ length: count }, (_, i) =>
    createSampleFingerprint(
      `sample_demo_${i + 1}`,
      `Canonical demo guide sample prompt number ${i + 1} covering unique synthetic wording ${i * 17}`
    )
  );
}

function createSharedDemoFContract(
  overrides?: Partial<ExamContract>
): ExamContract {
  const base: ExamContract = {
    examCode: 'demo-f',
    guideVersion: '1.0',
    aliases: ['DEMO-F', 'demo-f-v1.0'],
    idPrefix: 'demof-',
    widgetPrefix: 'demof_',
    liveRowId: 90,
    fullName: 'Claude Certified Demo – Foundations',
    shortName: 'Demo – Foundations',
    blueprintLabel: 'DEMO-F v1.0',
    prerequisiteExamCode: null,
    guestLessonId: 'topic-1-1-lesson-1',
    guide: {
      version: '1.0',
      url: DEMO_F_GUIDE_URL,
      docSlug: DEMO_F_GUIDE_DOC_SLUG,
      checkedDate: '2026-12-27',
    },
    examDomains: [
      {
        domainId: 'demof-d1',
        title: 'Messages API & Tool Contracts',
        weightPercent: 50,
        plainLabel: 'Building clean tool contracts',
        displayOrder: 1,
      },
      {
        domainId: 'demof-d2',
        title: 'Structured Outputs & Validation',
        weightPercent: 50,
        plainLabel: 'Checking structured outputs in code',
        displayOrder: 2,
      },
    ],
    taskStatements: [
      {
        taskStatementId: 'demof-ts-1',
        domainId: 'demof-d1',
        title: 'Drive tool-use loops cleanly using response stop reasons',
        learner_label: 'Driving tool loops with response stop reasons',
        displayOrder: 1,
      },
      {
        taskStatementId: 'demof-ts-2',
        domainId: 'demof-d2',
        title: 'Validate structured tool outputs in application code',
        learner_label: 'Checking structured tool outputs in code',
        displayOrder: 2,
      },
    ],
    inventory: {
      examDomains: 2,
      taskStatements: 2,
      topics: 1,
      lessons: 1,
      topicTests: 1,
      topicTestItems: 4,
      requiredMidEndSplitTopicIds: [],
    },
    mockShape: {
      mockExams: 1,
      questionsPerMock: 4,
      scoredQuestionsPerMock: 4,
      timeLimitMinutes: 120,
      passMark: 700,
      maxScaledScore: 1000,
      scenariosEnabled: true,
      scenariosPerMock: 1,
      itemsPerScenario: 4,
      totalMockItems: 4,
      domainSplit: {
        'demof-d1': 2,
        'demof-d2': 2,
      },
      allowsMultipleResponse: false,
      requiredTaskStatementsPerMock: ['demof-ts-1', 'demof-ts-2'],
    },
    feeUsd: 125,
    cognitiveMix: {
      foundational: 0.25,
      applied: 0.5,
      architectural: 0.25,
    },
    minGradedItemsPerTaskStatement: 2,
    guessingCap: {
      kind: 'rate_based',
      singleAnswerFormMaxRate: 0.3,
      singleAnswerFormRounding: 'ceil',
      singleAnswerBankMaxRate: 0.3,
      multipleResponseCap: null,
    },
    offLimitsPolicy: {
      requireNonEmptySyllabusOutOfScopeRules: false,
      showsNotOnExamSection: false,
      contentScannerPatterns: [],
      excludedUrlSubtreeRules: [],
      aboutExamExclusions: [],
    },
    allowedDocSlugs: [DEMO_F_GUIDE_DOC_SLUG, DEMO_F_DOCS_SLUG_1, DEMO_F_DOCS_SLUG_2],
    corpusManifest: [
      {
        docSlug: DEMO_F_GUIDE_DOC_SLUG,
        docTitle: 'Claude Certified Demo – Foundations Exam Guide (v1.0)',
        sourceUrl: DEMO_F_GUIDE_URL,
        canonicalUrl: DEMO_F_GUIDE_URL,
        sourcePortal: 'exam_guide',
        productArea: 'exam-guide',
        kind: 'exam_guide_pdf',
        examDomains: ['demof-d1', 'demof-d2'],
        taskStatements: ['demof-ts-1', 'demof-ts-2'],
        scopeStatus: 'core',
      },
      {
        docSlug: DEMO_F_DOCS_SLUG_1,
        docTitle: 'Claude API — How to Implement Tool Use',
        sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works.md',
        canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
        sourcePortal: 'platform_docs',
        productArea: 'anthropic-api',
        kind: 'markdown',
        examDomains: ['demof-d1'],
        taskStatements: ['demof-ts-1'],
        scopeStatus: 'core',
      },
      {
        docSlug: DEMO_F_DOCS_SLUG_2,
        docTitle: 'Claude API — Structured Outputs',
        sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs.md',
        canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs',
        sourcePortal: 'platform_docs',
        productArea: 'anthropic-api',
        kind: 'markdown',
        examDomains: ['demof-d2'],
        taskStatements: ['demof-ts-2'],
        scopeStatus: 'core',
      },
    ],
    examWordPatterns: [],
    sampleFingerprintCount: 3,
    goldenRetrievalQueries: [
      {
        id: 'demof_q01_tools',
        query: 'How should tool-use loops branch on stop_reason?',
        category: 'tool_use',
        examDomain: 'demof-d1',
        taskStatements: ['demof-ts-1'],
        expectedDocSlugs: [DEMO_F_DOCS_SLUG_1],
        expectedTerm: 'stop_reason',
      },
    ],
    testOnly: true,
  };
  return { ...base, ...overrides };
}

function makeHomeConceptCheck(
  assetId: string,
  lessonId: string,
  beatId: string,
  options?: {
    isQuiz?: boolean;
    twinOf?: string;
    promptExtra?: string;
    includeHomeGuideRef?: boolean;
    extraSourceRef?: string;
  }
): WidgetAssetDocument {
  const o1 = makeOpaqueOptionId(`${assetId}:1`);
  const o2 = makeOpaqueOptionId(`${assetId}:2`);
  const o3 = makeOpaqueOptionId(`${assetId}:3`);
  const o4 = makeOpaqueOptionId(`${assetId}:4`);
  // Vary correct answer index deterministically by assetId to keep blind-guessing scores low
  const hashByte = crypto.createHash('sha256').update(assetId).digest()[0];
  const correctIdx = hashByte % 4;
  const ids = [o1, o2, o3, o4];
  const correctId = ids[correctIdx];
  const labels = [
    'Branch the loop on response.stop_reason tool_use signal cleanly while inspecting every returned block carefully',
    'Inspect the structured stop_reason field before issuing tool calls in the runner loop',
    'Parse natural-language prose text for tool intent',
    'Terminate the loop immediately after sending turn one',
  ];
  // Put the best label at correctIdx with middle length (never longest or shortest!)
  const orderedLabels = [...labels];
  const chosenCorrectLabel = 'Check response.stop_reason for tool_use before dispatching calls';
  orderedLabels[correctIdx] = chosenCorrectLabel;
  // Ensure there is always one longer distractor and one shorter distractor regardless of correctIdx
  const longIdx = (correctIdx + 1) % 4;
  const shortIdx = (correctIdx + 2) % 4;
  orderedLabels[longIdx] =
    'Wait for the assistant to emit a full markdown summary paragraph explaining the tool parameters before parsing prose';
  orderedLabels[shortIdx] = 'Stop right after turn one';

  const baseRefs: Array<{
    ref_type: 'section_key' | 'doc_slug';
    ref_value: string;
    scope_constraint: 'standard';
  }> = [
    {
      ref_type: 'section_key',
      ref_value: `${DEMO_F_DOCS_SLUG_1}#tool-loop`,
      scope_constraint: 'standard',
    },
  ];
  if (options?.includeHomeGuideRef) {
    baseRefs.push({
      ref_type: 'section_key',
      ref_value: `${EXAM_GUIDE_DOC_SLUG}#task-1-1`,
      scope_constraint: 'standard',
    });
  }
  if (options?.extraSourceRef) {
    baseRefs.push({
      ref_type: 'section_key',
      ref_value: options.extraSourceRef,
      scope_constraint: 'standard',
    });
  }

  return {
    asset_id: assetId,
    lesson_id: lessonId,
    widget_kind: 'concept_check',
    title: `Loop check ${assetId}`,
    task_statement_ids: ['1.1'],
    source_refs: baseRefs,
    check_id: `chk_${assetId}`,
    check_kind: 'single_choice',
    covers_beat_id: beatId,
    ...(options?.twinOf ? { twin_of_asset_id: options.twinOf } : {}),
    prompt_markdown: `How should your code decide whether Claude requested a tool call in ${assetId}?${options?.promptExtra ? ` ${options.promptExtra}` : ''}`,
    options: ids.map((option_id, idx) => ({
      option_id,
      label: orderedLabels[idx],
    })),
    server_only: {
      correct_option_ids: [correctId],
      per_option_rationales: Object.fromEntries(
        ids.map((option_id) => [
          option_id,
          option_id === correctId
            ? 'Checking stop_reason for tool_use reliably indicates pending tool blocks.'
            : 'Relying on prose or early exit misses structured tool_use control flow.',
        ])
      ),
      explanation_summary:
        'Drive the loop from response.stop_reason rather than free-form assistant text.',
      grading_source_refs: baseRefs,
    },
  };
}

function makeHomeLessonAndAssets(options?: {
  explainText?: string;
  factId?: string;
  includeHomeGuideRefs?: boolean;
  extraNonAllowedSourceRef?: string;
  includeLabTutorNotesToken?: string;
  homeSummaryExtra?: string;
  versionSuffix?: string;
}): {
  syllabus: SyllabusDocument;
  lesson: LessonDocument;
  assets: WidgetAssetDocument[];
  approvals: ApprovalsLedgerDocument;
} {
  const lessonId = 'topic-1-1-lesson-1';
  const stepCheck = makeHomeConceptCheck('asset_cc_step_1', lessonId, 'beat_1', {
    includeHomeGuideRef: options?.includeHomeGuideRefs ?? true,
    extraSourceRef: options?.extraNonAllowedSourceRef,
  });
  const quiz1 = makeHomeConceptCheck('asset_cc_quiz_1', lessonId, 'beat_1', {
    isQuiz: true,
    includeHomeGuideRef: options?.includeHomeGuideRefs ?? true,
  });
  const quiz2 = makeHomeConceptCheck('asset_cc_quiz_2', lessonId, 'beat_1', {
    isQuiz: true,
  });
  const quiz3 = makeHomeConceptCheck('asset_cc_quiz_3', lessonId, 'beat_1', {
    isQuiz: true,
  });
  const quiz1Twin = makeHomeConceptCheck('asset_cc_quiz_1_twin', lessonId, 'beat_1', {
    twinOf: 'asset_cc_quiz_1',
  });

  const coreRefs: LessonDocument['core_source_refs'] = [
    {
      ref_type: 'section_key',
      ref_value: `${DEMO_F_DOCS_SLUG_1}#tool-loop`,
      scope_constraint: 'standard',
    },
    ...(options?.includeHomeGuideRefs !== false
      ? [
          {
            ref_type: 'section_key' as const,
            ref_value: `${EXAM_GUIDE_DOC_SLUG}#task-1-1`,
            scope_constraint: 'standard' as const,
          },
        ]
      : []),
    ...(options?.extraNonAllowedSourceRef
      ? [
          {
            ref_type: 'section_key' as const,
            ref_value: options.extraNonAllowedSourceRef,
            scope_constraint: 'standard' as const,
          },
        ]
      : []),
  ];

  const lesson: LessonDocument = {
    lesson_id: lessonId,
    topic_id: 'topic-1-1',
    title: `Loop Control Fundamentals${options?.versionSuffix ? ` ${options.versionSuffix}` : ''}`,
    slug: 'loop-control-fundamentals',
    display_order: 1,
    is_lab: false,
    task_statement_ids: ['1.1'],
    v1_2_flags: [],
    learning_goal: 'Drive tool loops reliably from response.stop_reason.',
    summary: `Covers Task Statement 1.1 from CCA-F exam guide v1.2.${
      options?.homeSummaryExtra ? ` ${options.homeSummaryExtra}` : ''
    }`,
    core_source_refs: coreRefs,
    out_of_scope_guardrails: [
      {
        rule_id: 'sec17_home_only_rule',
        guidance: 'Redirect Home-only out-of-scope questions back to tool loops.',
      },
    ],
    section_17_boundary_note: 'Home-specific boundary note for CCA-F only.',
    widget_asset_ids: ['asset_cc_step_1'],
    quiz_asset_ids: ['asset_cc_quiz_1', 'asset_cc_quiz_2', 'asset_cc_quiz_3'],
    checked_facts: [
      {
        id: options?.factId ?? 'stop_reason_fact',
        wrong_belief: 'The exam says prose text signals when to invoke tools.',
        fact: 'The exam tests checking response.stop_reason for tool_use.',
        sources: [
          `${DEMO_F_DOCS_SLUG_1}#tool-loop`,
          ...(options?.includeHomeGuideRefs !== false
            ? [`${EXAM_GUIDE_DOC_SLUG}#task-1-1`]
            : []),
        ],
        official_url: HOME_GUIDE_URL,
        steps: ['beat_1'],
      },
      {
        id: 'guide_only_fact',
        wrong_belief: 'Loop state is tracked inside the assistant text.',
        fact: 'The exam guide emphasizes checking structured stop_reason.',
        sources: [`${EXAM_GUIDE_DOC_SLUG}#task-1-1`],
        official_url: HOME_GUIDE_URL,
        steps: ['beat_1'],
      },
      {
        id: 'leave_out_fact',
        wrong_belief: 'CCA-F v1.2 requires custom XML tags for tool replies.',
        fact: 'On CCA-F, tool results use structured tool_result blocks.',
        sources: [`${DEMO_F_DOCS_SLUG_1}#tool-loop`],
        steps: ['beat_1'],
      },
    ],
    teaching_beats: [
      {
        beat_id: 'beat_1',
        title: 'Inspect stop_reason',
        target_concept: 'In the exam, branch on response.stop_reason rather than prose.',
        check_goal: 'Confirm the learner checks response.stop_reason cleanly.',
        exam_traps: [
          'The exam expects stop_reason checks rather than string matching.',
        ],
        asset_ids: ['asset_cc_step_1'],
        pinned_source_refs:
          options?.includeHomeGuideRefs !== false
            ? [`${EXAM_GUIDE_DOC_SLUG}#task-1-1`, `${DEMO_F_DOCS_SLUG_1}#tool-loop`]
            : [`${DEMO_F_DOCS_SLUG_1}#tool-loop`],
        learner: {
          title: 'Inspect stop_reason',
          explain:
            options?.explainText ??
            'On the exam, your loop checks response.stop_reason instead of guessing from text.',
          try_it: 'Pick the reliable loop exit signal in the check.',
          opener: 'How do you know Claude wants to run a tool?',
          starters: [
            'Why does the exam prefer stop_reason?',
            'What happens if a tool returns an error?',
            'When should the loop return the final answer?',
          ],
        },
      },
    ],
  };

  const syllabus: SyllabusDocument = {
    syllabus_scope: 'subset',
    course_id: 'ccar-f-home-fixture',
    title: 'Architect Foundations Home Fixture',
    exam_code: 'ccar-f',
    exam_guide_version: '1.2',
    summary: 'Minimal ccar-f Home course fixture for Shared Lessons tests.',
    exam_domains: [
      {
        domain_id: 'd1',
        title: 'Agentic Architecture & Orchestration',
        weight_percent: 100,
        display_order: 1,
      },
    ],
    task_statements: [
      {
        task_statement_id: '1.1',
        domain_id: 'd1',
        title: 'Design agentic loops',
        description: 'Build reliable tool-use loops driven by stop_reason.',
        exam_guide_version: '1.2',
        is_v1_2_addition: false,
        display_order: 1,
      },
    ],
    topics: [
      {
        topic_id: 'topic-1-1',
        domain_id: 'd1',
        title: 'Agentic Loops',
        summary: 'Core loop design.',
        task_statement_ids: ['1.1'],
        display_order: 1,
      },
    ],
    out_of_scope_rules: [
      {
        rule_id: 'sec17_home_only_rule',
        title: 'Home-only rule',
        section_ref: '§17.1',
        description: 'Synthetic Home-only exclusion rule.',
        redirect_concept: 'Focus on tool loops.',
        keywords: ['home_only_forbidden_xyz'],
      },
    ],
  };

  const assets = [stepCheck, quiz1, quiz2, quiz3, quiz1Twin];
  const lessonHash = computeLessonBundleSha256(
    lesson as Record<string, unknown>,
    assets
  );

  const approvals: ApprovalsLedgerDocument = {
    schema_version: 1,
    approvals: [
      {
        target_type: 'lesson',
        target_id: lessonId,
        content_sha256: lessonHash,
        approved_by: 'home-reviewer',
        approved_at: '2026-12-28T00:00:00Z',
        adjudications: [
          {
            category: 'section_17_scope',
            status: 'resolved',
            rule_id: 'explicit_boundary_note',
            reviewer: 'home-reviewer',
            reviewed_at: '2026-12-28T00:00:00Z',
            notes: 'Home boundary note reviewed.',
          },
        ],
      },
    ],
  };

  return { syllabus, lesson, assets, approvals };
}

function makeGradedItem<TSlot extends string | null>(params: {
  itemId: string;
  slotId: TSlot;
  primaryTsId: string;
  difficulty: 'foundational' | 'applied' | 'architectural';
  status?: 'active' | 'retired';
  correctIndex: number;
  stem: string;
}): TSlot extends string ? TopicTestItemDocument : MockExamItemDocument {
  const optIds = [0, 1, 2, 3].map((i) => makeOpaqueOptionId(`${params.itemId}:${i}`));
  const texts = [
    'Branch the application loop directly on response.stop_reason values',
    'Validate returned structured fields against the expected schema first',
    'Parse conversational prose wording to infer whether tools ran properly',
    'Retry failed calls immediately without checking structured error replies',
  ];
  // Rotate options slightly so each question has distinct option wording & balanced lengths
  const rotated = texts.map((t, i) => `${t} (${params.itemId.slice(-2)}-${i + 1})`);
  const correctId = optIds[params.correctIndex];
  const flaws = [...DISTRACTOR_FLAW_TYPES];

  return {
    item_id: params.itemId,
    content_version: 1,
    ...(params.slotId !== null ? { slot_id: params.slotId } : { slot_id: null }),
    primary_task_statement_id: params.primaryTsId,
    secondary_task_statement_ids: [],
    difficulty: params.difficulty,
    stem_markdown: params.stem,
    source_refs: [
      {
        ref_type: 'section_key',
        ref_value: `${DEMO_F_DOCS_SLUG_1}#tool-loop`,
        scope_constraint: 'standard',
      },
    ],
    teaching_steps: [{ lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_1' }],
    status: params.status ?? 'active',
    options: optIds.map((option_id, idx) => ({
      option_id,
      text_markdown: rotated[idx],
      ...(option_id === correctId
        ? { distractor_flaw_type: null }
        : { distractor_flaw_type: flaws[idx % flaws.length] }),
    })),
    answer_key: {
      correct_option_id: correctId,
      per_option_rationales: Object.fromEntries(
        optIds.map((oid) => [
          oid,
          oid === correctId
            ? 'Correctly uses structured stop_reason and schema validation.'
            : 'Distractor fails to rely on structured control fields.',
        ])
      ),
      explanation_summary:
        'Check response.stop_reason and validate structured tool outputs in code.',
      grading_source_refs: [
        {
          ref_type: 'section_key',
          ref_value: `${DEMO_F_DOCS_SLUG_1}#tool-loop`,
          scope_constraint: 'standard',
        },
      ],
    },
  } as unknown as TSlot extends string ? TopicTestItemDocument : MockExamItemDocument;
}

async function writeHomeCourseFixture(
  homeDir: string,
  opts?: Parameters<typeof makeHomeLessonAndAssets>[0]
): Promise<ReturnType<typeof makeHomeLessonAndAssets>> {
  const fixture = makeHomeLessonAndAssets(opts);
  await fs.mkdir(path.join(homeDir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(homeDir, 'assets'), { recursive: true });

  await fs.writeFile(
    path.join(homeDir, 'syllabus.yaml'),
    stringifyYaml(fixture.syllabus),
    'utf8'
  );
  await fs.writeFile(
    path.join(homeDir, 'lessons', 'topic-1-1-lesson-1.yaml'),
    stringifyYaml(fixture.lesson),
    'utf8'
  );
  const assetRelPaths: string[] = [];
  for (const asset of fixture.assets) {
    const rel = `assets/${asset.asset_id}.yaml`;
    assetRelPaths.push(rel);
    await fs.writeFile(path.join(homeDir, rel), stringifyYaml(asset), 'utf8');
  }
  await fs.writeFile(
    path.join(homeDir, 'approvals.yaml'),
    stringifyYaml(fixture.approvals),
    'utf8'
  );
  await fs.writeFile(
    path.join(homeDir, 'release-manifest.yaml'),
    stringifyYaml({
      schema_version: 1,
      version_label: `ccar-f-home-${opts?.versionSuffix ?? 'v1'}`,
      pinecone_namespace: 'ns-home-test',
      syllabus: 'syllabus.yaml',
      lessons: ['lessons/topic-1-1-lesson-1.yaml'],
      widget_assets: assetRelPaths,
      topic_tests: [],
      mock_exams: [],
      approvals: 'approvals.yaml',
    }),
    'utf8'
  );
  return fixture;
}

interface DemoFCopyFixtureOptions {
  syllabusScope?: 'full' | 'subset';
  omitLearnerLabel?: boolean;
  learnerLabelSuffix?: string;
  includeExamAnswersFile?: boolean;
  examAnswersMap?: Record<string, string[]>;
  sharedEntryOverrides?: Partial<SharedLessonEntry>;
  includeMockExam?: boolean;
  includeRetiredTopicTestItem?: boolean;
  omitSharedLessonApproval?: boolean;
  sharedLessonAdjudications?: ContentApprovalDocument['adjudications'];
  syllabusOutOfScopeRules?: SyllabusDocument['out_of_scope_rules'];
  crossDomainTopic?: boolean;
  versionLabel?: string;
}

async function writeDemoFCopyFixture(
  publicDir: string,
  privateDir: string,
  opts: DemoFCopyFixtureOptions = {}
): Promise<{
  sharedEntry: SharedLessonEntry;
  sharedApprovalHash: string;
  activeTopicTestItemIds: string[];
  mockItemIds: string[];
  retiredTopicTestItemId?: string;
}> {
  await fs.mkdir(publicDir, { recursive: true });
  await fs.mkdir(path.join(privateDir, 'topic-tests'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'mock-exams'), { recursive: true });

  // Notice: demof-topic-1 belongs to demof-d1 AND lists demof-ts-2 from demof-d2 (cross-area Topic!)
  const syllabus: SyllabusDocument = {
    syllabus_scope: opts.syllabusScope ?? 'full',
    course_id: 'demo-f-shared-course',
    title: 'Demo Foundations with Shared Lessons',
    exam_code: 'demo-f',
    exam_guide_version: '1.0',
    summary: 'Demo exam testing Shared Lessons copy-publishing.',
    exam_domains: [
      {
        domain_id: 'demof-d1',
        title: 'Messages API & Tool Contracts',
        weight_percent: 50,
        display_order: 1,
      },
      {
        domain_id: 'demof-d2',
        title: 'Structured Outputs & Validation',
        weight_percent: 50,
        display_order: 2,
      },
    ],
    task_statements: [
      {
        task_statement_id: 'demof-ts-1',
        domain_id: 'demof-d1',
        title: 'Drive tool-use loops cleanly using response stop reasons',
        ...(opts.omitLearnerLabel
          ? {}
          : {
              learner_label: `Driving tool loops with response stop reasons${opts.learnerLabelSuffix ?? ''}`,
            }),
        description: 'Drive tool-use loops reliably.',
        exam_guide_version: '1.0',
        is_v1_2_addition: false,
        display_order: 1,
      },
      {
        task_statement_id: 'demof-ts-2',
        domain_id: 'demof-d2',
        title: 'Validate structured tool outputs in application code',
        ...(opts.omitLearnerLabel
          ? {}
          : { learner_label: 'Checking structured tool outputs in code' }),
        description: 'Validate structured outputs.',
        exam_guide_version: '1.0',
        is_v1_2_addition: false,
        display_order: 2,
      },
    ],
    topics: [
      {
        topic_id: 'demof-topic-1',
        domain_id: 'demof-d1',
        title: 'Tool Loops & Output Validation',
        summary: 'Cross-area topic covering demof-ts-1 (d1) and demof-ts-2 (d2).',
        task_statement_ids:
          opts.crossDomainTopic === false ? ['demof-ts-1'] : ['demof-ts-1', 'demof-ts-2'],
        display_order: 1,
      },
    ],
    out_of_scope_rules: opts.syllabusOutOfScopeRules ?? [],
  };

  const defaultSharedEntry: SharedLessonEntry = {
    lesson_id: 'topic-1-1-lesson-1',
    topic_id: 'demof-topic-1',
    display_order: 1,
    skills:
      opts.crossDomainTopic === false ? ['demof-ts-1'] : ['demof-ts-1', 'demof-ts-2'],
    sentences: [
      {
        step: 'beat_1',
        home_says: 'On the exam, your loop checks response.stop_reason',
        this_exam_says:
          'In Demo Foundations, your loop inspects response.stop_reason',
        exam_answer: true,
        id: 'loop-stop-reason',
      },
      {
        step: 'beat_1',
        field: 'starters',
        home_says: 'Why does the exam prefer stop_reason?',
        this_exam_says: 'Why does Demo Foundations rely on stop_reason?',
      },
      {
        step: 'beat_1',
        field: 'target_concept',
        home_says: 'In the exam, ',
        leave_out: true,
      },
      {
        step: 'beat_1',
        field: 'exam_traps',
        home_says: 'The exam expects stop_reason checks rather than string matching.',
        this_exam_says:
          'Demo Foundations tests stop_reason branching rather than text matching.',
      },
      {
        fact: 'stop_reason_fact',
        wrong_belief: 'Prose strings reliably indicate tool calls.',
        this_exam_says: 'Inspect response.stop_reason for tool_use before dispatching.',
        exam_answer: true,
      },
      {
        fact: 'guide_only_fact',
        this_exam_says: 'Structured stop_reason controls the tool loop cleanly.',
      },
      {
        fact: 'leave_out_fact',
        leave_out: true,
      },
    ],
    ...opts.sharedEntryOverrides,
  };

  const sharedApprovalHash = computeSharedLessonApprovalSha256(defaultSharedEntry);

  const ttItems: TopicTestItemDocument[] = [
    makeGradedItem({
      itemId: 'demof-q-loop-01',
      slotId: 'demof-slot-loop-01',
      primaryTsId: 'demof-ts-1',
      difficulty: 'foundational',
      correctIndex: 0,
      stem: 'Your tool handler executes after an API response arrives. Which response field indicates Claude requested a tool call?',
    }),
    makeGradedItem({
      itemId: 'demof-q-loop-02',
      slotId: 'demof-slot-loop-02',
      primaryTsId: 'demof-ts-1',
      difficulty: 'applied',
      correctIndex: 1,
      stem: 'During a multi-turn tool sequence, how should your controller decide whether to continue dispatching tools?',
    }),
    makeGradedItem({
      itemId: 'demof-q-schema-03',
      slotId: 'demof-slot-schema-03',
      primaryTsId: opts.crossDomainTopic === false ? 'demof-ts-1' : 'demof-ts-2',
      difficulty: 'applied',
      correctIndex: 2,
      stem: 'A downstream validator rejects malformed JSON fields from a tool call. Which safeguard catches invalid values cleanly?',
    }),
    makeGradedItem({
      itemId: 'demof-q-schema-04',
      slotId: 'demof-slot-schema-04',
      primaryTsId: opts.crossDomainTopic === false ? 'demof-ts-1' : 'demof-ts-2',
      difficulty: 'architectural',
      correctIndex: 3,
      stem: 'When orchestrating structured extraction across multiple steps, where should schema verification run before persistence?',
    }),
  ];

  let retiredTopicTestItemId: string | undefined;
  if (opts.includeRetiredTopicTestItem) {
    retiredTopicTestItemId = 'demof-q-retired-99';
    ttItems.push(
      makeGradedItem({
        itemId: retiredTopicTestItemId,
        slotId: 'demof-slot-retired-99',
        primaryTsId: 'demof-ts-1',
        difficulty: 'foundational',
        status: 'retired',
        correctIndex: 0,
        stem: 'Retired legacy prompt kept for historical audit records only.',
      })
    );
  }

  const topicTest: TopicTestDocument = {
    form_id: 'demof-tt-loop-end',
    stable_form_id: 'demof-tt-loop-end',
    form_kind: 'topic_test',
    form_role: 'end_of_topic',
    topic_id: 'demof-topic-1',
    title: 'Tool Loops & Validation Topic Test',
    slug: 'demof-tool-loops-topic-test',
    display_order: 1,
    description: 'Assesses tool loops and structured output checks.',
    items: ttItems,
  };

  const mockItems: MockExamItemDocument[] = [
    makeGradedItem({
      itemId: 'demof-q-mock-01',
      slotId: null,
      primaryTsId: 'demof-ts-1',
      difficulty: 'foundational',
      correctIndex: 0,
      stem: 'Mock scenario question 1: which API field signals pending tool execution in the production runner?',
    }),
    makeGradedItem({
      itemId: 'demof-q-mock-02',
      slotId: null,
      primaryTsId: 'demof-ts-1',
      difficulty: 'applied',
      correctIndex: 1,
      stem: 'Mock scenario question 2: how does the agent controller stop cleanly after the final assistant turn?',
    }),
    makeGradedItem({
      itemId: 'demof-q-mock-03',
      slotId: null,
      primaryTsId: 'demof-ts-2',
      difficulty: 'applied',
      correctIndex: 2,
      stem: 'Mock scenario question 3: which runtime check validates structured JSON fields before database writes?',
    }),
    makeGradedItem({
      itemId: 'demof-q-mock-04',
      slotId: null,
      primaryTsId: 'demof-ts-2',
      difficulty: 'architectural',
      correctIndex: 3,
      stem: 'Mock scenario question 4: how should application validation separate transient errors from schema violations?',
    }),
  ];

  const scenario: MockScenarioDocument = {
    scenario_id: 'demof-scen-1',
    archetype: 'A1',
    title: 'Order Resolution Runner',
    body_markdown: 'A support runner executes structured tools and validates outputs cleanly across turns.',
    artifacts: [
      {
        artifact_id: 'art_loop',
        title: 'runner.ts',
        kind: 'code',
        content: 'if (response.stop_reason === "tool_use") { dispatchTools(); }',
      },
    ],
    source_refs: [
      {
        ref_type: 'section_key',
        ref_value: `${DEMO_F_DOCS_SLUG_1}#tool-loop`,
        scope_constraint: 'standard',
      },
    ],
    display_order: 1,
    items: mockItems,
  };

  const includeMock = opts.includeMockExam !== false;
  const allItems = [...ttItems, ...(includeMock ? mockItems : [])];
  const approvalsList: ContentApprovalDocument[] = [];
  if (!opts.omitSharedLessonApproval) {
    approvalsList.push({
      target_type: 'shared_lesson',
      target_id: defaultSharedEntry.lesson_id,
      content_sha256: sharedApprovalHash,
      approved_by: 'copy-reviewer',
      approved_at: '2026-12-28T01:00:00Z',
      adjudications: opts.sharedLessonAdjudications ?? [],
    });
  }
  if (includeMock) {
    approvalsList.push({
      target_type: 'scenario',
      target_id: scenario.scenario_id,
      content_sha256: computeScenarioContentSha256(scenario),
      approved_by: 'copy-reviewer',
      approved_at: '2026-12-28T01:00:00Z',
      adjudications: [],
    });
  }
  for (const item of allItems) {
    approvalsList.push({
      target_type: 'item',
      target_id: item.item_id,
      content_sha256: computeItemContentSha256(item as Record<string, unknown>),
      approved_by: 'copy-reviewer',
      approved_at: '2026-12-28T01:00:00Z',
      adjudications: [],
    });
  }

  const blindSolveReviews = allItems
    .filter((i) => i.status === 'active')
    .map((item) => ({
      item_id: item.item_id,
      content_sha256: computeItemContentSha256(item as Record<string, unknown>),
      reviewer: 'blind-solver',
      solved_at: '2026-12-28T01:05:00Z',
      selected_option_id: item.answer_key.correct_option_id,
      blind_solve_status: 'agreed' as const,
    }));

  await fs.writeFile(path.join(publicDir, 'syllabus.yaml'), stringifyYaml(syllabus), 'utf8');
  await fs.writeFile(
    path.join(publicDir, 'shared-lessons.yaml'),
    stringifyYaml({
      schema_version: 1,
      exam: 'demo-f',
      shared_lessons: [defaultSharedEntry],
    }),
    'utf8'
  );
  await fs.writeFile(
    path.join(privateDir, 'topic-tests', 'demof-tt-loop-end.yaml'),
    stringifyYaml(topicTest),
    'utf8'
  );
  if (includeMock) {
    await fs.writeFile(
      path.join(privateDir, 'mock-exams', 'demof-mock-1.yaml'),
      stringifyYaml({
        form_id: 'demof-mock-1',
        stable_form_id: 'demof-mock-1',
        form_kind: 'mock_exam',
        form_role: 'mock',
        title: 'Demo Foundations Mock 1',
        slug: 'demof-mock-1',
        time_limit_seconds: 7200,
        display_order: 1,
        description: 'Demo mock exam.',
        scenarios: [scenario],
      }),
      'utf8'
    );
  }
  await fs.writeFile(
    path.join(privateDir, 'approvals.yaml'),
    stringifyYaml({
      schema_version: 1,
      approvals: approvalsList,
      blind_solve_reviews: blindSolveReviews,
    }),
    'utf8'
  );

  const includeAnswers = opts.includeExamAnswersFile !== false;
  if (includeAnswers) {
    const entryToItems = opts.examAnswersMap ?? {
      'topic-1-1-lesson-1:loop-stop-reason': ['demof-q-loop-01'],
      'topic-1-1-lesson-1:stop_reason_fact': ['demof-q-loop-01', 'demof-q-loop-02'],
    };
    await fs.writeFile(
      path.join(privateDir, 'shared-lesson-exam-answers.yaml'),
      stringifyYaml({
        schema_version: 1,
        checked_date: '2026-12-28',
        entry_to_items: entryToItems,
      }),
      'utf8'
    );
  }

  await fs.writeFile(
    path.join(publicDir, 'release-manifest.yaml'),
    stringifyYaml({
      schema_version: 1,
      version_label: opts.versionLabel ?? 'demo-f-shared-v1',
      pinecone_namespace: 'ns-demo-shared',
      syllabus: 'syllabus.yaml',
      lessons: [],
      widget_assets: [],
      topic_tests: ['private:topic-tests/demof-tt-loop-end.yaml'],
      mock_exams: includeMock ? ['private:mock-exams/demof-mock-1.yaml'] : [],
      approvals: 'private:approvals.yaml',
      shared_lessons: 'shared-lessons.yaml',
      ...(includeAnswers
        ? { shared_lesson_exam_answers: 'private:shared-lesson-exam-answers.yaml' }
        : {}),
    }),
    'utf8'
  );

  return {
    sharedEntry: defaultSharedEntry,
    sharedApprovalHash,
    activeTopicTestItemIds: ttItems
      .filter((i) => i.status === 'active')
      .map((i) => i.item_id),
    mockItemIds: mockItems.map((i) => i.item_id),
    retiredTopicTestItemId,
  };
}

function makeChunk(
  partial: Partial<RetrievedChunk> &
    Pick<
      RetrievedChunk,
      'id' | 'docSlug' | 'docTitle' | 'sectionKey' | 'headingPath' | 'citationUrl' | 'chunkText'
    >
): RetrievedChunk {
  return {
    sourcePortal: 'platform',
    scopeStatus: 'core',
    docVersion: '2026-12-28',
    chunkIndex: 0,
    chunkCount: 1,
    examDomains: ['demof-d1'],
    productArea: 'tool_use',
    symbols: [],
    taskStatements: [],
    score: 0.9,
    ...partial,
  };
}

function createDemoFPineconeAdapter(opts?: {
  guideUrl?: string;
  includeHomeGuideChunk?: boolean;
  extraChunks?: RetrievedChunk[];
}): PineconeTestAdapter {
  const guideUrl = opts?.guideUrl ?? `${DEMO_F_GUIDE_URL}#page=4`;
  const chunks: RetrievedChunk[] = [
    makeChunk({
      id: 'chunk_demo_docs_1',
      docSlug: DEMO_F_DOCS_SLUG_1,
      docTitle: 'How Tool Use Works',
      sectionKey: `${DEMO_F_DOCS_SLUG_1}#tool-loop`,
      headingPath: 'Tool Use > Tool Loop',
      citationUrl:
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-loop',
      chunkText:
        'Tool-use loops branch on response.stop_reason for tool_use to decide when to invoke tools and send tool_result blocks cleanly.',
      examDomains: ['demof-d1'],
      taskStatements: ['demof-ts-1'],
      score: 0.95,
    }),
    makeChunk({
      id: 'chunk_demo_guide_1',
      docSlug: DEMO_F_GUIDE_DOC_SLUG,
      docTitle: 'Demo Foundations Exam Guide',
      sectionKey: `${DEMO_F_GUIDE_DOC_SLUG}#skill-loop`,
      headingPath: 'Domain 1 > Tool Loops',
      citationUrl: guideUrl,
      chunkText:
        'Demo Foundations guide: drive tool-use loops cleanly using response.stop_reason.',
      examDomains: ['demof-d1'],
      taskStatements: ['demof-ts-1'],
      score: 0.9,
    }),
    makeChunk({
      id: 'chunk_demo_guide_2',
      docSlug: DEMO_F_GUIDE_DOC_SLUG,
      docTitle: 'Demo Foundations Exam Guide',
      sectionKey: `${DEMO_F_GUIDE_DOC_SLUG}#skill-schema`,
      headingPath: 'Domain 2 > Structured Output Validation',
      citationUrl: `${DEMO_F_GUIDE_URL}#page=5`,
      chunkIndex: 1,
      chunkText:
        'Demo Foundations guide: validate structured outputs in application code.',
      examDomains: ['demof-d2'],
      taskStatements: ['demof-ts-2'],
      score: 0.88,
    }),
    ...(opts?.includeHomeGuideChunk
      ? [
          makeChunk({
            id: 'chunk_home_guide_1',
            docSlug: EXAM_GUIDE_DOC_SLUG,
            docTitle: 'CCA-F Exam Guide v1.2',
            sectionKey: `${EXAM_GUIDE_DOC_SLUG}#task-1-1`,
            headingPath: 'Domain 1 > Task Statement 1.1',
            citationUrl: `${HOME_GUIDE_URL}#task-1-1`,
            chunkText: 'Task Statement 1.1: Design agentic loops on CCA-F.',
            examDomains: ['d1'],
            taskStatements: ['1.1'],
            score: 0.92,
          }),
        ]
      : []),
    ...(opts?.extraChunks ?? []),
  ];

  return createInMemoryPineconeAdapter(chunks);
}

describe('#207 Shared Lessons publish, cross-area Topics, coverage, Gate 2/3 & status', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  const tempDirs: string[] = [];

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('shared_lessons_pub');
    const migRes = await runMigrations({ connectionString: db.connectionString });
    expect(migRes.applied).toContain('0034_shared_lessons_and_learner_label.sql');
    pool = new Pool({ connectionString: db.connectionString });
  });

  afterAll(async () => {
    if (pool) await pool.end();
    if (db) await db.drop();
    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('keeps ccar-f same-domain Topic check strict, allows non-ccar-f cross-area skills, and rejects unknown IDs on every exam', () => {
    // 1. ccar-f rejects cross-domain Task Statement in a Topic
    const ccarFCross = SyllabusSchema.safeParse({
      syllabus_scope: 'subset',
      course_id: 'ccar-f-bad',
      title: 'CCAR-F',
      exam_code: 'ccar-f',
      exam_guide_version: '1.2',
      summary: 'Summary',
      exam_domains: [
        { domain_id: 'd1', title: 'D1', weight_percent: 50, display_order: 1 },
        { domain_id: 'd2', title: 'D2', weight_percent: 50, display_order: 2 },
      ],
      task_statements: [
        {
          task_statement_id: '1.1',
          domain_id: 'd1',
          title: 'TS 1.1',
          description: 'Desc',
          exam_guide_version: '1.2',
          display_order: 1,
        },
        {
          task_statement_id: '2.1',
          domain_id: 'd2',
          title: 'TS 2.1',
          description: 'Desc',
          exam_guide_version: '1.2',
          display_order: 2,
        },
      ],
      topics: [
        {
          topic_id: 'topic-1-1',
          domain_id: 'd1',
          title: 'Topic 1.1',
          summary: 'Cross-domain not allowed on ccar-f',
          task_statement_ids: ['1.1', '2.1'],
          display_order: 1,
        },
      ],
      out_of_scope_rules: [
        {
          rule_id: 'r1',
          title: 'R1',
          section_ref: '§17',
          description: 'D',
          redirect_concept: 'C',
          keywords: ['forbidden'],
        },
      ],
    });
    expect(ccarFCross.success).toBe(false);

    // 2. Non-ccar-f (demo-f) ACCEPTS a Topic with a known cross-area skill from another domain
    const demoFCross = SyllabusSchema.safeParse({
      syllabus_scope: 'subset',
      course_id: 'demo-f-ok',
      title: 'Demo-F',
      exam_code: 'demo-f',
      exam_guide_version: '1.0',
      summary: 'Summary',
      exam_domains: [
        { domain_id: 'demof-d1', title: 'D1', weight_percent: 50, display_order: 1 },
        { domain_id: 'demof-d2', title: 'D2', weight_percent: 50, display_order: 2 },
      ],
      task_statements: [
        {
          task_statement_id: 'demof-ts-1',
          domain_id: 'demof-d1',
          title: 'TS 1',
          learner_label: 'Skill 1',
          description: 'Desc',
          exam_guide_version: '1.0',
          display_order: 1,
        },
        {
          task_statement_id: 'demof-ts-2',
          domain_id: 'demof-d2',
          title: 'TS 2',
          learner_label: 'Skill 2',
          description: 'Desc',
          exam_guide_version: '1.0',
          display_order: 2,
        },
      ],
      topics: [
        {
          topic_id: 'demof-topic-1',
          domain_id: 'demof-d1',
          title: 'Mixed Topic',
          summary: 'Lists known cross-domain skill demof-ts-2',
          task_statement_ids: ['demof-ts-1', 'demof-ts-2'],
          display_order: 1,
        },
      ],
      out_of_scope_rules: [],
    });
    expect(demoFCross.success).toBe(true);

    // 3. Unknown skill ID and unknown domain ID still fail on non-ccar-f
    const demoFUnknownSkill = SyllabusSchema.safeParse({
      ...(demoFCross.success ? demoFCross.data : {}),
      topics: [
        {
          topic_id: 'demof-topic-1',
          domain_id: 'demof-d1',
          title: 'Bad Topic',
          summary: 'Unknown skill',
          task_statement_ids: ['demof-ts-999'],
          display_order: 1,
        },
      ],
    });
    expect(demoFUnknownSkill.success).toBe(false);

    const demoFUnknownDomain = SyllabusSchema.safeParse({
      ...(demoFCross.success ? demoFCross.data : {}),
      topics: [
        {
          topic_id: 'demof-topic-1',
          domain_id: 'demof-d8',
          title: 'Bad Domain Topic',
          summary: 'Unknown domain',
          task_statement_ids: ['demof-ts-1'],
          display_order: 1,
        },
      ],
    });
    expect(demoFUnknownDomain.success).toBe(false);
  });

  it('blocks missing non-Architect learner_label, excludes learner_label from manifest_hash, and populates task_statements.learner_label on publish', async () => {
    const root = await makeTempDir('shared-learner-label-');
    const homeDir = path.join(root, 'content');
    const demoPub = path.join(root, 'content', 'courses', 'demo-f');
    const demoPriv = path.join(root, 'private-demo-f');
    await writeHomeCourseFixture(homeDir);

    // Contract without learner_label on demof-ts-1 AND syllabus without learner_label -> MUST block!
    await writeDemoFCopyFixture(demoPub, demoPriv, { omitLearnerLabel: true });
    const contractMissingLabel = createSharedDemoFContract({
      taskStatements: createSharedDemoFContract().taskStatements.map((ts) => ({
        ...ts,
        learner_label: undefined,
      })),
    });

    const badReport = await validateContentRelease({
      publicDir: demoPub,
      privateDir: demoPriv,
      exam: 'demo-f',
      examContractOverride: contractMissingLabel,
    });
    expect(badReport.ok).toBe(false);
    expect(badReport.blockers.map((b) => b.code)).toContain(
      'MISSING_TASK_STATEMENT_LEARNER_LABEL'
    );

    // Editing syllabus learner_label MUST NOT change manifest_hash!
    await writeDemoFCopyFixture(demoPub, demoPriv, {
      omitLearnerLabel: false,
      learnerLabelSuffix: ' (v1 wording)',
    });
    const loadedA = await loadContentRelease({
      dir: demoPub,
      privateDir: demoPriv,
      requireApprovals: false,
      examContractOverride: createSharedDemoFContract(),
    });
    await writeDemoFCopyFixture(demoPub, demoPriv, {
      omitLearnerLabel: false,
      learnerLabelSuffix: ' (v2 revised wording)',
    });
    const loadedB = await loadContentRelease({
      dir: demoPub,
      privateDir: demoPriv,
      requireApprovals: false,
      examContractOverride: createSharedDemoFContract(),
    });
    expect(loadedA.manifestHash).toBe(loadedB.manifestHash);
  });

  it('publishes copy from disk, ignores Home out_of_scope_guardrails, enforces server-side §17 DI, strips Home guide, keeps passage-less facts valid, enforces exam_answer coverage on hidden vs open-course without --private-dir, and tracks differing copies in release status', async () => {
    const root = await makeTempDir('shared-full-lifecycle-');
    const homeDir = path.join(root, 'content');
    const coursesDir = path.join(root, 'content', 'courses');
    const demoPub = path.join(coursesDir, 'demo-f');
    const demoPriv = path.join(root, 'private-demo-f');

    await writeHomeCourseFixture(homeDir, {
      includeHomeGuideRefs: true,
      homeSummaryExtra: 'Home summary mentions forbidden_demo_token_xyz',
    });

    // 1. Test server-side off-limits DI: custom contract rule catches a token in post-replacement text,
    //    ignores Home lesson.summary, and clears once adjudicated on `shared_lesson:<lesson_id>`.
    const demoContractWithScanner = createSharedDemoFContract({
      offLimitsPolicy: {
        requireNonEmptySyllabusOutOfScopeRules: false,
        showsNotOnExamSection: false,
        contentScannerPatterns: [
          {
            ruleId: 'demo_custom_offlimits',
            reason: 'Custom Demo off-limits pattern',
            pattern: /\bforbidden_demo_token_xyz\b/i,
          },
        ],
        excludedUrlSubtreeRules: [],
        aboutExamExclusions: [],
      },
    });

    await writeDemoFCopyFixture(demoPub, demoPriv, {
      versionLabel: 'demo-f-v1-offlimits-clean',
    });
    // Home summary has `forbidden_demo_token_xyz`, but copied lesson.summary is excluded from scanning!
    const summaryExcludedReport = await validateContentRelease({
      publicDir: demoPub,
      privateDir: demoPriv,
      exam: 'demo-f',
      examContractOverride: demoContractWithScanner,
    });
    expect(summaryExcludedReport.blockers).toEqual([]);
    expect(summaryExcludedReport.ok).toBe(true);

    // Now inject `forbidden_demo_token_xyz` into post-replacement `this_exam_says`: must block!
    await writeDemoFCopyFixture(demoPub, demoPriv, {
      sharedEntryOverrides: {
        sentences: [
          {
            step: 'beat_1',
            home_says: 'On the exam, your loop checks response.stop_reason',
            this_exam_says:
              'In Demo Foundations, forbidden_demo_token_xyz triggers response.stop_reason',
            exam_answer: true,
            id: 'loop-stop-reason',
          },
          {
            step: 'beat_1',
            field: 'starters',
            home_says: 'Why does the exam prefer stop_reason?',
            this_exam_says: 'Why does Demo Foundations rely on stop_reason?',
          },
          {
            step: 'beat_1',
            field: 'target_concept',
            home_says: 'In the exam, ',
            leave_out: true,
          },
          {
            step: 'beat_1',
            field: 'exam_traps',
            home_says: 'The exam expects stop_reason checks rather than string matching.',
            this_exam_says:
              'Demo Foundations tests stop_reason branching rather than text matching.',
          },
          {
            fact: 'stop_reason_fact',
            wrong_belief: 'Prose strings reliably indicate tool calls.',
            this_exam_says: 'Inspect response.stop_reason for tool_use before dispatching.',
            exam_answer: true,
          },
          {
            fact: 'guide_only_fact',
            this_exam_says: 'Structured stop_reason controls the tool loop cleanly.',
          },
          { fact: 'leave_out_fact', leave_out: true },
        ],
      },
    });
    const offLimitsBlocked = await validateContentRelease({
      publicDir: demoPub,
      privateDir: demoPriv,
      exam: 'demo-f',
      examContractOverride: demoContractWithScanner,
    });
    expect(offLimitsBlocked.ok).toBe(false);
    expect(
      offLimitsBlocked.blockers.some((b) => b.code === 'SECTION_17_EXCLUSION_VIOLATION')
    ).toBe(true);

    // Adjudicating `demo_custom_offlimits` on `shared_lesson:topic-1-1-lesson-1` resolves it!
    await writeDemoFCopyFixture(demoPub, demoPriv, {
      sharedEntryOverrides: {
        sentences: [
          {
            step: 'beat_1',
            home_says: 'On the exam, your loop checks response.stop_reason',
            this_exam_says:
              'In Demo Foundations, forbidden_demo_token_xyz triggers response.stop_reason',
            exam_answer: true,
            id: 'loop-stop-reason',
          },
          {
            step: 'beat_1',
            field: 'starters',
            home_says: 'Why does the exam prefer stop_reason?',
            this_exam_says: 'Why does Demo Foundations rely on stop_reason?',
          },
          {
            step: 'beat_1',
            field: 'target_concept',
            home_says: 'In the exam, ',
            leave_out: true,
          },
          {
            step: 'beat_1',
            field: 'exam_traps',
            home_says: 'The exam expects stop_reason checks rather than string matching.',
            this_exam_says:
              'Demo Foundations tests stop_reason branching rather than text matching.',
          },
          {
            fact: 'stop_reason_fact',
            wrong_belief: 'Prose strings reliably indicate tool calls.',
            this_exam_says: 'Inspect response.stop_reason for tool_use before dispatching.',
            exam_answer: true,
          },
          {
            fact: 'guide_only_fact',
            this_exam_says: 'Structured stop_reason controls the tool loop cleanly.',
          },
          { fact: 'leave_out_fact', leave_out: true },
        ],
      },
      sharedLessonAdjudications: [
        {
          category: 'section_17_scope',
          status: 'resolved',
          rule_id: 'demo_custom_offlimits',
          reviewer: 'copy-reviewer',
          reviewed_at: '2026-12-28T01:00:00Z',
          notes: 'Scoped contrast mention approved for Demo Foundations.',
        },
      ],
    });
    const offLimitsAdjudicated = await validateContentRelease({
      publicDir: demoPub,
      privateDir: demoPriv,
      exam: 'demo-f',
      examContractOverride: demoContractWithScanner,
    });
    expect(offLimitsAdjudicated.ok).toBe(true);

    // 2. Test `exam_answer: true` coverage:
    //    - Unknown key / retired item / mock-only item block validation
    await writeDemoFCopyFixture(demoPub, demoPriv, {
      includeRetiredTopicTestItem: true,
      examAnswersMap: {
        'topic-1-1-lesson-1:nonexistent-entry': ['demof-q-loop-01'],
        'topic-1-1-lesson-1:loop-stop-reason': ['demof-q-retired-99'],
        'topic-1-1-lesson-1:stop_reason_fact': ['demof-q-mock-01'],
      },
    });
    const badAnswersReport = await validateContentRelease({
      publicDir: demoPub,
      privateDir: demoPriv,
      exam: 'demo-f',
      examContractOverride: createSharedDemoFContract(),
    });
    expect(badAnswersReport.ok).toBe(false);
    expect(
      badAnswersReport.blockers.some((b) => b.code === 'SHARED_LESSON_EXAM_ANSWER_UNKNOWN_KEY')
    ).toBe(true);
    expect(
      badAnswersReport.blockers.some((b) => b.code === 'SHARED_LESSON_EXAM_ANSWER_INVALID_ITEM')
    ).toBe(true);

    // 3. Uncovered `exam_answer: true` WARNS under `hidden_course`, BLOCKS under `full_course` and DB-only `open-course`!
    const contract = createSharedDemoFContract();
    const adapter = createDemoFPineconeAdapter({ includeHomeGuideChunk: true });
    const samples = makeSampleFingerprints(3);

    // First publish & activate Home (`ccar-f`) release v1
    await publishRelease({
      dir: homeDir,
      exam: 'ccar-f',
      releaseId: 'rel_ccarf_home_v1',
      namespace: 'ns_home_v1',
      releaseProfile: 'fixture_slice',
      databaseUrl: db.connectionString,
      coursesDir: path.join(root, 'empty-courses-none'),
    });
    await activateRelease({
      exam: 'ccar-f',
      releaseId: 'rel_ccarf_home_v1',
      namespace: 'ns_home_v1',
      releaseProfile: 'fixture_slice',
      databaseUrl: db.connectionString,
    });

    // Verify ccar-f task_statements.learner_label is NULL
    const ccarfTsRes = await pool.query<{ learner_label: string | null }>(
      `SELECT learner_label FROM task_statements WHERE content_release_id = 'rel_ccarf_home_v1'`
    );
    expect(ccarfTsRes.rows.every((r) => r.learner_label === null)).toBe(true);

    // Write Demo-F with ONLY ONE of the two `exam_answer: true` entries covered (`stop_reason_fact` left uncovered)
    await writeDemoFCopyFixture(demoPub, demoPriv, {
      versionLabel: 'demo-f-uncovered-v1',
      examAnswersMap: {
        'topic-1-1-lesson-1:loop-stop-reason': ['demof-q-loop-01'],
      },
    });

    // `full_course` MUST block on uncovered `exam_answer: true`
    await expect(
      publishRelease({
        dir: demoPub,
        privateDir: demoPriv,
        homePublicDir: homeDir,
        exam: 'demo-f',
        releaseId: 'rel_demof_full_blocked',
        namespace: 'ns_demof_v1',
        releaseProfile: 'full_course',
        databaseUrl: db.connectionString,
        examContractOverride: contract,
        pineconeAdapter: adapter,
        sampleFingerprints: samples,
        goldenQueries: contract.goldenRetrievalQueries as GoldenRetrievalQuery[],
        enforceLatencyGate: false,
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ReleaseGateError &&
        err.report.blockers.some((b) => b.code === 'SHARED_LESSON_EXAM_ANSWER_UNCOVERED')
    );

    // `hidden_course` WARNS and succeeds!
    const hiddenPub = await publishRelease({
      dir: demoPub,
      privateDir: demoPriv,
      homePublicDir: homeDir,
      exam: 'demo-f',
      releaseId: 'rel_demof_hidden_v1',
      namespace: 'ns_demof_v1',
      releaseProfile: 'hidden_course',
      databaseUrl: db.connectionString,
      examContractOverride: contract,
      pineconeAdapter: adapter,
      sampleFingerprints: samples,
      goldenQueries: contract.goldenRetrievalQueries as GoldenRetrievalQuery[],
      enforceLatencyGate: false,
    });
    expect(hiddenPub.ok).toBe(true);
    expect(
      hiddenPub.gateReport?.warnings.some(
        (w) => w.code === 'SHARED_LESSON_EXAM_ANSWER_UNCOVERED'
      )
    ).toBe(true);

    // Verify DB persistence: target topic_id, home_exam_id, course_fit_json, unchanged Home blueprint & content_sha256,
    // contract-populated task_statements.learner_label, ID-only qa_metadata.shared_lesson_exam_answers!
    const copyRowRes = await pool.query<{
      topic_id: string;
      display_order: number;
      home_exam_id: string | null;
      course_fit_json: Record<string, unknown> | null;
      content_sha256: string;
      blueprint_topic_id: string;
    }>(
      `SELECT topic_id, display_order, home_exam_id, course_fit_json, content_sha256,
              blueprint_json->>'topic_id' AS blueprint_topic_id
         FROM lessons
        WHERE content_release_id = 'rel_demof_hidden_v1'
          AND lesson_id = 'topic-1-1-lesson-1'`
    );
    const homeRowRes = await pool.query<{ content_sha256: string }>(
      `SELECT content_sha256 FROM lessons
        WHERE content_release_id = 'rel_ccarf_home_v1'
          AND lesson_id = 'topic-1-1-lesson-1'`
    );
    expect(copyRowRes.rows[0].topic_id).toBe('demof-topic-1');
    expect(copyRowRes.rows[0].display_order).toBe(1);
    expect(copyRowRes.rows[0].home_exam_id).toBe('ccar-f');
    expect(copyRowRes.rows[0].course_fit_json?.skills).toEqual(['demof-ts-1', 'demof-ts-2']);
    expect(copyRowRes.rows[0].blueprint_topic_id).toBe('topic-1-1'); // unchanged Home blueprint!
    expect(copyRowRes.rows[0].content_sha256).toBe(homeRowRes.rows[0].content_sha256);

    const demoTsRes = await pool.query<{
      task_statement_id: string;
      learner_label: string | null;
    }>(
      `SELECT task_statement_id, learner_label
         FROM task_statements
        WHERE content_release_id = 'rel_demof_hidden_v1'
        ORDER BY display_order ASC`
    );
    expect(demoTsRes.rows).toEqual([
      {
        task_statement_id: 'demof-ts-1',
        learner_label: 'Driving tool loops with response stop reasons',
      },
      {
        task_statement_id: 'demof-ts-2',
        learner_label: 'Checking structured tool outputs in code',
      },
    ]);

    const manifestJsonRes = await pool.query<{
      shared_answers: Record<string, string[]> | null;
    }>(
      `SELECT manifest_json->'qa_metadata'->'shared_lesson_exam_answers' AS shared_answers
         FROM content_releases
        WHERE id = 'rel_demof_hidden_v1'`
    );
    expect(manifestJsonRes.rows[0].shared_answers).toEqual({
      'topic-1-1-lesson-1:loop-stop-reason': ['demof-q-loop-01'],
    });

    // Verify `loadPersistedReleaseForGates` reconstructs `shared_lessons` and excludes `learner_label` from `syllabus`!
    const client = await pool.connect();
    try {
      const persisted = await loadPersistedReleaseForGates(client, 'rel_demof_hidden_v1');
      expect(persisted.manifestHashMismatch).toBeNull();
      expect(persisted.loaded.sharedLessons).toHaveLength(1);
      expect(persisted.loaded.sharedLessons?.[0].lesson_id).toBe('topic-1-1-lesson-1');
      expect(persisted.loaded.syllabus.task_statements[0]).not.toHaveProperty('learner_label');
      expect(persisted.loaded.lessons[0].sharedCopy?.entry.topic_id).toBe('demof-topic-1');

      // Also verify `runLessonFactsCheck` accepts `< 3` retained facts when `leave_out` is used (2 retained + 1 left_out = 3)
      const factsFindings = runLessonFactsCheck(persisted.loaded, {
        releaseMode: true,
        isActivation: false,
        allowedDocSlugs: new Set([...contract.allowedDocSlugs, contract.guide.docSlug]),
      });
      expect(factsFindings).toEqual([]);
    } finally {
      client.release();
    }

    // Verify `loadLessonFacts` strips Home-guide sources/official_url, keeps passage-less `guide_only_fact` valid,
    // removes `leave_out_fact`, and applies `stop_reason_fact` replacements!
    const runtimeFacts = await loadLessonFacts({
      activeRelease: {
        contentReleaseId: 'rel_demof_hidden_v1',
        pineconeNamespace: 'ns_demof_v1',
        corpusVersion: null,
        versionLabel: 'demo-f-uncovered-v1',
        manifestHash: '0'.repeat(64),
        activatedBy: 'test',
        activatedAt: '2026-12-28T01:00:00Z',
      },
      lessonId: 'topic-1-1-lesson-1',
      db: pool,
    });
    expect(runtimeFacts.map((f) => f.id)).toEqual(['stop_reason_fact', 'guide_only_fact']);
    expect(runtimeFacts[0].wrongBelief).toBe('Prose strings reliably indicate tool calls.');
    expect(runtimeFacts[0].fact).toBe(
      'Inspect response.stop_reason for tool_use before dispatching.'
    );
    expect(runtimeFacts[0].sources).toEqual([`${DEMO_F_DOCS_SLUG_1}#tool-loop`]);
    expect(runtimeFacts[0].officialUrl).toBeNull();
    // Passage-less fact survived without dropping all facts to `[]`!
    expect(runtimeFacts[1].sources).toEqual([]);
    expect(runtimeFacts[1].officialUrl).toBeNull();
    expect(runtimeFacts[1].fact).toBe(
      'Structured stop_reason controls the tool loop cleanly.'
    );

    // Activate hidden release (works with ZERO `--private-dir`!)
    await activateRelease({
      exam: 'demo-f',
      releaseId: 'rel_demof_hidden_v1',
      namespace: 'ns_demof_v1',
      releaseProfile: 'hidden_course',
      databaseUrl: db.connectionString,
      examContractOverride: contract,
      pineconeAdapter: adapter,
      goldenQueries: contract.goldenRetrievalQueries as GoldenRetrievalQuery[],
      enforceLatencyGate: false,
    });

    // DB-only `release status` reports `SHARED_LESSON_EXAM_ANSWER_UNCOVERED` in `openGaps` and `differingSharedLessonCopies: []`!
    const statusHidden = await getReleaseStatus({
      databaseUrl: db.connectionString,
      examContractOverride: contract,
    });
    const demoStatus1 = statusHidden.exams.find((e) => e.examId === 'demo-f');
    expect(demoStatus1?.differingSharedLessonCopies).toEqual([]);
    expect(demoStatus1?.openGaps?.readyToOpen).toBe(false);
    expect(
      demoStatus1?.openGaps?.blockerCountsByCode?.SHARED_LESSON_EXAM_ANSWER_UNCOVERED
    ).toBe(1);

    // DB-only `open-course` (ZERO `--private-dir`) MUST block on the persisted uncovered entry!
    await expect(
      openCourse({
        exam: 'demo-f',
        reason: 'Attempt open with uncovered exam_answer',
        databaseUrl: db.connectionString,
        examContractOverride: contract,
        pineconeAdapter: adapter,
        goldenQueries: contract.goldenRetrievalQueries as GoldenRetrievalQuery[],
        enforceLatencyGate: false,
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ReleaseGateError &&
        err.report.blockers.some((b) => b.code === 'SHARED_LESSON_EXAM_ANSWER_UNCOVERED')
    );

    // 4. Now cover BOTH `exam_answer: true` entries -> publish, activate, and DB-only `open-course` ALL PASS!
    await writeDemoFCopyFixture(demoPub, demoPriv, {
      versionLabel: 'demo-f-covered-v2',
    });
    const fullPub = await publishRelease({
      dir: demoPub,
      privateDir: demoPriv,
      homePublicDir: homeDir,
      exam: 'demo-f',
      releaseId: 'rel_demof_full_v2',
      namespace: 'ns_demof_v1',
      releaseProfile: 'full_course',
      databaseUrl: db.connectionString,
      examContractOverride: contract,
      pineconeAdapter: adapter,
      sampleFingerprints: samples,
      goldenQueries: contract.goldenRetrievalQueries as GoldenRetrievalQuery[],
      enforceLatencyGate: false,
    });
    expect(fullPub.ok).toBe(true);

    // Verify stored Step sources for `demo-f` matched `exam-guide/demo-f-v1.0` via `chunk.taskStatements`
    // and NEVER stored `exam-guide/ccar-f-v1.2`!
    const storedStepSourcesRes = await pool.query<{ doc_slug: string; origin: string }>(
      `SELECT doc_slug, origin FROM lesson_step_sources
        WHERE content_release_id = 'rel_demof_full_v2'
          AND lesson_id = 'topic-1-1-lesson-1'`
    );
    expect(storedStepSourcesRes.rows.some((r) => r.doc_slug === DEMO_F_GUIDE_DOC_SLUG)).toBe(true);
    expect(storedStepSourcesRes.rows.some((r) => r.doc_slug === EXAM_GUIDE_DOC_SLUG)).toBe(false);

    await activateRelease({
      exam: 'demo-f',
      releaseId: 'rel_demof_full_v2',
      namespace: 'ns_demof_v1',
      releaseProfile: 'full_course',
      databaseUrl: db.connectionString,
      examContractOverride: contract,
      pineconeAdapter: adapter,
      goldenQueries: contract.goldenRetrievalQueries as GoldenRetrievalQuery[],
      enforceLatencyGate: false,
    });

    const opened = await openCourse({
      exam: 'demo-f',
      reason: 'All exam_answer entries covered in Postgres',
      databaseUrl: db.connectionString,
      examContractOverride: contract,
      pineconeAdapter: adapter,
      goldenQueries: contract.goldenRetrievalQueries as GoldenRetrievalQuery[],
      enforceLatencyGate: false,
    });
    expect(opened.ok).toBe(true);
    expect(opened.alreadyLive).toBe(false);

    // 5. Edit Home Lesson on disk (breaking `home_says` and changing `fact_id`) and publish Home v2:
    //    - Must emit non-blocking `siblingWarnings` from disk with <= 30 DB queries!
    //    - After activating Home v2, `release status` must list `topic-1-1-lesson-1` in `demo-f` `differingSharedLessonCopies`!
    await writeHomeCourseFixture(homeDir, {
      versionSuffix: 'v2',
      explainText: 'Home rewrote this explanation so the old substring is gone.',
      factId: 'renamed_stop_reason_fact',
    });

    let queryCount = 0;
    const origQuery = Pool.prototype.query;
    const wrappedQuery = function (this: Pool, ...args: unknown[]) {
      queryCount += 1;
      return (origQuery as (...a: unknown[]) => unknown).apply(this, args);
    };
    Pool.prototype.query = wrappedQuery as typeof Pool.prototype.query;
    let homeV2Pub: Awaited<ReturnType<typeof publishRelease>>;
    try {
      homeV2Pub = await publishRelease({
        dir: homeDir,
        coursesDir,
        exam: 'ccar-f',
        releaseId: 'rel_ccarf_home_v2',
        namespace: 'ns_home_v2',
        releaseProfile: 'fixture_slice',
        databaseUrl: db.connectionString,
      });
    } finally {
      Pool.prototype.query = origQuery;
    }

    expect(homeV2Pub.ok).toBe(true);
    expect(queryCount).toBeLessThanOrEqual(30);
    expect(homeV2Pub.siblingWarnings?.some((w) => w.code === 'SHARED_LESSON_DEPENDENT_EDITED')).toBe(
      true
    );
    expect(
      homeV2Pub.siblingWarnings?.some((w) => w.code === 'SHARED_LESSON_BROKEN_REPLACEMENT')
    ).toBe(true);

    await activateRelease({
      exam: 'ccar-f',
      releaseId: 'rel_ccarf_home_v2',
      namespace: 'ns_home_v2',
      releaseProfile: 'fixture_slice',
      databaseUrl: db.connectionString,
    });

    const statusAfterHomeEdit = await getReleaseStatus({
      databaseUrl: db.connectionString,
      examContractOverride: contract,
    });
    const demoStatus2 = statusAfterHomeEdit.exams.find((e) => e.examId === 'demo-f');
    expect(demoStatus2?.differingSharedLessonCopies).toEqual(['topic-1-1-lesson-1']);
  });

  it('refuses disallowed cited pages on copies, injects server-side isAllowedUrl in selectStepSources, and refuses non-target guides as docs passages in Gate 3', async () => {
    const root = await makeTempDir('shared-citations-di-');
    const homeDir = path.join(root, 'content');
    const demoPub = path.join(root, 'content', 'courses', 'demo-f');
    const demoPriv = path.join(root, 'private-demo-f');

    // Home Lesson cites `claude-code/skills#overview` which is NOT in demo-f contract's allowedDocSlugs!
    await writeHomeCourseFixture(homeDir, {
      extraNonAllowedSourceRef: 'claude-code/skills#overview',
    });
    await writeDemoFCopyFixture(demoPub, demoPriv, {
      versionLabel: 'demo-f-disallowed-cite',
    });

    const disallowedReport = await validateContentRelease({
      publicDir: demoPub,
      privateDir: demoPriv,
      exam: 'demo-f',
      examContractOverride: createSharedDemoFContract(),
    });
    expect(disallowedReport.ok).toBe(false);
    expect(
      disallowedReport.blockers.some((b) => b.code === 'DISALLOWED_COPY_SOURCE_REF')
    ).toBe(true);

    // Server-side DI in `selectStepSources` bypasses `isAllowedOfficialUrl` when `isAllowedUrl` is injected
    // and matches non-ccar-f guide chunks via `chunk.taskStatements` while excluding other registered guides!
    const customGuideUrl = 'https://docs.example.test/demo-guide#section-1';
    const customDocsUrl = 'https://docs.example.test/tool-use#loop';
    const adapter = createInMemoryPineconeAdapter([
      makeChunk({
        id: 'c_custom_guide',
        docSlug: DEMO_F_GUIDE_DOC_SLUG,
        docTitle: 'Demo Guide',
        sectionKey: `${DEMO_F_GUIDE_DOC_SLUG}#s1`,
        headingPath: 'Unnumbered Section Title',
        citationUrl: customGuideUrl,
        chunkText: 'Unnumbered guide passage tagged with demof-ts-1.',
        taskStatements: ['demof-ts-1'],
        score: 0.9,
      }),
      makeChunk({
        id: 'c_other_guide',
        docSlug: EXAM_GUIDE_DOC_SLUG,
        docTitle: 'CCA-F Guide',
        sectionKey: `${EXAM_GUIDE_DOC_SLUG}#task-1-1`,
        headingPath: 'Task Statement 1.1',
        citationUrl: `${HOME_GUIDE_URL}#task-1-1`,
        chunkText: 'Other exam guide that must be excluded.',
        taskStatements: ['1.1'],
        score: 0.99,
      }),
      makeChunk({
        id: 'c_custom_docs',
        docSlug: DEMO_F_DOCS_SLUG_1,
        docTitle: 'Tool Use Docs',
        sectionKey: `${DEMO_F_DOCS_SLUG_1}#loop`,
        headingPath: 'Tool Loop',
        citationUrl: customDocsUrl,
        chunkText: 'Inspect response.stop_reason for tool_use.',
        taskStatements: ['demof-ts-1'],
        score: 0.92,
      }),
    ]);

    const { lesson } = makeHomeLessonAndAssets({ includeHomeGuideRefs: true });
    const selected = await selectStepSources([lesson], 'ns-di', adapter, {
      guideDocSlug: DEMO_F_GUIDE_DOC_SLUG,
      registeredGuideDocSlugs: new Set([EXAM_GUIDE_DOC_SLUG, DEMO_F_GUIDE_DOC_SLUG]),
      allowedDocSlugs: new Set([DEMO_F_GUIDE_DOC_SLUG, DEMO_F_DOCS_SLUG_1]),
      isAllowedUrl: (url) => url.startsWith('https://docs.example.test/'),
      effectiveSkillsByLessonId: new Map([[lesson.lesson_id, ['demof-ts-1']]]),
      useNumberedGuideHeadings: false,
    });

    expect(selected).toHaveLength(1);
    const docSlugs = selected[0].sources.map((s) => s.docSlug);
    expect(docSlugs).toContain(DEMO_F_GUIDE_DOC_SLUG);
    expect(docSlugs).toContain(DEMO_F_DOCS_SLUG_1);
    expect(docSlugs).not.toContain(EXAM_GUIDE_DOC_SLUG);

    // Gate 3 `checkStepSources`: a Step with ONLY target guide + another registered exam's guide
    // (no real docs passage) MUST FAIL with "no passage from the docs"!
    const fakeLoaded = {
      lessons: [{ lesson, assets: [], contentSha256: '0'.repeat(64), sourcePath: 'test' }],
    } as never;
    const onlyGuidesCheck = await checkStepSources(
      fakeLoaded,
      'ns-di',
      adapter,
      async () => [
        {
          lessonId: lesson.lesson_id,
          beatId: 'beat_1',
          origin: 'exam_guide',
          docSlug: DEMO_F_GUIDE_DOC_SLUG,
          characters: 100,
        },
        {
          lessonId: lesson.lesson_id,
          beatId: 'beat_1',
          origin: 'docs',
          docSlug: EXAM_GUIDE_DOC_SLUG,
          characters: 100,
        },
      ],
      DEMO_F_GUIDE_DOC_SLUG,
      new Set([EXAM_GUIDE_DOC_SLUG, DEMO_F_GUIDE_DOC_SLUG])
    );
    expect(onlyGuidesCheck.blockers).toHaveLength(1);
    expect(onlyGuidesCheck.blockers[0].message).toContain('no passage from the docs');

    // Whereas real docs + target guide passes!
    const validCheck = await checkStepSources(
      fakeLoaded,
      'ns-di',
      adapter,
      async () => summarizeStepSources(selected),
      DEMO_F_GUIDE_DOC_SLUG,
      new Set([EXAM_GUIDE_DOC_SLUG, DEMO_F_GUIDE_DOC_SLUG])
    );
    expect(validCheck.blockers).toEqual([]);
  });

  it('requires only shared_lesson:<lesson_id> in Gate 2 (skipping lesson:<lesson_id>)', async () => {
    const root = await makeTempDir('shared-gate2-only-');
    const homeDir = path.join(root, 'content');
    const demoPub = path.join(root, 'content', 'courses', 'demo-f');
    const demoPriv = path.join(root, 'private-demo-f');

    await writeHomeCourseFixture(homeDir);
    await writeDemoFCopyFixture(demoPub, demoPriv, {
      omitSharedLessonApproval: true,
    });

    // Missing `shared_lesson:<lesson_id>` blocks loadContentRelease(requireApprovals: true) & publish!
    await expect(
      loadContentRelease({
        dir: demoPub,
        privateDir: demoPriv,
        homePublicDir: homeDir,
        requireApprovals: true,
        examContractOverride: createSharedDemoFContract(),
      })
    ).rejects.toThrow(/Missing exact-revision approval for shared_lesson:topic-1-1-lesson-1/);

    // CLI `--home-public-dir` override works cleanly on `validate`
    const cliRes = await runContentCliDetailed(
      [
        'validate',
        '--exam',
        'demo-f',
        '--public-dir',
        demoPub,
        '--private-dir',
        demoPriv,
        '--home-public-dir',
        homeDir,
      ],
      { examContractOverride: createSharedDemoFContract() }
    );
    expect(cliRes.exitCode).toBe(0);
  });
});
