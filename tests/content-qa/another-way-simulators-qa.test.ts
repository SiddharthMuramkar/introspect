import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadContentRelease } from '@/lib/content/loader';
import { runDraftPrQaOnLoadedRelease } from '@/lib/content/qa/validator';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

async function loadMilestoneWithSimulators(
  beatIndex: number,
  simulators: Array<'hook_lifecycle' | 'agentic_loop'>
) {
  const loaded = await loadContentRelease({ dir: MILESTONE_1_DIR });
  const targetBeat = loaded.lessons[0].lesson.teaching_beats[beatIndex];
  targetBeat.another_way_simulators = simulators;
  return loaded;
}

describe('Draft PR QA check for another_way_simulators (#167)', () => {
  it('hard-blocks when a Step lists a simulator that it already shows', async () => {
    // Beat 0 of Milestone 1 shows asset_ex1_hook_lifecycle_sim (hook_lifecycle).
    const loaded = await loadMilestoneWithSimulators(0, ['hook_lifecycle']);
    const report = runDraftPrQaOnLoadedRelease(loaded);

    expect(report.ok).toBe(false);
    expect(report.blockers).toContainEqual(
      expect.objectContaining({
        code: 'INVALID_ANOTHER_WAY_SIMULATOR',
        severity: 'blocker',
        category: 'structural_integrity',
        message: expect.stringContaining('already shows'),
      })
    );
  });

  it('hard-blocks when a Step lists a simulator that no Lesson in the release has', async () => {
    // Milestone 1 has only hook_lifecycle, not agentic_loop.
    const loaded = await loadMilestoneWithSimulators(1, ['agentic_loop']);
    const report = runDraftPrQaOnLoadedRelease(loaded);

    expect(report.ok).toBe(false);
    expect(report.blockers).toContainEqual(
      expect.objectContaining({
        code: 'INVALID_ANOTHER_WAY_SIMULATOR',
        severity: 'blocker',
        category: 'structural_integrity',
        message: expect.stringContaining('agentic_loop'),
      })
    );
  });

  it('passes when a Step lists a simulator from the release that it does not already show', async () => {
    // Beat 2 (beat_3_pre_tool_denial) shows a ConceptCheck, while Beat 0 provides hook_lifecycle in the release.
    const loaded = await loadMilestoneWithSimulators(2, ['hook_lifecycle']);
    const report = runDraftPrQaOnLoadedRelease(loaded);

    expect(report.ok, `Unexpected blockers: ${JSON.stringify(report.blockers)}`).toBe(true);
    expect(
      report.blockers.filter((b) => b.code === 'INVALID_ANOTHER_WAY_SIMULATOR')
    ).toEqual([]);
  });
});
