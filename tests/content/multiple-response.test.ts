import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  getDefaultCcarFContract,
  getExamContract,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { computeItemContentSha256 } from '@/lib/content/hash';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import {
  computeGuessingCapForSet,
  computeQuestionRandomLuck,
  evaluateReleaseGuessingChecks,
  scoreQuestionByStrategy,
  scoreSetByAuthoredPosition,
  type GuessingQuestion,
} from '@/lib/content/qa/guessing-check';
import {
  evaluateReleaseGates,
  loadPersistedReleaseForGates,
} from '@/lib/content/qa/release-gates';
import {
  runDraftPrQaOnLoadedRelease,
  validateContentRelease,
} from '@/lib/content/qa/validator';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  BlindSolveRecordSchema,
  ContentApprovalSchema,
  MockExamItemSchema,
  TopicTestItemSchema,
  validateMultipleResponseStemPickCount,
  type TopicTestItemDocument,
} from '@/lib/content/schemas';
import { runMigrations } from '@/lib/db/migrate';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { createInMemoryPineconeAdapter } from '@/lib/testing/adapters';
import { createIsolatedTestDatabase } from '../helpers/pg-test-db';

function createDemoFPineconeAdapter(namespace: string) {
  const contract = getExamContract('demo-f', '1.0');
  const chunks: RetrievedChunk[] = contract.corpusManifest.map((meta, idx) => ({
    id: `chk_mr_${idx}`,
    score: 0.96 - idx * 0.005,
    chunkText:
      `${meta.docTitle}: The agentic loop resends conversation messages each turn, executes requested tool calls in the lending harness, ` +
      `validates ISBN catalog metadata and patron library cards, enforces checkout quotas and hold queues, handles stop_reason tool_use, ` +
      `end_turn, and max_tokens, and returns matching tool_result blocks with is_error: true on failure.`,
    docSlug: meta.docSlug,
    docTitle: meta.docTitle,
    headingPath: `${meta.docTitle} > Overview`,
    sectionKey: `${meta.docSlug}#overview`,
    citationUrl: meta.canonicalUrl,
    sourcePortal: meta.sourcePortal,
    productArea: meta.productArea,
    examDomains: [...meta.examDomains],
    taskStatements: [...meta.taskStatements],
    scopeStatus: meta.scopeStatus,
    symbols: [],
    docVersion: '2026-12-30',
    chunkIndex: 0,
    chunkCount: 1,
    ...(meta.kind === 'exam_guide_pdf' ? { pdfPage: 1 } : {}),
  }));
  return createInMemoryPineconeAdapter(chunks, { namespace });
}

