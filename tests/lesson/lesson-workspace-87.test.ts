import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const capturedSurfaceProps: Array<{
  surfaceId: string;
  hideHeader?: boolean;
}> = [];

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

vi.mock('@/components/a2ui/DynamicA2uiSurface', () => ({
  DynamicA2uiSurface: ({
    surface,
    hideHeader,
  }: {
    surface: { surfaceId: string; title: string };
    hideHeader?: boolean;
  }) => {
    capturedSurfaceProps.push({ surfaceId: surface.surfaceId, hideHeader });
    return React.createElement('div', {
      'data-mock-surface-id': surface.surfaceId,
      'data-mock-hide-header': hideHeader ? 'true' : 'false',
    });
  },
}));

import {
  clearImmutableReleaseCachesForTests,
  getPublicLesson,
} from '@/lib/content/projections';
import { compileConceptCheckSurface } from '@/lib/a2ui/server-compiler';
import type {
  CitationRecord,
  LessonQuizQuestionMetaDTO,
  PersistedSurfaceDTO,
  TeachingBeatDTO,
} from '@/lib/contracts';
import { partitionStepSources } from '@/lib/lesson/step-sources';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import {
  LessonPersistentBottomBar,
  LessonStepContent,
  LessonWorkspaceHeader,
} from '@/components/lesson/ProductionLessonWorkspace';
import { LessonEndScreen, LessonQuizPanel } from '@/components/lesson/LessonQuizPanel';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeSampleBeat(): TeachingBeatDTO {
  return {
    beatIndex: 0,
    beatId: 'beat_1_loop',
    title: 'Loop Structure',
    targetConcept: 'Model-driven loop.',
    examTraps: [],
    checkGoal: 'Trace the loop.',
    assetIds: ['asset_step_1'],
    learner: {
      title: 'An agent is a loop',
      explain: 'Inspect `stop_reason` on every reply before running **tools**.',
      tryIt: 'Start at **User Request** and inspect `stop_reason`.',
      opener: 'Which box sends you back around the loop?',
      starters: ['What runs the loop?', 'Why not script steps?', 'When does it end?'],
    },
  };
}

function makePersistedSurface(surfaceId: string, title: string): PersistedSurfaceDTO {
  return {
    surfaceId,
    placement: 'stage',
    widgetKind: 'architecture_diagram',
    catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
    title,
    revision: 1,
    state: {},
    createSurfaceMessage: {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
        components: [],
        dataModel: {},
      },
    },
  };
}

function makeQuizSurface(
  assetId: string,
  prompt: string,
  graded?: { isCorrect: boolean; rationale: string }
): PersistedSurfaceDTO {
  const compiled = compileConceptCheckSurface({
    surfaceId: assetId,
    useInlinePrefix: true,
    checkId: `chk_${assetId}`,
    checkKind: 'single_choice',
    prompt,
    examDomain: 'D1',
    taskStatement: '1.1',
    options: [
      { id: 'opt_a', label: 'Choice A' },
      { id: 'opt_b', label: 'Choice B' },
    ],
    answerKey: 'opt_a',
    rationale: graded?.rationale ?? 'Check `stop_reason` first.',
    citationIndices: [],
  });
  return {
    surfaceId: compiled.surfaceId,
    placement: 'inline',
    widgetKind: 'concept_check',
    catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
    title: compiled.title,
    revision: graded ? 2 : 1,
    state: {
      ...compiled.state,
      ...(graded
        ? {
            grading: {
              submissionId: `sub_${assetId}`,
              selectedOptionId: graded.isCorrect ? 'opt_a' : 'opt_b',
              isCorrect: graded.isCorrect,
              correctOptionId: 'opt_a',
              rationale: graded.rationale,
              citationIndices: [],
              scoredAt: '2026-12-25T00:00:00Z',
            },
          }
        : {}),
    },
    createSurfaceMessage: compiled.createSurfaceMessage,
  };
}

