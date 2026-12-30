import { beforeAll, describe, expect, it } from 'vitest';
import {
  findSimulatorListProblems,
  loadReleaseSimulatorAssets,
  openableSimulators,
  readAllowedSimulatorsForBeat,
  simulatorForStep,
  type SimulatorStep,
} from '@/lib/ai/another-way-simulators';
import type { LessonDocument, WidgetAssetDocument } from '@/lib/content/schemas';
import { compileAuthoredWidgetAsset } from '@/lib/lesson/step-widgets';
import {
  loadPublicCourse,
  loadPublicCourses,
  type LoadedPublicCourseInputs,
} from '../helpers/new-view-inputs';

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
        course.expectedLessonCount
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
});
