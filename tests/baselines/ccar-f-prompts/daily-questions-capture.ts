import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { storeStepSources } from '@/lib/content/step-sources';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { getDbPool } from '@/lib/db/pool';
import { computeChunkSha256 } from '@/lib/lesson/citations';
import { EXAM_GUIDE_V1_2_PDF_URL } from '@/lib/lesson/official-urls';
import {
  getOrCreateDailyRecallSession,
  recordLessonQuizMiss,
} from '@/lib/recall/service';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setDeterministicShuffleForTests,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';

const DAILY_RELEASE_ID = 'rel-ccar-f-daily-prompt-baseline-v1';
const DAILY_NAMESPACE = 'ns-ccar-f-daily-prompt-baseline-v1';
const DAILY_LESSON_ID = 'topic-1-1-lesson-1';
const DAILY_BEAT_1_ID = 'beat_1_stop_reasons';
const DAILY_BEAT_2_ID = 'beat_2_loop_bounds';
const DAILY_QUIZ_1_ID = 'asset_dq_base_quiz_1';
const DAILY_TWIN_1_ID = 'asset_dq_base_quiz_1_twin';
const DAILY_TWIN_CORRECT_OPTION_ID = 'opt_dqtw1c4k8m2p';
const DAILY_APP_ORIGIN = 'http://127.0.0.1:3769';

function makeCheckAsset(params: {
  assetId: string;
  title: string;
  checkId: string;
  coversBeatId?: string;
  twinOfAssetId?: string;
  promptMarkdown: string;
  tutorNotes: string;
  sourceRefs: Array<{
    ref_type: 'section_key' | 'doc_slug';
    ref_value: string;
    scope_constraint: 'standard';
  }>;
  options: Array<{ option_id: string; label: string; rationale: string }>;
  correctOptionId: string;
  explanationSummary: string;
}) {
  return {
    asset_id: params.assetId,
    lesson_id: DAILY_LESSON_ID,
    widget_kind: 'concept_check',
    title: params.title,
    check_id: params.checkId,
    check_kind: 'single_choice',
    ...(params.coversBeatId ? { covers_beat_id: params.coversBeatId } : {}),
    ...(params.twinOfAssetId ? { twin_of_asset_id: params.twinOfAssetId } : {}),
    task_statement_ids: ['1.1'],
    source_refs: params.sourceRefs,
    tutor_notes: params.tutorNotes,
    prompt_markdown: params.promptMarkdown,
    options: params.options.map((o) => ({
      option_id: o.option_id,
      label: o.label,
    })),
    server_only: {
      correct_option_ids: [params.correctOptionId],
      per_option_rationales: Object.fromEntries(
        params.options.map((o) => [o.option_id, o.rationale])
      ),
      explanation_summary: params.explanationSummary,
      grading_source_refs: params.sourceRefs,
    },
  };
}

