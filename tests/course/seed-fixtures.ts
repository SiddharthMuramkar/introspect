import crypto from 'node:crypto';
import { createUnpooledPool } from '@/lib/db/pool';

export interface SeedMultiDomainReleaseOptions {
  connectionString: string;
  releaseId: string;
  namespace: string;
  activate?: boolean;
}

interface SeedTopicDef {
  topicId: string;
  domainId: string;
  title: string;
  summary: string;
  displayOrder: number;
  taskStatementIds: string[];
  lessons: Array<{
    lessonId: string;
    title: string;
    slug: string;
    displayOrder: number;
    isLab: boolean;
    taskStatementIds: string[];
  }>;
  topicTests: Array<{
    formId: string;
    title: string;
    slug: string;
    formRole: 'mid_topic' | 'end_of_topic';
    displayOrder: number;
    description: string;
    itemCount: number;
    primaryTaskStatementId: string;
  }>;
}

const SEED_DOMAINS = [
  {
    domainId: 'd1',
    title: 'Agentic Architecture & Orchestration',
    weightPercent: 27,
    displayOrder: 1,
  },
  {
    domainId: 'd2',
    title: 'Tool Design & MCP Integration',
    weightPercent: 18,
    displayOrder: 2,
  },
  {
    domainId: 'd3',
    title: 'Claude Code Configuration & Workflows',
    weightPercent: 20,
    displayOrder: 3,
  },
  {
    domainId: 'd4',
    title: 'Prompt Engineering & Structured Output',
    weightPercent: 20,
    displayOrder: 4,
  },
  {
    domainId: 'd5',
    title: 'Context Management & Reliability',
    weightPercent: 15,
    displayOrder: 5,
  },
] as const;

const SEED_TASK_STATEMENTS = [
  {
    id: '1.1',
    domainId: 'd1',
    title: 'Design and implement agentic loops for autonomous task execution',
    description: 'Manage stop_reason inspection, tool results, and termination conditions.',
    isV12: false,
    order: 1,
  },
  {
    id: '1.2',
    domainId: 'd1',
    title: 'Orchestrate multi-agent systems with coordinator-subagent patterns',
    description: 'Decompose complex work into narrow subagents with isolated context.',
    isV12: false,
    order: 2,
  },
  {
    id: '1.3',
    domainId: 'd1',
    title: 'Configure subagent invocation, context passing, and spawning',
    description: 'Pass explicit summaries and structured inputs to scoped subagents.',
    isV12: false,
    order: 3,
  },
  {
    id: '2.1',
    domainId: 'd2',
    title: 'Design effective tool interfaces with clear descriptions and boundaries',
    description: 'Author unambiguous tool names, schemas, and descriptions to guide selection.',
    isV12: false,
    order: 1,
  },
  {
    id: '3.1',
    domainId: 'd3',
    title: 'Configure CLAUDE.md hierarchy, settings precedence, and path-scoped rules',
    description: 'Apply enterprise, project, local, and user configuration layering accurately.',
    isV12: true,
    order: 1,
  },
  {
    id: '4.3',
    domainId: 'd4',
    title: 'Enforce structured JSON outputs using tool schemas and strict validation',
    description: 'Constrain output schemas reliably and distinguish syntax from semantics.',
    isV12: false,
    order: 3,
  },
  {
    id: '4.4',
    domainId: 'd4',
    title: 'Implement validation, retry loops, and feedback self-correction',
    description: 'Feed specific validation errors back into bounded retry loops.',
    isV12: false,
    order: 4,
  },
  {
    id: '5.1',
    domainId: 'd5',
    title: 'Manage conversation context across long sessions with compaction and caching',
    description: 'Preserve key state across compaction boundaries and trim verbose tool logs.',
    isV12: true,
    order: 1,
  },
] as const;

