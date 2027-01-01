import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findSimulatorListProblems,
  loadActiveReleaseSimulatorAssets,
  loadReleaseSimulatorAssets,
  openableSimulators,
  readAllowedSimulatorsForBeat,
  resolveLiveSimulatorReleaseId,
  simulatorForStep,
  type SimulatorStep,
} from '@/lib/ai/another-way-simulators';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { LessonDocument, WidgetAssetDocument } from '@/lib/content/schemas';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { compileAuthoredWidgetAsset } from '@/lib/lesson/step-widgets';
import {
  loadPublicCourse,
  loadPublicCourses,
  type LoadedPublicCourseInputs,
} from '../helpers/new-view-inputs';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

let lessons: LessonDocument[];
let assets: WidgetAssetDocument[];
let allCourses: LoadedPublicCourseInputs[];
beforeAll(async () => {
  [{ lessons, assets }, allCourses] = await Promise.all([
    loadPublicCourse(),
    loadPublicCourses(),
  ]);
});

/** A made-up list. The real one is content, and it is judged in its own step of #167. */
const step = (change: Partial<SimulatorStep> = {}): SimulatorStep => ({
  assetIds: ['asset_d1_t1_l1_loop_arch'],
  allowed: ['agentic_loop'],
  ...change,
});

