import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { ScenarioArchetype } from '@/lib/content/schemas';

export const SINGLE_COURSE_BASELINE_RELEASE_ID = 'rel-baseline-203-single-course-v1' as const;
export const SINGLE_COURSE_BASELINE_NAMESPACE = 'ns-baseline-203-single-course-v1' as const;
export const SINGLE_COURSE_BASELINE_USER_ID = 'wos_baseline_203_single_course' as const;
export const SINGLE_COURSE_BASELINE_EMAIL = 'baseline-learner@example.com' as const;

export const SINGLE_COURSE_BASELINE_CHUNKS = [
  {
    id: 'baseline-203-agent-loop-001',
    chunkText:
      'Drive the agent loop from response.stop_reason: run requested tools only when stop_reason is "tool_use", return matched tool_result blocks on the next user turn, and end cleanly when stop_reason is "end_turn".',
    headingPath: 'Agent SDK > The Agent Loop',
    sectionKey: 'agent-sdk/agent-loop#overview',
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Agent loop',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#overview',
    docVersion: '2026-12-23',
  },
  {
    id: 'baseline-203-tool-use-002',
    chunkText:
      'User-defined tools are executed by your application harness. Claude requests a tool with a tool_use block, your code executes it, and your code returns a matching tool_result block in the next user message.',
    headingPath: 'Claude API > How tool use works',
    sectionKey: 'platform/how-tool-use-works#user-defined-tools-client-executed',
    docSlug: 'platform/how-tool-use-works',
    docTitle: 'How tool use works',
    citationUrl:
      'https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview#user-defined-tools-client-executed',
    docVersion: '2026-12-23',
  },
  {
    id: 'baseline-203-stop-reasons-003',
    chunkText:
      'Check stop_reason on every reply: tool_use means run requested tools, end_turn means finish cleanly, and max_tokens means the reply was cut off before finishing.',
    headingPath: 'Messages API > Handling stop reasons',
    sectionKey: 'platform/handling-stop-reasons#quick-reference',
    docSlug: 'platform/handling-stop-reasons',
    docTitle: 'Handling stop reasons',
    citationUrl:
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#quick-reference',
    docVersion: '2026-12-23',
  },
] as const;

const MOCK_ARCHETYPES_BY_NUMBER: Record<
  1 | 2 | 3 | 4,
  readonly [ScenarioArchetype, ScenarioArchetype, ScenarioArchetype, ScenarioArchetype]
> = {
  1: ['A1', 'A3', 'A5', 'A6'],
  2: ['A1', 'A2', 'A4', 'A6'],
  3: ['A3', 'A4', 'A2', 'A5'],
  4: ['A1', 'A4', 'A5', 'A6'],
};

const DISTRACTOR_FLAWS = [
  'probabilistic_vs_deterministic',
  'over_engineering',
  'wrong_scope_or_precedence',
] as const;

function opaqueOptionId(seed: string): string {
  const digest = crypto.createHash('sha256').update(seed).digest('hex');
  return `opt_x${digest.slice(0, 9)}`;
}

function uniqueTokens(seed: string, count: number): string[] {
  const hash = crypto.createHash('sha256').update(seed).digest('hex');
  return Array.from({ length: count }, (_, idx) => {
    const sub = crypto
      .createHash('sha256')
      .update(`${hash}:${idx}`)
      .digest('hex')
      .slice(0, 10);
    return `tok${sub}`;
  });
}