describe('Issue #87 — getPublicLesson topic context & position in 1 SQL query (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t87_topic_context');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });

    const pool = await getDbPool();
    // Release 1:
    // - topic-single: 1 lesson (single-lesson Topic, uses stripped raw title)
    // - topic-two: 2 lessons (uses authored topic_learner_titles)
    // - topic-three: 3 lessons including equal display_order tie-break on lesson_id ASC
    await pool.query(
      `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES ('rel-t87-v1', 'hash_t87_v1', 'v1', 'published', '{}'::jsonb, 'test'),
              ('rel-t87-v2', 'hash_t87_v2', 'v2', 'published', '{}'::jsonb, 'test')`
    );
    await pool.query(
      `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary, metadata_json)
       VALUES (
         'rel-t87-v1',
         'ccar-f',
         'CCAR-F',
         'CCA-F',
         '1.2',
         'Summary',
         '{"topic_learner_titles":{"topic-two":"How agents loop","topic-three":"Teams of agents"}}'::jsonb
       ),
       (
         'rel-t87-v2',
         'ccar-f',
         'CCAR-F',
         'CCA-F',
         '1.2',
         'Summary',
         '{"topic_learner_titles":{"topic-two":"How agents loop v2"}}'::jsonb
       )`
    );
    await pool.query(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ('rel-t87-v1', 'd1', 'ccar-f', 'Agentic Architecture', 27, 1),
              ('rel-t87-v2', 'd1', 'ccar-f', 'Agentic Architecture', 27, 1)`
    );
    await pool.query(
      `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
       VALUES ('rel-t87-v1', 'topic-single', 'd1', 'Topic 1.4: Solo Workflow', '', 1),
              ('rel-t87-v1', 'topic-two', 'd1', 'Topic 1.1: Agentic Loop Architecture', '', 2),
              ('rel-t87-v1', 'topic-three', 'd1', 'Topic 1.2: Multi-Agent Orchestration', '', 3),
              ('rel-t87-v2', 'topic-two', 'd1', 'Topic 1.1: Agentic Loop Architecture', '', 1)`
    );
    await pool.query(
      `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256)
       VALUES
         ('rel-t87-v1', 'solo-l1', 'topic-single', 'Topic 1.4 · Lesson 1: Solo Lesson', 'solo-l1', 1, false, '{"learner_title":"Only lesson here"}'::jsonb, 'sha_s1'),
         ('rel-t87-v1', 'two-l1', 'topic-two', 'Topic 1.1 · Lesson 1: First Loop', 'two-l1', 1, false, '{"learner_title":"First loop lesson"}'::jsonb, 'sha_21'),
         ('rel-t87-v1', 'two-l2', 'topic-two', 'Topic 1.1 · Lesson 2: Second Loop', 'two-l2', 2, false, '{"learner_title":"Second loop lesson"}'::jsonb, 'sha_22'),
         ('rel-t87-v1', 'three-a', 'topic-three', 'Lesson A', 'three-a', 1, false, '{}'::jsonb, 'sha_3a'),
         ('rel-t87-v1', 'three-b', 'topic-three', 'Lesson B', 'three-b', 1, false, '{}'::jsonb, 'sha_3b'),
         ('rel-t87-v1', 'three-c', 'topic-three', 'Lesson C', 'three-c', 2, false, '{}'::jsonb, 'sha_3c'),
         ('rel-t87-v2', 'two-l1', 'topic-two', 'Topic 1.1 · Lesson 1: First Loop', 'two-l1', 1, false, '{}'::jsonb, 'sha_v2_21')`
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    capturedSurfaceProps.length = 0;
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  it('projects topicTitle, lessonPositionInTopic, topicLessonCount, and nextStep in 1 single SQL query across single-lesson, 2-lesson, 3-lesson tie-broken, and multi-release Topics', async () => {
    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);
    const querySpy = vi.spyOn(pool, 'query');

    // 1. Single-lesson Topic (raw title stripped of "Topic 1.4: ")
    const solo = await getPublicLesson(pool, 'solo-l1', 'rel-t87-v1');
    expect(querySpy.mock.calls).toHaveLength(1);
    expect(solo).toMatchObject({
      topicId: 'topic-single',
      topicTitle: 'Solo Workflow',
      lessonPositionInTopic: 1,
      topicLessonCount: 1,
    });

    // 2. First & last Lesson of a 2-lesson Topic (with authored topic learner_title)
    querySpy.mockClear();
    const twoFirst = await getPublicLesson(pool, 'two-l1', 'rel-t87-v1');
    expect(querySpy.mock.calls).toHaveLength(1);
    expect(twoFirst).toMatchObject({
      topicId: 'topic-two',
      topicTitle: 'How agents loop',
      lessonPositionInTopic: 1,
      topicLessonCount: 2,
      nextStep: {
        kind: 'next_lesson',
        href: '/lessons/two-l2',
        label: 'Next lesson',
        title: 'Second loop lesson',
        lessonId: 'two-l2',
      },
    });

    querySpy.mockClear();
    const twoLast = await getPublicLesson(pool, 'two-l2', 'rel-t87-v1');
    expect(querySpy.mock.calls).toHaveLength(1);
    expect(twoLast).toMatchObject({
      topicId: 'topic-two',
      topicTitle: 'How agents loop',
      lessonPositionInTopic: 2,
      topicLessonCount: 2,
    });

    // 3. 3-lesson Topic with tie-breaker on (display_order ASC, lesson_id ASC)
    const threeA = await getPublicLesson(pool, 'three-a', 'rel-t87-v1');
    const threeB = await getPublicLesson(pool, 'three-b', 'rel-t87-v1');
    const threeC = await getPublicLesson(pool, 'three-c', 'rel-t87-v1');
    expect([
      threeA?.lessonPositionInTopic,
      threeB?.lessonPositionInTopic,
      threeC?.lessonPositionInTopic,
    ]).toEqual([1, 2, 3]);
    expect([threeA?.topicLessonCount, threeB?.topicLessonCount, threeC?.topicLessonCount]).toEqual([
      3, 3, 3,
    ]);
    expect(threeA?.topicTitle).toBe('Teams of agents');

    // 4. Release isolation: rel-t87-v2 has only 1 lesson in topic-two
    const v2Only = await getPublicLesson(pool, 'two-l1', 'rel-t87-v2');
    expect(v2Only).toMatchObject({
      topicTitle: 'How agents loop v2',
      lessonPositionInTopic: 1,
      topicLessonCount: 1,
    });
  });
});

describe('Issue #87 — Lesson header, step headings, hideHeader, persistent bottom bar & end screen UI', () => {
  afterEach(() => {
    capturedSurfaceProps.length = 0;
  });

  it('LessonWorkspaceHeader shows linked Topic + Lesson X of Y for signed-in multi-lesson Topic, omits count for single-lesson Topic, uses plain text for guests, and renders Lesson title as quiet <h1>', () => {
    const baseProps = {
      topicId: 'topic-1-1',
      topicTitle: 'How agents loop',
      displayLessonTitle: 'How an agent knows when to stop',
      beats: [makeSampleBeat()],
      totalBeats: 4,
      currentBeatIndex: 0,
      completedBeats: [],
      lessonView: 'step' as const,
      progressBusy: false,
      onGoToStep: () => {},
    };

    // Signed-in, multi-lesson Topic -> link + "Lesson 1 of 2"
    const signedInMulti = renderToStaticMarkup(
      React.createElement(LessonWorkspaceHeader, {
        ...baseProps,
        isGuest: false,
        lessonPositionInTopic: 1,
        topicLessonCount: 2,
      })
    );
    expect(signedInMulti).toContain('href="/topics/topic-1-1"');
    expect(signedInMulti).toContain('data-testid="lesson-topic-link"');
    expect(signedInMulti).toContain('Lesson 1 of 2');
    expect(signedInMulti).toMatch(/<h1[^>]*class="[^"]*text-ui[^"]*text-ink-muted[^"]*"[^>]*>How an agent knows when to stop<\/h1>/);
    expect(signedInMulti).not.toMatch(/<h1[^>]*text-display/);

    // Signed-in, single-lesson Topic -> link, count OMITTED
    const signedInSingle = renderToStaticMarkup(
      React.createElement(LessonWorkspaceHeader, {
        ...baseProps,
        isGuest: false,
        lessonPositionInTopic: 1,
        topicLessonCount: 1,
      })
    );
    expect(signedInSingle).toContain('href="/topics/topic-1-1"');
    expect(signedInSingle).toContain('How agents loop');
    expect(signedInSingle).not.toContain('lesson-topic-position');
    expect(signedInSingle).not.toContain('Lesson 1 of 1');

    // Guest, multi-lesson Topic -> plain text (NO link to /topics/...) + "Lesson 1 of 2"
    const guestMulti = renderToStaticMarkup(
      React.createElement(LessonWorkspaceHeader, {
        ...baseProps,
        isGuest: true,
        lessonPositionInTopic: 1,
        topicLessonCount: 2,
      })
    );
    expect(guestMulti).not.toContain('<a ');
    expect(guestMulti).not.toContain('/topics/topic-1-1');
    expect(guestMulti).toContain('data-testid="lesson-topic-name"');
    expect(guestMulti).toContain('How agents loop');
    expect(guestMulti).toContain('Lesson 1 of 2');

    // Issue #96: header replaces progress-bar segments with LessonStepMenu button
    for (const html of [signedInMulti, signedInSingle, guestMulti]) {
      expect(html).toContain('data-testid="step-indicator"');
      expect(html).toContain('aria-expanded="false"');
      expect(html).not.toContain('step-progress-segments');
      expect(html).not.toContain('step-segment-');
      expect(html).not.toContain('Visited');
      expect(html).not.toContain('Upcoming');
      expect(html).not.toContain('<select');
    }
  });

  it('LessonStepContent renders step title as display <h2> with tabIndex=-1, passes hideHeader ONLY to stepSurfaces (never extraSurfaces), and renders Try it markdown cleanly', () => {
    const html = renderToStaticMarkup(
      React.createElement(LessonStepContent, {
        currentBeat: makeSampleBeat(),
        citations: [],
        stepSurfaces: [makePersistedSurface('stage_step_1', 'Authored Step Diagram')],
        extraSurfaces: [makePersistedSurface('stage_extra_1', 'Tutor Extra Diagram')],
        widgetErrors: [],
        faultedSurfaceIds: {},
        namedStepSources: [],
        draftSyncNotice: null,
        onOpenCitation: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );

    expect(html).toMatch(
      /<h2[^>]*tabindex="-1"[^>]*class="[^"]*font-display[^"]*text-display[^"]*"[^>]*data-testid="step-title"[^>]*>An agent is a loop<\/h2>/
    );
    expect(html).toContain('<strong>User Request</strong>');
    expect(html).toContain('stop_reason</code>');
    expect(html).not.toContain('**User Request**');
    expect(html).not.toContain('`stop_reason`');

    expect(capturedSurfaceProps).toEqual([
      { surfaceId: 'stage_step_1', hideHeader: true },
      { surfaceId: 'stage_extra_1', hideHeader: undefined },
    ]);
  });

  it('Issue #99: LessonStepContent renders LessonSourcesStrip with 3 visible widget sources + "2 more from this lesson" toggle, omits toggle when uncited or all cited, and keeps foldedSources optional', () => {
    const lesson111Citations: CitationRecord[] = [
      {
        index: 1,
        chunkId: 'agent-sdk/agent-loop#overview#000',
        docSlug: 'agent-sdk/agent-loop',
        sectionKey: 'agent-sdk/agent-loop#overview',
        docTitle: 'Agent loop',
        headingPath: 'Agent SDK > The Agent Loop',
        citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#overview',
        scopeStatus: 'in_scope',
        excerpt: 'Loop overview',
        sourceStage: 'preload',
      },
      {
        index: 2,
        chunkId: 'platform/handling-stop-reasons#values#000',
        docSlug: 'platform/handling-stop-reasons',
        sectionKey: 'platform/handling-stop-reasons#values',
        docTitle: 'Handling stop reasons',
        headingPath: 'Messages API > Handling stop reasons',
        citationUrl:
          'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#values',
        scopeStatus: 'in_scope',
        excerpt: 'Check stop_reason',
        sourceStage: 'preload',
      },
      {
        index: 3,
        chunkId: 'platform/handle-tool-calls#results#000',
        docSlug: 'platform/handle-tool-calls',
        sectionKey: 'platform/handle-tool-calls#results',
        docTitle: 'Handle tool calls',
        headingPath: 'Messages API > Handle tool calls',
        citationUrl:
          'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls#results',
        scopeStatus: 'in_scope',
        excerpt: 'Match tool_use_id',
        sourceStage: 'preload',
      },
      {
        index: 4,
        chunkId: 'agent-sdk/overview#intro#000',
        docSlug: 'agent-sdk/overview',
        sectionKey: 'agent-sdk/overview#intro',
        docTitle: 'Agent SDK overview',
        headingPath: 'Agent SDK > Overview',
        citationUrl: 'https://code.claude.com/docs/en/agent-sdk/overview#intro',
        scopeStatus: 'in_scope',
        excerpt: 'SDK overview',
        sourceStage: 'preload',
      },
      {
        index: 5,
        chunkId: 'anthropic-research/building-effective-agents#workflows#000',
        docSlug: 'anthropic-research/building-effective-agents',
        sectionKey: 'anthropic-research/building-effective-agents#workflows',
        docTitle: 'Building effective agents',
        headingPath: 'Research > Building effective agents',
        citationUrl: 'https://www.anthropic.com/research/building-effective-agents#workflows',
        scopeStatus: 'in_scope',
        excerpt: 'Simple composable patterns',
        sourceStage: 'preload',
      },
    ];

    const diagramWith3Citations: PersistedSurfaceDTO = {
      ...makePersistedSurface('stage_asset_d1_t1_l1_loop_arch', 'Loop Diagram'),
      state: { citations: [1, 2, 3] },
    };

    const partitioned = partitionStepSources(lesson111Citations, [diagramWith3Citations]);
    expect(partitioned.visibleSources.map((s) => s.docSlug)).toEqual([
      'agent-sdk/agent-loop',
      'platform/handling-stop-reasons',
      'platform/handle-tool-calls',
    ]);
    expect(partitioned.foldedSources.map((s) => s.docSlug)).toEqual([
      'agent-sdk/overview',
      'anthropic-research/building-effective-agents',
    ]);

    // 1. Step 1: 3 visible widget sources + "2 more from this lesson" button (closed by default)
    const step1Html = renderToStaticMarkup(
      React.createElement(LessonStepContent, {
        currentBeat: makeSampleBeat(),
        citations: lesson111Citations,
        stepSurfaces: [diagramWith3Citations],
        extraSurfaces: [],
        widgetErrors: [],
        faultedSurfaceIds: {},
        namedStepSources: partitioned.visibleSources,
        foldedSources: partitioned.foldedSources,
        draftSyncNotice: null,
        onOpenCitation: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );
    expect(step1Html).toContain('data-testid="lesson-sources"');
    expect(step1Html.match(/data-testid="lesson-source-link"/g) ?? []).toHaveLength(3);
    expect(step1Html.match(/popoverTarget="source-card"/gi) ?? []).toHaveLength(3);
    expect(step1Html).toContain('Agent loop');
    expect(step1Html).toContain('Handling stop reasons');
    expect(step1Html).toContain('Handle tool calls');
    expect(step1Html).not.toContain('Agent SDK overview');
    expect(step1Html).not.toContain('Building effective agents');
    expect(step1Html).not.toContain('data-testid="lesson-sources-more-list"');
    expect(step1Html).toMatch(
      /<button[^>]*data-testid="lesson-sources-more-toggle"[^>]*aria-expanded="false"[^>]*>2 more from this lesson<\/button>/
    );

    // 2. Uncited widget fallback: all 5 sources visible, NO toggle button
    const uncited = partitionStepSources(lesson111Citations, [
      makePersistedSurface('stage_uncited', 'Uncited Widget'),
    ]);
    expect(uncited.visibleSources).toHaveLength(5);
    expect(uncited.foldedSources).toHaveLength(0);
    const uncitedHtml = renderToStaticMarkup(
      React.createElement(LessonStepContent, {
        currentBeat: makeSampleBeat(),
        citations: lesson111Citations,
        stepSurfaces: [makePersistedSurface('stage_uncited', 'Uncited Widget')],
        extraSurfaces: [],
        widgetErrors: [],
        faultedSurfaceIds: {},
        namedStepSources: uncited.visibleSources,
        foldedSources: uncited.foldedSources,
        draftSyncNotice: null,
        onOpenCitation: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );
    expect(uncitedHtml.match(/data-testid="lesson-source-link"/g) ?? []).toHaveLength(5);
    expect(uncitedHtml).not.toContain('data-testid="lesson-sources-more-toggle"');

    // 3. Backward compatibility: omitting foldedSources renders visible sources with no toggle
    const omittedFoldedHtml = renderToStaticMarkup(
      React.createElement(LessonStepContent, {
        currentBeat: makeSampleBeat(),
        citations: lesson111Citations.slice(0, 2),
        stepSurfaces: [diagramWith3Citations],
        extraSurfaces: [],
        widgetErrors: [],
        faultedSurfaceIds: {},
        namedStepSources: lesson111Citations.slice(0, 2),
        draftSyncNotice: null,
        onOpenCitation: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );
    expect(omittedFoldedHtml.match(/data-testid="lesson-source-link"/g) ?? []).toHaveLength(2);
    expect(omittedFoldedHtml).not.toContain('data-testid="lesson-sources-more-toggle"');
  });

  it('LessonPersistentBottomBar renders step nav, quiz nav (with no inline nav inside LessonQuizPanel), mobile Ask the Tutor, and inline progressError alerts', () => {
    const qMeta: LessonQuizQuestionMetaDTO[] = [
      {
        questionIndex: 0,
        assetId: 'q1',
        surfaceId: 'inline_q1',
        coversBeatId: 'beat_1',
        coversBeatIndex: 0,
        coversStepTitle: 'An agent is a loop',
      },
      {
        questionIndex: 1,
        assetId: 'q2',
        surfaceId: 'inline_q2',
        coversBeatId: 'beat_2',
        coversBeatIndex: 1,
        coversStepTitle: 'Stop reasons',
      },
    ];
    const q1Graded = makeQuizSurface('q1', 'Check `stop_reason`?', {
      isCorrect: true,
      rationale: 'Because `stop_reason` is authoritative.',
    });
    const q2Graded = makeQuizSurface('q2', 'Check `tool_use_id`?', {
      isCorrect: false,
      rationale: 'Match `tool_use_id` on every **tool_result**.',
    });

    // 1. Step mode with error -> persistent bar contains step-navigation, Back, Next step, mobile Ask the Tutor, and role="alert" error
    const stepBarHtml = renderToStaticMarkup(
      React.createElement(LessonPersistentBottomBar, {
        lessonView: 'step',
        quizQuestions: qMeta,
        quizQuestionIndex: 0,
        surfaces: [],
        currentBeatIndex: 1,
        totalBeats: 4,
        progressBusy: false,
        progressError: "We couldn't change the step. Try again.",
        onOpenTutorSheet: () => {},
        onGoToStep: () => {},
        onAdvanceStep: () => {},
        onStartQuiz: () => {},
        onSelectQuizQuestion: () => {},
        onCompleteLesson: () => {},
      })
    );
    expect(stepBarHtml).toContain('data-testid="lesson-bottom-bar"');
    expect(stepBarHtml).toContain('shrink-0 border-t border-line');
    expect(stepBarHtml).toContain('data-testid="step-navigation"');
    expect(stepBarHtml).toContain('data-testid="step-back-button"');
    expect(stepBarHtml).toContain('data-testid="step-next-button"');
    expect(stepBarHtml).toContain('data-testid="open-tutor-sheet-button"');
    expect(stepBarHtml).toContain('lg:hidden');
    expect(stepBarHtml).toContain('role="alert"');
    expect(stepBarHtml).toContain("We couldn&#x27;t change the step. Try again.");

    // 2. Quiz panel body has focusable display <h2> and NO inline quiz-navigation
    const quizBodyHtml = renderToStaticMarkup(
      React.createElement(LessonQuizPanel, {
        quizQuestions: qMeta,
        questionIndex: 0,
        surfaces: [q1Graded, q2Graded],
        retakeEpoch: 0,
        busy: false,
        widgetErrors: [],
        faultedSurfaceIds: {},
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );
    expect(quizBodyHtml).toMatch(/<h2[^>]*tabindex="-1"[^>]*data-testid="quiz-heading"[^>]*>Quiz<\/h2>/);
    expect(quizBodyHtml).not.toContain('data-testid="quiz-navigation"');

    // 3. Quiz mode persistent bar holds quiz-navigation, Back to Step N, Ask the Tutor, Next question
    const quizBarQ1Html = renderToStaticMarkup(
      React.createElement(LessonPersistentBottomBar, {
        lessonView: 'quiz',
        quizQuestions: qMeta,
        quizQuestionIndex: 0,
        surfaces: [q1Graded, q2Graded],
        currentBeatIndex: 3,
        totalBeats: 4,
        progressBusy: false,
        progressError: null,
        onOpenTutorSheet: () => {},
        onGoToStep: () => {},
        onAdvanceStep: () => {},
        onStartQuiz: () => {},
        onSelectQuizQuestion: () => {},
        onCompleteLesson: () => {},
      })
    );
    expect(quizBarQ1Html).toContain('data-testid="quiz-navigation"');
    expect(quizBarQ1Html).toContain('data-testid="quiz-back-to-step-button"');
    expect(quizBarQ1Html).toContain('data-testid="quiz-next-button"');
    expect(quizBarQ1Html).toContain('data-testid="open-tutor-sheet-button"');

    // Last graded question -> Previous question + Finish quiz
    const quizBarQ2Html = renderToStaticMarkup(
      React.createElement(LessonPersistentBottomBar, {
        lessonView: 'quiz',
        quizQuestions: qMeta,
        quizQuestionIndex: 1,
        surfaces: [q1Graded, q2Graded],
        currentBeatIndex: 3,
        totalBeats: 4,
        progressBusy: false,
        progressError: null,
        onOpenTutorSheet: () => {},
        onGoToStep: () => {},
        onAdvanceStep: () => {},
        onStartQuiz: () => {},
        onSelectQuizQuestion: () => {},
        onCompleteLesson: () => {},
      })
    );
    expect(quizBarQ2Html).toContain('data-testid="quiz-prev-button"');
    expect(quizBarQ2Html).toContain('data-testid="quiz-finish-button"');

    // 4. Complete mode bar hides on desktop when no error, stays visible on mobile for Ask the Tutor
    const completeBarHtml = renderToStaticMarkup(
      React.createElement(LessonPersistentBottomBar, {
        lessonView: 'complete',
        quizQuestions: qMeta,
        quizQuestionIndex: 1,
        surfaces: [q1Graded, q2Graded],
        currentBeatIndex: 3,
        totalBeats: 4,
        progressBusy: false,
        progressError: null,
        onOpenTutorSheet: () => {},
        onGoToStep: () => {},
        onAdvanceStep: () => {},
        onStartQuiz: () => {},
        onSelectQuizQuestion: () => {},
        onCompleteLesson: () => {},
      })
    );
    expect(completeBarHtml).toContain('lg:hidden');
    expect(completeBarHtml).toContain('data-testid="open-tutor-sheet-button"');
  });

  it('LessonEndScreen places score and single primary CTA ABOVE the 3-question review for signed-in (Next lesson + title beside it, Topic test) and guests (Create a free account + reason beside it)', () => {
    const q1 = makeQuizSurface('end_q1', 'What does `max_tokens` mean?', {
      isCorrect: true,
      rationale: 'It means output was cut off.',
    });
    const q2 = makeQuizSurface('end_q2', 'How should `tool_result` match **parallel** calls?', {
      isCorrect: false,
      rationale: 'Include `tool_use_id` for **every** tool call.',
    });
    const q3 = makeQuizSurface('end_q3', 'Who decides when to stop?', {
      isCorrect: true,
      rationale: 'Claude decides via `stop_reason`.',
    });
    const questions: LessonQuizQuestionMetaDTO[] = [
      {
        questionIndex: 0,
        assetId: 'end_q1',
        surfaceId: q1.surfaceId,
        coversBeatId: 'b1',
        coversBeatIndex: 0,
        coversStepTitle: 'Step one',
      },
      {
        questionIndex: 1,
        assetId: 'end_q2',
        surfaceId: q2.surfaceId,
        coversBeatId: 'b2',
        coversBeatIndex: 1,
        coversStepTitle: 'Step two',
      },
      {
        questionIndex: 2,
        assetId: 'end_q3',
        surfaceId: q3.surfaceId,
        coversBeatId: 'b3',
        coversBeatIndex: 2,
        coversStepTitle: 'Step three',
      },
    ];

    // 1. Signed-in with next_lesson
    const signedInNextHtml = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions: questions,
        surfaces: [q1, q2, q3],
        nextStep: {
          kind: 'next_lesson',
          href: '/lessons/topic-1-1-lesson-2',
          label: 'Next lesson: Debugging a stuck agent loop',
          title: 'Debugging a stuck agent loop',
          lessonId: 'topic-1-1-lesson-2',
        },
        busy: false,
        isGuest: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(signedInNextHtml.indexOf('data-testid="lesson-quiz-score"')).toBeLessThan(
      signedInNextHtml.indexOf('data-testid="lesson-end-next-cta"')
    );
    expect(signedInNextHtml.indexOf('data-testid="lesson-end-next-cta"')).toBeLessThan(
      signedInNextHtml.indexOf('data-testid="lesson-end-quiz-review"')
    );
    expect((signedInNextHtml.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [])).toHaveLength(1);
    expect(signedInNextHtml).toMatch(
      /data-testid="lesson-end-next-cta"[^>]*><span>Next lesson<\/span>/
    );
    expect(signedInNextHtml).toContain('data-testid="lesson-end-next-title"');
    expect(signedInNextHtml).toContain('Debugging a stuck agent loop');
    expect(signedInNextHtml).toContain('Take the quiz again');
    expect(signedInNextHtml).not.toContain('data-testid="lesson-end-guest-note"');
    // Inline markdown rendered cleanly with zero raw backticks or **
    const plainNext = stripHtml(signedInNextHtml);
    expect(plainNext).not.toContain('`');
    expect(plainNext).not.toContain('**');

    // 2. Signed-in with topic_test
    const signedInTestHtml = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions: questions,
        surfaces: [q1, q2, q3],
        nextStep: {
          kind: 'topic_test',
          href: '/topics/topic-1-1/tests/tt-1-1-end',
          label: 'Take the topic test',
          title: 'Topic test: How agents loop',
          formId: 'tt-1-1-end',
        },
        busy: false,
        isGuest: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(signedInTestHtml).toMatch(
      /data-testid="lesson-end-next-cta"[^>]*><span>Take the topic test<\/span>/
    );
    expect(signedInTestHtml).toContain('Topic test: How agents loop');
    expect((signedInTestHtml.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [])).toHaveLength(1);

    // 3. Guest end screen: "Create a free account" + reason beside it ABOVE the review list
    const guestEndHtml = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions: questions,
        surfaces: [q1, q2, q3],
        nextStep: {
          kind: 'next_lesson',
          href: '/lessons/topic-1-1-lesson-2',
          label: 'Next lesson',
          title: 'Debugging a stuck agent loop',
          lessonId: 'topic-1-1-lesson-2',
        },
        busy: false,
        isGuest: true,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(guestEndHtml.indexOf('data-testid="lesson-end-next-cta"')).toBeLessThan(
      guestEndHtml.indexOf('data-testid="lesson-end-quiz-review"')
    );
    expect(guestEndHtml.indexOf('data-testid="lesson-end-guest-note"')).toBeLessThan(
      guestEndHtml.indexOf('data-testid="lesson-end-quiz-review"')
    );
    expect(guestEndHtml).toContain('href="/sign-up?returnTo=%2Flessons%2Ftopic-1-1-lesson-2"');
    expect(guestEndHtml).toMatch(
      /data-testid="lesson-end-next-cta"[^>]*><span>Create a free account<\/span>/
    );
    expect(guestEndHtml).toContain('Save your progress and continue to the next lesson.');
    expect((guestEndHtml.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [])).toHaveLength(1);
  });
});
