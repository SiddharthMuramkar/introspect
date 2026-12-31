import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EXAM_DOMAIN_PLAIN_LINES,
  compareTopicTestsForDisplay,
  formatAssessmentName,
  formatExamDomainWeight,
  formatExamObjectiveLabel,
  formatLearnerTitle,
  formatMockExamName,
  formatTopicTestName,
  getExamDomainPlainLine,
} from '@/lib/course/learner-copy';
import { CANONICAL_EXAM_DOMAINS } from '@/lib/course/blueprint';
import { getExamContract } from '@/lib/content/exam-contracts';
import { LessonSchema, TopicDefinitionSchema } from '@/lib/content/schemas';
import { getCourseOutline, getPublicLesson } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { getCourseHomeForLearner, getTopicDetailForLearner } from '@/lib/course/home-service';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { evaluateLessonExamWords } from '@/lib/content/qa/exam-words';
import { scanLessonYamlForBannedTerms } from '../helpers/learner-copy-scanner';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

describe('Ticket #65 — Learner titles and plain-word helpers', () => {
  it('prefers learner_title when present and otherwise strips lesson prefixes and bracketed tags', () => {
    expect(
      formatLearnerTitle(
        'Topic 1.1 · Lesson 1: Agentic Loop Lifecycle & Stop Reasons',
        'How an agent knows when to stop'
      )
    ).toBe('How an agent knows when to stop');

    expect(
      formatLearnerTitle('Topic 1.1 · Lesson 1: Agentic Loop Lifecycle & Stop Reasons')
    ).toBe('Agentic Loop Lifecycle & Stop Reasons');

    expect(
      formatLearnerTitle(
        'Topic 1.2 · Lesson 3: [Ex 4 A2UI Lab] Multi-Agent Research & Synthesis Coordinator'
      )
    ).toBe('Multi-Agent Research & Synthesis Coordinator');

    expect(
      formatLearnerTitle(
        'Topic 2.1 · Lesson 1: [Lab] Designing Unambiguous Tool Interfaces & JSON Schemas'
      )
    ).toBe('Designing Unambiguous Tool Interfaces & JSON Schemas');

    expect(
      formatLearnerTitle(
        'Topic 1.4 · Lesson 1: Task Decomposition: Prompt Chaining vs. Dynamic Planning vs. Subagents'
      )
    ).toBe('Task Decomposition: Prompt Chaining vs. Dynamic Planning vs. Subagents');

    expect(formatLearnerTitle('Lesson 3.1.2: Path-Scoped Rules & Settings Inspection')).toBe(
      'Path-Scoped Rules & Settings Inspection'
    );

    expect(formatLearnerTitle('Agentic Loop Mechanics & Model-Driven Control', '   ')).toBe(
      'Agentic Loop Mechanics & Model-Driven Control'
    );
  });

  it('formats Exam Domain weights and Exam objectives using glossary learner labels', () => {
    expect(formatExamDomainWeight(27)).toBe('27% of the exam');
    expect(formatExamObjectiveLabel('1.1')).toBe('Exam objective 1.1');
  });

  it('defines canonical Exam Domain plain lines, lookup helper, and blueprint plainLine + Mock exam titles', () => {
    expect(EXAM_DOMAIN_PLAIN_LINES).toEqual({
      d1: 'How agents work, alone and in teams',
      d2: 'Giving Claude tools it can use without mistakes',
      d3: 'Setting up Claude Code for a real project',
      d4: 'Asking clearly and getting answers you can use',
      d5: 'Keeping long tasks on track',
    });

    expect(getExamDomainPlainLine('d1')).toBe('How agents work, alone and in teams');
    expect(getExamDomainPlainLine('d2')).toBe('Giving Claude tools it can use without mistakes');
    expect(getExamDomainPlainLine('d3')).toBe('Setting up Claude Code for a real project');
    expect(getExamDomainPlainLine('d4')).toBe('Asking clearly and getting answers you can use');
    expect(getExamDomainPlainLine('d5')).toBe('Keeping long tasks on track');
    expect(getExamDomainPlainLine('D1')).toBe('How agents work, alone and in teams');
    expect(getExamDomainPlainLine(' d3 ')).toBe('Setting up Claude Code for a real project');
    expect(getExamDomainPlainLine('d6')).toBeNull();
    expect(getExamDomainPlainLine('')).toBeNull();
    expect(getExamDomainPlainLine('unknown')).toBeNull();
    expect(getExamDomainPlainLine('toString')).toBeNull();
    expect(getExamDomainPlainLine('__proto__')).toBeNull();

    expect(CANONICAL_EXAM_DOMAINS.map((d) => [d.domainId, d.plainLine])).toEqual([
      ['d1', EXAM_DOMAIN_PLAIN_LINES.d1],
      ['d2', EXAM_DOMAIN_PLAIN_LINES.d2],
      ['d3', EXAM_DOMAIN_PLAIN_LINES.d3],
      ['d4', EXAM_DOMAIN_PLAIN_LINES.d4],
      ['d5', EXAM_DOMAIN_PLAIN_LINES.d5],
    ]);

    expect(getExamContract('ccar-f', '1.2').plannedMocks.map((m) => m.title)).toEqual([
      'Mock exam 1',
      'Mock exam 2',
      'Mock exam 3',
      'Mock exam 4',
    ]);
  });

  it('formats topic test names for topic and global scopes across single and multi-test Topics', () => {
    // Topic scope: concise label without duplicating the Topic title
    expect(formatTopicTestName({ scope: 'topic' })).toBe('Topic test');
    expect(
      formatTopicTestName({
        scope: 'topic',
        formRole: 'end_of_topic',
        testNumber: 1,
        totalTestsInTopic: 1,
        topicLearnerTitle: 'How agents loop',
      })
    ).toBe('Topic test');
    expect(
      formatTopicTestName({
        scope: 'topic',
        formRole: 'mid_topic',
        totalTestsInTopic: 2,
      })
    ).toBe('Topic test 1 of 2');
    expect(
      formatTopicTestName({
        scope: 'topic',
        formRole: 'end_of_topic',
        totalTestsInTopic: 2,
      })
    ).toBe('Topic test 2 of 2');
    expect(
      formatTopicTestName({
        scope: 'topic',
        formRole: 'mid_topic',
      })
    ).toBe('Topic test 1 of 2');
    expect(
      formatTopicTestName({
        scope: 'topic',
        testNumber: 2,
        totalTestsInTopic: 3,
      })
    ).toBe('Topic test 2 of 3');
    // Invalid / out-of-range numeric inputs fall back safely
    expect(
      formatTopicTestName({
        scope: 'topic',
        formRole: 'mid_topic',
        testNumber: 99,
        totalTestsInTopic: 2,
      })
    ).toBe('Topic test 1 of 2');
    expect(
      formatTopicTestName({
        scope: 'topic',
        formRole: 'end_of_topic',
        testNumber: 0,
        totalTestsInTopic: 2,
      })
    ).toBe('Topic test 2 of 2');
    expect(
      formatTopicTestName({
        scope: 'topic',
        formRole: 'end_of_topic',
        testNumber: Number.NaN,
        totalTestsInTopic: 0,
      })
    ).toBe('Topic test');

    // Global scope: includes clean Topic title (prefers learner title, otherwise cleans raw title)
    expect(
      formatTopicTestName({
        scope: 'global',
        topicTitle: 'Topic 1.1: Agentic Loop Mechanics',
        topicLearnerTitle: 'How agents loop',
        formRole: 'end_of_topic',
        totalTestsInTopic: 1,
      })
    ).toBe('Topic test: How agents loop');
    expect(
      formatTopicTestName({
        scope: 'global',
        topicTitle: 'Topic 1.1: Agentic Loop Mechanics [Lab]',
        topicLearnerTitle: null,
        formRole: 'end_of_topic',
        totalTestsInTopic: 1,
      })
    ).toBe('Topic test: Agentic Loop Mechanics');
    expect(
      formatTopicTestName({
        scope: 'global',
        topicTitle: 'Topic 1.2: Multi-Agent Coordination',
        topicLearnerTitle: 'Teams of agents',
        formRole: 'mid_topic',
        testNumber: 1,
        totalTestsInTopic: 2,
      })
    ).toBe('Topic test 1 of 2: Teams of agents');
    expect(
      formatTopicTestName({
        scope: 'global',
        topicTitle: 'Topic 1.2: Multi-Agent Coordination',
        topicLearnerTitle: 'Teams of agents',
        formRole: 'end_of_topic',
        testNumber: 2,
        totalTestsInTopic: 2,
      })
    ).toBe('Topic test 2 of 2: Teams of agents');
    // Empty/missing topic titles fall back cleanly to base label
    expect(
      formatTopicTestName({
        scope: 'global',
        topicTitle: '   ',
        topicLearnerTitle: null,
        formRole: 'mid_topic',
        totalTestsInTopic: 2,
      })
    ).toBe('Topic test 1 of 2');
  });

  it('formats mock exam names in priority order without leaking raw subtitles', () => {
    // Priority 1: displayOrder
    expect(
      formatMockExamName({
        displayOrder: 3,
        stableFormId: 'mock-exam-1',
        formId: 'mock-exam-2',
        rawTitle: 'Mock Exam 4: Something Long',
      })
    ).toBe('Mock exam 3');

    // Priority 2: stableFormId before formId (ignoring invalid displayOrder)
    expect(
      formatMockExamName({
        displayOrder: 0,
        stableFormId: 'mock-exam-2',
        formId: 'mock-exam-3',
        rawTitle: 'Mock Exam 4',
      })
    ).toBe('Mock exam 2');
    expect(
      formatMockExamName({
        displayOrder: 1.5,
        stableFormId: 'cca_mock_exam_04',
      })
    ).toBe('Mock exam 4');
    expect(
      formatMockExamName({
        stableFormId: 'custom-form-id',
        formId: 'cca-f-mock-3',
      })
    ).toBe('Mock exam 3');
    expect(
      formatMockExamName({
        formId: 'mock2',
      })
    ).toBe('Mock exam 2');
    expect(
      formatMockExamName({
        stableFormId: 'mock-exam-0',
        formId: 'mock-exam-1',
      })
    ).toBe('Mock exam 1');

    // Priority 3: rawTitle (including live-release long subtitle)
    expect(
      formatMockExamName({
        rawTitle:
          'Mock Exam 2: Financial Disputes, Payments Refactor, Legacy Supply Chain & Contract Extraction',
      })
    ).toBe('Mock exam 2');
    expect(
      formatMockExamName({
        displayOrder: Number.NaN,
        stableFormId: 'form-alpha',
        formId: 'form-beta',
        rawTitle: 'CCA-F Mock Exam 4 (Final)',
      })
    ).toBe('Mock exam 4');

    // Fallback when no positive integer exam number exists
    expect(formatMockExamName({})).toBe('Mock exam');
    expect(
      formatMockExamName({
        displayOrder: -1,
        stableFormId: 'practice-form',
        rawTitle: 'Mock Exam 0: Invalid',
      })
    ).toBe('Mock exam');
  });

  it('dispatches formatAssessmentName to topic_test (defaulting to global scope) and mock_exam', () => {
    expect(
      formatAssessmentName({
        formKind: 'mock_exam',
        rawTitle:
          'Mock Exam 2: Financial Disputes, Payments Refactor, Legacy Supply Chain & Contract Extraction',
      })
    ).toBe('Mock exam 2');

    expect(
      formatAssessmentName({
        formKind: 'mock_exam',
        displayOrder: 1,
        stableFormId: 'mock-exam-1',
      })
    ).toBe('Mock exam 1');

    expect(
      formatAssessmentName({
        formKind: 'topic_test',
        topicTitle: 'Topic 1.1: Agentic Loop Mechanics',
        topicLearnerTitle: 'How agents loop',
        formRole: 'end_of_topic',
        totalTestsInTopic: 1,
      })
    ).toBe('Topic test: How agents loop');

    expect(
      formatAssessmentName({
        formKind: 'topic_test',
        scope: 'topic',
        topicLearnerTitle: 'Teams of agents',
        formRole: 'mid_topic',
        testNumber: 1,
        totalTestsInTopic: 2,
      })
    ).toBe('Topic test 1 of 2');
  });

  it('orders topic tests consistently with compareTopicTestsForDisplay (mid_topic before end_of_topic, then displayOrder, then formId)', () => {
    const tests = [
      { formId: 'tt-1-2-end', formRole: 'end_of_topic', displayOrder: 1 },
      { formId: 'tt-1-2-mid', formRole: 'mid_topic', displayOrder: 2 },
    ];
    const sorted = [...tests].sort(compareTopicTestsForDisplay);
    expect(sorted.map((t) => t.formId)).toEqual(['tt-1-2-mid', 'tt-1-2-end']);
    expect(
      sorted.map((t, index) =>
        formatTopicTestName({
          scope: 'topic',
          formRole: t.formRole,
          testNumber: index + 1,
          totalTestsInTopic: sorted.length,
        })
      )
    ).toEqual(['Topic test 1 of 2', 'Topic test 2 of 2']);

    // Ties on formRole fall back to displayOrder ASC, then formId ASC
    const tieCases = [
      { formId: 'tt-b', formRole: 'end_of_topic', displayOrder: 2 },
      { formId: 'tt-a', formRole: 'end_of_topic', displayOrder: 2 },
      { formId: 'tt-c', formRole: 'end_of_topic', displayOrder: 1 },
      { formId: 'tt-d', formRole: 'end_of_topic', displayOrder: null },
      { formId: 'tt-m2', formRole: 'mid_topic', displayOrder: 5 },
      { formId: 'tt-m1', formRole: 'mid_topic', displayOrder: 1 },
    ];
    expect([...tieCases].sort(compareTopicTestsForDisplay).map((t) => t.formId)).toEqual([
      'tt-m1',
      'tt-m2',
      'tt-c',
      'tt-a',
      'tt-b',
      'tt-d',
    ]);
  });

  it('accepts optional learner_title on TopicDefinitionSchema and LessonSchema while preserving backwards compatibility', () => {
    const topicWithout = TopicDefinitionSchema.safeParse({
      topic_id: 'topic-1-1',
      domain_id: 'd1',
      title: 'Agentic Loop Mechanics',
      summary: 'Loop summary',
      task_statement_ids: ['1.1'],
      display_order: 1,
    });
    expect(topicWithout.success).toBe(true);

    const topicWith = TopicDefinitionSchema.safeParse({
      topic_id: 'topic-1-1',
      domain_id: 'd1',
      title: 'Agentic Loop Mechanics',
      learner_title: 'How agent loops work',
      summary: 'Loop summary',
      task_statement_ids: ['1.1'],
      display_order: 1,
    });
    expect(topicWith.success).toBe(true);
    if (topicWith.success) {
      expect(topicWith.data.learner_title).toBe('How agent loops work');
    }

    const baseLesson = {
      lesson_id: 'topic-1-1-lesson-1',
      topic_id: 'topic-1-1',
      title: 'Topic 1.1 · Lesson 1: Agentic Loop Lifecycle & Stop Reasons',
      slug: 'topic-1-1-lesson-1',
      display_order: 1,
      learning_goal: 'Understand how stop_reason drives the agentic loop.',
      summary: 'Learn when an agent keeps calling tools and when it stops.',
      task_statement_ids: ['1.1'],
      core_source_refs: [{ ref_type: 'doc_slug', ref_value: 'platform/handling-stop-reasons' }],
      widget_asset_ids: ['asset_step_1'],
      quiz_asset_ids: ['asset_q1', 'asset_q2', 'asset_q3'],
      teaching_beats: [
        {
          beat_id: 'beat_1',
          title: 'Stop reason',
          target_concept: 'Inspect stop_reason on every response.',
          check_goal: 'Identify end_turn vs tool_use.',
          asset_ids: ['asset_step_1'],
          learner: {
            title: 'One field says what to do next',
            explain: 'Check stop_reason on every reply from Claude before deciding whether to loop.',
            try_it: 'Inspect the widget below and pick the right branch.',
            opener: 'Which field tells your loop when to stop?',
            starters: ['What is tool_use?', 'What is end_turn?', 'What is max_tokens?'],
          },
        },
      ],
    };

    expect(LessonSchema.safeParse(baseLesson).success).toBe(true);

    const lessonWithTitle = LessonSchema.safeParse({
      ...baseLesson,
      learner_title: 'How an agent knows when to stop',
    });
    expect(lessonWithTitle.success).toBe(true);
    if (lessonWithTitle.success) {
      expect(lessonWithTitle.data.learner_title).toBe('How an agent knows when to stop');
    }

    const lessonTooLong = LessonSchema.safeParse({
      ...baseLesson,
      learner_title: 'x'.repeat(61),
    });
    expect(lessonTooLong.success).toBe(false);
  });
});