const REPO_ROOT = process.cwd();
const DEMO_F_FIXTURE_DIR = path.join(REPO_ROOT, 'content/fixtures/demo-f');
const AUTHOR_GUIDE_PATH = path.join(REPO_ROOT, 'docs/teaching-widgets-author-guide.md');

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeSingleAnswerItem(overrides: Record<string, unknown> = {}) {
  return {
    item_id: 'demof-q-single-01',
    content_version: 1,
    slot_id: 'demof-slot-single-01',
    primary_task_statement_id: 'demof-ts-1',
    secondary_task_statement_ids: [],
    difficulty: 'applied',
    stem_markdown:
      'A Cedarbrook catalog worker receives an ISBN without a valid check digit. Which action keeps the catalog consistent?',
    source_refs: [
      { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
    ],
    teaching_steps: [{ lesson_id: 'demof-lesson-own', beat_id: 'beat_1_catalog_intake' }],
    status: 'active',
    options: [
      {
        option_id: 'opt_k7m2p9x4',
        text_markdown: 'Validate the thirteen-digit ISBN check digit inside server tool code before saving.',
        distractor_flaw_type: null,
      },
      {
        option_id: 'opt_r3v8n5q2',
        text_markdown: 'Save the raw text string first and ask the model to fix typos later.',
        distractor_flaw_type: 'probabilistic_vs_deterministic',
      },
      {
        option_id: 'opt_m9c4w6t8',
        text_markdown: 'Store the unverified ISBN under a placeholder branch shelf code.',
        distractor_flaw_type: 'broken_error_or_escalation_handling',
      },
      {
        option_id: 'opt_z2h6b8j5',
        text_markdown: 'Pass validate_isbn: true inside tool_choice to enforce checksums in the API.',
        distractor_flaw_type: 'invented_or_misnamed_mechanic',
      },
    ],
    answer_key: {
      correct_option_id: 'opt_k7m2p9x4',
      per_option_rationales: {
        opt_k7m2p9x4: 'Validating the ISBN check digit in deterministic server tool code prevents bad writes.',
        opt_r3v8n5q2: 'Deferring validation to a later prompt leaves corrupted records in the catalog.',
        opt_m9c4w6t8: 'Saving unverified records under placeholder shelves pollutes circulation state.',
        opt_z2h6b8j5: 'tool_choice does not support custom ISBN validation flags.',
      },
      explanation_summary:
        'Validate ISBN check digits deterministically in server tool code before persisting catalog entries.',
      grading_source_refs: [
        { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
      ],
    },
    ...overrides,
  };
}

function makePick2Item(overrides: Record<string, unknown> = {}) {
  return {
    item_id: 'demof-q-mr2-01',
    content_version: 1,
    slot_id: 'demof-slot-mr2-01',
    primary_task_statement_id: 'demof-ts-1',
    secondary_task_statement_ids: [],
    difficulty: 'applied',
    pick_count: 2,
    stem_markdown:
      'Before lending a new hardcover edition at Cedarbrook Library, which two server-side checks should the desk harness run? Choose two.',
    source_refs: [
      { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
    ],
    teaching_steps: [{ lesson_id: 'demof-lesson-own', beat_id: 'beat_1_catalog_intake' }],
    status: 'active',
    options: [
      {
        option_id: 'opt_m2a7k3p9',
        text_markdown:
          'Copy raw patron card text from chat, skip directory lookup; accept expired cards (bypassing desk rules).',
        distractor_flaw_type: 'broken_error_or_escalation_handling',
      },
      {
        option_id: 'opt_m2b4n8w2',
        text_markdown:
          'Verify the thirteen-digit ISBN checksum inside the catalog intake tool before writing records.',
        distractor_flaw_type: null,
      },
      {
        option_id: 'opt_m2c9v5x6',
        text_markdown:
          'Query the patron directory tool to confirm the library card is active for the borrowing tier.',
        distractor_flaw_type: null,
      },
      {
        option_id: 'opt_m2d6q2h8',
        text_markdown: 'Remind the model in prompt text to spot fake barcodes.',
        distractor_flaw_type: 'probabilistic_vs_deterministic',
      },
    ],
    answer_key: {
      correct_option_id: 'opt_m2b4n8w2',
      correct_option_ids: ['opt_m2b4n8w2', 'opt_m2c9v5x6'],
      per_option_rationales: {
        opt_m2a7k3p9: 'Trusting raw chat text without querying the directory permits expired or invalid cards.',
        opt_m2b4n8w2: 'Checking the ISBN checksum in the catalog tool keeps malformed books out of circulation.',
        opt_m2c9v5x6: 'Confirming active card status and borrowing tier against the directory enforces access rules.',
        opt_m2d6q2h8: 'Prompt reminders are probabilistic and cannot deterministically validate barcode data.',
      },
      explanation_summary:
        'Validate both the book ISBN checksum in the catalog tool and active patron card status in the directory tool before lending.',
      grading_source_refs: [
        { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
      ],
    },
    ...overrides,
  };
}

function makePick3Item(overrides: Record<string, unknown> = {}) {
  return {
    item_id: 'demof-q-mr3-01',
    content_version: 1,
    slot_id: 'demof-slot-mr3-01',
    primary_task_statement_id: 'demof-ts-1',
    secondary_task_statement_ids: [],
    difficulty: 'architectural',
    pick_count: 3,
    stem_markdown:
      'A branch desk tool pipeline processes two patron queues simultaneously. Select three safeguards that keep catalog and checkout records reliable.',
    source_refs: [
      { ref_type: 'doc_slug', ref_value: 'platform/handle-tool-calls', scope_constraint: 'standard' },
    ],
    teaching_steps: [{ lesson_id: 'demof-lesson-own', beat_id: 'beat_1_catalog_intake' }],
    status: 'active',
    options: [
      {
        option_id: 'opt_m3a2k8p4',
        text_markdown: 'Validate ISBN check digits inside server code before saving book records.',
        distractor_flaw_type: null,
      },
      {
        option_id: 'opt_m3b5n9w7',
        text_markdown: 'Verify active library card membership against the branch directory database.',
        distractor_flaw_type: null,
      },
      {
        option_id: 'opt_m3c7v3x2',
        text_markdown: 'Skip error flags on timed-out lookups, hide failures; continue lending (without logs).',
        distractor_flaw_type: 'broken_error_or_escalation_handling',
      },
      {
        option_id: 'opt_m3d4q6h9',
        text_markdown: 'Return a matching tool_result with is_error set to true when a lookup fails.',
        distractor_flaw_type: null,
      },
    ],
    answer_key: {
      correct_option_id: 'opt_m3a2k8p4',
      correct_option_ids: ['opt_m3a2k8p4', 'opt_m3b5n9w7', 'opt_m3d4q6h9'],
      per_option_rationales: {
        opt_m3a2k8p4: 'Deterministic ISBN check-digit validation blocks malformed catalog writes.',
        opt_m3b5n9w7: 'Directory lookup confirms active card status before releasing titles.',
        opt_m3c7v3x2: 'Hiding timed-out lookups breaks tool-result matching and masks failed checks.',
        opt_m3d4q6h9: 'Returning matched tool_result blocks with is_error true allows clean recovery.',
      },
      explanation_summary:
        'Validate ISBNs in server code, verify active cards in the directory, and surface lookup errors with is_error: true.',
      grading_source_refs: [
        { ref_type: 'doc_slug', ref_value: 'platform/handle-tool-calls', scope_constraint: 'standard' },
      ],
    },
    ...overrides,
  };
}

describe('Multiple-Response Questions — schemas, stem wording, and hash preservation (#221)', () => {
  it('parses valid pick-2 and pick-3 items while omitting pick_count and correct_option_ids on single-answer items', () => {
    const singleRaw = makeSingleAnswerItem();
    const parsedSingle = TopicTestItemSchema.parse(singleRaw);
    expect('pick_count' in parsedSingle).toBe(false);
    expect('correct_option_ids' in parsedSingle.answer_key).toBe(false);
    expect(computeItemContentSha256(parsedSingle as Record<string, unknown>)).toBe(
      computeItemContentSha256(singleRaw as Record<string, unknown>)
    );

    const parsedPick2 = TopicTestItemSchema.parse(makePick2Item());
    expect(parsedPick2.pick_count).toBe(2);
    expect(parsedPick2.answer_key.correct_option_ids).toEqual(['opt_m2b4n8w2', 'opt_m2c9v5x6']);

    const parsedPick3 = MockExamItemSchema.parse(makePick3Item({ slot_id: null }));
    expect(parsedPick3.pick_count).toBe(3);
    expect(parsedPick3.answer_key.correct_option_ids).toEqual([
      'opt_m3a2k8p4',
      'opt_m3b5n9w7',
      'opt_m3d4q6h9',
    ]);

    // Omitting distractor_flaw_type on correct options (instead of null) is also valid
    const pick2OmittedFlaw = makePick2Item();
    delete (pick2OmittedFlaw.options[1] as { distractor_flaw_type?: unknown }).distractor_flaw_type;
    delete (pick2OmittedFlaw.options[2] as { distractor_flaw_type?: unknown }).distractor_flaw_type;
    expect(TopicTestItemSchema.safeParse(pick2OmittedFlaw).success).toBe(true);
  });

  it('rejects every invalid pick_count, correct_option_ids, authored-order, mirror, and flaw-type combination', () => {
    // Only pick_count without correct_option_ids
    expect(TopicTestItemSchema.safeParse(makeSingleAnswerItem({ pick_count: 2 })).success).toBe(
      false
    );

    // Only correct_option_ids without pick_count
    const onlyArray = makeSingleAnswerItem();
    (onlyArray.answer_key as Record<string, unknown>).correct_option_ids = [
      'opt_k7m2p9x4',
      'opt_r3v8n5q2',
    ];
    expect(TopicTestItemSchema.safeParse(onlyArray).success).toBe(false);

    // pick_count outside {2, 3}
    for (const badPick of [0, 1, 4, null, 2.5]) {
      expect(
        TopicTestItemSchema.safeParse(makePick2Item({ pick_count: badPick })).success,
        `pick_count=${String(badPick)}`
      ).toBe(false);
    }

    // Length mismatch (3 IDs for pick_count: 2, 1 ID for pick_count: 2, 2 IDs for pick_count: 3)
    const len3ForPick2 = makePick2Item();
    len3ForPick2.answer_key.correct_option_ids = ['opt_m2b4n8w2', 'opt_m2c9v5x6', 'opt_m2d6q2h8'];
    len3ForPick2.options[3].distractor_flaw_type = null;
    expect(TopicTestItemSchema.safeParse(len3ForPick2).success).toBe(false);

    const len1ForPick2 = makePick2Item();
    len1ForPick2.answer_key.correct_option_ids = ['opt_m2b4n8w2'];
    expect(TopicTestItemSchema.safeParse(len1ForPick2).success).toBe(false);

    const len2ForPick3 = makePick3Item();
    len2ForPick3.answer_key.correct_option_ids = ['opt_m3a2k8p4', 'opt_m3b5n9w7'];
    expect(TopicTestItemSchema.safeParse(len2ForPick3).success).toBe(false);

    // Duplicate IDs
    const dupIds = makePick2Item();
    dupIds.answer_key.correct_option_ids = ['opt_m2b4n8w2', 'opt_m2b4n8w2'];
    expect(TopicTestItemSchema.safeParse(dupIds).success).toBe(false);

    // Unknown option ID
    const unknownId = makePick2Item();
    unknownId.answer_key.correct_option_ids = ['opt_m2b4n8w2', 'opt_zzzz9999'];
    expect(TopicTestItemSchema.safeParse(unknownId).success).toBe(false);

    // Out of authored option order ([optC, optB] where optB is index 1 and optC is index 2)
    const wrongOrder = makePick2Item();
    wrongOrder.answer_key.correct_option_id = 'opt_m2c9v5x6';
    wrongOrder.answer_key.correct_option_ids = ['opt_m2c9v5x6', 'opt_m2b4n8w2'];
    expect(TopicTestItemSchema.safeParse(wrongOrder).success).toBe(false);

    // correct_option_id !== correct_option_ids[0]
    const badMirror = makePick2Item();
    badMirror.answer_key.correct_option_id = 'opt_m2c9v5x6';
    expect(TopicTestItemSchema.safeParse(badMirror).success).toBe(false);

    // Non-null distractor_flaw_type on second correct option
    const flawOnSecondCorrect = makePick2Item();
    flawOnSecondCorrect.options[2].distractor_flaw_type = 'over_engineering';
    expect(TopicTestItemSchema.safeParse(flawOnSecondCorrect).success).toBe(false);

    // Missing/null distractor_flaw_type on a wrong option
    const missingFlawOnWrong = makePick2Item();
    missingFlawOnWrong.options[0].distractor_flaw_type = null;
    expect(TopicTestItemSchema.safeParse(missingFlawOnWrong).success).toBe(false);
  });

  it('enforces stem wording naming the pick count and rejects omitted or contradicting stems', () => {
    // Valid pick-2 stems
    for (const stem of [
      'Which controls protect the desk harness? Choose two.',
      'Select 2 safeguards that validate book loans.',
      'Pick the two best changes to isolate branch failures.',
      'SELECT ANY TWO options that apply.',
      'A catalog spans three branches. **Choose two** checks before lending.',
      'Pick the best 2 remedies for the checkout timeout.',
    ]) {
      expect(validateMultipleResponseStemPickCount(stem, 2), stem).toBeNull();
      expect(TopicTestItemSchema.safeParse(makePick2Item({ stem_markdown: stem })).success, stem).toBe(
        true
      );
    }

    // Valid pick-3 stems
    for (const stem of [
      'Which practices keep branch transfers safe? Choose three.',
      'Select 3 controls that enforce lending rules.',
      'Pick all three requirements for checkout safety.',
      'A patron carries two library cards. Select the three checks that run first.',
    ]) {
      expect(validateMultipleResponseStemPickCount(stem, 3), stem).toBeNull();
      expect(TopicTestItemSchema.safeParse(makePick3Item({ stem_markdown: stem })).success, stem).toBe(
        true
      );
    }

    // Rejected pick-2 stems (missing, incidental number, wrong count, contradictory, range)
    for (const badStem of [
      'Which server-side checks should the desk harness run before lending a book?',
      'A patron asks about two poetry volumes. Which checks prevent invalid checkouts?',
      'Choose the best controls for catalog validation.',
      'Which server-side checks protect the desk harness? Choose three.',
      'Select 3 controls that validate book loans.',
      'Pick one option that prevents invalid catalog writes.',
      'Select 4 actions to enforce branch rules.',
      'Select two checks for catalog safety. Choose three.',
      'Choose two or three safeguards before lending.',
    ]) {
      expect(validateMultipleResponseStemPickCount(badStem, 2), badStem).not.toBeNull();
      expect(
        TopicTestItemSchema.safeParse(makePick2Item({ stem_markdown: badStem })).success,
        badStem
      ).toBe(false);
    }

    // Rejected pick-3 stems
    for (const badStem of [
      'Which safeguards keep catalog and checkout records reliable?',
      'Select two safeguards for branch lending.',
      'Pick 2 actions that fix the failure.',
      'Select three controls. Choose two.',
    ]) {
      expect(validateMultipleResponseStemPickCount(badStem, 3), badStem).not.toBeNull();
      expect(
        TopicTestItemSchema.safeParse(makePick3Item({ stem_markdown: badStem })).success,
        badStem
      ).toBe(false);
    }
  });

  it('validates optional blind-solve selected_option_ids and approval blind_solve_selected_option_ids without defaults', () => {
    const singleReview = BlindSolveRecordSchema.parse({
      item_id: 'demof-q-single-01',
      reviewer: 'reviewer@introspect.test',
      solved_at: '2026-12-30T00:00:00Z',
      selected_option_id: 'opt_k7m2p9x4',
      blind_solve_status: 'agreed',
    });
    expect('selected_option_ids' in singleReview).toBe(false);

    const singleApproval = ContentApprovalSchema.parse({
      target_type: 'item',
      target_id: 'demof-q-single-01',
      content_sha256: 'a'.repeat(64),
      approved_by: 'reviewer@introspect.test',
      approved_at: '2026-12-30T00:00:00Z',
      blind_solve_status: 'agreed',
      blind_solver: 'solver@introspect.test',
      blind_solved_at: '2026-12-30T00:00:00Z',
      blind_solve_selected_option_id: 'opt_k7m2p9x4',
      adjudications: [],
    });
    expect('blind_solve_selected_option_ids' in singleApproval).toBe(false);

    // Valid multi-response blind-solve record & approval (reversed order is allowed as long as [0] matches scalar)
    expect(
      BlindSolveRecordSchema.safeParse({
        item_id: 'demof-q-mr2-01',
        reviewer: 'reviewer@introspect.test',
        solved_at: '2026-12-30T00:00:00Z',
        selected_option_id: 'opt_m2c9v5x6',
        selected_option_ids: ['opt_m2c9v5x6', 'opt_m2b4n8w2'],
        blind_solve_status: 'agreed',
      }).success
    ).toBe(true);

    expect(
      ContentApprovalSchema.safeParse({
        target_type: 'item',
        target_id: 'demof-q-mr2-01',
        content_sha256: 'a'.repeat(64),
        approved_by: 'reviewer@introspect.test',
        approved_at: '2026-12-30T00:00:00Z',
        blind_solve_status: 'agreed',
        blind_solver: 'solver@introspect.test',
        blind_solved_at: '2026-12-30T00:00:00Z',
        blind_solve_selected_option_id: 'opt_m2c9v5x6',
        blind_solve_selected_option_ids: ['opt_m2c9v5x6', 'opt_m2b4n8w2'],
        adjudications: [],
      }).success
    ).toBe(true);

    // Rejects mismatched [0], duplicates, empty array, or blind_solve_selected_option_ids without scalar
    expect(
      BlindSolveRecordSchema.safeParse({
        item_id: 'demof-q-mr2-01',
        reviewer: 'reviewer@introspect.test',
        solved_at: '2026-12-30T00:00:00Z',
        selected_option_id: 'opt_m2b4n8w2',
        selected_option_ids: ['opt_m2c9v5x6', 'opt_m2b4n8w2'],
        blind_solve_status: 'agreed',
      }).success
    ).toBe(false);

    expect(
      BlindSolveRecordSchema.safeParse({
        item_id: 'demof-q-mr2-01',
        reviewer: 'reviewer@introspect.test',
        solved_at: '2026-12-30T00:00:00Z',
        selected_option_id: 'opt_m2b4n8w2',
        selected_option_ids: ['opt_m2b4n8w2', 'opt_m2b4n8w2'],
        blind_solve_status: 'agreed',
      }).success
    ).toBe(false);

    expect(
      ContentApprovalSchema.safeParse({
        target_type: 'item',
        target_id: 'demof-q-mr2-01',
        content_sha256: 'a'.repeat(64),
        approved_by: 'reviewer@introspect.test',
        approved_at: '2026-12-30T00:00:00Z',
        blind_solve_selected_option_ids: ['opt_m2b4n8w2', 'opt_m2c9v5x6'],
        adjudications: [],
      }).success
    ).toBe(false);
  });
});

describe('Multiple-Response Questions — contract gate (no hardcoded exam codes) (#221)', () => {
  it('refuses multiple-response items on ccar-f and any contract with allowsMultipleResponse=false or absent, and permits when allowsMultipleResponse=true', async () => {
    const loadedDemo = await loadContentRelease({
      dir: DEMO_F_FIXTURE_DIR,
      requireApprovals: false,
    });
    const mrItem = TopicTestItemSchema.parse(makePick2Item());

    const withMrTopicTest: LoadedContentRelease = {
      ...loadedDemo,
      topicTests: [
        ...loadedDemo.topicTests.filter((tt) => tt.form_id !== 'demof-tt-multi'),
        {
          form_id: 'demof-tt-custom-mr',
          stable_form_id: 'demof-tt-custom-mr',
          form_kind: 'topic_test',
          form_role: 'end_of_topic',
          topic_id: 'demof-topic-beta',
          title: 'Custom MR Topic Test',
          slug: 'demof-tt-custom-mr',
          display_order: 2,
          description: 'MR gate check',
          items: [mrItem],
        },
      ],
    };

    // 1. Contract with allowsMultipleResponse=true allows it (zero MULTIPLE_RESPONSE_NOT_ALLOWED_BY_CONTRACT)
    const demoContract = getExamContract('demo-f', '1.0');
    expect(demoContract.mockShape.allowsMultipleResponse).toBe(true);
    const allowedReport = runDraftPrQaOnLoadedRelease(withMrTopicTest, {
      examContractOverride: demoContract,
    });
    expect(
      allowedReport.blockers.filter((b) => b.code === 'MULTIPLE_RESPONSE_NOT_ALLOWED_BY_CONTRACT')
    ).toEqual([]);

    // 2. Contract with allowsMultipleResponse=false (even for examCode 'demo-f'!) refuses it
    const disallowedDemoContract: ExamContract = {
      ...demoContract,
      mockShape: {
        ...demoContract.mockShape,
        allowsMultipleResponse: false,
      },
    };
    const disallowedReport = runDraftPrQaOnLoadedRelease(withMrTopicTest, {
      examContractOverride: disallowedDemoContract,
    });
    expect(
      disallowedReport.blockers.some(
        (b) =>
          b.code === 'MULTIPLE_RESPONSE_NOT_ALLOWED_BY_CONTRACT' && b.targetId === mrItem.item_id
      )
    ).toBe(true);

    // 3. Unregistered exam (no contract) fails closed
    const unregisteredLoaded: LoadedContentRelease = {
      ...withMrTopicTest,
      syllabus: {
        ...withMrTopicTest.syllabus,
        exam_code: 'ccdv-f',
        exam_guide_version: '1.1',
        course_id: 'ccdv-f-v1.1',
      },
    };
    const unregisteredReport = runDraftPrQaOnLoadedRelease(unregisteredLoaded);
    expect(
      unregisteredReport.blockers.some(
        (b) =>
          b.code === 'MULTIPLE_RESPONSE_NOT_ALLOWED_BY_CONTRACT' && b.targetId === mrItem.item_id
      )
    ).toBe(true);

    // 4. ccar-f (allowsMultipleResponse=false) rejects multi-response items via validateContentRelease on disk
    const ccarfDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-mr-ccarf-'));
    tempDirs.push(ccarfDir);
    await fs.cp(path.join(REPO_ROOT, 'content/fixtures/milestone-1'), ccarfDir, {
      recursive: true,
    });
    const ttPath = path.join(ccarfDir, 'topic-tests/tt-1-3-end.yaml');
    const ttDoc = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
      items: Array<Record<string, unknown>>;
    };
    const firstItem = ttDoc.items[0] as {
      stem_markdown: string;
      options: Array<{ option_id: string; distractor_flaw_type?: string | null }>;
      answer_key: { correct_option_id: string; correct_option_ids?: string[] };
      pick_count?: number;
    };
    firstItem.pick_count = 2;
    firstItem.stem_markdown = `${firstItem.stem_markdown} Choose two.`;
    // Pick the first two options in authored order as correct
    firstItem.options[0].distractor_flaw_type = null;
    firstItem.options[1].distractor_flaw_type = null;
    firstItem.options[2].distractor_flaw_type = 'wrong_scope_or_precedence';
    firstItem.options[3].distractor_flaw_type = 'over_engineering';
    firstItem.answer_key.correct_option_id = firstItem.options[0].option_id;
    firstItem.answer_key.correct_option_ids = [
      firstItem.options[0].option_id,
      firstItem.options[1].option_id,
    ];
    await fs.writeFile(ttPath, stringifyYaml(ttDoc), 'utf8');

    const ccarfReport = await validateContentRelease({ publicDir: ccarfDir });
    expect(ccarfReport.ok).toBe(false);
    expect(
      ccarfReport.blockers.some((b) => b.code === 'MULTIPLE_RESPONSE_NOT_ALLOWED_BY_CONTRACT')
    ).toBe(true);
    expect(getDefaultCcarFContract().mockShape.allowsMultipleResponse).toBe(false);
  });
});

describe('Multiple-Response Questions — blind guessing checks & caps (#221)', () => {
  it('computes 1/C(4,k) luck, rounded-up form count caps, unrounded bank rate caps, and passes full correct_option_ids from Topic Tests & Mock Exams', async () => {
    expect(computeQuestionRandomLuck(4, 1)).toBeCloseTo(1 / 4, 10);
    expect(computeQuestionRandomLuck(4, 2)).toBeCloseTo(1 / 6, 10);
    expect(computeQuestionRandomLuck(4, 3)).toBeCloseTo(1 / 4, 10);

    const demoCap = getExamContract('demo-f', '1.0').guessingCap;
    const makeGuessQ = (pickCount: 1 | 2 | 3, id: string): GuessingQuestion => {
      const opts = ['a', 'b', 'c', 'd'].map((ch) => ({ optionId: `opt_${id}_${ch}`, text: ch }));
      return {
        questionId: id,
        source: 'topic_test',
        setId: 'tt-cap',
        shuffled: true,
        options: opts,
        correctOptionIds: opts.slice(0, pickCount).map((o) => o.optionId),
      };
    };

    // Mixed Topic Test: 4 pick-1 (luck 1/4) + 2 pick-2 (luck 1/6)
    // sumLuck = 1 + 2/6 = 4/3; meanLuck = 2/9; 1.2 * sumLuck = 1.6 -> ceil = 2
    const mixedTtQuestions = [
      makeGuessQ(1, 'q1'),
      makeGuessQ(1, 'q2'),
      makeGuessQ(1, 'q3'),
      makeGuessQ(1, 'q4'),
      makeGuessQ(2, 'q5'),
      makeGuessQ(2, 'q6'),
    ];
    const ttCap = computeGuessingCapForSet({
      kind: 'topic_test',
      questions: mixedTtQuestions,
      guessingCap: demoCap,
    });
    expect(ttCap.hasMultipleResponse).toBe(true);
    expect(ttCap.meanLuck).toBeCloseTo(2 / 9, 10);
    expect(ttCap.limitKind).toBe('count');
    expect(ttCap.limitCount).toBe(2);

    // Mixed Mock Exam: 8 pick-1 + 2 pick-2 + 2 pick-3 -> sumLuck = 8/4 + 2/6 + 2/4 = 17/6
    // 1.2 * 17/6 = 3.4 -> ceil = 4
    const mixedMockQuestions = [
      ...Array.from({ length: 8 }, (_, i) => makeGuessQ(1, `m1_${i}`)),
      ...Array.from({ length: 2 }, (_, i) => makeGuessQ(2, `m2_${i}`)),
      ...Array.from({ length: 2 }, (_, i) => makeGuessQ(3, `m3_${i}`)),
    ];
    const mockCap = computeGuessingCapForSet({
      kind: 'mock_exam',
      questions: mixedMockQuestions,
      guessingCap: demoCap,
    });
    expect(mockCap.limitKind).toBe('count');
    expect(mockCap.limitCount).toBe(4);

    // Bank rollup uses UNROUNDED rate = 1.2 * meanLuck
    const bankCap = computeGuessingCapForSet({
      kind: 'bank_total',
      questions: mixedTtQuestions,
      guessingCap: demoCap,
    });
    expect(bankCap.limitKind).toBe('rate');
    expect(bankCap.limitRate).toBeCloseTo(1.2 * (2 / 9), 10);

    // Single-answer-only forms & bank totals keep existing limits (ceil(6 * 0.3) = 2, rate = 0.3)
    const singleOnly = Array.from({ length: 6 }, (_, i) => makeGuessQ(1, `s_${i}`));
    expect(
      computeGuessingCapForSet({ kind: 'topic_test', questions: singleOnly, guessingCap: demoCap })
    ).toMatchObject({ hasMultipleResponse: false, limitKind: 'count', limitCount: 2 });
    expect(
      computeGuessingCapForSet({ kind: 'bank_total', questions: singleOnly, guessingCap: demoCap })
    ).toMatchObject({ hasMultipleResponse: false, limitKind: 'rate', limitRate: 0.3 });

    // scoreQuestionByStrategy and scoreSetByAuthoredPosition on pick-2 and pick-3
    const pick2Q: GuessingQuestion = {
      questionId: 'p2',
      source: 'topic_test',
      setId: 'tt',
      shuffled: false,
      options: [
        { optionId: 'o1', text: 'Longest option text with many extra words here' },
        { optionId: 'o2', text: 'Second longest option with several words' },
        { optionId: 'o3', text: 'Medium option text' },
        { optionId: 'o4', text: 'Short' },
      ],
      correctOptionIds: ['o1', 'o3'],
    };
    // Strictly longest is o1 (correct), 2nd longest is o2 (WRONG) -> exact-match pick-2 gets 0!
    expect(scoreQuestionByStrategy(pick2Q, 'longest_option')).toBe(0);
    // If o1 & o2 were both correct, longest_option gets 1
    expect(
      scoreQuestionByStrategy({ ...pick2Q, correctOptionIds: ['o1', 'o2'] }, 'longest_option')
    ).toBe(1);
    // Pick-3 with o1, o2, o3 correct -> longest_option picks top 3 -> exact match = 1
    expect(
      scoreQuestionByStrategy(
        { ...pick2Q, correctOptionIds: ['o1', 'o2', 'o3'] },
        'longest_option'
      )
    ).toBe(1);
    // Authored position exact-match on pick-3
    expect(
      scoreSetByAuthoredPosition([
        { ...pick2Q, correctOptionIds: ['o1', 'o2', 'o3'] },
        { ...pick2Q, questionId: 'p3b', correctOptionIds: ['o1', 'o2', 'o3'] },
      ])
    ).toBe(2);

    // End-to-end evaluateReleaseGuessingChecks passes FULL correct_option_ids for BOTH Topic Tests and Mock Exams!
    const loadedDemo = await loadContentRelease({
      dir: DEMO_F_FIXTURE_DIR,
      requireApprovals: false,
    });
    // Construct 4 pick-2 items where option[0] (correct_option_id) IS the longest option,
    // option[1] (WRONG) is 2nd-longest, option[2] (2nd correct) is medium, option[3] (wrong) is shortest.
    // If guessing-check only passed [correct_option_id], longest_option would score 4/4 (BLOCKER!).
    // With full correct_option_ids, longest_option scores 0/4 (PASS)!
    const makeDeceptivePick2 = (id: string, slotId: string | null): TopicTestItemDocument =>
      TopicTestItemSchema.parse({
        ...makePick2Item({
          item_id: id,
          slot_id: slotId ?? 'demof-slot-tmp',
        }),
        options: [
          {
            option_id: 'opt_m2a7k3p9',
            text_markdown:
              'Validate the thirteen-digit ISBN checksum inside server code before saving book records to branch storage',
            distractor_flaw_type: null,
          },
          {
            option_id: 'opt_m2b4n8w2',
            text_markdown:
              'Skip directory checks completely and write raw patron card input into the catalog table',
            distractor_flaw_type: 'broken_error_or_escalation_handling',
          },
          {
            option_id: 'opt_m2c9v5x6',
            text_markdown: 'Query the patron card directory tool for active status',
            distractor_flaw_type: null,
          },
          {
            option_id: 'opt_m2d6q2h8',
            text_markdown: 'Prompt the model to guess',
            distractor_flaw_type: 'probabilistic_vs_deterministic',
          },
        ],
        answer_key: {
          correct_option_id: 'opt_m2a7k3p9',
          correct_option_ids: ['opt_m2a7k3p9', 'opt_m2c9v5x6'],
          per_option_rationales: {
            opt_m2a7k3p9: 'Correct ISBN check.',
            opt_m2b4n8w2: 'Wrong skipped directory check.',
            opt_m2c9v5x6: 'Correct active card check.',
            opt_m2d6q2h8: 'Wrong prompt guess.',
          },
          explanation_summary: 'Validate ISBNs and check active patron cards in tools.',
          grading_source_refs: [
            { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
          ],
        },
      });

    const fourPick2Tt = Array.from({ length: 4 }, (_, i) =>
      makeDeceptivePick2(`demof-q-gtt-${i}`, `demof-slot-gtt-${i}`)
    );
    const fourPick2Mock = Array.from({ length: 4 }, (_, i) =>
      makeDeceptivePick2(`demof-q-gmk-${i}`, `demof-slot-gmk-${i}`)
    );

    const syntheticLoaded: LoadedContentRelease = {
      ...loadedDemo,
      topicTests: [
        {
          ...loadedDemo.topicTests[0],
          form_id: 'demof-tt-guess',
          stable_form_id: 'demof-tt-guess',
          items: fourPick2Tt,
        },
      ],
      mockExams: [
        {
          ...loadedDemo.mockExams[0],
          form_id: 'demof-mock-guess',
          stable_form_id: 'demof-mock-guess',
          items: fourPick2Mock,
        },
      ],
    };

    const guessResult = evaluateReleaseGuessingChecks(syntheticLoaded);
    const ttScore = guessResult.report.topicTests[0];
    const mockScore = guessResult.report.mockExams[0];
    // 4 pick-2 items: sumLuck = 4/6 = 2/3, 1.2 * 2/3 = 0.8 -> ceil = 1
    expect(ttScore.limitKind).toBe('count');
    expect(ttScore.limitCount).toBe(1);
    expect(ttScore.rules.find((r) => r.strategy === 'longest_option')!.correctCount).toBe(0);
    expect(mockScore.limitKind).toBe('count');
    expect(mockScore.limitCount).toBe(1);
    expect(mockScore.rules.find((r) => r.strategy === 'longest_option')!.correctCount).toBe(0);
    // Bank totals: unrounded rate = 1.2 * (1/6) = 0.2
    expect(guessResult.report.bankTotals.allTopicTests.limitKind).toBe('rate');
    expect(guessResult.report.bankTotals.allTopicTests.limitRate).toBeCloseTo(0.2, 4);
    expect(guessResult.report.bankTotals.allMockExams.limitKind).toBe('rate');
    expect(guessResult.report.bankTotals.allMockExams.limitRate).toBeCloseTo(0.2, 4);
  });
});

describe('Multiple-Response Questions — Postgres publish, Gate 2 rebuild, and blind-solve (#221)', () => {
  it('persists items.pick_count, item_keys.correct_option_ids, and approval_blind_solve.blind_solve_selected_option_ids through publish, Gate 2 rebuild, order-independent blind-solve, and tamper detection', async () => {
    const db = await createIsolatedTestDatabase('mr_publish_221');
    const pool = new Pool({ connectionString: db.connectionString });

    // Create a copy of demo-f fixture adding a pick-2 item with inline reversed-order blind-solve approval
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-mr-pub-'));
    tempDirs.push(tmpDir);
    await fs.cp(DEMO_F_FIXTURE_DIR, tmpDir, { recursive: true });

    try {
      await runMigrations({ connectionString: db.connectionString });

      // Ensure our fixture copy has inline blind-solve on demof-q-multi-01 (in REVERSED order!)
      // and single-answer items omit blind_solve_selected_option_ids
      const approvalsPath = path.join(tmpDir, 'approvals.yaml');
      const approvalsDoc = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
        schema_version: 1;
        approvals: Array<Record<string, unknown>>;
        blind_solve_reviews?: Array<Record<string, unknown>>;
      };

      const loadedPre = await loadContentRelease({ dir: tmpDir, requireApprovals: false });
      const multiItem = loadedPre.topicTests
        .flatMap((tt) => tt.items)
        .find((item) => item.item_id === 'demof-q-multi-01');
      expect(multiItem).toBeDefined();
      expect(multiItem!.pick_count).toBe(2);
      const [firstCorrect, secondCorrect] = multiItem!.answer_key.correct_option_ids!;

      const multiApproval = approvalsDoc.approvals.find(
        (a) => a.target_type === 'item' && a.target_id === 'demof-q-multi-01'
      )!;
      // Supply REVERSED order [secondCorrect, firstCorrect] with scalar mirror = secondCorrect
      multiApproval.blind_solve_status = 'agreed';
      multiApproval.blind_solver = 'blind-solver@introspect.test';
      multiApproval.blind_solved_at = '2026-12-30T01:00:00Z';
      multiApproval.blind_solve_selected_option_id = secondCorrect;
      multiApproval.blind_solve_selected_option_ids = [secondCorrect, firstCorrect];

      // Also attach a single-answer inline blind-solve to demof-q-alpha-01 (NO _ids array!)
      const singleItem = loadedPre.topicTests
        .flatMap((tt) => tt.items)
        .find((item) => item.item_id === 'demof-q-alpha-01')!;
      const singleApproval = approvalsDoc.approvals.find(
        (a) => a.target_type === 'item' && a.target_id === 'demof-q-alpha-01'
      )!;
      singleApproval.blind_solve_status = 'agreed';
      singleApproval.blind_solver = 'blind-solver@introspect.test';
      singleApproval.blind_solved_at = '2026-12-30T01:00:00Z';
      singleApproval.blind_solve_selected_option_id = singleItem.answer_key.correct_option_id;

      await fs.writeFile(approvalsPath, stringifyYaml(approvalsDoc), 'utf8');

      const releaseId = 'rel_mr_221_test';
      const namespace = 'ns_mr_221_test';
      const demoFPinecone = createDemoFPineconeAdapter(namespace);
      const publishRes = await publishRelease({
        dir: tmpDir,
        exam: 'demo-f',
        releaseId,
        namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
        pineconeAdapter: demoFPinecone,
        withStepSources: true,
      });
      expect(publishRes.ok).toBe(true);

      // 1. Verify raw DB columns: pick_count and correct_option_ids
      const itemRows = await pool.query<{
        item_id: string;
        pick_count: number | null;
      }>(
        `SELECT item_id, pick_count
           FROM items
          WHERE content_release_id = $1
            AND item_id IN ('demof-q-alpha-01', 'demof-q-multi-01')
          ORDER BY item_id`,
        [releaseId]
      );
      expect(itemRows.rows).toEqual([
        { item_id: 'demof-q-alpha-01', pick_count: null },
        { item_id: 'demof-q-multi-01', pick_count: 2 },
      ]);

      const keyRows = await pool.query<{
        item_id: string;
        correct_option_id: string;
        correct_option_ids: string[] | null;
      }>(
        `SELECT item_id, correct_option_id, correct_option_ids
           FROM item_keys
          WHERE content_release_id = $1
            AND item_id IN ('demof-q-alpha-01', 'demof-q-multi-01')
          ORDER BY item_id`,
        [releaseId]
      );
      expect(keyRows.rows).toEqual([
        {
          item_id: 'demof-q-alpha-01',
          correct_option_id: singleItem.answer_key.correct_option_id,
          correct_option_ids: null,
        },
        {
          item_id: 'demof-q-multi-01',
          correct_option_id: firstCorrect,
          correct_option_ids: [firstCorrect, secondCorrect],
        },
      ]);

      // 2. Verify manifest_json.qa_metadata.approval_blind_solve persists _ids ONLY on multi-response
      const metaRes = await pool.query<{
        approval_blind_solve: Record<string, Record<string, unknown>>;
      }>(
        `SELECT manifest_json -> 'qa_metadata' -> 'approval_blind_solve' AS approval_blind_solve
           FROM content_releases
          WHERE id = $1`,
        [releaseId]
      );
      const savedBlind = metaRes.rows[0].approval_blind_solve;
      expect(savedBlind['item:demof-q-multi-01'].blind_solve_selected_option_ids).toEqual([
        secondCorrect,
        firstCorrect,
      ]);
      expect('blind_solve_selected_option_ids' in savedBlind['item:demof-q-alpha-01']).toBe(false);

      // 3. Activate release: runs loadPersistedReleaseForGates + full Gate 2 rebuild & hash check!
      const actRes = await activateRelease({
        exam: 'demo-f',
        releaseId,
        namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
        pineconeAdapter: demoFPinecone,
      });
      expect(actRes.ok).toBe(true);

      // 4. Verify loadPersistedReleaseForGates omits pick_count & correct_option_ids on single-answer
      //    and preserves them + blind_solve_selected_option_ids on multi-response
      const client = await pool.connect();
      let persisted: Awaited<ReturnType<typeof loadPersistedReleaseForGates>>;
      try {
        persisted = await loadPersistedReleaseForGates(client, releaseId);
      } finally {
        client.release();
      }
      expect(persisted.manifestHashMismatch).toBeNull();
      expect(persisted.multipleResponseMismatches).toEqual([]);
      const rebuiltSingle = persisted.loaded.topicTests
        .flatMap((tt) => tt.items)
        .find((i) => i.item_id === 'demof-q-alpha-01')!;
      expect('pick_count' in rebuiltSingle).toBe(false);
      expect('correct_option_ids' in rebuiltSingle.answer_key).toBe(false);

      const rebuiltMulti = persisted.loaded.topicTests
        .flatMap((tt) => tt.items)
        .find((i) => i.item_id === 'demof-q-multi-01')!;
      expect(rebuiltMulti.pick_count).toBe(2);
      expect(rebuiltMulti.answer_key.correct_option_ids).toEqual([firstCorrect, secondCorrect]);

      const rebuiltMultiApproval = persisted.loaded.approvals.find(
        (a) => a.target_type === 'item' && a.target_id === 'demof-q-multi-01'
      )!;
      expect(rebuiltMultiApproval.blind_solve_selected_option_ids).toEqual([
        secondCorrect,
        firstCorrect,
      ]);

      // 5. Blind-solve Gate 2 negative cases:
      // 5a. Disagreement on multi-response item (picks wrong option even with status='agreed') -> requires adjudication
      const wrongOptId = multiItem!.options.find(
        (o) => !multiItem!.answer_key.correct_option_ids!.includes(o.option_id)
      )!.option_id;
      const disagreedLoaded: LoadedContentRelease = {
        ...persisted.loaded,
        approvals: persisted.loaded.approvals.map((a) =>
          a.target_type === 'item' && a.target_id === 'demof-q-multi-01'
            ? {
                ...a,
                blind_solve_selected_option_id: firstCorrect,
                blind_solve_selected_option_ids: [firstCorrect, wrongOptId],
              }
            : a
        ),
      };
      const disagreedReport = await evaluateReleaseGates({
        loaded: disagreedLoaded,
        namespace,
        releaseProfile: 'fixture_slice',
      });
      expect(
        disagreedReport.blockers.some(
          (b) =>
            b.code === 'GATE2_MISSING_BLIND_SOLVE_ADJUDICATION' &&
            b.targetId === 'demof-q-multi-01'
        )
      ).toBe(true);

      // 5b. Omitting blind_solve_selected_option_ids on multi-response inline blind-solve -> blocked
      const missingIdsLoaded: LoadedContentRelease = {
        ...persisted.loaded,
        approvals: persisted.loaded.approvals.map((a) => {
          if (a.target_type !== 'item' || a.target_id !== 'demof-q-multi-01') return a;
          const copy = { ...a };
          delete copy.blind_solve_selected_option_ids;
          return copy;
        }),
      };
      const missingIdsReport = await evaluateReleaseGates({
        loaded: missingIdsLoaded,
        namespace,
        releaseProfile: 'fixture_slice',
      });
      expect(
        missingIdsReport.blockers.some(
          (b) =>
            b.code === 'GATE2_INVALID_BLIND_SOLVE_REVIEW' && b.targetId === 'demof-q-multi-01'
        )
      ).toBe(true);

      // 5c. Supplying blind_solve_selected_option_ids on a single-answer item -> blocked
      const idsOnSingleLoaded: LoadedContentRelease = {
        ...persisted.loaded,
        approvals: persisted.loaded.approvals.map((a) =>
          a.target_type === 'item' && a.target_id === 'demof-q-alpha-01'
            ? {
                ...a,
                blind_solve_selected_option_ids: [
                  singleItem.answer_key.correct_option_id,
                  singleItem.options.find(
                    (o) => o.option_id !== singleItem.answer_key.correct_option_id
                  )!.option_id,
                ],
              }
            : a
        ),
      };
      const idsOnSingleReport = await evaluateReleaseGates({
        loaded: idsOnSingleLoaded,
        namespace,
        releaseProfile: 'fixture_slice',
      });
      expect(
        idsOnSingleReport.blockers.some(
          (b) =>
            b.code === 'GATE2_INVALID_BLIND_SOLVE_REVIEW' && b.targetId === 'demof-q-alpha-01'
        )
      ).toBe(true);

      // 5d. Separate blind_solve_reviews[] record with reversed order agrees; missing selected_option_ids fails
      const separateReviewAgreed: LoadedContentRelease = {
        ...persisted.loaded,
        approvals: persisted.loaded.approvals.map((a) => {
          if (a.target_type !== 'item' || a.target_id !== 'demof-q-multi-01') return a;
          const copy = { ...a };
          delete copy.blind_solve_status;
          delete copy.blind_solver;
          delete copy.blind_solved_at;
          delete copy.blind_solve_selected_option_id;
          delete copy.blind_solve_selected_option_ids;
          return copy;
        }),
        blindSolveReviews: [
          {
            item_id: 'demof-q-multi-01',
            content_sha256: computeItemContentSha256(rebuiltMulti as Record<string, unknown>),
            reviewer: 'blind-reviewer@introspect.test',
            solved_at: '2026-12-30T02:00:00Z',
            selected_option_id: secondCorrect,
            selected_option_ids: [secondCorrect, firstCorrect],
            blind_solve_status: 'agreed',
          },
        ],
      };
      const sepAgreedReport = await evaluateReleaseGates({
        loaded: separateReviewAgreed,
        namespace,
        releaseProfile: 'fixture_slice',
      });
      expect(sepAgreedReport.blockers).toEqual([]);

      // 6. Cross-table DB tamper detection (pick_count = NULL while correct_option_ids is non-null)
      await pool.query(
        `UPDATE items SET pick_count = NULL
          WHERE content_release_id = $1 AND item_id = 'demof-q-multi-01'`,
        [releaseId]
      );
      const tamperClient = await pool.connect();
      let tamperedPersisted: Awaited<ReturnType<typeof loadPersistedReleaseForGates>>;
      try {
        tamperedPersisted = await loadPersistedReleaseForGates(tamperClient, releaseId);
      } finally {
        tamperClient.release();
      }
      expect(tamperedPersisted.multipleResponseMismatches).toHaveLength(1);
      expect(tamperedPersisted.multipleResponseMismatches[0].itemId).toBe('demof-q-multi-01');

      const tamperGateReport = await evaluateReleaseGates({
        loaded: tamperedPersisted.loaded,
        namespace,
        releaseProfile: 'fixture_slice',
        multipleResponseMismatches: tamperedPersisted.multipleResponseMismatches,
        manifestHashMismatch: tamperedPersisted.manifestHashMismatch,
      });
      expect(tamperGateReport.ok).toBe(false);
      expect(
        tamperGateReport.blockers.some(
          (b) =>
            b.code === 'GATE2_ITEM_MULTIPLE_RESPONSE_MISMATCH' &&
            b.targetId === 'demof-q-multi-01'
        )
      ).toBe(true);
    } finally {
      await pool.end();
      await db.drop();
    }
  });
});

describe('Multiple-Response Questions — Author Guide example & demo-f demof-tt-multi fixture (#221)', () => {
  it('validates the pick-2 YAML example in docs/teaching-widgets-author-guide.md against TopicTestItemSchema', async () => {
    const md = await fs.readFile(AUTHOR_GUIDE_PATH, 'utf8');
    const markerStart = '<!-- BEGIN:MULTIPLE_RESPONSE_EXAMPLE -->';
    const markerEnd = '<!-- END:MULTIPLE_RESPONSE_EXAMPLE -->';
    const startIdx = md.indexOf(markerStart);
    const endIdx = md.indexOf(markerEnd);
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);

    const section = md.slice(startIdx + markerStart.length, endIdx);
    const yamlMatch = /```yaml\r?\n([\s\S]*?)```/.exec(section);
    expect(yamlMatch).not.toBeNull();
    const parsedDoc = parseYaml(yamlMatch![1]);
    const parsed = TopicTestItemSchema.parse(parsedDoc);
    expect(parsed.pick_count).toBe(2);
    expect(parsed.answer_key.correct_option_ids).toHaveLength(2);
  });

  it('validates content/fixtures/demo-f including demof-tt-multi (demof-q-multi-01) with zero blockers and zero guessing/editorial imbalance warnings', async () => {
    const report = await validateContentRelease({ publicDir: DEMO_F_FIXTURE_DIR });
    expect(report.blockers).toEqual([]);
    const nonDepthWarnings = report.warnings.filter(
      (w) => w.code !== 'EDITORIAL_TASK_STATEMENT_DEPTH'
    );
    expect(nonDepthWarnings).toEqual([]);
    expect(report.ok).toBe(true);

    const loaded = await loadContentRelease({
      dir: DEMO_F_FIXTURE_DIR,
      requireApprovals: true,
    });
    expect(loaded.topicTests.map((t) => t.form_id)).toEqual(['demof-tt-1', 'demof-tt-multi']);
    const multiTest = loaded.topicTests.find((t) => t.form_id === 'demof-tt-multi')!;
    expect(multiTest.topic_id).toBe('demof-topic-beta');
    expect(multiTest.items).toHaveLength(1);
    expect(multiTest.items[0].item_id).toBe('demof-q-multi-01');
    expect(multiTest.items[0].pick_count).toBe(2);
    expect(multiTest.items[0].answer_key.correct_option_ids).toHaveLength(2);
  });
});