async function writeSelfContainedDailyFixtureDir(): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-ccar-f-daily-prompt-'));
  fs.mkdirSync(path.join(dir, 'lessons'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });

  const syllabus = {
    syllabus_scope: 'subset',
    course_id: 'ccar-f-v1.2',
    title: 'Claude Certified Architect – Foundations (CCAR-F v1.2) — Daily Prompt Baseline',
    exam_code: 'CCAR-F',
    exam_guide_version: '1.2',
    summary:
      'Self-contained deterministic fixture for capturing pre-answer and post-answer Daily Questions immutable system prompts.',
    exam_domains: [
      {
        domain_id: 'd1',
        title: 'Agentic Architecture & Orchestration',
        weight_percent: 27,
        display_order: 1,
      },
    ],
    task_statements: [
      {
        task_statement_id: '1.1',
        domain_id: 'd1',
        title: 'Design and implement agentic loops for autonomous task execution',
        description:
          'Manage the iterative model-tool execution lifecycle by inspecting API stop_reason values and enforcing clean termination.',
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
        summary: 'Control autonomous tool-use loops using response.stop_reason.',
        task_statement_ids: ['1.1'],
        display_order: 1,
      },
    ],
    out_of_scope_rules: [
      {
        rule_id: 'sec17_streaming_sse',
        title: 'Streaming & Server-Sent Events (SSE)',
        section_ref: 'CCAR-F v1.2 §17',
        description: 'Low-level SSE delta chunk formats are out of scope.',
        redirect_concept: 'Agentic loop stop_reason handling (Task Statement 1.1)',
        keywords: ['sse', 'text/event-stream'],
      },
    ],
  };

  const lesson = {
    lesson_id: DAILY_LESSON_ID,
    topic_id: 'topic-1-1',
    title: 'How an agent knows when to stop',
    learner_title: 'How an agent knows when to stop',
    slug: 'topic-1-1-lesson-1',
    display_order: 1,
    is_lab: false,
    learning_goal:
      'Inspect response.stop_reason after every model turn so the harness runs tools safely and stops cleanly.',
    summary:
      'Trace how an agent loop branches on response.stop_reason rather than free-form reply text.',
    task_statement_ids: ['1.1'],
    v1_2_flags: [],
    core_source_refs: [
      {
        ref_type: 'section_key',
        ref_value: 'agent-sdk/agent-loop#stop-reasons',
        scope_constraint: 'standard',
      },
    ],
    out_of_scope_guardrails: [],
    widget_asset_ids: ['asset_dq_step_1_check', 'asset_dq_step_2_check'],
    quiz_asset_ids: [DAILY_QUIZ_1_ID, 'asset_dq_base_quiz_2', 'asset_dq_base_quiz_3'],
    checked_facts: [
      {
        id: 'stop_reason_drives_tools',
        wrong_belief: 'A loop should look for phrases like "calling tool" in the assistant text.',
        fact: 'Branch on response.stop_reason: run tools only when stop_reason is "tool_use".',
        sources: ['agent-sdk/agent-loop#stop-reasons'],
        steps: [DAILY_BEAT_1_ID],
      },
      {
        id: 'stop_reason_has_other_values',
        wrong_belief: 'Every non-tool turn ends with end_turn.',
        fact: 'Handle other stop_reason values such as max_tokens and refusal explicitly instead of assuming end_turn.',
        sources: [],
        official_url: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
        steps: [DAILY_BEAT_1_ID],
      },
      {
        id: 'step_two_excluded_fact',
        wrong_belief: 'Loop iteration caps are unnecessary when stop_reason is checked.',
        fact: 'Always keep a maximum turn cap so repeated tool failures cannot loop indefinitely.',
        sources: ['agent-sdk/agent-loop#stop-reasons'],
        steps: [DAILY_BEAT_2_ID],
      },
    ],
    teaching_beats: [
      {
        beat_id: DAILY_BEAT_1_ID,
        title: 'Check stop_reason before every loop iteration',
        target_concept: 'Branching on response.stop_reason instead of parsing prose.',
        exam_traps: ['Checking reply wording instead of stop_reason'],
        check_goal: 'Identify the structured field that triggers tool execution.',
        asset_ids: ['asset_dq_step_1_check'],
        learner: {
          title: 'Check stop_reason on every reply',
          explain:
            'After each API call, inspect response.stop_reason to decide whether to run tools or finish.',
          try_it: 'Answer the quick check below using the stop_reason contract.',
          opener: 'Which field tells the harness to invoke a tool?',
          starters: [
            'Why not check assistant text for tool intent?',
            'What happens on end_turn?',
            'How should max_tokens be handled?',
          ],
        },
      },
      {
        beat_id: DAILY_BEAT_2_ID,
        title: 'Bound retries and exit cleanly',
        target_concept: 'Combining stop_reason checks with turn budgets.',
        exam_traps: ['Unbounded retry loops'],
        check_goal: 'Recognize safe loop termination boundaries.',
        asset_ids: ['asset_dq_step_2_check'],
        learner: {
          title: 'Bound retries and exit cleanly',
          explain: 'Pair stop_reason checks with explicit iteration caps.',
          try_it: 'Review the loop guard options in the check below.',
          opener: 'Why pair stop_reason with a turn cap?',
          starters: [
            'When does a turn cap trigger?',
            'What should happen after repeated tool errors?',
            'Why avoid silent fallthrough?',
          ],
        },
      },
    ],
  };

  const standardRef = [
    {
      ref_type: 'section_key' as const,
      ref_value: 'agent-sdk/agent-loop#stop-reasons',
      scope_constraint: 'standard' as const,
    },
  ];

  const assets = [
    makeCheckAsset({
      assetId: 'asset_dq_step_1_check',
      title: 'Step 1 Stop Reason Check',
      checkId: 'chk_dq_step_1',
      promptMarkdown: 'Which response field tells the loop harness that Claude requested a tool call?',
      tutorNotes: 'Step 1 check notes.',
      sourceRefs: standardRef,
      options: [
        {
          option_id: 'opt_dqs1c2k8m4p1',
          label: 'response.stop_reason equals "tool_use"',
          rationale: 'response.stop_reason is the structured signal indicating pending tool_use blocks.',
        },
        {
          option_id: 'opt_dqs1d3n9q5r2',
          label: 'Assistant prose contains the word "tool"',
          rationale: 'Assistant prose is unstructured text and cannot safely control tool dispatch.',
        },
      ],
      correctOptionId: 'opt_dqs1c2k8m4p1',
      explanationSummary: 'Inspect response.stop_reason directly rather than matching assistant prose.',
    }),
    makeCheckAsset({
      assetId: 'asset_dq_step_2_check',
      title: 'Step 2 Loop Bound Check',
      checkId: 'chk_dq_step_2',
      promptMarkdown: 'Why should an autonomous agent loop enforce a maximum turn cap alongside stop_reason?',
      tutorNotes: 'Step 2 check notes.',
      sourceRefs: standardRef,
      options: [
        {
          option_id: 'opt_dqs2c2k8m4p1',
          label: 'To stop runaway tool retries cleanly when a downstream tool keeps failing',
          rationale: 'A bounded turn limit prevents infinite retry loops on persistent failures.',
        },
        {
          option_id: 'opt_dqs2d3n9q5r2',
          label: 'Because stop_reason is only returned on the final turn',
          rationale: 'Every Messages API response includes a stop_reason value.',
        },
      ],
      correctOptionId: 'opt_dqs2c2k8m4p1',
      explanationSummary: 'Pair stop_reason branching with a hard maximum turn cap.',
    }),
    makeCheckAsset({
      assetId: DAILY_QUIZ_1_ID,
      title: 'Lesson Quiz 1',
      checkId: 'chk_dq_quiz_1',
      coversBeatId: DAILY_BEAT_1_ID,
      promptMarkdown: 'In a dispatch loop, what tells the runner to execute requested tool calls?',
      tutorNotes: 'Base quiz 1 tutor notes.',
      sourceRefs: standardRef,
      options: [
        {
          option_id: 'opt_dqq1c2k8m4p1',
          label: 'Checking response.stop_reason === "tool_use"',
          rationale: 'The API returns stop_reason "tool_use" whenever tool execution is required.',
        },
        {
          option_id: 'opt_dqq1d3n9q5r2',
          label: 'Searching assistant prose for "running lookup"',
          rationale: 'Prose matching is brittle and can trigger tools unintentionally.',
        },
        {
          option_id: 'opt_dqq1d4v7w6x3',
          label: 'Counting newline characters in the response text',
          rationale: 'Formatting metrics never signal tool execution.',
        },
        {
          option_id: 'opt_dqq1d5y8z9b4',
          label: 'Waiting for an arbitrary client timeout',
          rationale: 'Timers do not reflect whether Claude requested a tool.',
        },
      ],
      correctOptionId: 'opt_dqq1c2k8m4p1',
      explanationSummary: 'Drive tool execution exclusively from response.stop_reason === "tool_use".',
    }),
    makeCheckAsset({
      assetId: 'asset_dq_base_quiz_2',
      title: 'Lesson Quiz 2',
      checkId: 'chk_dq_quiz_2',
      coversBeatId: DAILY_BEAT_1_ID,
      promptMarkdown: 'Which stop_reason confirms that Claude finished its response without requesting another tool?',
      tutorNotes: 'Base quiz 2 tutor notes.',
      sourceRefs: standardRef,
      options: [
        {
          option_id: 'opt_dqq2c2k8m4p1',
          label: 'response.stop_reason === "end_turn"',
          rationale: 'end_turn indicates a clean, complete response.',
        },
        {
          option_id: 'opt_dqq2d3n9q5r2',
          label: 'response.stop_reason === "max_tokens"',
          rationale: 'max_tokens means output was truncated by the token limit.',
        },
        {
          option_id: 'opt_dqq2d4v7w6x3',
          label: 'response.stop_reason === "tool_use"',
          rationale: 'tool_use means Claude expects tool_result blocks before finishing.',
        },
        {
          option_id: 'opt_dqq2d5y8z9b4',
          label: 'An empty stop_reason string',
          rationale: 'The API populates stop_reason explicitly.',
        },
      ],
      correctOptionId: 'opt_dqq2c2k8m4p1',
      explanationSummary: 'Terminate cleanly on end_turn and treat max_tokens as truncated output.',
    }),
    makeCheckAsset({
      assetId: 'asset_dq_base_quiz_3',
      title: 'Lesson Quiz 3',
      checkId: 'chk_dq_quiz_3',
      coversBeatId: DAILY_BEAT_2_ID,
      promptMarkdown: 'How should a loop runner behave when a tool call response stops with max_tokens?',
      tutorNotes: 'Base quiz 3 tutor notes.',
      sourceRefs: standardRef,
      options: [
        {
          option_id: 'opt_dqq3c2k8m4p1',
          label: 'Avoid executing truncated tool JSON and handle the truncation explicitly',
          rationale: 'Truncated tool input can be incomplete or malformed.',
        },
        {
          option_id: 'opt_dqq3d3n9q5r2',
          label: 'Treat max_tokens as identical to end_turn and show the reply as complete',
          rationale: 'max_tokens indicates incomplete generation, not a finished answer.',
        },
        {
          option_id: 'opt_dqq3d4v7w6x3',
          label: 'Execute partial JSON arguments immediately',
          rationale: 'Partial arguments can corrupt external state.',
        },
        {
          option_id: 'opt_dqq3d5y8z9b4',
          label: 'Drop conversation history and ignore the error',
          rationale: 'Discarding state silently hides the truncation failure.',
        },
      ],
      correctOptionId: 'opt_dqq3c2k8m4p1',
      explanationSummary: 'Never execute truncated tool requests when stop_reason is max_tokens.',
    }),
    makeCheckAsset({
      assetId: DAILY_TWIN_1_ID,
      title: 'Freight Router Stop Reason Twin',
      checkId: 'chk_dq_quiz_1_twin',
      coversBeatId: DAILY_BEAT_1_ID,
      twinOfAssetId: DAILY_QUIZ_1_ID,
      promptMarkdown:
        'A freight dispatch runner calls Claude with a `lookup_route` tool. After receiving the API response, what tells the runner to invoke `lookup_route` instead of showing the reply to the dispatcher?',
      tutorNotes:
        'Highlight that `response.stop_reason === "tool_use"` is the deterministic contract signal, whereas assistant prose and wall-clock timers are unreliable.',
      sourceRefs: [
        {
          ref_type: 'section_key',
          ref_value: 'agent-sdk/agent-loop#stop-reasons',
          scope_constraint: 'standard',
        },
        {
          ref_type: 'doc_slug',
          ref_value: 'platform/handling-stop-reasons',
          scope_constraint: 'standard',
        },
      ],
      options: [
        {
          option_id: DAILY_TWIN_CORRECT_OPTION_ID,
          label: '`response.stop_reason` is `"tool_use"`',
          rationale:
            'The harness inspects `response.stop_reason` and invokes `lookup_route` only when it equals `"tool_use"`.',
        },
        {
          option_id: 'opt_dqtw1d5n9q3r',
          label: 'The assistant prose says "checking route now"',
          rationale:
            'Free-form wording changes across turns and is not a safe signal for tool dispatch.',
        },
        {
          option_id: 'opt_dqtw1d6v2w7x',
          label: 'The assistant message is shorter than 100 characters',
          rationale: 'Message length never indicates whether a tool call was requested.',
        },
        {
          option_id: 'opt_dqtw1d7y3z8b',
          label: 'A two-second polling timer expires on the client',
          rationale: 'Client timers cannot tell whether the model emitted a tool_use block.',
        },
      ],
      correctOptionId: DAILY_TWIN_CORRECT_OPTION_ID,
      explanationSummary:
        'Always branch on `response.stop_reason`: execute tools only on `"tool_use"` and stop cleanly on `"end_turn"`.',
    }),
  ];

  const manifest = {
    schema_version: 1,
    version_label: 'ccar-f-daily-prompt-baseline-v1',
    pinecone_namespace: DAILY_NAMESPACE,
    corpus_version: '2026-12-28',
    syllabus: 'syllabus.yaml',
    lessons: ['lessons/topic-1-1-lesson-1.yaml'],
    widget_assets: assets.map((a) => `assets/${a.asset_id}.yaml`),
    topic_tests: [],
    mock_exams: [],
    approvals: 'approvals.yaml',
  };

  fs.writeFileSync(path.join(dir, 'release-manifest.yaml'), YAML.stringify(manifest), 'utf8');
  fs.writeFileSync(path.join(dir, 'syllabus.yaml'), YAML.stringify(syllabus), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'lessons/topic-1-1-lesson-1.yaml'),
    YAML.stringify(lesson),
    'utf8'
  );
  for (const asset of assets) {
    fs.writeFileSync(
      path.join(dir, `assets/${asset.asset_id}.yaml`),
      YAML.stringify(asset),
      'utf8'
    );
  }
  fs.writeFileSync(
    path.join(dir, 'approvals.yaml'),
    YAML.stringify({ schema_version: 1, approvals: [] }),
    'utf8'
  );

  // Sign the single Lesson approval hash using the content loader so activateRelease passes Gate 2.
  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const approvals = {
    schema_version: 1,
    approvals: loaded.lessons.map((entry) => ({
      target_type: 'lesson',
      target_id: entry.lesson.lesson_id,
      content_sha256: entry.contentSha256,
      approved_by: 'ccar-f-prompt-baseline@introspect.test',
      approved_at: '2026-12-28T00:00:00Z',
      adjudications: [],
    })),
  };
  fs.writeFileSync(path.join(dir, 'approvals.yaml'), YAML.stringify(approvals), 'utf8');

  return dir;
}

