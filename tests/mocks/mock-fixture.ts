import crypto from 'node:crypto';
import { createUnpooledPool } from '@/lib/db/pool';

export interface SeedFullMockCourseOptions {
  connectionString: string;
  releaseId: string;
  namespace: string;
  activate?: boolean;
}

export interface ItemKeyMeta {
  itemId: string;
  correctOptionId: string;
  primaryTaskStatementId: string;
  domainId: string;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

const DOMAINS = [
  { domainId: 'd1', title: 'Agentic Architecture & Orchestration', weightPercent: 27, displayOrder: 1 },
  { domainId: 'd2', title: 'Tool Design & MCP Integration', weightPercent: 18, displayOrder: 2 },
  { domainId: 'd3', title: 'Claude Code Configuration & Workflows', weightPercent: 20, displayOrder: 3 },
  { domainId: 'd4', title: 'Prompt Engineering & Structured Output', weightPercent: 20, displayOrder: 4 },
  { domainId: 'd5', title: 'Context Management & Reliability', weightPercent: 15, displayOrder: 5 },
] as const;

const TASK_STATEMENTS = [
  { id: '1.1', domainId: 'd1', title: 'Agentic loop stop_reason control', isV12: false, order: 1, ref: 'agent-sdk/agent-loop#stop-reasons' },
  { id: '1.2', domainId: 'd1', title: 'Coordinator-subagent orchestration', isV12: false, order: 2, ref: 'agent-sdk/subagents#context' },
  { id: '1.3', domainId: 'd1', title: 'Claude Agent SDK PreToolUse/PostToolUse hooks', isV12: false, order: 3, ref: 'agent-sdk/hooks#outputs' },
  { id: '2.1', domainId: 'd2', title: 'Unambiguous tool descriptions & schemas', isV12: false, order: 1, ref: 'platform/define-tools#schemas' },
  { id: '2.2', domainId: 'd2', title: 'MCP server tool design & error surfaces', isV12: false, order: 2, ref: 'mcp/spec-server-tools#tools' },
  { id: '3.1', domainId: 'd3', title: 'CLAUDE.md hierarchy & settings precedence', isV12: true, order: 1, ref: 'claude-code/settings#precedence' },
  { id: '3.6', domainId: 'd3', title: 'Path-scoped rules & CI automation workflows', isV12: true, order: 6, ref: 'claude-code/memory#claude-md' },
  { id: '4.1', domainId: 'd4', title: 'Explicit criteria & few-shot prompt design', isV12: false, order: 1, ref: 'platform/how-tool-use-works#structured-output' },
  { id: '4.3', domainId: 'd4', title: 'Schema-constrained JSON & validation retries', isV12: false, order: 3, ref: 'platform/how-tool-use-works#structured-output' },
  { id: '5.1', domainId: 'd5', title: 'Long-session context compaction & caching', isV12: true, order: 1, ref: 'agent-sdk/sessions#compaction' },
  { id: '5.2', domainId: 'd5', title: 'Escalation patterns & error recovery reliability', isV12: false, order: 2, ref: 'agent-sdk/sessions#compaction' },
] as const;

const TOPICS = [
  {
    topicId: 'topic-1-1',
    domainId: 'd1',
    title: 'Agentic Loops, Subagents & SDK Hooks',
    summary: 'Deterministic agentic loops, scoped subagents, and Claude Agent SDK hooks.',
    displayOrder: 1,
    taskStatementIds: ['1.1', '1.2', '1.3'],
    lessonId: 'topic-1-1-lesson-1',
    lessonTitle: 'Lesson 1.1: Agentic Loop & Hook Architecture',
    testFormId: 'tt-1-1-end',
    testTitle: 'Topic 1.1 Test: Agentic Loop Mechanics & Model-Driven Control',
    testItemTaskStatements: ['1.1', '1.1', '1.2', '1.2', '1.3', '1.3'],
  },
  {
    topicId: 'topic-2-1',
    domainId: 'd2',
    title: 'Tool Design & MCP Server Interfaces',
    summary: 'Clear tool boundaries, input schemas, and MCP server tool semantics.',
    displayOrder: 1,
    taskStatementIds: ['2.1', '2.2'],
    lessonId: 'topic-2-1-lesson-1',
    lessonTitle: 'Lesson 2.1: Tool Interfaces & MCP Contracts',
    testFormId: 'tt-2-1-end',
    testTitle: 'Topic 2.1 Test: Tool Interfaces & MCP Server Contracts',
    testItemTaskStatements: ['2.1', '2.1', '2.1', '2.2', '2.2', '2.2'],
  },
  {
    topicId: 'topic-3-1',
    domainId: 'd3',
    title: 'CLAUDE.md Hierarchy & Settings Precedence',
    summary: 'Enterprise, project, local, and user settings precedence and path-scoped rules.',
    displayOrder: 1,
    taskStatementIds: ['3.1', '3.6'],
    lessonId: 'topic-3-1-lesson-1',
    lessonTitle: 'Lesson 3.1: Configuration Precedence & Rules',
    testFormId: 'tt-3-1-end',
    testTitle: 'Topic 3.1 Test: CLAUDE.md Hierarchy & Settings Precedence',
    testItemTaskStatements: ['3.1', '3.1', '3.1', '3.6', '3.6', '3.6'],
  },
  {
    topicId: 'topic-4-1',
    domainId: 'd4',
    title: 'Structured Output & Validation Retries',
    summary: 'Tool-enforced JSON schemas and bounded semantic validation retry loops.',
    displayOrder: 1,
    taskStatementIds: ['4.1', '4.3'],
    lessonId: 'topic-4-1-lesson-1',
    lessonTitle: 'Lesson 4.1: Schema Enforcement & Retries',
    testFormId: 'tt-4-1-end',
    testTitle: 'Topic 4.1 Test: Prompt Engineering & Structured Output Enforcement',
    testItemTaskStatements: ['4.1', '4.1', '4.1', '4.3', '4.3', '4.3'],
  },
  {
    topicId: 'topic-5-1',
    domainId: 'd5',
    title: 'Context Compaction & Reliability',
    summary: 'Compaction boundaries, prompt caching, and reliable escalation handling.',
    displayOrder: 1,
    taskStatementIds: ['5.1', '5.2'],
    lessonId: 'topic-5-1-lesson-1',
    lessonTitle: 'Lesson 5.1: Context Budgets & Reliability',
    testFormId: 'tt-5-1-end',
    testTitle: 'Topic 5.1 Test: Context Compaction & Long-Session Reliability',
    testItemTaskStatements: ['5.1', '5.1', '5.1', '5.2', '5.2', '5.2'],
  },
] as const;

// Exact CCAR-F v1.2 60-item domain split: 16 D1, 11 D2, 12 D3, 12 D4, 9 D5 = 60 items!
const MOCK_60_ITEM_TASK_STATEMENTS: readonly string[] = [
  // Scenario 1 (15 items): 5 D1, 3 D2, 3 D3, 2 D4, 2 D5
  '1.1', '1.1', '1.2', '1.2', '1.3',
  '2.1', '2.1', '2.2',
  '3.1', '3.1', '3.6',
  '4.1', '4.3',
  '5.1', '5.2',
  // Scenario 2 (15 items): 4 D1, 3 D2, 3 D3, 3 D4, 2 D5
  '1.1', '1.2', '1.3', '1.3',
  '2.1', '2.2', '2.2',
  '3.1', '3.6', '3.6',
  '4.1', '4.1', '4.3',
  '5.1', '5.2',
  // Scenario 3 (15 items): 4 D1, 3 D2, 3 D3, 3 D4, 2 D5
  '1.1', '1.1', '1.2', '1.3',
  '2.1', '2.1', '2.2',
  '3.1', '3.1', '3.6',
  '4.1', '4.3', '4.3',
  '5.1', '5.1',
  // Scenario 4 (15 items): 3 D1, 2 D2, 3 D3, 4 D4, 3 D5
  '1.1', '1.2', '1.3',
  '2.1', '2.2',
  '3.1', '3.6', '3.6',
  '4.1', '4.1', '4.3', '4.3',
  '5.1', '5.2', '5.2',
];

const MOCK_SCENARIO_ARCHETYPES: Record<number, readonly ['A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6', 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6', 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6', 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6']> = {
  1: ['A1', 'A3', 'A5', 'A6'],
  2: ['A1', 'A2', 'A4', 'A6'],
  3: ['A3', 'A4', 'A2', 'A5'],
  4: ['A1', 'A4', 'A5', 'A6'],
};

const SCENARIO_TITLES = [
  'Northstar Financial Refund & Escalation Orchestrator',
  'Helios DevOps Monorepo Migration & Claude Code Policy',
  'Meridian Healthcare Claims Extraction & Validation Pipeline',
  'Kestrel Support MCP Knowledge Federation & Compaction Guard',
] as const;

function buildLongScenarioBody(mockNum: number, scenarioNum: number, title: string): string {
  const paragraphs = [
    `### Enterprise Brief — Mock Exam ${mockNum}, Scenario ${scenarioNum}: ${title}`,
    `Your architecture team operates a production Claude Agent SDK platform handling 18,000 daily engineering and customer workflows across regulated production services. Every automated action must preserve deterministic audit logs, clear escalation gates, and strict blast-radius containment.`,
    `During recent incident reviews, engineers discovered three recurring failure modes: (1) unconstrained subagents echoing raw multi-megabyte JSON tool outputs into the coordinator context window, (2) ambiguous overlapping MCP tool descriptions causing misrouted mutations, and (3) prompt-only policy reminders failing to block high-value refund executions.`,
    `The platform runs layered configuration files across managed enterprise policies, repository \`CLAUDE.md\`, path-scoped \`.claude/rules/\`, and developer-local \`.claude/settings.local.json\`. Any schema-constrained extraction pipeline must separate syntactic JSON adherence from semantic business-rule verification using bounded retry loops.`,
    `Review the architectural constraints and artifacts below carefully before answering the 15 questions anchored to this Scenario. All constraints remain active across every question in Scenario ${scenarioNum}.`,
    `Operational SLOs: deterministic policy gates must enforce hard limits before tool execution via \`PreToolUse\` hooks; coordinator summaries must drop verbose payloads before compaction; MCP tools must expose narrow schemas with explicit error codes instead of overloading generic catch-all endpoints.`,
    `Compliance appendix: financial mutations exceeding $500 require explicit supervisor escalation and cannot rely solely on system prompt reminders. Verification tests must inspect actual \`stop_reason\` values (\`tool_use\` vs \`end_turn\`) instead of parsing natural-language completion markers.`,
    `Context durability note: multi-hour troubleshooting sessions accumulate stale search transcripts rapidly. Structured scratchpad summaries written before compaction preserve verified identifiers, open hypotheses, and active constraints without exceeding token budgets.`,
  ];
  return paragraphs.join('\n\n');
}

const TS_META_MAP = new Map<string, (typeof TASK_STATEMENTS)[number]>(
  TASK_STATEMENTS.map((ts) => [ts.id, ts])
);

/**
 * Idempotently seeds a complete 5-Domain, 5-Topic, 5-Topic-Test, and 4 × 60-item (4 × 15-item
 * Scenarios each) Mock Exam Content Release into a real Postgres database for integration & E2E tests.
 */
export async function seedFullMockExamCourseRelease(
  options: SeedFullMockCourseOptions
): Promise<void> {
  const { connectionString, releaseId, namespace, activate = true } = options;
  const pool = await createUnpooledPool(connectionString);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const existing = await client.query<{ id: string }>(
      `SELECT id FROM content_releases WHERE id = $1`,
      [releaseId]
    );

    if (existing.rows.length === 0) {
      const manifestHash = sha256(`mock-fixture:${releaseId}:${namespace}`);

      await client.query(
        `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
         VALUES ($1, $2, $3, 'published', $4::jsonb, 't35-mock-fixture')`,
        [
          releaseId,
          manifestHash,
          'v1.2-t35-full-mocks',
          JSON.stringify({ releaseId, namespace, mockCount: 4, itemsPerMock: 60 }),
        ]
      );

      await client.query(
        `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
         VALUES ($1, $2, '2026-12-23')
         ON CONFLICT (content_release_id, pinecone_namespace) DO NOTHING`,
        [releaseId, namespace]
      );

      await client.query(
        `INSERT INTO courses (
           content_release_id, course_id, title, exam_code, exam_guide_version, summary,
           out_of_scope_rules_json, metadata_json
         ) VALUES ($1, 'ccar-f-v1.2', $2, 'CCA-F', '1.2', $3, '[]'::jsonb, '{}'::jsonb)`,
        [
          releaseId,
          'Claude Certified Architect – Foundations (CCAR-F v1.2)',
          'Complete 5-Domain CCA-F preparation Course with 4 timed 60-item Mock Exams.',
        ]
      );

      for (const domain of DOMAINS) {
        await client.query(
          `INSERT INTO exam_domains (
             content_release_id, domain_id, course_id, title, weight_percent, display_order
           ) VALUES ($1, $2, 'ccar-f-v1.2', $3, $4, $5)`,
          [releaseId, domain.domainId, domain.title, domain.weightPercent, domain.displayOrder]
        );
      }

      for (const ts of TASK_STATEMENTS) {
        await client.query(
          `INSERT INTO task_statements (
             content_release_id, task_statement_id, domain_id, title, description,
             exam_guide_version, is_v1_2_addition, display_order
           ) VALUES ($1, $2, $3, $4, $5, '1.2', $6, $7)`,
          [releaseId, ts.id, ts.domainId, ts.title, `Coverage for ${ts.title}.`, ts.isV12, ts.order]
        );
      }

      for (const topic of TOPICS) {
        await client.query(
          `INSERT INTO topics (
             content_release_id, topic_id, domain_id, title, summary, display_order
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [releaseId, topic.topicId, topic.domainId, topic.title, topic.summary, topic.displayOrder]
        );

        for (let i = 0; i < topic.taskStatementIds.length; i += 1) {
          await client.query(
            `INSERT INTO topic_task_statements (
               content_release_id, topic_id, task_statement_id, display_order
             ) VALUES ($1, $2, $3, $4)`,
            [releaseId, topic.topicId, topic.taskStatementIds[i], i + 1]
          );
        }

        const blueprint = {
          lesson_id: topic.lessonId,
          topic_id: topic.topicId,
          title: topic.lessonTitle,
          slug: topic.lessonId,
          display_order: 1,
          is_lab: false,
          learning_goal: `Master ${topic.title}`,
          summary: topic.summary,
          task_statement_ids: topic.taskStatementIds,
          teaching_beats: [
            {
              beat_id: 'beat_1',
              title: 'Core pattern',
              target_concept: topic.title,
              check_goal: 'Apply architecture pattern',
            },
          ],
        };

        await client.query(
          `INSERT INTO lessons (
             content_release_id, lesson_id, topic_id, title, slug,
             display_order, is_lab, blueprint_json, content_sha256
           ) VALUES ($1, $2, $3, $4, $5, 1, false, $6::jsonb, $7)`,
          [
            releaseId,
            topic.lessonId,
            topic.topicId,
            topic.lessonTitle,
            topic.lessonId,
            JSON.stringify(blueprint),
            sha256(JSON.stringify(blueprint)),
          ]
        );

        // Topic Test form
        await client.query(
          `INSERT INTO assessment_forms (
             content_release_id, form_id, form_kind, stable_form_id, topic_id,
             title, slug, time_limit_seconds, display_order, form_role, description
           ) VALUES ($1, $2, 'topic_test', $2, $3, $4, $2, NULL, 1, 'end_of_topic', $5)`,
          [
            releaseId,
            topic.testFormId,
            topic.topicId,
            topic.testTitle,
            `Unassisted Topic Test for ${topic.title}.`,
          ]
        );

        for (let i = 0; i < topic.testItemTaskStatements.length; i += 1) {
          const tsId = topic.testItemTaskStatements[i];
          const tsMeta = TS_META_MAP.get(tsId)!;
          const itemId = `tt_${topic.topicId.replace(/-/g, '_')}_q${String(i + 1).padStart(2, '0')}`;
          const slotId = `slot_${itemId}`;
          const opts = [0, 1, 2, 3].map(
            (idx) => `opt_${sha256(`${releaseId}:${itemId}:${idx}`).slice(0, 10)}`
          );

          await client.query(
            `INSERT INTO items (
               content_release_id, item_id, content_version, content_sha256,
               item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
               difficulty, stem_markdown, source_refs_json, status
             ) VALUES ($1, $2, 1, $3, 'topic_test', $4, $5, '{}', 'applied', $6, '[]'::jsonb, 'active')`,
            [
              releaseId,
              itemId,
              sha256(itemId),
              slotId,
              tsId,
              `Topic Test question ${i + 1} evaluating Task Statement ${tsId} (${tsMeta.title}). Which architecture pattern satisfies CCAR-F v1.2?`,
            ]
          );

          await client.query(
            `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
             VALUES ($1, $2, NULL, $3, $4)`,
            [releaseId, topic.testFormId, itemId, i + 1]
          );

          await client.query(
            `INSERT INTO item_options (
               content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
             ) VALUES
               ($1, $2, $3, $7, NULL, 1),
               ($1, $2, $4, $8, 'probabilistic_vs_deterministic', 2),
               ($1, $2, $5, $9, 'wrong_scope_or_precedence', 3),
               ($1, $2, $6, $10, 'over_engineering', 4)`,
            [
              releaseId,
              itemId,
              opts[0],
              opts[1],
              opts[2],
              opts[3],
              `Enforce the deterministic official pattern for Task Statement ${tsId}.`,
              `Rely on a prompt reminder without deterministic enforcement.`,
              `Override configuration precedence with an unsupported global flag.`,
              `Introduce unnecessary multi-stage proxy layers without validation.`,
            ]
          );

          await client.query(
            `INSERT INTO item_keys (
               content_release_id, item_id, correct_option_id,
               per_option_rationales_json, explanation_summary, grading_source_refs_json
             ) VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb)`,
            [
              releaseId,
              itemId,
              opts[0],
              JSON.stringify({
                [opts[0]]: `Correct: directly satisfies Task Statement ${tsId} deterministically.`,
                [opts[1]]: 'Incorrect: prompt-only reminders are probabilistic and can be bypassed.',
                [opts[2]]: 'Incorrect: violates official configuration precedence rules.',
                [opts[3]]: 'Incorrect: adds complexity without addressing the failure mode.',
              }),
              `Task Statement ${tsId} requires deterministic official controls.`,
              JSON.stringify([
                { ref_type: 'section_key', ref_value: tsMeta.ref, scope_constraint: 'standard' },
              ]),
            ]
          );
        }
      }

      // Seed ALL 4 Fixed 60-Item / 4-Scenario Mock Exams with realistic raw live-release titles & descriptions
      const realisticMockMetadata = [
        {
          title:
            'Mock Exam 1: Customer Support Automation, Codebase Audit, CI Gatekeeper & Research Pipeline',
          description:
            'Optional cold baseline or full-length timed CCAR-F v1.2 simulation across 4 enterprise Scenarios (Customer Support Automation, Codebase Audit, CI Gatekeeper & Research Pipeline) — unassisted, 120 minutes.',
        },
        {
          title:
            'Mock Exam 2: Financial Disputes, Payments Refactor, Legacy Supply Chain & Contract Extraction',
          description:
            'Original 60-question, 120-minute unassisted CCAR-F v1.2 simulation (Form 2) covering Task Statements 1.1–5.6 across Financial Disputes, Payments Refactor, Legacy Supply Chain & Contract Extraction.',
        },
        {
          title:
            'Mock Exam 3: Regulated Compliance Triage, Monorepo Migration, Incident Response & Schema Audits',
          description:
            'Original 60-question, 120-minute unassisted CCAR-F v1.2 simulation (Form 3) across Scenario archetypes A2–A5.',
        },
        {
          title:
            'Mock Exam 4: Multi-Region Support Ops, Enterprise Governance, Release Verification & Synthesis',
          description:
            'Original 60-question, 120-minute unassisted CCAR-F v1.2 capstone simulation (Form 4) covering all 30 Task Statements.',
        },
      ] as const;

      for (let mockNum = 1; mockNum <= 4; mockNum += 1) {
        const formId = `mock-exam-${mockNum}`;
        const stableFormId = `mock-exam-${mockNum}`;
        const { title, description } = realisticMockMetadata[mockNum - 1];

        await client.query(
          `INSERT INTO assessment_forms (
             content_release_id, form_id, form_kind, stable_form_id, topic_id,
             title, slug, time_limit_seconds, display_order, form_role, description
           ) VALUES ($1, $2, 'mock_exam', $3, NULL, $4, $2, 7200, $5, 'mock', $6)`,
          [releaseId, formId, stableFormId, title, mockNum, description]
        );

        const scenarioIds: string[] = [];
        for (let sIdx = 0; sIdx < 4; sIdx += 1) {
          const scenarioNum = sIdx + 1;
          const scenarioId = `mock${mockNum}_s${scenarioNum}`;
          scenarioIds.push(scenarioId);
          const archetype = MOCK_SCENARIO_ARCHETYPES[mockNum][sIdx];
          const scTitle = SCENARIO_TITLES[sIdx];
          const bodyMarkdown = buildLongScenarioBody(mockNum, scenarioNum, scTitle);
          const artifacts = [
            {
              title: `.claude/settings.json (Mock ${mockNum} · S${scenarioNum})`,
              content: JSON.stringify(
                {
                  permissions: { allow: ['Read', 'Grep'], deny: ['Bash(rm -rf:*)'] },
                  hooks: { PreToolUse: [{ matcher: 'process_refund', command: './scripts/guard.sh' }] },
                },
                null,
                2
              ),
            },
            {
              title: `architecture-constraints.yaml (Mock ${mockNum} · S${scenarioNum})`,
              content: [
                `scenario: ${scenarioId}`,
                `max_refund_auto_usd: 500`,
                `compaction_policy: structured_summary_preserve_ids`,
                `stop_reason_loop_exit: end_turn`,
              ].join('\n'),
            },
          ];

          await client.query(
            `INSERT INTO scenarios (
               content_release_id, scenario_id, form_id, archetype, title,
               body_markdown, artifacts_json, display_order
             ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
            [
              releaseId,
              scenarioId,
              formId,
              archetype,
              scTitle,
              bodyMarkdown,
              JSON.stringify(artifacts),
              scenarioNum,
            ]
          );
        }

        // Batch-insert all 60 items, form_items, 240 options, and 60 item_keys per Mock Exam
        for (let itemIdx = 0; itemIdx < 60; itemIdx += 1) {
          const scenarioIdx = Math.floor(itemIdx / 15);
          const inScenarioNum = (itemIdx % 15) + 1;
          const scenarioId = scenarioIds[scenarioIdx];
          const tsId = MOCK_60_ITEM_TASK_STATEMENTS[itemIdx];
          const tsMeta = TS_META_MAP.get(tsId)!;
          const itemId = `mock${mockNum}_s${scenarioIdx + 1}_q${String(inScenarioNum).padStart(2, '0')}`;
          const opts = [0, 1, 2, 3].map(
            (o) => `opt_${sha256(`${releaseId}:${itemId}:${o}`).slice(0, 10)}`
          );

          await client.query(
            `INSERT INTO items (
               content_release_id, item_id, content_version, content_sha256,
               item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
               difficulty, stem_markdown, source_refs_json, status
             ) VALUES ($1, $2, 1, $3, 'mock_exam', NULL, $4, '{}', 'applied', $5, '[]'::jsonb, 'active')`,
            [
              releaseId,
              itemId,
              sha256(itemId),
              tsId,
              `Mock ${mockNum} · Scenario ${scenarioIdx + 1} · Item ${inScenarioNum} (TS ${tsId}): Given the ${SCENARIO_TITLES[scenarioIdx]} constraints, which architectural change resolves the ${tsMeta.title.toLowerCase()} failure mode?`,
            ]
          );

          await client.query(
            `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
             VALUES ($1, $2, $3, $4, $5)`,
            [releaseId, formId, scenarioId, itemId, itemIdx + 1]
          );

          await client.query(
            `INSERT INTO item_options (
               content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
             ) VALUES
               ($1, $2, $3, $7, NULL, 1),
               ($1, $2, $4, $8, 'probabilistic_vs_deterministic', 2),
               ($1, $2, $5, $9, 'wrong_scope_or_precedence', 3),
               ($1, $2, $6, $10, 'context_sla_or_isolation_mismatch', 4)`,
            [
              releaseId,
              itemId,
              opts[0],
              opts[1],
              opts[2],
              opts[3],
              `Apply the deterministic official ${tsMeta.title} design pattern anchored to Scenario ${scenarioIdx + 1}.`,
              `Add a strongly worded system prompt instruction hoping the model complies.`,
              `Move the policy into a lower-precedence user file that project rules override.`,
              `Pass full raw transcript logs into every subagent call without trimming.`,
            ]
          );

          await client.query(
            `INSERT INTO item_keys (
               content_release_id, item_id, correct_option_id,
               per_option_rationales_json, explanation_summary, grading_source_refs_json
             ) VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb)`,
            [
              releaseId,
              itemId,
              opts[0],
              JSON.stringify({
                [opts[0]]: `Correct: deterministically enforces ${tsMeta.title} per CCAR-F v1.2.`,
                [opts[1]]: 'Incorrect: prompt reminders are probabilistic and cannot enforce hard boundaries.',
                [opts[2]]: 'Incorrect: violates configuration precedence hierarchy.',
                [opts[3]]: 'Incorrect: degrades context reliability and isolates nothing.',
              }),
              `Scenario ${scenarioIdx + 1} requires deterministic enforcement for Task Statement ${tsId}.`,
              JSON.stringify([
                { ref_type: 'section_key', ref_value: tsMeta.ref, scope_constraint: 'standard' },
              ]),
            ]
          );
        }
      }
    }