function makeSyntheticOptionsAndKey(seed: string, taskStatementId: string) {
  const o1 = opaqueOptionId(`${seed}:0`);
  const o2 = opaqueOptionId(`${seed}:1`);
  const o3 = opaqueOptionId(`${seed}:2`);
  const o4 = opaqueOptionId(`${seed}:3`);
  const [t1, t2, t3, t4, t5, t6, t7, t8] = uniqueTokens(`opt:${seed}`, 8);

  return {
    options: [
      {
        option_id: o1,
        text_markdown: `Configure ${t1} handler ${t2} per task ${taskStatementId}.`,
        distractor_flaw_type: null,
      },
      {
        option_id: o2,
        text_markdown: `Inspect ${t3} prose ${t4} without checking structured fields.`,
        distractor_flaw_type: DISTRACTOR_FLAWS[0],
      },
      {
        option_id: o3,
        text_markdown: `Deploy ${t5} proxy ${t6} layers bypassing standard control.`,
        distractor_flaw_type: DISTRACTOR_FLAWS[1],
      },
      {
        option_id: o4,
        text_markdown: `Override ${t7} policy ${t8} inside an unrelated workspace scope.`,
        distractor_flaw_type: DISTRACTOR_FLAWS[2],
      },
    ],
    answer_key: {
      correct_option_id: o1,
      per_option_rationales: {
        [o1]: `Explicitly matches documented contract ${t1} for objective ${taskStatementId}.`,
        [o2]: `Informal prose check ${t3} fails under edge cases.`,
        [o3]: `Extra orchestration ${t5} adds unnecessary failure modes.`,
        [o4]: `Scope override ${t7} does not enforce the required boundary.`,
      },
      explanation_summary: `Synthetic baseline check ${t1} confirming objective ${taskStatementId}.`,
      grading_source_refs: [
        {
          ref_type: 'doc_slug',
          ref_value: 'agent-sdk/agent-loop',
          scope_constraint: 'standard',
        },
      ],
    },
  };
}

interface SyllabusSummary {
  topics: Array<{
    topic_id: string;
    domain_id: string;
    title: string;
    task_statement_ids: string[];
  }>;
  task_statements: Array<{
    task_statement_id: string;
    domain_id: string;
  }>;
}

interface ProdManifestSummary {
  version_label: string;
  corpus_version?: string;
  lessons: string[];
  widget_assets: string[];
  topic_tests: string[];
}

/**
 * Publishes and activates a deterministic, 100%-public Architect Foundations single-course
 * release combining the real public syllabus (5 domains, 19 topics, 30 task statements),
 * all 38 real public lessons + widget assets, real exam-words & guide-differences,
 * plus 22 synthetic Topic Tests and 4×60 synthetic Mock Exams (zero private content).
 */