describe('Which simulator may open on a Step (#167)', () => {
  it('opens a listed simulator with the title and the case from its own Lesson', () => {
    const found = simulatorForStep('agentic_loop', step(), assets);
    if (!found.ok) throw new Error(found.reason);
    const own = assets.find((asset) => asset.asset_id === 'asset_d1_t1_l2_loop_sim')!;
    expect(found.asset).toEqual(own);

    const opened = compileAuthoredWidgetAsset({
      asset: { ...found.asset, asset_id: 'another_way_1' },
      sessionId: 'sess_1',
      citationIndices: [],
    });
    expect(opened.surfaceId).toBe('stage_another_way_1');
    expect(opened.title).toBe(own.title);
    expect(JSON.stringify(opened.createSurfaceMessage)).toContain(
      JSON.stringify((own as { scenario_summary: string }).scenario_summary).slice(1, -1)
    );
  });

  it('refuses every simulator that the Step does not list, also when the Learner asks for it', () => {
    for (const asked of [
      'hook_lifecycle',
      'tool_choice_router',
      'context_compaction',
      'validation_retry',
      'invoice_totals',
    ]) {
      const found = simulatorForStep(asked, step(), assets);
      expect(found.ok, asked).toBe(false);
      if (!found.ok) expect(found.reason).toMatch(/another kind of view/);
    }
    expect(simulatorForStep('agentic_loop', step({ allowed: undefined }), assets).ok).toBe(false);
    expect(simulatorForStep('agentic_loop', step({ allowed: [] }), assets).ok).toBe(false);
  });

  it('refuses a listed simulator that the Step itself shows, or that was already opened there', () => {
    const own = step({ assetIds: ['asset_d1_t1_l2_loop_sim'] });
    expect(simulatorForStep('agentic_loop', own, assets).ok).toBe(false);
    const second = step({ opened: ['agentic_loop'] });
    expect(simulatorForStep('agentic_loop', second, assets).ok).toBe(false);
  });

  it('refuses when no Lesson has the simulator', () => {
    const without = assets.filter((asset) => asset.asset_id !== 'asset_d1_t1_l2_loop_sim');
    expect(simulatorForStep('agentic_loop', step(), without).ok).toBe(false);
  });

  it('offers the Tutor only what may open, so the tool can be left out when that is nothing', () => {
    const allowed: SimulatorStep['allowed'] = ['agentic_loop', 'hook_lifecycle'];
    expect(openableSimulators(step({ allowed }), assets).map((a) => a.archetype)).toEqual(allowed);
    expect(
      openableSimulators(step({ allowed, opened: ['agentic_loop'] }), assets).map((a) => a.archetype)
    ).toEqual(['hook_lifecycle']);
    expect(openableSimulators(step({ allowed: undefined }), assets)).toEqual([]);
  });

  it('finds no Step in any registered Course that could open a simulator without a list or has simulator list problems', () => {
    expect(allCourses.length).toBeGreaterThan(0);
    for (const { course, lessons: courseLessons, assets: courseAssets } of allCourses) {
      expect(courseLessons, `${course.examCode} lesson count`).toHaveLength(
        course.expectedLessonCount + course.expectedSharedLessonCount
      );
      for (const lesson of courseLessons) {
        expect(
          findSimulatorListProblems(lesson.teaching_beats, courseAssets),
          `${course.examCode}:${lesson.lesson_id} simulator list problems`
        ).toEqual([]);
        for (const beat of lesson.teaching_beats) {
          expect(
            openableSimulators({ assetIds: beat.asset_ids }, courseAssets),
            `${course.examCode}:${lesson.lesson_id}:${beat.beat_id}`
          ).toEqual([]);
        }
      }
    }
  });

  it('tells the publisher about a listed simulator that the Step already shows, or that is missing', () => {
    const lesson = lessons.find((l) => l.lesson_id === 'topic-1-1-lesson-2')!;
    const beats = lesson.teaching_beats.map((beat) => ({
      beat_id: beat.beat_id,
      asset_ids: beat.asset_ids,
      another_way_simulators: undefined as string[] | undefined,
    }));
    const shows = beats.find((beat) => beat.asset_ids.includes('asset_d1_t1_l2_loop_sim'))!;
    const other = beats.find((beat) => !beat.asset_ids.includes('asset_d1_t1_l2_loop_sim'))!;
    other.another_way_simulators = ['agentic_loop'];
    expect(findSimulatorListProblems(beats, assets)).toEqual([]);

    shows.another_way_simulators = ['agentic_loop'];
    expect(findSimulatorListProblems(beats, assets)).toEqual([
      { beatId: shows.beat_id, message: expect.stringContaining('already shows') },
    ]);
    shows.another_way_simulators = undefined;
    const without = assets.filter((asset) => asset.widget_kind !== 'simulation_lab');
    expect(findSimulatorListProblems(beats, without)).toEqual([
      { beatId: other.beat_id, message: expect.stringContaining('No Lesson has') },
    ]);
  });

  it('reads per-Step another_way_simulators from a lesson blueprint with beatId/beatIndex fallback, filtering, and deduplication', () => {
    const blueprint = {
      teaching_beats: [
        {
          beat_id: 'beat_1',
          another_way_simulators: [
            'agentic_loop',
            'hook_lifecycle',
            'agentic_loop',
            'bogus_simulator',
            123,
          ],
        },
        {
          beat_id: 'beat_2',
          another_way_simulators: ['validation_retry'],
        },
      ],
    };

    expect(readAllowedSimulatorsForBeat(blueprint, 'beat_1', 1)).toEqual([
      'agentic_loop',
      'hook_lifecycle',
    ]);
    expect(readAllowedSimulatorsForBeat(blueprint, undefined, 1)).toEqual(['validation_retry']);
    expect(readAllowedSimulatorsForBeat(blueprint, 'unknown_beat', 0)).toEqual([
      'agentic_loop',
      'hook_lifecycle',
    ]);
    expect(readAllowedSimulatorsForBeat({}, 'beat_1', 0)).toEqual([]);
  });

  it('loads release simulator assets from DB rows (both parsed JSONB objects and JSON strings) while ignoring invalid rows', async () => {
    const loopSim = assets.find((a) => a.asset_id === 'asset_d1_t1_l2_loop_sim')!;
    const hookSim = assets.find((a) => a.asset_id === 'asset_d1_t3_l3_ex1_hook_lab')!;
    const fakePool = {
      query: async () => ({
        rows: [
          { asset_json: loopSim },
          { asset_json: JSON.stringify(hookSim) },
          { asset_json: '{bad json' },
          { asset_json: { widget_kind: 'architecture_diagram', title: 'Not a sim' } },
        ],
      }),
    };
    const loaded = await loadReleaseSimulatorAssets(
      fakePool as unknown as Parameters<typeof loadReleaseSimulatorAssets>[0],
      'rel_test'
    );
    expect(loaded.map((a) => a.archetype)).toEqual(['agentic_loop', 'hook_lifecycle']);
  });

  it('resolveLiveSimulatorReleaseId prefers activeReleaseId over pinnedReleaseId (#212)', () => {
    expect(
      resolveLiveSimulatorReleaseId({
        activeReleaseId: 'rel_live_v2',
        pinnedReleaseId: 'rel_pinned_v1',
      })
    ).toBe('rel_live_v2');
    expect(
      resolveLiveSimulatorReleaseId({
        activeReleaseId: '   ',
        pinnedReleaseId: 'rel_pinned_v1',
      })
    ).toBe('rel_pinned_v1');
    expect(resolveLiveSimulatorReleaseId({ activeReleaseId: null, pinnedReleaseId: null })).toBeNull();
  });

  it('applies examCode, requireLiveRelease, and non-mutating sanitizeNonHome in loadReleaseSimulatorAssets (#212)', async () => {
    const loopSim = structuredClone(
      assets.find((a) => a.asset_id === 'asset_d1_t1_l2_loop_sim')!
    ) as Extract<WidgetAssetDocument, { widget_kind: 'simulation_lab' }>;
    loopSim.title = 'Loop Lab (Exam objective 1.1)';
    loopSim.scenario_summary =
      'Exam objective 1.1 trap: branch on stop_reason cleanly — Exam objectives 4.3 & 4.4.';

    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const fakePool = {
      query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        if (sql.includes('FROM active_release')) {
          return {
            rows: [
              {
                singleton_id: 90,
                exam_id: 'demo-f',
                content_release_id: 'rel_demo_live',
                pinecone_namespace: 'ns_demo_live',
                live_since: null,
                exam_guide_version: '1.0',
              },
            ],
          };
        }
        return { rows: [{ asset_json: loopSim }] };
      },
    };

    const sanitized = await loadReleaseSimulatorAssets(
      fakePool as unknown as Parameters<typeof loadReleaseSimulatorAssets>[0],
      'rel_demo_live',
      { examCode: 'DEMO-F', requireLiveRelease: true, sanitizeNonHome: true }
    );
    expect(calls.some((c) => c.sql.includes('FROM active_release'))).toBe(true);
    const assetCall = calls.find((c) => c.sql.includes('FROM lesson_assets'));
    expect(assetCall?.sql).toContain('INNER JOIN content_releases cr');
    expect(assetCall?.sql).toContain('cr.exam_id = $2');
    expect(assetCall?.params).toEqual(['rel_demo_live', 'demo-f']);
    expect(sanitized).toHaveLength(1);
    expect(sanitized[0].title).toBe('Loop Lab');
    expect(sanitized[0].scenario_summary).not.toMatch(/Exam\s+objectives?/i);
    expect(sanitized[0].scenario_summary).toContain('Branch on stop_reason cleanly.');
    // Original object untouched
    expect(loopSim.title).toContain('Exam objective 1.1');
    expect(loopSim.scenario_summary).toContain('Exam objective 1.1 trap:');

    // Non-live release is rejected via exam-visibility without querying lesson_assets
    calls.length = 0;
    const superseded = await loadReleaseSimulatorAssets(
      fakePool as unknown as Parameters<typeof loadReleaseSimulatorAssets>[0],
      'rel_demo_superseded',
      { examCode: 'DEMO-F', requireLiveRelease: true, sanitizeNonHome: true }
    );
    expect(superseded).toEqual([]);
    expect(calls.some((c) => c.sql.includes('FROM lesson_assets'))).toBe(false);
  });
});