    if (activate) {
      await client.query(`DELETE FROM active_release WHERE singleton_id <> 1`);

      await client.query(
        `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
         VALUES ($1, $2, '2026-12-23')
         ON CONFLICT (content_release_id, pinecone_namespace) DO NOTHING`,
        [releaseId, namespace]
      );

      await client.query(
        `INSERT INTO active_release (
           singleton_id, content_release_id, pinecone_namespace, activated_by, activated_at
         ) VALUES (1, $1, $2, 't35-mock-fixture', now())
         ON CONFLICT (singleton_id) DO UPDATE
           SET content_release_id = EXCLUDED.content_release_id,
               pinecone_namespace = EXCLUDED.pinecone_namespace,
               activated_by = EXCLUDED.activated_by,
               activated_at = now()`,
        [releaseId, namespace]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

export async function loadReleaseAnswerKeys(
  connectionString: string,
  releaseId: string
): Promise<Map<string, ItemKeyMeta>> {
  const pool = await createUnpooledPool(connectionString);
  try {
    const res = await pool.query<{
      item_id: string;
      correct_option_id: string;
      primary_task_statement_id: string;
      domain_id: string;
    }>(
      `SELECT
         ik.item_id,
         ik.correct_option_id,
         i.primary_task_statement_id,
         ts.domain_id
       FROM item_keys ik
       JOIN items i
         ON i.content_release_id = ik.content_release_id
        AND i.item_id = ik.item_id
       JOIN task_statements ts
         ON ts.content_release_id = i.content_release_id
        AND ts.task_statement_id = i.primary_task_statement_id
      WHERE ik.content_release_id = $1`,
      [releaseId]
    );
    return new Map(
      res.rows.map((r) => [
        r.item_id,
        {
          itemId: r.item_id,
          correctOptionId: r.correct_option_id,
          primaryTaskStatementId: r.primary_task_statement_id,
          domainId: r.domain_id,
        },
      ])
    );
  } finally {
    await pool.end();
  }
}