describe('Ticket #65 — learner_title publish, projection, and Course Home / Topic Detail flow', () => {
  let db: IsolatedTestDatabase;
  let tmpDir: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t65_titles');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t65-'));
    await fs.cp(MILESTONE_1_DIR, tmpDir, { recursive: true });

    // Add learner_title to the Topic in syllabus.yaml and the Lesson YAML, then recompute lesson approval hash
    const syllabusPath = path.join(tmpDir, 'syllabus.yaml');
    const syllabusText = await fs.readFile(syllabusPath, 'utf8');
    await fs.writeFile(
      syllabusPath,
      syllabusText.replace(
        'topic_id: topic-1-3\n',
        'topic_id: topic-1-3\n    learner_title: "Keeping agents within your rules"\n'
      ),
      'utf8'
    );

    const lessonPath = path.join(tmpDir, 'lessons/topic-1-3-lesson-3.yaml');
    const lessonText = await fs.readFile(lessonPath, 'utf8');
    await fs.writeFile(
      lessonPath,
      lessonText.replace(
        /^learner_title:.*$/m,
        'learner_title: "Stopping risky tool calls with hooks"'
      ),
      'utf8'
    );

    // Recompute exact lesson bundle sha256 for approvals.yaml
    const loaded = await loadContentRelease({ dir: tmpDir, requireApprovals: false });
    const lessonBundle = loaded.lessons[0];
    const newHash = computeLessonBundleSha256(
      lessonBundle.lesson as unknown as Record<string, unknown>,
      lessonBundle.assets.map((a) => a.asset)
    );
    const approvalsPath = path.join(tmpDir, 'approvals.yaml');
    const approvalsText = await fs.readFile(approvalsPath, 'utf8');
    await fs.writeFile(
      approvalsPath,
      approvalsText.replace(
        /(target_id:\s*topic-1-3-lesson-3\s*\n\s*content_sha256:\s*)[a-f0-9]{64}/,
        `$1${newHash}`
      ),
      'utf8'
    );

    await publishRelease({
      dir: tmpDir,
      releaseId: 'rel-t65-learner-titles',
      namespace: 'ns-t65-learner-titles',
      actor: 't65-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t65-learner-titles',
      namespace: 'ns-t65-learner-titles',
      actor: 't65-test',
      databaseUrl: db.connectionString,
    });
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await fs.rm(tmpDir, { recursive: true, force: true });
    await db.drop();
  });

  it('publishes and surfaces Topic & Lesson learner_title on Course Home and Topic Detail', async () => {
    const pool = await getDbPool();
    const outline = await getCourseOutline(pool);
    expect(outline).not.toBeNull();
    const topic13 = outline!.examDomains[0].topics.find((t) => t.topicId === 'topic-1-3');
    expect(topic13?.learnerTitle).toBe('Keeping agents within your rules');
    expect(topic13?.lessons[0].learnerTitle).toBe('Stopping risky tool calls with hooks');

    const publicLesson = await getPublicLesson(pool, 'topic-1-3-lesson-3');
    expect(publicLesson?.learnerTitle).toBe('Stopping risky tool calls with hooks');

    const learner = await upsertLearnerByWorkOsUserId('wos_t65_titles', 't65-titles@example.com');
    const home = await getCourseHomeForLearner(pool, learner.id);
    const homeTopic = home.examDomains[0].topics.find((t) => t.topicId === 'topic-1-3');
    expect(homeTopic?.title).toBe('Keeping agents within your rules');
    expect(homeTopic?.lessons[0].title).toBe('Stopping risky tool calls with hooks');
    expect(home.primaryAction.label).toBe('Start here');
    expect(home.primaryAction.headline).toBe('Stopping risky tool calls with hooks');
    expect(home.primaryAction.description).toBe(
      'Lesson 1 of 1 · Keeping agents within your rules'
    );
    expect(home.primaryAction.ctaLabel).toBe('Start lesson');

    const topicDetail = await getTopicDetailForLearner(pool, learner.id, 'topic-1-3');
    expect(topicDetail?.topic.title).toBe('Keeping agents within your rules');
    expect(topicDetail?.lessons[0].title).toBe('Stopping risky tool calls with hooks');
  });

  it('uses glossary learner labels across Mastery, Topic Test briefing, Debrief notices, Degradation guidance, and Blueprint metadata', async () => {
    const { MASTERY_BAND_LABELS } = await import('@/lib/mastery/types');
    const { getAssessmentBriefing } = await import('@/lib/assessments/service');
    const {
      DEBRIEF_SERVER_BUILT_NOTICE,
      DEBRIEF_UNGRADED_DRILLS_NOTE,
      MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
    } = await import('@/lib/debrief/types');
    const { buildTutorDegradationPayload } = await import('@/lib/limits/degradation');
    const { CCAR_F_SECTION_17_EXCLUSIONS } = await import('@/lib/course/blueprint');
    const ccarFContract = getExamContract('ccar-f', '1.2');
    const { normalizeAttemptMasteryDelta } = await import('@/lib/course/learner-copy');

    expect(MASTERY_BAND_LABELS).toEqual({
      not_started: 'Not started',
      needs_review: 'Needs review',
      developing: 'Almost there',
      mastered: 'Mastered',
    });

    const learner = await upsertLearnerByWorkOsUserId('wos_t65_briefing', 't65-brief@example.com');
    const briefing = await getAssessmentBriefing(learner.id, 'tt-1-3-end');
    expect(briefing).not.toBeNull();
    expect(briefing!.topicTitle).toBe('Keeping agents within your rules');

    const summary = briefing!.unassistedPolicySummary;
    const sentences = summary
      .split(/[.!?]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    expect(sentences.length).toBeLessThanOrEqual(2);
    expect(summary).toMatch(/\b6\b/);
    expect(summary).toMatch(/no time limit/i);
    expect(summary).toMatch(/tutor is off until you finish/i);
    expect(summary).not.toMatch(/unassisted|task statement|\$0|deterministic/i);

    for (const notice of [
      DEBRIEF_SERVER_BUILT_NOTICE,
      DEBRIEF_UNGRADED_DRILLS_NOTE,
      MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
    ]) {
      expect(notice).not.toMatch(/deterministic|\$0|\bdrill|\bdebrief|\bmastery/i);
    }

    const deg = buildTutorDegradationPayload({
      degradationMode: 'quota_exceeded',
      code: 'QUOTA',
      retryAfterSeconds: 60,
    });
    expect(deg.guidance).not.toMatch(/deterministic|\$0/i);

    for (const mock of ccarFContract.plannedMocks) {
      expect(mock.description).not.toMatch(/CCAR-F v1\.2|unassisted|task statement/i);
    }
    for (const excl of CCAR_F_SECTION_17_EXCLUSIONS) {
      expect(excl.reference).not.toMatch(/CCAR-F v1\.2/i);
      expect(excl.summary).not.toMatch(/Introspect v1/i);
    }

    // Legacy frozen mastery_delta_json labels normalize cleanly to glossary learner labels
    const normalized = normalizeAttemptMasteryDelta({
      appliesToMastery: true,
      topic: {
        id: 'topic-1-3',
        title: 'Topic 1.3: Workflow Enforcement',
        before: {
          band: 'not_started',
          bandLabel: 'Not Started',
          accuracyPct: null,
          coveredSlots: 0,
          requiredSlots: 6,
          correctSlots: 0,
        },
        after: {
          band: 'developing',
          bandLabel: 'Developing',
          accuracyPct: 66.67,
          coveredSlots: 6,
          requiredSlots: 6,
          correctSlots: 4,
        },
        bandChanged: true,
        accuracyChanged: true,
      },
      examDomain: null,
    });
    expect(normalized.topic?.title).toBe('Workflow Enforcement');
    expect(normalized.topic?.before.bandLabel).toBe('Not started');
    expect(normalized.topic?.after.bandLabel).toBe('Almost there');
  });
});