describe('Release-scoped live simulator borrowing (real Postgres, #212)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('sim_borrowing_live');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });

    // Publish two ccar-f releases: v1 (superseded) and v2 (active live release)
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-sim-ccarf-v1',
      namespace: 'ns-sim-ccarf-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-sim-ccarf-v2',
      namespace: 'ns-sim-ccarf-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-sim-ccarf-v2',
      namespace: 'ns-sim-ccarf-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Distinguish v1 vs v2 simulator titles in DB so we prove live v2 is borrowed, not pinned v1
    await dbQuery(
      `UPDATE lesson_assets
          SET asset_json = jsonb_set(asset_json, '{title}', '"Superseded V1 Hook Lab"'::jsonb)
        WHERE content_release_id = 'rel-sim-ccarf-v1'
          AND widget_kind = 'simulation_lab'`
    );
    await dbQuery(
      `UPDATE lesson_assets
          SET asset_json = jsonb_set(asset_json, '{title}', '"Live V2 Hook Lab"'::jsonb)
        WHERE content_release_id = 'rel-sim-ccarf-v2'
          AND widget_kind = 'simulation_lab'`
    );

    // Seed an active live demo-f release containing a borrowed simulator with Exam objective text
    const ccarfSimRow = await dbQuery<{ asset_json: Record<string, unknown> }>(
      `SELECT asset_json
         FROM lesson_assets
        WHERE content_release_id = 'rel-sim-ccarf-v2'
          AND widget_kind = 'simulation_lab'
        LIMIT 1`
    );
    const demoSimAsset = {
      ...structuredClone(ccarfSimRow.rows[0].asset_json),
      asset_id: 'demof_sim_loop_live',
      lesson_id: 'demof-lesson-1',
      title: 'Demo Live Hook Lab (Exam objective 1.5)',
      scenario_summary:
        'Exam objective 1.5 trap: enforce refund caps before execution (Exam objectives 1.4 & 1.5).',
    };

    await dbQuery(
      `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES ('rel-sim-demof-v1', 'demo-f', 'hash_demof_sim_v1', 'v1.0', 'published', '{}'::jsonb, 'test')`
    );
    await dbQuery(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES ('rel-sim-demof-v1', 'ns-sim-demof-v1', '2026-12-30')`
    );
    await dbQuery(
      `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
       VALUES ('rel-sim-demof-v1', 'course-demo-f', 'Demo Course', 'DEMO-F', '1.0')`
    );
    await dbQuery(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ('rel-sim-demof-v1', 'demof-d1', 'course-demo-f', 'Demo Domain 1', 100, 1)`
    );
    await dbQuery(
      `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
       VALUES ('rel-sim-demof-v1', 'demof-t1', 'demof-d1', 'Demo Topic 1', 1)`
    );
    await dbQuery(
      `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, blueprint_json, content_sha256)
       VALUES ('rel-sim-demof-v1', 'demof-lesson-1', 'demof-t1', 'Demo Lesson 1', 'demof-lesson-1', 1, '{}'::jsonb, 'sha_demof_l1')`
    );
    await dbQuery(
      `INSERT INTO lesson_assets (content_release_id, asset_id, lesson_id, widget_kind, title, asset_json, content_sha256, display_order)
       VALUES ('rel-sim-demof-v1', 'demof_sim_loop_live', 'demof-lesson-1', 'simulation_lab', $1, $2::jsonb, 'sha_demof_sim', 1)`,
      [demoSimAsset.title, JSON.stringify(demoSimAsset)]
    );
    await dbQuery(
      `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, activated_by, live_since)
       VALUES (5, 'demo-f', 'rel-sim-demof-v1', 'ns-sim-demof-v1', 'test', now())`
    );
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  it('borrows strictly from the active live release for the active exam and strips Exam objective text outside Home Course without mutating DB rows', async () => {
    const pool = await getDbPool();

    // 1. Superseded pinned ccar-f release is rejected when requireLiveRelease: true
    expect(
      await loadReleaseSimulatorAssets(pool, 'rel-sim-ccarf-v1', {
        examCode: 'ccar-f',
        requireLiveRelease: true,
      })
    ).toEqual([]);

    // 2. Cross-exam release mismatch is rejected
    expect(
      await loadReleaseSimulatorAssets(pool, 'rel-sim-ccarf-v2', {
        examCode: 'demo-f',
        requireLiveRelease: true,
      })
    ).toEqual([]);

    // 3. loadActiveReleaseSimulatorAssets resolves strictly to ccar-f's active live v2 release
    const liveCcarF = await loadActiveReleaseSimulatorAssets(pool, { examCode: 'ccar-f' });
    expect(liveCcarF.length).toBeGreaterThan(0);
    expect(liveCcarF.every((a) => a.title === 'Live V2 Hook Lab')).toBe(true);
    expect(liveCcarF.some((a) => a.asset_id === 'demof_sim_loop_live')).toBe(false);

    // 4. loadActiveReleaseSimulatorAssets for demo-f with sanitizeNonHome strips all Exam objective forms in memory only
    const liveDemoF = await loadActiveReleaseSimulatorAssets(pool, {
      examCode: 'demo-f',
      sanitizeNonHome: true,
    });
    expect(liveDemoF).toHaveLength(1);
    expect(liveDemoF[0].asset_id).toBe('demof_sim_loop_live');
    expect(liveDemoF[0].title).toBe('Demo Live Hook Lab');
    expect(liveDemoF[0].scenario_summary).not.toMatch(/Exam\s+objectives?/i);
    expect(liveDemoF[0].scenario_summary).toContain('Enforce refund caps before execution.');

    // 5. Persisted DB row in lesson_assets remains 100% untouched
    const persisted = await dbQuery<{ asset_json: { title: string; scenario_summary: string } }>(
      `SELECT asset_json FROM lesson_assets WHERE content_release_id = 'rel-sim-demof-v1' AND asset_id = 'demof_sim_loop_live'`
    );
    expect(persisted.rows[0].asset_json.title).toContain('Exam objective 1.5');
    expect(persisted.rows[0].asset_json.scenario_summary).toContain('Exam objective 1.5 trap:');
  });
});