const SEED_TOPICS: SeedTopicDef[] = [
  {
    topicId: 'topic-1-1',
    domainId: 'd1',
    title: 'Agentic Loops & Stop Reasons',
    summary: 'Build reliable agentic loops around Messages API stop_reason transitions.',
    displayOrder: 1,
    taskStatementIds: ['1.1'],
    lessons: [
      {
        lessonId: 'topic-1-1-lesson-1',
        title: 'Lesson 1.1: Agentic Loop Architecture',
        slug: 'topic-1-1-lesson-1',
        displayOrder: 1,
        isLab: false,
        taskStatementIds: ['1.1'],
      },
    ],
    topicTests: [
      {
        formId: 'tt-1-1-end',
        title: 'Topic 1.1 Test: Agentic Loop Mechanics & Model-Driven Control',
        slug: 'tt-1-1-end',
        formRole: 'end_of_topic',
        displayOrder: 1,
        description:
          'Unassisted Topic Test covering Task Statement 1.1 (agentic loop stop_reason control, tool results, and termination).',
        itemCount: 6,
        primaryTaskStatementId: '1.1',
      },
    ],
  },
  {
    topicId: 'topic-1-2',
    domainId: 'd1',
    title: 'Multi-Agent Orchestration & Subagents',
    summary: 'Coordinate hub-and-spoke subagents with scoped permissions and clean handoffs.',
    displayOrder: 2,
    taskStatementIds: ['1.2', '1.3'],
    lessons: [
      {
        lessonId: 'topic-1-2-lesson-1',
        title: 'Lesson 1.2.1: Coordinator & Subagent Topologies',
        slug: 'topic-1-2-lesson-1',
        displayOrder: 1,
        isLab: false,
        taskStatementIds: ['1.2'],
      },
      {
        lessonId: 'topic-1-2-lesson-2',
        title: 'Lesson 1.2.2: Scoped Context Passing & Lab',
        slug: 'topic-1-2-lesson-2',
        displayOrder: 2,
        isLab: true,
        taskStatementIds: ['1.3'],
      },
    ],
    topicTests: [
      {
        formId: 'tt-1-2-mid',
        title: 'Topic 1.2 Mid-Topic Test: Multi-Agent Orchestration',
        slug: 'tt-1-2-mid',
        formRole: 'mid_topic',
        displayOrder: 1,
        description:
          'Mid-topic unassisted assessment covering Task Statement 1.2 coordinator-subagent topologies.',
        itemCount: 6,
        primaryTaskStatementId: '1.2',
      },
      {
        formId: 'tt-1-2-end',
        title: 'Topic 1.2 End-of-Topic Test: Subagent Handoff & Context Isolation',
        slug: 'tt-1-2-end',
        formRole: 'end_of_topic',
        displayOrder: 2,
        description:
          'End-of-topic unassisted assessment covering Task Statements 1.2 and 1.3 subagent handoffs and context isolation.',
        itemCount: 8,
        primaryTaskStatementId: '1.3',
      },
    ],
  },
  {
    topicId: 'topic-2-1',
    domainId: 'd2',
    title: 'Tool Schemas & Selection Clarity',
    summary: 'Write non-overlapping tool descriptions and explicit input schemas.',
    displayOrder: 1,
    taskStatementIds: ['2.1'],
    lessons: [
      {
        lessonId: 'topic-2-1-lesson-1',
        title: 'Lesson 2.1.1: Designing Unambiguous Tool Interfaces',
        slug: 'topic-2-1-lesson-1',
        displayOrder: 1,
        isLab: false,
        taskStatementIds: ['2.1'],
      },
    ],
    topicTests: [
      {
        formId: 'tt-2-1-end',
        title: 'Topic 2.1 Test: Tool Interfaces, Schemas & Selection Clarity',
        slug: 'tt-2-1-end',
        formRole: 'end_of_topic',
        displayOrder: 1,
        description:
          'Unassisted Topic Test covering Task Statement 2.1 unambiguous tool interfaces and schema design.',
        itemCount: 6,
        primaryTaskStatementId: '2.1',
      },
    ],
  },
  {
    topicId: 'topic-3-1',
    domainId: 'd3',
    title: 'CLAUDE.md Hierarchy, Settings & Path Rules',
    summary: 'Control Claude Code behavior through layered CLAUDE.md files and .claude/rules/.',
    displayOrder: 1,
    taskStatementIds: ['3.1'],
    lessons: [
      {
        lessonId: 'topic-3-1-lesson-1',
        title: 'Lesson 3.1.1: Configuration Precedence & CLAUDE.md',
        slug: 'topic-3-1-lesson-1',
        displayOrder: 1,
        isLab: false,
        taskStatementIds: ['3.1'],
      },
      {
        lessonId: 'topic-3-1-lesson-2',
        title: 'Lesson 3.1.2: Path-Scoped Rules & Settings Inspection',
        slug: 'topic-3-1-lesson-2',
        displayOrder: 2,
        isLab: false,
        taskStatementIds: ['3.1'],
      },
    ],
    topicTests: [
      {
        formId: 'tt-3-1-mid',
        title: 'Topic 3.1 Mid-Topic Test: CLAUDE.md Hierarchy & Settings Precedence',
        slug: 'tt-3-1-mid',
        formRole: 'mid_topic',
        displayOrder: 1,
        description: 'Mid-topic unassisted check on CLAUDE.md and settings precedence.',
        itemCount: 6,
        primaryTaskStatementId: '3.1',
      },
      {
        formId: 'tt-3-1-end',
        title: 'Topic 3.1 End-of-Topic Test: Path-Scoped Rules & Permission Enforcement',
        slug: 'tt-3-1-end',
        formRole: 'end_of_topic',
        displayOrder: 2,
        description: 'End-of-topic unassisted check on .claude/rules/ and permission layering.',
        itemCount: 8,
        primaryTaskStatementId: '3.1',
      },
    ],
  },
  {
    topicId: 'topic-4-2',
    domainId: 'd4',
    title: 'Structured Outputs & Validation Retry Loops',
    summary: 'Guarantee valid JSON schemas and construct bounded semantic validation retries.',
    displayOrder: 2,
    taskStatementIds: ['4.3', '4.4'],
    lessons: [
      {
        lessonId: 'topic-4-2-lesson-1',
        title: 'Lesson 4.2.1: Schema-Constrained Extraction',
        slug: 'topic-4-2-lesson-1',
        displayOrder: 1,
        isLab: false,
        taskStatementIds: ['4.3'],
      },
      {
        lessonId: 'topic-4-2-lesson-2',
        title: 'Lesson 4.2.2: Semantic Retry Loops & Lab',
        slug: 'topic-4-2-lesson-2',
        displayOrder: 2,
        isLab: true,
        taskStatementIds: ['4.4'],
      },
    ],
    topicTests: [
      {
        formId: 'tt-4-2-mid',
        title: 'Topic 4.2 Mid-Topic Test: Schema-Constrained Structured Output',
        slug: 'tt-4-2-mid',
        formRole: 'mid_topic',
        displayOrder: 1,
        description: 'Mid-topic unassisted check covering Task Statement 4.3.',
        itemCount: 6,
        primaryTaskStatementId: '4.3',
      },
      {
        formId: 'tt-4-2-end',
        title: 'Topic 4.2 End-of-Topic Test: Semantic Validation & Retry Architecture',
        slug: 'tt-4-2-end',
        formRole: 'end_of_topic',
        displayOrder: 2,
        description: 'End-of-topic unassisted check covering Task Statements 4.3 and 4.4.',
        itemCount: 8,
        primaryTaskStatementId: '4.4',
      },
    ],
  },
  {
    topicId: 'topic-5-1',
    domainId: 'd5',
    title: 'Context Compaction & Session Durability',
    summary: 'Prevent context degradation across long sessions using compaction and structured notes.',
    displayOrder: 1,
    taskStatementIds: ['5.1'],
    lessons: [
      {
        lessonId: 'topic-5-1-lesson-1',
        title: 'Lesson 5.1.1: Context Window Budgets & Compaction',
        slug: 'topic-5-1-lesson-1',
        displayOrder: 1,
        isLab: false,
        taskStatementIds: ['5.1'],
      },
    ],
    topicTests: [
      {
        formId: 'tt-5-1-end',
        title: 'Topic 5.1 Test: Context Compaction & Caching',
        slug: 'tt-5-1-end',
        formRole: 'end_of_topic',
        displayOrder: 1,
        description: 'Unassisted Topic Test covering Task Statement 5.1.',
        itemCount: 6,
        primaryTaskStatementId: '5.1',
      },
    ],
  },
];

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Idempotently seeds a 5-domain Content Release with Lesson 1.1, Mid/End split Topic Tests
 * on Topics 1.2, 3.1, and 4.2, server-only item_keys (to prove zero leakage), and Mock Exam 1
 * into a real Postgres database. Optionally activates the release pair atomically.
 */
