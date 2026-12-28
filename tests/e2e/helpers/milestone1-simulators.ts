import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import type { SimulationArchetype } from '@/lib/contracts';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

/**
 * Copies `content/fixtures/milestone-1` into a temp directory with explicit per-Step
 * `another_way_simulators` allowlists (and optional `agentic_loop` authored asset) so E2E
 * specs exercise the real #167 simulator allowlist without mutating checked-in fixtures.
 */
export async function createMilestone1WithSimulators(options: {
  beatSimulators: Record<string, SimulationArchetype[]>;
  includeAgenticLoopAsset?: boolean;
  cleanHookLabSummary?: boolean;
}): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-m1-sim-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });

  const lessonPath = path.join(dir, 'lessons/topic-1-3-lesson-3.yaml');
  const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
    lesson_id: string;
    widget_asset_ids: string[];
    teaching_beats: Array<Record<string, unknown>>;
  };

  if (options.includeAgenticLoopAsset) {
    const assetSrc = path.join(
      PUBLIC_CONTENT_DIR,
      'assets/domain-1/asset_d1_t1_l2_loop_sim.yaml'
    );
    const assetDoc = parseYaml(await fs.readFile(assetSrc, 'utf8')) as Record<string, unknown>;
    assetDoc.lesson_id = lesson.lesson_id;
    // milestone-1/syllabus.yaml defines task statements 1.4 and 1.5
    assetDoc.task_statement_ids = ['1.4'];
    await fs.writeFile(
      path.join(dir, 'assets/asset_d1_t1_l2_loop_sim.yaml'),
      stringifyYaml(assetDoc),
      'utf8'
    );
    if (!lesson.widget_asset_ids.includes('asset_d1_t1_l2_loop_sim')) {
      lesson.widget_asset_ids.push('asset_d1_t1_l2_loop_sim');
    }
    const manifestPath = path.join(dir, 'release-manifest.yaml');
    const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
      widget_assets: string[];
    };
    if (!manifest.widget_assets.includes('assets/asset_d1_t1_l2_loop_sim.yaml')) {
      manifest.widget_assets.push('assets/asset_d1_t1_l2_loop_sim.yaml');
    }
    await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');
  }

  if (options.cleanHookLabSummary) {
    const publicHookAsset = parseYaml(
      await fs.readFile(
        path.join(PUBLIC_CONTENT_DIR, 'assets/domain-1/asset_d1_t3_l3_ex1_hook_lab.yaml'),
        'utf8'
      )
    ) as Record<string, unknown>;
    const hookAssetPath = path.join(dir, 'assets/asset_ex1_hook_lifecycle_sim.yaml');
    const hookAsset = parseYaml(await fs.readFile(hookAssetPath, 'utf8')) as Record<string, unknown>;
    if (typeof publicHookAsset.scenario_summary === 'string') {
      hookAsset.scenario_summary = publicHookAsset.scenario_summary;
    }
    await fs.writeFile(hookAssetPath, stringifyYaml(hookAsset), 'utf8');
  }

  const matchedBeats = new Set<string>();
  for (const beat of lesson.teaching_beats) {
    const beatId = typeof beat.beat_id === 'string' ? beat.beat_id : '';
    const allowed = options.beatSimulators[beatId];
    if (allowed && allowed.length > 0) {
      beat.another_way_simulators = allowed;
      matchedBeats.add(beatId);
    }
  }
  for (const beatId of Object.keys(options.beatSimulators)) {
    if (!matchedBeats.has(beatId)) {
      throw new Error(`Unknown beat_id "${beatId}" in createMilestone1WithSimulators`);
    }
  }
  await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const targetBundle = loaded.lessons.find((b) => b.lesson.lesson_id === lesson.lesson_id)!;
  const nextSha = computeLessonBundleSha256(
    targetBundle.lesson as unknown as Record<string, unknown>,
    targetBundle.assets.map((a) => a.asset)
  );

  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    approvals: Array<Record<string, unknown>>;
  };
  for (const entry of approvals.approvals) {
    if (entry.target_type === 'lesson' && entry.target_id === lesson.lesson_id) {
      entry.content_sha256 = nextSha;
    }
  }
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}
