import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  buildDebriefImmutableSystemPrompt,
  buildLessonImmutableSystemPrompt,
} from '@/lib/ai/compaction';
import type { LessonFact, LessonGuideDifference } from '@/lib/content/lesson-facts';
import { loadContentRelease } from '@/lib/content/loader';
import {
  stripConceptCheckSecrets,
  type PublicLessonDTO,
} from '@/lib/content/projections';
import { CheckedFactSchema } from '@/lib/content/schemas';
import type { CitationRecord } from '@/lib/contracts';
import type {
  DebriefPreloadedItemDTO,
  DebriefSummaryDTO,
} from '@/lib/debrief/types';
import { isLabWidgetKind } from '@/lib/labs/kinds';
import { EXAM_GUIDE_V1_2_PDF_URL } from '@/lib/lesson/official-urls';
import {
  parseTeachingBeats,
  type OutOfScopeRuleSummary,
} from '@/lib/lesson/session-service';

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export const FIXED_RELEASE_ID = 'rel-ccar-f-prompt-baseline-v1';
export const DEBRIEF_MANIFEST_KEY = 'debrief:mock-exam';
export const DAILY_UNANSWERED_MANIFEST_KEY = 'daily-questions:unanswered';
export const DAILY_ANSWERED_MANIFEST_KEY = 'daily-questions:answered';

export interface PromptBaselineManifest {
  schemaVersion: 1;
  examCode: 'CCAR-F';
  examGuideVersion: '1.2';
  fixedReleaseId: string;
  sourceMode: 'default_inline_preload_excerpts';
  counts: {
    lessons: number;
    debrief: number;
    dailyQuestions: number;
    total: number;
  };
  entries: Record<string, string>;
}

export interface PromptGoldenManifest {
  schemaVersion: 1;
  examCode: 'CCAR-F';
  goldenDir: 'tests/ai/prompt-golden';
  totalFiles: number;
  files: Record<string, string>;
}

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function lessonManifestKey(lessonId: string): string {
  return `lesson:${lessonId}`;
}

/**
 * Verifies a key->prompt map against a committed key->SHA-256 manifest using strict equality.
 * Reports ONLY the drifted/missing/unexpected key and expected/actual SHA-256 digests.
 */
export function assertDigestManifestMatches(
  expectedDigests: Readonly<Record<string, string>>,
  actualContents: Readonly<Record<string, string>>,
  label: string
): void {
  const expectedKeys = Object.keys(expectedDigests);
  const actualKeys = Object.keys(actualContents);
  const expectedSet = new Set(expectedKeys);
  const actualSet = new Set(actualKeys);

  const missing = expectedKeys.filter((k) => !actualSet.has(k));
  const unexpected = actualKeys.filter((k) => !expectedSet.has(k));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `[${label}] Manifest key set mismatch: missing=[${missing.join(', ')}] unexpected=[${unexpected.join(', ')}]`
    );
  }

  for (const key of expectedKeys) {
    const expectedSha = expectedDigests[key];
    if (!SHA256_HEX_RE.test(expectedSha)) {
      throw new Error(
        `[${label}] Invalid SHA-256 hex digest in manifest for "${key}": ${expectedSha}`
      );
    }
    const actualSha = sha256Hex(actualContents[key]);
    if (actualSha !== expectedSha) {
      throw new Error(
        `[${label}] Digest mismatch for "${key}": expected ${expectedSha}, actual ${actualSha}`
      );
    }
  }
}

/**
 * Read-only verification of all recorded Architect Foundations prompt golden files against
 * both the committed SHA-256 manifest and freshly rendered prompt cases.
 */
export function assertGoldenFilesMatchManifest(params: {
  goldenDir: string;
  expectedFiles: Readonly<Record<string, string>>;
  renderedCases?: Readonly<Record<string, string>>;
}): void {
  const diskFiles = fs
    .readdirSync(params.goldenDir)
    .filter((f) => f.endsWith('.txt'))
    .sort(compareAscii);

  const diskContents: Record<string, string> = {};
  for (const fileName of diskFiles) {
    diskContents[fileName] = fs.readFileSync(path.join(params.goldenDir, fileName), 'utf8');
  }

  assertDigestManifestMatches(params.expectedFiles, diskContents, 'prompt-golden-disk');

  if (params.renderedCases) {
    const renderedByFile: Record<string, string> = {};
    for (const [caseName, text] of Object.entries(params.renderedCases)) {
      renderedByFile[`${caseName}.txt`] = text;
    }
    assertDigestManifestMatches(params.expectedFiles, renderedByFile, 'prompt-golden-rendered');

    for (const fileName of diskFiles) {
      if (renderedByFile[fileName] !== diskContents[fileName]) {
        throw new Error(`[prompt-golden-rendered] Text mismatch for "${fileName}"`);
      }
    }
  }
}