function makeFakeLithosSse(replyText: string): Response {
  const sse = [
    `data: ${JSON.stringify({
      id: 'chatcmpl_dq_baseline',
      object: 'chat.completion.chunk',
      created: 1766880000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        { index: 0, delta: { role: 'assistant', content: replyText }, finish_reason: null },
      ],
    })}`,
    `data: ${JSON.stringify({
      id: 'chatcmpl_dq_baseline',
      object: 'chat.completion.chunk',
      created: 1766880000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    })}`,
    'data: [DONE]',
    '',
  ].join('\n\n');
  return new Response(sse, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

export interface CapturedDailyQuestionsPrompts {
  unansweredPrompt: string;
  answeredPrompt: string;
}

/**
 * Seeds a self-contained deterministic Daily Questions release into the already-migrated
 * isolated test database and captures both the pre-answer (unanswered) and post-answer
 * (answered) immutable Daily Questions system prompts via the fake Lithos HTTP transport.
 */
export async function captureDailyQuestionsPromptsViaFakeTransport(
  databaseUrl: string
): Promise<CapturedDailyQuestionsPrompts> {
  const fixtureDir = await writeSelfContainedDailyFixtureDir();
  const prevOrigin = process.env.APP_ORIGIN;
  const prevAdapters = process.env.INTROSPECT_TEST_ADAPTERS;

  try {
    process.env.APP_ORIGIN = DAILY_APP_ORIGIN;
    process.env.INTROSPECT_TEST_ADAPTERS = '1';

    await publishRelease({
      dir: fixtureDir,
      releaseId: DAILY_RELEASE_ID,
      namespace: DAILY_NAMESPACE,
      actor: 'ccar-f-prompt-baseline',
      databaseUrl,
      releaseProfile: 'fixture_slice',
    });
    await activateRelease({
      releaseId: DAILY_RELEASE_ID,
      namespace: DAILY_NAMESPACE,
      actor: 'ccar-f-prompt-baseline',
      databaseUrl,
      releaseProfile: 'fixture_slice',
    });

    const stepPassage1 =
      'Drive the agent loop from response.stop_reason: run tools when stop_reason is "tool_use" and stop cleanly on "end_turn".';
    const stepPassage2 =
      'Task Statement 1.1 requires branching on structured stop_reason values rather than parsing free-form assistant prose.';
    await storeStepSources(
      await getDbPool(),
      { contentReleaseId: DAILY_RELEASE_ID, pineconeNamespace: DAILY_NAMESPACE },
      [
        {
          lessonId: DAILY_LESSON_ID,
          beatId: DAILY_BEAT_1_ID,
          sources: [
            {
              rank: 1,
              origin: 'pinned',
              sectionKey: 'agent-sdk/agent-loop#stop-reasons',
              docSlug: 'agent-sdk/agent-loop',
              docTitle: 'Claude Agent SDK — The Agent Loop',
              headingPath: 'Agent Loop > Stop Reasons',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#stop-reasons',
              scopeStatus: 'core',
              corpusVersion: '2026-12-28',
              closestChunkId: 'agent-sdk/agent-loop#stop-reasons#000',
              parts: [
                {
                  chunkId: 'agent-sdk/agent-loop#stop-reasons#000',
                  chunkIndex: 0,
                  contentSha256: computeChunkSha256(stepPassage1),
                  citationUrl:
                    'https://code.claude.com/docs/en/agent-sdk/agent-loop#stop-reasons',
                  text: stepPassage1,
                },
              ],
            },
            {
              rank: 2,
              origin: 'exam_guide',
              sectionKey:
                'exam-guide/ccar-f-v1.2#page-5-task-statement-11-design-and-implement-a',
              docSlug: 'exam-guide/ccar-f-v1.2',
              docTitle: 'Claude Certified Architect – Foundations Exam Guide v1.2',
              headingPath: 'Domain 1 > Task Statement 1.1',
              citationUrl: `${EXAM_GUIDE_V1_2_PDF_URL}#page=5`,
              scopeStatus: 'core',
              corpusVersion: '2026-12-28',
              closestChunkId:
                'exam-guide/ccar-f-v1.2#page-5-task-statement-11-design-and-implement-a#000',
              parts: [
                {
                  chunkId:
                    'exam-guide/ccar-f-v1.2#page-5-task-statement-11-design-and-implement-a#000',
                  chunkIndex: 0,
                  contentSha256: computeChunkSha256(stepPassage2),
                  citationUrl: `${EXAM_GUIDE_V1_2_PDF_URL}#page=5`,
                  text: stepPassage2,
                },
              ],
            },
          ],
        },
      ]
    );

    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: DAILY_NAMESPACE }));
    setDeterministicShuffleForTests(true);

    const runCapture = async (mode: 'unanswered' | 'answered'): Promise<string> => {
      const clock = createFixedClock('2026-06-01T14:00:00.000Z');
      setServerClock(clock);

      const learner = await upsertLearnerByWorkOsUserId(
        `wos_dq_baseline_${mode}`,
        `dq-baseline-${mode}@example.com`
      );
      await recordLessonQuizMiss({
        learnerId: learner.id,
        lessonId: DAILY_LESSON_ID,
        beatId: DAILY_BEAT_1_ID,
        quizAssetId: DAILY_QUIZ_1_ID,
        now: clock.now(),
      });

      clock.set('2026-06-02T14:00:00.000Z');
      const session = await getOrCreateDailyRecallSession({
        learnerId: learner.id,
        examId: 'ccar-f',
        now: clock.now(),
      });
      if (!session || session.questions.length !== 1) {
        throw new Error(`Expected exactly 1 daily recall question for mode=${mode}`);
      }

      const token = mintTestSessionToken({
        workosUserId: learner.workosUserId,
        email: learner.email,
      });

      if (mode === 'answered') {
        const rpcRes = await rpcPost(
          new Request(`${DAILY_APP_ORIGIN}/api/a2ui/rpc`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: DAILY_APP_ORIGIN,
              cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
            },
            body: JSON.stringify({
              sessionId: session.sessionId,
              surfaceId: session.questions[0].surfaceId,
              submissionId: 'sub_dq_baseline_answered_1',
              fn: 'checkConceptAnswer',
              args: { selectedOptionId: DAILY_TWIN_CORRECT_OPTION_ID },
            }),
          })
        );
        if (rpcRes.status !== 200) {
          throw new Error(`Failed answering daily recall question: HTTP ${rpcRes.status}`);
        }
      }

      let capturedSystemPrompt: string | null = null;
      setLithosAdapter({
        apiKey: 'test-key',
        baseUrl: 'http://127.0.0.1:1/v1',
        fetch: async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            messages?: Array<{ role: string; content: unknown }>;
          };
          const sys = body.messages?.find((m) => m.role === 'system');
          capturedSystemPrompt =
            typeof sys?.content === 'string'
              ? sys.content
              : sys?.content !== undefined
                ? JSON.stringify(sys.content)
                : null;
          return makeFakeLithosSse(
            mode === 'answered'
              ? 'Nicely done — response.stop_reason controls tool dispatch [1].'
              : 'Think about which structured API response field controls loop execution [1].'
          );
        },
      });

      const tutorRes = await tutorPost(
        new Request(`${DAILY_APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: DAILY_APP_ORIGIN,
            cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
          },
          body: JSON.stringify({
            sessionId: session.sessionId,
            logicalTurnId: `lt_dq_baseline_${mode}`,
            lessonView: 'quiz',
            quizQuestionIndex: 0,
            messages: [
              {
                id: `u_dq_baseline_${mode}`,
                role: 'user',
                parts: [
                  {
                    type: 'text',
                    text:
                      mode === 'answered'
                        ? 'Why is this option right?'
                        : 'Can you give me a conceptual hint?',
                  },
                ],
              },
            ],
          }),
        })
      );
      if (tutorRes.status !== 200) {
        throw new Error(`Daily Questions Tutor turn failed (${mode}): HTTP ${tutorRes.status}`);
      }
      await tutorRes.text();

      if (!capturedSystemPrompt) {
        throw new Error(`Fake Lithos transport did not capture a system prompt for mode=${mode}`);
      }
      return capturedSystemPrompt;
    };

    const unansweredPrompt = await runCapture('unanswered');
    const answeredPrompt = await runCapture('answered');

    return { unansweredPrompt, answeredPrompt };
  } finally {
    setDeterministicShuffleForTests(false);
    resetAllTestAdapters();
    if (prevOrigin === undefined) {
      delete process.env.APP_ORIGIN;
    } else {
      process.env.APP_ORIGIN = prevOrigin;
    }
    if (prevAdapters === undefined) {
      delete process.env.INTROSPECT_TEST_ADAPTERS;
    } else {
      process.env.INTROSPECT_TEST_ADAPTERS = prevAdapters;
    }
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
}