describe('Issue #104 — Exam-word rule in Lesson text', () => {
  it('allows an exam word once per Lesson when paired with a plain-English explanation', () => {
    const canonical = evaluateLessonExamWords([
      {
        field: 'teaching_beats[beat_1].learner.explain',
        text: 'A PreToolUse hook is enforced in code, every time (the exam says *deterministic*). Prompts alone cannot guarantee that.',
      },
    ]);
    expect(canonical.ok).toBe(true);
    expect(canonical.countsByWord.deterministic).toBe(1);
    expect(canonical.violations).toEqual([]);

    // Parenthetical plain explanation after the exam word
    const glossAfter = evaluateLessonExamWords([
      {
        field: 'teaching_beats[beat_1].learner.explain',
        text: 'Prompts are *probabilistic* (they guide the model, but can vary from run to run).',
      },
      {
        field: 'teaching_beats[beat_2].learner.explain',
        text: 'A *DAG* (a one-way flow chart with no loops back) maps each stage in order.',
      },
    ]);
    expect(glossAfter.ok).toBe(true);
    expect(glossAfter.countsByWord.probabilistic).toBe(1);
    expect(glossAfter.countsByWord.DAG).toBe(1);

    // Inline "means" and "which the exam calls" forms
    const inlineDef = evaluateLessonExamWords([
      {
        field: 'teaching_beats[beat_1].learner.explain',
        text: 'In plain words, *orthogonal* means independent workstreams with no overlap between tasks.',
      },
      {
        field: 'teaching_beats[beat_2].learner.explain',
        text: 'A check that breaks on tiny wording changes, which the exam calls *brittle*, fails in production.',
      },
    ]);
    expect(inlineDef.ok).toBe(true);
    expect(inlineDef.countsByWord.orthogonal).toBe(1);
    expect(inlineDef.countsByWord.brittle).toBe(1);
  });

  it('fails when an exam word is used alone without a plain explanation or used twice in one Lesson', () => {
    // Used alone without plain explanation
    const bare = evaluateLessonExamWords([
      {
        field: 'teaching_beats[beat_1].learner.explain',
        text: 'Use a deterministic hook to enforce the refund cap.',
      },
    ]);
    expect(bare.ok).toBe(false);
    expect(bare.violations).toHaveLength(1);
    expect(bare.violations[0]).toMatchObject({
      word: 'deterministic',
      reason: 'missing_plain_explanation',
      count: 1,
    });

    // Mentioning "the exam says" with NO plain explanation still fails
    const noPlainGloss = evaluateLessonExamWords([
      {
        field: 'teaching_beats[beat_1].learner.explain',
        text: 'The exam says *deterministic*.',
      },
    ]);
    expect(noPlainGloss.ok).toBe(false);
    expect(noPlainGloss.violations[0].reason).toBe('missing_plain_explanation');

    // Short non-explanatory label like "DAG (Left -> Right)" fails
    const shortLabel = evaluateLessonExamWords([
      {
        field: 'teaching_beats[beat_1].learner.title',
        text: 'DAG (Left → Right)',
      },
    ]);
    expect(shortLabel.ok).toBe(false);
    expect(shortLabel.violations[0].word).toBe('DAG');

    // Used twice across steps in the same Lesson fails even when both have plain explanations
    const usedTwice = evaluateLessonExamWords([
      {
        field: 'teaching_beats[beat_1].learner.explain',
        text: 'Hooks are enforced in code, every time (the exam says *deterministic*).',
      },
      {
        field: 'teaching_beats[beat_3].learner.explain',
        text: 'Settings rules run the same way every time (the exam says *deterministic*).',
      },
    ]);
    expect(usedTwice.ok).toBe(false);
    expect(usedTwice.countsByWord.deterministic).toBe(2);
    expect(usedTwice.violations.some((v) => v.reason === 'used_more_than_once')).toBe(true);
  });

  it('applies the exam-word rule in scanLessonYamlForBannedTerms while keeping non-exam bans strict', () => {
    const passingYaml = `
learner_title: "Rules an agent can't skip"
teaching_beats:
  - beat_id: beat_1
    learner:
      title: "Put hard rules in code"
      explain: "A hook is enforced in code, every time (the exam says *deterministic*). Prompts alone cannot guarantee that."
      try_it: "Check the hook settings below."
      opener: "Which setting blocks an over-cap refund?"
      starters:
        - "Why put it in code?"
        - "When does the hook run?"
        - "What if the cap changes?"
`;
    const passRes = scanLessonYamlForBannedTerms('content/lessons/synthetic.yaml', passingYaml);
    expect(passRes.violations).toEqual([]);

    const bareYaml = passingYaml.replace(
      'A hook is enforced in code, every time (the exam says *deterministic*).',
      'Use a deterministic hook for refund caps.'
    );
    const bareRes = scanLessonYamlForBannedTerms('content/lessons/synthetic.yaml', bareYaml);
    expect(bareRes.violations.map((v) => v.rule)).toContain('deterministic');

    const twiceYaml = passingYaml.replace(
      'Check the hook settings below.',
      'Check the deterministic hook settings below.'
    );
    const twiceRes = scanLessonYamlForBannedTerms('content/lessons/synthetic.yaml', twiceYaml);
    expect(twiceRes.violations.map((v) => v.rule)).toContain('deterministic');

    // Non-exam banned terms (like $0) remain strictly banned in Lessons
    const nonExamBannedYaml = passingYaml.replace(
      'Check the hook settings below.',
      'Run the $0 check below.'
    );
    const nonExamRes = scanLessonYamlForBannedTerms(
      'content/lessons/synthetic.yaml',
      nonExamBannedYaml
    );
    expect(nonExamRes.violations.map((v) => v.rule)).toContain('$0');
  });
});