/**
 * Fixed runtime-only preloaded citation stubs used across the 38 Lesson prompts and
 * 1 canonical Mock Exam Debrief prompt in default inline official-source excerpt mode.
 */
export const FIXED_PRELOADED_CITATIONS: readonly CitationRecord[] = [
  {
    index: 1,
    chunkId: 'agent-sdk/agent-loop#stop-reasons#000',
    docSlug: 'agent-sdk/agent-loop',
    sectionKey: 'agent-sdk/agent-loop#stop-reasons',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    headingPath: 'Agent Loop > Stop Reasons',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#stop-reasons',
    scopeStatus: 'core',
    excerpt:
      'Drive the agentic loop from response.stop_reason: run tools on tool_use and stop cleanly on end_turn.',
    sourceStage: 'preload',
    corpusVersion: '2026-12-28',
  },
  {
    index: 2,
    chunkId: 'agent-sdk/hooks#pretooluse#000',
    docSlug: 'agent-sdk/hooks',
    sectionKey: 'agent-sdk/hooks#pretooluse',
    docTitle: 'Claude Agent SDK — Hooks',
    headingPath: 'Hooks > PreToolUse',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#pretooluse',
    scopeStatus: 'core',
    excerpt:
      'PreToolUse hooks inspect tool input before execution and can return permissionDecision: "deny" to enforce deterministic policy boundaries.',
    sourceStage: 'preload',
    corpusVersion: '2026-12-28',
  },
  {
    index: 3,
    chunkId: 'exam-guide/ccar-f-v1.2#page-41-out-of-scope-topics#000',
    docSlug: 'exam-guide/ccar-f-v1.2',
    sectionKey: 'exam-guide/ccar-f-v1.2#page-41-out-of-scope-topics',
    docTitle: 'Claude Certified Architect – Foundations Exam Guide v1.2',
    headingPath: 'Appendix > Out-of-Scope Topics',
    citationUrl: `${EXAM_GUIDE_V1_2_PDF_URL}#page=41`,
    scopeStatus: 'out_of_scope_rule',
    excerpt:
      'Section 17 excludes streaming/SSE framing, vision and computer use, fine-tuning, embeddings, OAuth, billing math, and cloud infrastructure.',
    sourceStage: 'preload',
    corpusVersion: '2026-12-28',
  },
];

export interface LoadedArchitectFoundationsPrompts {
  lessonIds: string[];
  lessonPrompts: Record<string, string>;
  outOfScopeRules: OutOfScopeRuleSummary[];
  stats: {
    lessonCount: number;
    totalLoadedAssets: number;
    excludedTwinAssets: number;
    includedNonTwinAssets: number;
    lessonsWithCheckedFacts: number;
    totalCheckedFacts: number;
    rawGuideDifferencesCount: number;
    distinctGuideDifferenceLessons: number;
  };
}

/**
 * Loads all 38 real Architect Foundations Lessons via the public content loader
 * (`publicOnly: true, requireApprovals: false`) and constructs each immutable Tutor
 * system prompt with real syllabus out-of-scope rules, Teaching beats, non-twin widget
 * assets (excluding quiz twins as in `getPublicLesson`), checked facts, and Lesson guide
 * differences (deduplicated against checked facts), using fixed runtime stubs and default
 * inline preloaded-source mode.
 */