export async function seedSingleCourseBaselineRelease(
  connectionString: string
): Promise<{ releaseId: string; namespace: string }> {
  const publicContentDir = path.resolve(process.cwd(), 'content');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-baseline-203-'));

  try {
    const syllabusRaw = parseYaml(
      await fs.readFile(path.join(publicContentDir, 'syllabus.yaml'), 'utf8')
    ) as Record<string, unknown> & SyllabusSummary;

    const prodManifest = parseYaml(
      await fs.readFile(path.join(publicContentDir, 'release-manifest.yaml'), 'utf8')
    ) as ProdManifestSummary;

    await fs.writeFile(
      path.join(tmpDir, 'syllabus.yaml'),
      stringifyYaml({ ...syllabusRaw, syllabus_scope: 'subset' }),
      'utf8'
    );
    await fs.cp(path.join(publicContentDir, 'lessons'), path.join(tmpDir, 'lessons'), {
      recursive: true,
    });
    await fs.cp(path.join(publicContentDir, 'assets'), path.join(tmpDir, 'assets'), {
      recursive: true,
    });
    await fs.copyFile(
      path.join(publicContentDir, 'exam-words.yaml'),
      path.join(tmpDir, 'exam-words.yaml')
    );
    await fs.copyFile(
      path.join(publicContentDir, 'guide-differences.yaml'),
      path.join(tmpDir, 'guide-differences.yaml')
    );

    const topicById = new Map(syllabusRaw.topics.map((t) => [t.topic_id, t]));
    const topicTestPaths: string[] = [];
    await fs.mkdir(path.join(tmpDir, 'topic-tests'), { recursive: true });

    for (const rawEntry of prodManifest.topic_tests) {
      const formId = path.basename(rawEntry, '.yaml');
      const match = /^tt-(\d+)-(\d+)-(mid|end)$/.exec(formId);
      if (!match) {
        throw new Error(`Unexpected topic test manifest entry: ${rawEntry}`);
      }
      const topicId = `topic-${match[1]}-${match[2]}`;
      const formRole = match[3] === 'mid' ? 'mid_topic' : 'end_of_topic';
      const topic = topicById.get(topicId);
      const primaryTs = topic?.task_statement_ids[0] ?? `${match[1]}.1`;
      const relPath = `topic-tests/${formId}.yaml`;
      topicTestPaths.push(relPath);

      const { options, answer_key } = makeSyntheticOptionsAndKey(`tt:${formId}:1`, primaryTs);
      const [s1, s2, s3, s4, s5, s6] = uniqueTokens(`stem:tt:${formId}`, 6);
      const ttDoc = {
        form_id: formId,
        stable_form_id: formId,
        form_kind: 'topic_test',
        form_role: formRole,
        topic_id: topicId,
        title: `Synthetic baseline test for ${topicId} (${formRole})`,
        slug: formId,
        display_order: formRole === 'mid_topic' ? 1 : 2,
        description: `Synthetic single-course baseline Topic Test for ${topicId}.`,
        items: [
          {
            item_id: `item_scb_${formId.replace(/-/g, '_')}_01_v1`,
            content_version: 1,
            slot_id: `slot_scb_${formId.replace(/-/g, '_')}_01`,
            primary_task_statement_id: primaryTs,
            secondary_task_statement_ids: [],
            difficulty: 'applied',
            stem_markdown: `Service ${s1} runs ${s2} pipeline ${s3} under ${s4} constraint ${s5} targeting ${s6} (${formId}).`,
            source_refs: [],
            status: 'active',
            options,
            answer_key,
          },
        ],
      };

      await fs.writeFile(path.join(tmpDir, relPath), stringifyYaml(ttDoc), 'utf8');
    }

    const mockExamPaths: string[] = [];
    const allTaskStatements = syllabusRaw.task_statements.map((ts) => ts.task_statement_id);

    for (const mockNum of [1, 2, 3, 4] as const) {
      const formId = `mock-exam-${mockNum}`;
      const mockDir = path.join(tmpDir, 'mock-exams', formId);
      const scenariosDir = path.join(mockDir, 'scenarios');
      await fs.mkdir(scenariosDir, { recursive: true });

      const archetypes = MOCK_ARCHETYPES_BY_NUMBER[mockNum];
      const scenarioRelPaths: string[] = [];

      for (let sIdx = 0; sIdx < 4; sIdx += 1) {
        const scenarioNum = sIdx + 1;
        const archetype = archetypes[sIdx];
        const scenarioFile = `scenarios/s${scenarioNum}.yaml`;
        scenarioRelPaths.push(scenarioFile);

        const items = Array.from({ length: 15 }, (_, qIdx) => {
          const globalQ = sIdx * 15 + qIdx + 1;
          const tsId = allTaskStatements[(globalQ - 1) % allTaskStatements.length];
          const itemId = `item_scb_m${mockNum}_s${scenarioNum}_${String(qIdx + 1).padStart(2, '0')}_v1`;
          const { options, answer_key } = makeSyntheticOptionsAndKey(itemId, tsId);
          const [s1, s2, s3, s4, s5, s6] = uniqueTokens(`stem:${itemId}`, 6);
          return {
            item_id: itemId,
            content_version: 1,
            slot_id: null,
            primary_task_statement_id: tsId,
            secondary_task_statement_ids: [],
            difficulty: 'applied',
            stem_markdown: `Workflow ${s1} handles ${s2} event ${s3} across ${s4} stage ${s5} with ${s6} (${itemId}).`,
            source_refs: [],
            status: 'active',
            options,
            answer_key,
          };
        });

        const scenarioDoc = {
          scenario_id: `scb_m${mockNum}_s${scenarioNum}`,
          archetype,
          title: `Scenario ${scenarioNum}: Synthetic Baseline Case ${mockNum}-${scenarioNum}`,
          display_order: scenarioNum,
          body_markdown: `Synthetic baseline scenario ${scenarioNum} for Mock Exam ${mockNum}, archetype ${archetype}, verifying single-course rendering.`,
          artifacts: [],
          source_refs: [
            {
              ref_type: 'doc_slug',
              ref_value: 'agent-sdk/agent-loop',
              scope_constraint: 'standard',
            },
          ],
          items,
        };

        await fs.writeFile(path.join(mockDir, scenarioFile), stringifyYaml(scenarioDoc), 'utf8');
      }

      const manifestRelPath = `mock-exams/${formId}/manifest.yaml`;
      mockExamPaths.push(manifestRelPath);

      const mockManifestDoc = {
        form_id: formId,
        stable_form_id: formId,
        form_kind: 'mock_exam',
        form_role: 'mock',
        title: `Mock exam ${mockNum}`,
        slug: formId,
        time_limit_seconds: 7200,
        display_order: mockNum,
        description: `Synthetic single-course baseline Mock exam ${mockNum} (60 questions, 120 minutes).`,
        scenarios: scenarioRelPaths,
      };

      await fs.writeFile(
        path.join(tmpDir, manifestRelPath),
        stringifyYaml(mockManifestDoc),
        'utf8'
      );
    }

    await fs.writeFile(
      path.join(tmpDir, 'approvals.yaml'),
      stringifyYaml({ schema_version: 1, approvals: [] }),
      'utf8'
    );

    const releaseManifest = {
      schema_version: 1,
      version_label: `${prodManifest.version_label}-baseline-203`,
      pinecone_namespace: SINGLE_COURSE_BASELINE_NAMESPACE,
      corpus_version: prodManifest.corpus_version ?? '2026-12-23',
      syllabus: 'syllabus.yaml',
      lessons: prodManifest.lessons,
      widget_assets: prodManifest.widget_assets,
      topic_tests: topicTestPaths,
      mock_exams: mockExamPaths,
      guide_differences: 'guide-differences.yaml',
      exam_words: 'exam-words.yaml',
      approvals: 'approvals.yaml',
    };

    await fs.writeFile(
      path.join(tmpDir, 'release-manifest.yaml'),
      stringifyYaml(releaseManifest),
      'utf8'
    );

    const draftLoaded = await loadContentRelease({ dir: tmpDir, requireApprovals: false });
    const deterministicApprovals = {
      schema_version: 1,
      approvals: [
        ...draftLoaded.lessons.map((bundle) => ({
          target_type: 'lesson' as const,
          target_id: bundle.lesson.lesson_id,
          content_sha256: bundle.contentSha256,
          approved_by: 'baseline-203-pages@introspect.test',
          approved_at: '2026-12-25T00:00:00Z',
          adjudications: [],
        })),
        ...Array.from(draftLoaded.itemHashes.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([itemId, sha]) => ({
            target_type: 'item' as const,
            target_id: itemId,
            content_sha256: sha,
            approved_by: 'baseline-203-pages@introspect.test',
            approved_at: '2026-12-25T00:00:00Z',
            adjudications: [],
          })),
      ],
    };

    await fs.writeFile(
      path.join(tmpDir, 'approvals.yaml'),
      stringifyYaml(deterministicApprovals),
      'utf8'
    );

    const verifiedLoaded = await loadContentRelease({ dir: tmpDir, requireApprovals: true });
    const releaseId = `${SINGLE_COURSE_BASELINE_RELEASE_ID}-${verifiedLoaded.manifestHash.slice(0, 10)}`;

    // Clear any leftover non-Architect active_release rows from earlier multi-exam runs
    // before activating the single-course Architect Foundations baseline fixture.
    const cleanupPool = new Pool({ connectionString });
    try {
      await cleanupPool.query(`DELETE FROM active_release WHERE singleton_id <> 1`);
    } finally {
      await cleanupPool.end();
    }

    await publishRelease({
      dir: tmpDir,
      releaseId,
      namespace: SINGLE_COURSE_BASELINE_NAMESPACE,
      actor: 'baseline-203-pages',
      databaseUrl: connectionString,
      requireApprovals: true,
      releaseProfile: 'fixture_slice',
    });

    await activateRelease({
      releaseId,
      namespace: SINGLE_COURSE_BASELINE_NAMESPACE,
      actor: 'baseline-203-pages',
      databaseUrl: connectionString,
      releaseProfile: 'fixture_slice',
    });

    return {
      releaseId,
      namespace: SINGLE_COURSE_BASELINE_NAMESPACE,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Resets the deterministic signed-in baseline learner and guest IP rate-limit rows
 * so every browser test starts from an identical brand-new single-course state.
 */
export async function resetSingleCourseBaselineLearners(
  connectionString: string
): Promise<void> {
  const pool = new Pool({ connectionString });
  try {
    await pool.query(
      `DELETE FROM learners
        WHERE is_guest = TRUE
           OR workos_user_id = $1`,
      [SINGLE_COURSE_BASELINE_USER_ID]
    );
    await pool.query(`DELETE FROM guest_ip_creations`);
  } finally {
    await pool.end();
  }
}