export async function seedMultiDomainCourseRelease(
  options: SeedMultiDomainReleaseOptions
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
      const manifestHash = sha256(`seed:${releaseId}:${namespace}`);

      await client.query(
        `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
         VALUES ($1, $2, $3, 'published', $4::jsonb, 't29-test-seeder')`,
        [
          releaseId,
          manifestHash,
          'v1.2-t29-multi-domain',
          JSON.stringify({ releaseId, namespace, seededBy: 't29-test-seeder' }),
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
         ) VALUES ($1, 'ccar-f-v1.2', $2, 'CCA-F', '1.2', $3, $4::jsonb, '{}'::jsonb)`,
        [
          releaseId,
          'Claude Certified Architect – Foundations (CCAR-F v1.2)',
          'Full 5-domain CCA-F preparation Course.',
          JSON.stringify([
            {
              rule_id: 'sec17_third_party_clouds',
              title: 'Third-Party Cloud Hosts (Bedrock, Vertex AI, Foundry)',
              section_ref: 'CCAR-F v1.2 §17',
              description: 'Cloud deployment configuration on Amazon Bedrock, Google Vertex AI, and Microsoft Foundry is out of scope.',
            },
          ]),
        ]
      );

      for (const domain of SEED_DOMAINS) {
        await client.query(
          `INSERT INTO exam_domains (
             content_release_id, domain_id, course_id, title, weight_percent, display_order
           ) VALUES ($1, $2, 'ccar-f-v1.2', $3, $4, $5)`,
          [releaseId, domain.domainId, domain.title, domain.weightPercent, domain.displayOrder]
        );
      }

      for (const ts of SEED_TASK_STATEMENTS) {
        await client.query(
          `INSERT INTO task_statements (
             content_release_id, task_statement_id, domain_id, title, description,
             exam_guide_version, is_v1_2_addition, display_order
           ) VALUES ($1, $2, $3, $4, $5, '1.2', $6, $7)`,
          [releaseId, ts.id, ts.domainId, ts.title, ts.description, ts.isV12, ts.order]
        );
      }

      for (const topic of SEED_TOPICS) {
        await client.query(
          `INSERT INTO topics (
             content_release_id, topic_id, domain_id, title, summary, display_order
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [releaseId, topic.topicId, topic.domainId, topic.title, topic.summary, topic.displayOrder]
        );

        for (let i = 0; i < topic.taskStatementIds.length; i++) {
          await client.query(
            `INSERT INTO topic_task_statements (
               content_release_id, topic_id, task_statement_id, display_order
             ) VALUES ($1, $2, $3, $4)`,
            [releaseId, topic.topicId, topic.taskStatementIds[i], i + 1]
          );
        }

        for (const lesson of topic.lessons) {
          const blueprint = {
            lesson_id: lesson.lessonId,
            topic_id: topic.topicId,
            title: lesson.title,
            slug: lesson.slug,
            display_order: lesson.displayOrder,
            is_lab: lesson.isLab,
            learning_goal: `Master ${lesson.title} for CCAR-F v1.2.`,
            summary: `Interactive Lesson for ${lesson.title}.`,
            task_statement_ids: lesson.taskStatementIds,
            teaching_beats: [
              {
                beat_id: 'beat_1',
                title: 'Core concept',
                target_concept: `Core concept for ${lesson.title}`,
                check_goal: 'Demonstrate understanding',
              },
            ],
          };

          await client.query(
            `INSERT INTO lessons (
               content_release_id, lesson_id, topic_id, title, slug,
               display_order, is_lab, blueprint_json, content_sha256
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
            [
              releaseId,
              lesson.lessonId,
              topic.topicId,
              lesson.title,
              lesson.slug,
              lesson.displayOrder,
              lesson.isLab,
              JSON.stringify(blueprint),
              sha256(JSON.stringify(blueprint)),
            ]
          );
        }

        for (const tt of topic.topicTests) {
          await client.query(
            `INSERT INTO assessment_forms (
               content_release_id, form_id, form_kind, stable_form_id, topic_id,
               title, slug, time_limit_seconds, display_order, form_role, description
             ) VALUES ($1, $2, 'topic_test', $3, $4, $5, $6, NULL, $7, $8, $9)`,
            [
              releaseId,
              tt.formId,
              tt.formId,
              topic.topicId,
              tt.title,
              tt.slug,
              tt.displayOrder,
              tt.formRole,
              tt.description,
            ]
          );

          for (let idx = 1; idx <= tt.itemCount; idx++) {
            const itemId = `item_${tt.formId.replace(/-/g, '_')}_${String(idx).padStart(2, '0')}_v1`;
            const slotId = `slot_${tt.formId.replace(/-/g, '_')}_${String(idx).padStart(2, '0')}`;
            const optCorrect = `opt_${sha256(`${itemId}:a`).slice(0, 8)}`;
            const optDistractor = `opt_${sha256(`${itemId}:b`).slice(0, 8)}`;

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
                tt.primaryTaskStatementId,
                `Question ${idx} stem for ${tt.title}.`,
              ]
            );

            await client.query(
              `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
               VALUES ($1, $2, NULL, $3, $4)`,
              [releaseId, tt.formId, itemId, idx]
            );

            await client.query(
              `INSERT INTO item_options (
                 content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
               ) VALUES
                 ($1, $2, $3, 'Deterministic official pattern.', NULL, 1),
                 ($1, $2, $4, 'Probabilistic prompt-only workaround.', 'probabilistic_vs_deterministic', 2)`,
              [releaseId, itemId, optCorrect, optDistractor]
            );

            await client.query(
              `INSERT INTO item_keys (
                 content_release_id, item_id, correct_option_id,
                 per_option_rationales_json, explanation_summary, grading_source_refs_json
               ) VALUES ($1, $2, $3, $4::jsonb, $5, '[]'::jsonb)`,
              [
                releaseId,
                itemId,
                optCorrect,
                JSON.stringify({
                  [optCorrect]: 'SECRET_RATIONALE_NEVER_EXPOSE_CORRECT',
                  [optDistractor]: 'SECRET_RATIONALE_NEVER_EXPOSE_WRONG',
                }),
                'SECRET_EXPLANATION_SUMMARY_NEVER_EXPOSE',
              ]
            );
          }
        }
      }

      // Seed Mock Exam 1 with realistic raw live-release title & description
      await client.query(
        `INSERT INTO assessment_forms (
           content_release_id, form_id, form_kind, stable_form_id, topic_id,
           title, slug, time_limit_seconds, display_order, form_role, description
         ) VALUES (
           $1, 'mock-exam-1', 'mock_exam', 'mock-exam-1', NULL,
           'Mock Exam 1: Customer Support Automation, Codebase Audit, CI Gatekeeper & Research Pipeline',
           'mock-exam-1', 7200, 1, 'mock',
           'Full-length timed CCAR-F v1.2 baseline simulation across 4 enterprise Scenarios (Customer Support Automation, Codebase Audit, CI Gatekeeper & Research Pipeline) — 60 questions, 120 minutes, unassisted.'
         )`,
        [releaseId]
      );

      await client.query(
        `INSERT INTO scenarios (
           content_release_id, scenario_id, form_id, archetype, title,
           body_markdown, artifacts_json, display_order
         ) VALUES (
           $1, 'mock1_s1', 'mock-exam-1', 'A1', 'Enterprise Support Escalation Platform',
           'Scenario context for Mock Exam 1.', '[]'::jsonb, 1
         )`,
        [releaseId]
      );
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
         ) VALUES (1, $1, $2, 't29-test-seeder', now())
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
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

export async function upsertTestLessonProgress(params: {
  connectionString: string;
  learnerId: string;
  lessonId: string;
  status: 'not_started' | 'in_progress' | 'completed';
  updatedAtIso: string;
  lastWorkedAtIso?: string | null;
  completedAtIso?: string | null;
  currentBeatIndex?: number;
  totalBeats?: number;
}): Promise<void> {
  const pool = await createUnpooledPool(params.connectionString);
  const resolvedLastWorkedAt =
    params.lastWorkedAtIso !== undefined
      ? params.lastWorkedAtIso
      : params.status === 'not_started'
        ? null
        : params.updatedAtIso;
  try {
    await pool.query(
      `INSERT INTO lesson_progress (
         learner_id, lesson_id, status, current_beat_index, total_beats,
         completed_beats_json, skipped_beats_json, followups_json, completed_at, last_worked_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, '[]', '[]', '[]', $6, $7, $8)
       ON CONFLICT (learner_id, lesson_id) DO UPDATE
         SET status = EXCLUDED.status,
             current_beat_index = EXCLUDED.current_beat_index,
             total_beats = EXCLUDED.total_beats,
             completed_at = EXCLUDED.completed_at,
             last_worked_at = EXCLUDED.last_worked_at,
             updated_at = EXCLUDED.updated_at`,
      [
        params.learnerId,
        params.lessonId,
        params.status,
        params.currentBeatIndex ?? 0,
        params.totalBeats ?? 3,
        params.completedAtIso ?? (params.status === 'completed' ? params.updatedAtIso : null),
        resolvedLastWorkedAt,
        params.updatedAtIso,
      ]
    );
  } finally {
    await pool.end();
  }
}