export async function buildArchitectFoundationsLessonPrompts(
  contentDir = path.resolve(process.cwd(), 'content')
): Promise<LoadedArchitectFoundationsPrompts> {
  const loaded = await loadContentRelease({
    dir: contentDir,
    publicOnly: true,
    requireApprovals: false,
  });

  const outOfScopeRules: OutOfScopeRuleSummary[] = loaded.syllabus.out_of_scope_rules.map(
    (raw) => ({
      ruleId: raw.rule_id,
      title: raw.title,
      sectionRef: raw.section_ref,
      description: raw.description,
      redirectConcept: raw.redirect_concept,
      keywords: [...raw.keywords],
    })
  );

  const guideDiffsByLesson = new Map<string, LessonGuideDifference[]>();
  const rawGuideDiffs = loaded.guideDifferences ?? [];
  for (const diff of rawGuideDiffs) {
    const list = guideDiffsByLesson.get(diff.lesson_id) ?? [];
    list.push({
      diffId: diff.id,
      situation: diff.situation,
      examGuideSays: diff.exam_guide_says,
      todaySays: diff.today_says,
      beatId: diff.beat_id,
      docUrl: diff.doc_url,
      docSlug: diff.doc_slug,
    });
    guideDiffsByLesson.set(diff.lesson_id, list);
  }

  const sortedBundles = [...loaded.lessons].sort((a, b) =>
    compareAscii(a.lesson.lesson_id, b.lesson.lesson_id)
  );

  const lessonIds: string[] = [];
  const lessonPrompts: Record<string, string> = {};
  let totalLoadedAssets = 0;
  let excludedTwinAssets = 0;
  let includedNonTwinAssets = 0;
  let lessonsWithCheckedFacts = 0;
  let totalCheckedFacts = 0;

  for (const bundle of sortedBundles) {
    const { lesson, assets, contentSha256 } = bundle;
    totalLoadedAssets += assets.length;

    const widgetAssets: PublicLessonDTO['widgetAssets'] = [];
    for (let i = 0; i < assets.length; i += 1) {
      const loadedAsset = assets[i];
      const twinOf =
        loadedAsset.asset.widget_kind === 'concept_check'
          ? loadedAsset.asset.twin_of_asset_id
          : undefined;
      if (typeof twinOf === 'string' && twinOf.trim().length > 0) {
        excludedTwinAssets += 1;
        continue;
      }
      includedNonTwinAssets += 1;
      widgetAssets.push({
        assetId: loadedAsset.asset.asset_id,
        widgetKind: loadedAsset.asset.widget_kind,
        title: loadedAsset.asset.title,
        contentSha256: loadedAsset.contentSha256,
        displayOrder: i + 1,
        asset: isLabWidgetKind(loadedAsset.asset.widget_kind)
          ? {
              asset_id: loadedAsset.asset.asset_id,
              widget_kind: loadedAsset.asset.widget_kind,
              title: loadedAsset.asset.title,
            }
          : stripConceptCheckSecrets(loadedAsset.asset as unknown as Record<string, unknown>),
        sourceRefs: loadedAsset.asset.source_refs.map((ref, idx) => ({
          refType: ref.ref_type,
          refValue: ref.ref_value,
          scopeConstraint: ref.scope_constraint,
          displayOrder: idx + 1,
        })),
      });
    }

    const publicLesson: PublicLessonDTO = {
      contentReleaseId: FIXED_RELEASE_ID,
      lessonId: lesson.lesson_id,
      topicId: lesson.topic_id,
      title: lesson.title,
      learnerTitle: lesson.learner_title?.trim() || null,
      slug: lesson.slug,
      displayOrder: lesson.display_order,
      isLab: lesson.is_lab,
      contentSha256,
      blueprint: stripConceptCheckSecrets(lesson as unknown as Record<string, unknown>),
      sourceRefs: lesson.core_source_refs.map((ref, idx) => ({
        refType: ref.ref_type,
        refValue: ref.ref_value,
        scopeConstraint: ref.scope_constraint,
        displayOrder: idx + 1,
      })),
      widgetAssets,
    };

    const beats = parseTeachingBeats(publicLesson.blueprint);
    const parsedFacts = z.array(CheckedFactSchema).safeParse(publicLesson.blueprint.checked_facts);
    const facts: LessonFact[] = parsedFacts.success
      ? parsedFacts.data.map((fact) => ({
          id: fact.id,
          wrongBelief: fact.wrong_belief,
          fact: fact.fact,
          sources: fact.sources,
          officialUrl: fact.official_url ?? null,
          beatIds: fact.steps,
        }))
      : [];
    if (facts.length > 0) {
      lessonsWithCheckedFacts += 1;
      totalCheckedFacts += facts.length;
    }

    const guideDifferences = guideDiffsByLesson.get(lesson.lesson_id) ?? [];

    const prompt = buildLessonImmutableSystemPrompt({
      lesson: publicLesson,
      beats,
      preloadedCitations: [...FIXED_PRELOADED_CITATIONS],
      outOfScopeRules,
      facts,
      guideDifferences,
    });

    lessonIds.push(lesson.lesson_id);
    lessonPrompts[lessonManifestKey(lesson.lesson_id)] = prompt;
  }

  return {
    lessonIds,
    lessonPrompts,
    outOfScopeRules,
    stats: {
      lessonCount: sortedBundles.length,
      totalLoadedAssets,
      excludedTwinAssets,
      includedNonTwinAssets,
      lessonsWithCheckedFacts,
      totalCheckedFacts,
      rawGuideDifferencesCount: rawGuideDiffs.length,
      distinctGuideDifferenceLessons: guideDiffsByLesson.size,
    },
  };
}

