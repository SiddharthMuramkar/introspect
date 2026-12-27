import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  WIDGET_HEIGHTS_BASELINE_REL_PATH,
  WIDGET_MAX_DEFAULT_HEIGHT_PX,
  checkWidgetHeightsAgainstBase,
  evaluateWidgetHeights,
  type WidgetHeightsBaseline,
  type WidgetHeightsMeasured,
} from '@/lib/widget-heights/check';

function makeBaseline(
  entries1512: Record<string, number>,
  entries1728: Record<string, number> = entries1512,
  maxDefaultHeightPx = WIDGET_MAX_DEFAULT_HEIGHT_PX
): WidgetHeightsBaseline {
  return {
    schemaVersion: 1,
    maxDefaultHeightPx,
    viewports: {
      '1512x850': entries1512,
      '1728x990': entries1728,
    },
  };
}

function makeMeasured(
  entries1512: Record<string, number>,
  entries1728: Record<string, number> = entries1512
): WidgetHeightsMeasured {
  return {
    '1512x850': entries1512,
    '1728x990': entries1728,
  };
}

describe('Ticket #142 Part 7: CI widget opening-height check', () => {
  it('fails for a new widget of 1,141 px and passes at 1,140 px', () => {
    const base = makeBaseline({ 'topic-1-1-lesson-1/beat_1/asset_a': 720 });
    const head = makeBaseline({ 'topic-1-1-lesson-1/beat_1/asset_a': 720 });

    const passRes = evaluateWidgetHeights({
      measured: makeMeasured({
        'topic-1-1-lesson-1/beat_1/asset_a': 720,
        'topic-1-1-lesson-1/beat_2/asset_new': 1140,
      }),
      baseBaseline: base,
      headBaseline: head,
    });
    expect(passRes.ok).toBe(true);
    expect(passRes.violations).toEqual([]);

    const failRes = evaluateWidgetHeights({
      measured: makeMeasured({
        'topic-1-1-lesson-1/beat_1/asset_a': 720,
        'topic-1-1-lesson-1/beat_2/asset_new': 1141,
      }),
      baseBaseline: base,
      headBaseline: head,
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.violations.some((v) => v.includes('asset_new') && v.includes('1141'))).toBe(
      true
    );
  });

  it('fails for a widget above its saved height EVEN IF the PR raises that saved height, and fails if a PR adds a saved height', () => {
    const base = makeBaseline({
      'topic-1-3-lesson-2/beat_1/asset_cfg': 1260,
      'topic-1-1-lesson-1/beat_1/asset_small': 800,
    });

    // PR raises saved height from 1260 -> 1320 AND widget now opens at 1261
    const raisedHead = makeBaseline({
      'topic-1-3-lesson-2/beat_1/asset_cfg': 1320,
      'topic-1-1-lesson-1/beat_1/asset_small': 800,
    });
    const raisedRes = evaluateWidgetHeights({
      measured: makeMeasured({
        'topic-1-3-lesson-2/beat_1/asset_cfg': 1261,
        'topic-1-1-lesson-1/beat_1/asset_small': 800,
      }),
      baseBaseline: base,
      headBaseline: raisedHead,
    });
    expect(raisedRes.ok).toBe(false);
    expect(
      raisedRes.violations.some((v) => v.includes('asset_cfg') && v.includes('1261'))
    ).toBe(true);
    expect(
      raisedRes.violations.some((v) => v.includes('asset_cfg') && /raised/i.test(v))
    ).toBe(true);

    // PR adds a new saved height entry -> MUST fail even when height <= 1140
    const addedHead = makeBaseline({
      'topic-1-3-lesson-2/beat_1/asset_cfg': 1260,
      'topic-1-1-lesson-1/beat_1/asset_small': 800,
      'topic-1-1-lesson-1/beat_2/asset_new': 900,
    });
    const addedRes = evaluateWidgetHeights({
      measured: makeMeasured({
        'topic-1-3-lesson-2/beat_1/asset_cfg': 1260,
        'topic-1-1-lesson-1/beat_1/asset_small': 800,
        'topic-1-1-lesson-1/beat_2/asset_new': 900,
      }),
      baseBaseline: base,
      headBaseline: addedHead,
    });
    expect(addedRes.ok).toBe(false);
    expect(addedRes.violations.some((v) => v.includes('asset_new') && /added/i.test(v))).toBe(true);

    // Existing widget with saved 800 (< 1140) may grow up to 1140 (max(1140, 800)), fails at 1141
    expect(
      evaluateWidgetHeights({
        measured: makeMeasured({
          'topic-1-3-lesson-2/beat_1/asset_cfg': 1260,
          'topic-1-1-lesson-1/beat_1/asset_small': 1140,
        }),
        baseBaseline: base,
        headBaseline: base,
      }).ok
    ).toBe(true);
    expect(
      evaluateWidgetHeights({
        measured: makeMeasured({
          'topic-1-3-lesson-2/beat_1/asset_cfg': 1260,
          'topic-1-1-lesson-1/beat_1/asset_small': 1141,
        }),
        baseBaseline: base,
        headBaseline: base,
      }).ok
    ).toBe(false);

    // Lowering a saved height is permitted
    const loweredHead = makeBaseline({
      'topic-1-3-lesson-2/beat_1/asset_cfg': 1180,
      'topic-1-1-lesson-1/beat_1/asset_small': 800,
    });
    expect(
      evaluateWidgetHeights({
        measured: makeMeasured({
          'topic-1-3-lesson-2/beat_1/asset_cfg': 1180,
          'topic-1-1-lesson-1/beat_1/asset_small': 800,
        }),
        baseBaseline: base,
        headBaseline: loweredHead,
      }).ok
    ).toBe(true);
  });

  it('reads saved heights from the git base ref on PRs and uses head saved heights when the base branch has none yet', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-heights-git-'));
    try {
      const git = (args: string[]) =>
        execFileSync('git', args, {
          cwd: tmpDir,
          encoding: 'utf8',
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Test',
            GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'Test',
            GIT_COMMITTER_EMAIL: 'test@example.com',
          },
        }).trim();

      git(['init', '-b', 'main']);
      await fs.writeFile(path.join(tmpDir, 'README.md'), 'init\n', 'utf8');
      git(['add', '.']);
      git(['commit', '-m', 'initial without heights']);
      const noBaselineSha = git(['rev-parse', 'HEAD']);

      const baselineFile = path.join(tmpDir, WIDGET_HEIGHTS_BASELINE_REL_PATH);
      await fs.mkdir(path.dirname(baselineFile), { recursive: true });
      const initialBaseline = makeBaseline({
        'topic-1-3-lesson-2/beat_1/asset_cfg': 1240,
      });
      await fs.writeFile(baselineFile, JSON.stringify(initialBaseline, null, 2) + '\n', 'utf8');
      git(['add', '.']);
      git(['commit', '-m', 'add initial saved heights']);
      const baseWithHeightsSha = git(['rev-parse', 'HEAD']);

      // 1. Initial PR against a base ref with NO saved heights yet -> uses head's saved heights
      const initialPrRes = checkWidgetHeightsAgainstBase({
        repoRoot: tmpDir,
        baseRef: noBaselineSha,
        measured: makeMeasured({ 'topic-1-3-lesson-2/beat_1/asset_cfg': 1240 }),
      });
      expect(initialPrRes.ok).toBe(true);
      expect(initialPrRes.usedInitialBaselineFromHead).toBe(true);

      // 2. Subsequent PR raises saved height in working tree to 1300 while widget measures 1241 -> MUST FAIL using base ref!
      const tampered = makeBaseline({
        'topic-1-3-lesson-2/beat_1/asset_cfg': 1300,
      });
      await fs.writeFile(baselineFile, JSON.stringify(tampered, null, 2) + '\n', 'utf8');
      const tamperedRes = checkWidgetHeightsAgainstBase({
        repoRoot: tmpDir,
        baseRef: baseWithHeightsSha,
        measured: makeMeasured({ 'topic-1-3-lesson-2/beat_1/asset_cfg': 1241 }),
      });
      expect(tamperedRes.ok).toBe(false);
      expect(tamperedRes.usedInitialBaselineFromHead).toBe(false);
      expect(tamperedRes.violations.length).toBeGreaterThanOrEqual(2);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('wires widget-heights into .github/workflows/app-ci.yml and requires it in App CI Gate', async () => {
    const raw = await fs.readFile(
      path.resolve(process.cwd(), '.github/workflows/app-ci.yml'),
      'utf8'
    );
    const doc = parseYaml(raw) as {
      jobs: Record<
        string,
        {
          needs?: string[];
          container?: { image?: string };
          steps: Array<{ uses?: string; run?: string; with?: Record<string, unknown> }>;
        }
      >;
    };

    const heightJob = doc.jobs['widget-heights'];
    expect(heightJob, 'Expected job "widget-heights" in app-ci.yml').toBeDefined();
    expect(heightJob.container?.image).toMatch(
      /^mcr\.microsoft\.com\/playwright:v1\.66\.1-noble@sha256:[a-f0-9]{64}$/
    );
    const checkout = heightJob.steps.find((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['fetch-depth']).toBe(0);
    const runScripts = heightJob.steps.map((s) => s.run ?? '').join('\n');
    expect(runScripts).toContain('scripts/widget-heights-verify.ts');
    expect(runScripts).toContain('--base-ref');

    const requiredJob = doc.jobs['required'];
    expect(requiredJob.needs).toContain('widget-heights');
    const gateScript = requiredJob.steps.map((s) => s.run ?? '').join('\n');
    expect(gateScript).toContain('WIDGET_HEIGHTS_RESULT');
  });
});