/**
 * Builds the 1 canonical Architect Foundations Mock Exam Debrief immutable system prompt
 * using real syllabus out-of-scope rules, canonical synthetic inputs (zero private content),
 * fixed preloaded citations, and default inline preloaded-source mode.
 */
export function buildCanonicalMockExamDebriefPrompt(
  outOfScopeRules: readonly OutOfScopeRuleSummary[]
): string {
  const debriefSummary: DebriefSummaryDTO = {
    attemptId: 'attempt_ccar_f_baseline_mock_1',
    formId: 'mock-exam-baseline-1',
    formKind: 'mock_exam',
    formTitle: 'CCAR-F Canonical Mock Exam 1',
    topicId: null,
    topicTitle: null,
    pinnedContentReleaseId: FIXED_RELEASE_ID,
    status: 'submitted',
    submittedAt: '2026-12-28T12:00:00.000Z',
    gradedAt: '2026-12-28T12:00:01.000Z',
    overallScore: {
      accuracyPct: 75,
      correctCount: 45,
      totalItems: 60,
      missedCount: 15,
      unansweredCount: 2,
      flaggedCount: 4,
      elapsedSeconds: 5400,
      isPerfectScore: false,
    },
    masteryDelta: {
      appliesToMastery: true,
      topic: null,
      examDomain: null,
    },
    topicBreakdown: [],
    taskStatementBreakdown: [
      {
        taskStatementId: '1.1',
        title: 'Design and implement agentic loops for autonomous task execution',
        topicId: 'topic-1-1',
        domainId: 'd1',
        correct: 2,
        total: 4,
        accuracyPct: 50,
        belowThreshold: true,
      },
      {
        taskStatementId: '1.5',
        title: 'Apply Agent SDK hooks for tool call interception and data normalization',
        topicId: 'topic-1-3',
        domainId: 'd1',
        correct: 2,
        total: 4,
        accuracyPct: 50,
        belowThreshold: true,
      },
      {
        taskStatementId: '2.1',
        title: 'Design effective tool interfaces with clear descriptions and boundaries',
        topicId: 'topic-2-1',
        domainId: 'd2',
        correct: 4,
        total: 4,
        accuracyPct: 100,
        belowThreshold: false,
      },
    ],
    itemChips: [],
    recommendedLessons: [],
    resultsUrl: '/attempts/attempt_ccar_f_baseline_mock_1/results',
    topicUrl: null,
    ungradedDrillsNote: 'Extra practice does not change the submitted Mock Exam score.',
    serverBuiltNotice: 'Graded and assembled on the server.',
    mockSummary: {
      stableFormId: 'mock-exam-1',
      attemptKind: 'first_attempt',
      isFirstAttempt: true,
      isPractice: false,
      autoSubmittedOnExpiry: false,
      domainBreakdown: [
        {
          domainId: 'd1',
          code: 'D1',
          title: 'Agentic Architecture & Orchestration',
          weightPercent: 27,
          correct: 10,
          total: 16,
          accuracyPct: 63,
          belowThreshold: true,
        },
        {
          domainId: 'd2',
          code: 'D2',
          title: 'Tool Design & MCP Integration',
          weightPercent: 18,
          correct: 9,
          total: 11,
          accuracyPct: 82,
          belowThreshold: false,
        },
        {
          domainId: 'd3',
          code: 'D3',
          title: 'Claude Code Configuration & Workflows',
          weightPercent: 20,
          correct: 10,
          total: 12,
          accuracyPct: 83,
          belowThreshold: false,
        },
        {
          domainId: 'd4',
          code: 'D4',
          title: 'Prompt Engineering & Structured Output',
          weightPercent: 20,
          correct: 9,
          total: 12,
          accuracyPct: 75,
          belowThreshold: true,
        },
        {
          domainId: 'd5',
          code: 'D5',
          title: 'Context Management & Reliability',
          weightPercent: 15,
          correct: 7,
          total: 9,
          accuracyPct: 78,
          belowThreshold: true,
        },
      ],
      scenarioBreakdown: [
        {
          scenarioId: 'sc_baseline_1',
          scenarioNumber: 1,
          title: 'Customer Support Resolution Agent',
          archetype: 'customer_support',
          correct: 10,
          total: 15,
          missed: 5,
          accuracyPct: 67,
        },
        {
          scenarioId: 'sc_baseline_2',
          scenarioNumber: 2,
          title: 'Multi-Agent Research Pipeline',
          archetype: 'multi_agent_research',
          correct: 12,
          total: 15,
          missed: 3,
          accuracyPct: 80,
        },
        {
          scenarioId: 'sc_baseline_3',
          scenarioNumber: 3,
          title: 'CI/CD Code Review Workflow',
          archetype: 'ci_code_review',
          correct: 12,
          total: 15,
          missed: 3,
          accuracyPct: 80,
        },
        {
          scenarioId: 'sc_baseline_4',
          scenarioNumber: 4,
          title: 'Structured Data Extraction Pipeline',
          archetype: 'structured_extraction',
          correct: 11,
          total: 15,
          missed: 4,
          accuracyPct: 73,
        },
      ],
      reviewSuggestionsRaised: [
        {
          taskStatementId: '1.1',
          title: 'Design and implement agentic loops for autonomous task execution',
          topicId: 'topic-1-1',
          topicTitle: 'Agentic Loops',
          topicHref: '/topics/topic-1-1',
          domainId: 'd1',
          correct: 2,
          total: 4,
          accuracyPct: 50,
          action: 'raised',
        },
        {
          taskStatementId: '1.5',
          title: 'Apply Agent SDK hooks for tool call interception and data normalization',
          topicId: 'topic-1-3',
          topicTitle: 'Workflow Enforcement & Hooks',
          topicHref: '/topics/topic-1-3',
          domainId: 'd1',
          correct: 2,
          total: 4,
          accuracyPct: 50,
          action: 'raised',
        },
      ],
      reviewSuggestionsCleared: [],
      topGapCluster: {
        label: 'Agentic Loops & Hook Enforcement',
        summary: 'Repeated misses on stop_reason loop control and PreToolUse enforcement.',
        primaryDomainId: 'd1',
        primaryDomainCode: 'D1',
        primaryDomainTitle: 'Agentic Architecture & Orchestration',
        missedInCluster: 4,
        totalInCluster: 8,
        taskStatements: [
          {
            taskStatementId: '1.1',
            title: 'Design and implement agentic loops for autonomous task execution',
            domainId: 'd1',
            domainCode: 'D1',
            topicId: 'topic-1-1',
            topicHref: '/topics/topic-1-1',
            correct: 2,
            total: 4,
            missed: 2,
            accuracyPct: 50,
          },
          {
            taskStatementId: '1.5',
            title: 'Apply Agent SDK hooks for tool call interception and data normalization',
            domainId: 'd1',
            domainCode: 'D1',
            topicId: 'topic-1-3',
            topicHref: '/topics/topic-1-3',
            correct: 2,
            total: 4,
            missed: 2,
            accuracyPct: 50,
          },
        ],
        itemPositions: [0, 1],
      },
      preloadedItemPositions: [0, 1],
      lazyLoadAvailableCount: 58,
    },
  };

  const preloadedItems: DebriefPreloadedItemDTO[] = [
    {
      itemPosition: 0,
      questionNumber: 1,
      itemId: 'item_baseline_mock_01',
      itemRevisionId: 'rev_baseline_mock_01',
      slotId: null,
      domainId: 'd1',
      topicId: 'topic-1-1',
      primaryTaskStatementId: '1.1',
      scenarioId: 'sc_baseline_1',
      scenarioNumber: 1,
      scenarioTitle: 'Customer Support Resolution Agent',
      selectedOptionId: 'opt_m1q1d8k2n4',
      selectedDisplayLetter: 'A',
      correctOptionId: 'opt_m1q1c7p3v9',
      correctDisplayLetter: 'B',
      isCorrect: false,
      isUnanswered: false,
      flagged: true,
      stemMarkdown:
        'A support harness needs to know when to stop invoking tools and show the final reply. Which check is reliable?',
      options: [
        {
          displayLetter: 'A',
          optionId: 'opt_m1q1d8k2n4',
          textMarkdown: 'Scan the assistant prose for the phrase "task complete".',
          rationale: 'Natural-language wording varies and can appear before tool calls finish.',
          isCorrect: false,
          isSelected: true,
        },
        {
          displayLetter: 'B',
          optionId: 'opt_m1q1c7p3v9',
          textMarkdown: 'Inspect response.stop_reason for tool_use versus end_turn.',
          rationale: 'response.stop_reason is the explicit API contract controlling loop termination.',
          isCorrect: true,
          isSelected: false,
        },
      ],
      explanationSummary:
        'Always branch loop control on response.stop_reason rather than parsing free-form text.',
      sourceRefs: [
        {
          refType: 'section_key',
          refValue: 'agent-sdk/agent-loop#stop-reasons',
          scopeConstraint: 'standard',
          label: 'Agent Loop > Stop Reasons',
          docTitle: 'Claude Agent SDK — The Agent Loop',
          url: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#stop-reasons',
        },
      ],
      teachingSteps: [
        {
          lessonId: 'topic-1-1-lesson-1',
          lessonTitle: 'How an agent knows when to stop',
          beatId: 'beat_2_stop_reason_branching',
          beatIndex: 1,
          stepNumber: 2,
          stepTitle: 'Check stop_reason on every turn',
          href: '/lessons/topic-1-1-lesson-1?step=2',
        },
      ],
    },
    {
      itemPosition: 1,
      questionNumber: 2,
      itemId: 'item_baseline_mock_02',
      itemRevisionId: 'rev_baseline_mock_02',
      slotId: null,
      domainId: 'd1',
      topicId: 'topic-1-3',
      primaryTaskStatementId: '1.5',
      scenarioId: 'sc_baseline_1',
      scenarioNumber: 1,
      scenarioTitle: 'Customer Support Resolution Agent',
      selectedOptionId: null,
      selectedDisplayLetter: null,
      correctOptionId: 'opt_m1q2c4w6q8',
      correctDisplayLetter: 'A',
      isCorrect: false,
      isUnanswered: true,
      flagged: false,
      stemMarkdown:
        'A compliance rule forbids refunds above $500 without manager sign-off. Where should that block live?',
      options: [
        {
          displayLetter: 'A',
          optionId: 'opt_m1q2c4w6q8',
          textMarkdown: 'A PreToolUse hook that returns permissionDecision: "deny" when amount > 500.',
          rationale: 'PreToolUse hooks enforce deterministic blocking before tool execution.',
          isCorrect: true,
          isSelected: false,
        },
        {
          displayLetter: 'B',
          optionId: 'opt_m1q2d5r9t2',
          textMarkdown: 'A bold reminder sentence at the top of the system prompt.',
          rationale: 'Prompt reminders are probabilistic and cannot guarantee hard compliance.',
          isCorrect: false,
          isSelected: false,
        },
      ],
      explanationSummary:
        'Enforce hard policy limits deterministically in a PreToolUse hook rather than relying on prompt wording.',
      sourceRefs: [
        {
          refType: 'section_key',
          refValue: 'agent-sdk/hooks#pretooluse',
          scopeConstraint: 'standard',
          label: 'Hooks > PreToolUse',
          docTitle: 'Claude Agent SDK — Hooks',
          url: 'https://code.claude.com/docs/en/agent-sdk/hooks#pretooluse',
        },
      ],
      teachingSteps: [],
    },
  ];

  return buildDebriefImmutableSystemPrompt({
    debriefSummary,
    preloadedItems,
    triageSummaryLines: [
      'Prioritize Domain 1 misses in Scenario 1 (Questions 1 and 2) first.',
      'Question 1 was flagged and missed; Question 2 was left unanswered.',
    ],
    preloadedCitations: [...FIXED_PRELOADED_CITATIONS],
    outOfScopeRules: [...outOfScopeRules],
  });
}
