#!/usr/bin/env tsx
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  LOOK_LOCK_VIEWPORTS,
  assertLinuxX64ForScreenshots,
  type LookLockViewportId,
} from '../src/lib/look-lock/manifest';
import {
  WIDGET_HEIGHTS_BASELINE_REL_PATH,
  buildWidgetHeightsBaseline,
  checkWidgetHeightsAgainstBase,
  type WidgetHeightsMeasured,
} from '../src/lib/widget-heights/check';

interface CliOptions {
  mode: 'check' | 'update';
  baseRef: string | null;
  outputDir: string;
  skipCapture: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  let mode: 'check' | 'update' = 'check';
  let baseRef: string | null = process.env.WIDGET_HEIGHTS_BASE_REF?.trim() || null;
  let outputDir =
    process.env.WIDGET_HEIGHTS_OUTPUT_DIR?.trim() || '/tmp/introspect-widget-heights';
  let skipCapture = false;

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mode' && argv[i + 1]) {
      const m = argv[i + 1];
      if (m !== 'check' && m !== 'update') {
        throw new Error(`Invalid --mode "${m}" (expected "check" or "update")`);
      }
      mode = m;
      i += 1;
    } else if (arg === '--base-ref' && argv[i + 1]) {
      baseRef = argv[i + 1].trim() || null;
      i += 1;
    } else if (arg === '--output-dir' && argv[i + 1]) {
      outputDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--skip-capture') {
      skipCapture = true;
    }
  }

  return { mode, baseRef, outputDir, skipCapture };
}

async function runPlaywrightHeightsCapture(repoRoot: string, outputDir: string): Promise<void> {
  await fsp.rm(outputDir, { recursive: true, force: true });
  await fsp.mkdir(outputDir, { recursive: true });

  const child = spawnSync(
    'pnpm',
    ['exec', 'playwright', 'test', '-c', 'playwright.heights.config.ts'],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        WIDGET_HEIGHTS_OUTPUT_DIR: outputDir,
      },
    }
  );
  if (child.status !== 0) {
    throw new Error(`Playwright widget-heights capture exited with code ${child.status ?? 'unknown'}`);
  }
}

function loadMeasuredHeights(outputDir: string): WidgetHeightsMeasured {
  const measured = {} as WidgetHeightsMeasured;
  for (const vp of LOOK_LOCK_VIEWPORTS) {
    const filePath = path.join(outputDir, `widget-heights-${vp.id}.json`);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing measured widget heights file at ${filePath}`);
    }
    measured[vp.id as LookLockViewportId] = JSON.parse(
      fs.readFileSync(filePath, 'utf8')
    ) as Record<string, number>;
  }
  return measured;
}

async function main() {
  const startedAt = Date.now();
  const repoRoot = process.cwd();
  const opts = parseArgs(process.argv);

  assertLinuxX64ForScreenshots();

  if (!opts.skipCapture) {
    await runPlaywrightHeightsCapture(repoRoot, opts.outputDir);
  }

  const measured = loadMeasuredHeights(opts.outputDir);

  if (opts.mode === 'update') {
    const baseline = buildWidgetHeightsBaseline(measured);
    const dest = path.join(repoRoot, WIDGET_HEIGHTS_BASELINE_REL_PATH);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.writeFile(dest, JSON.stringify(baseline, null, 2) + '\n', 'utf8');
    const count = Object.keys(baseline.viewports['1512x850']).length;
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `Saved ${count} widget heights x ${LOOK_LOCK_VIEWPORTS.length} viewports to ${WIDGET_HEIGHTS_BASELINE_REL_PATH} in ${elapsedSec}s.`
    );
    return;
  }

  const result = checkWidgetHeightsAgainstBase({
    repoRoot,
    baseRef: opts.baseRef,
    measured,
  });

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  if (result.usedInitialBaselineFromHead && opts.baseRef) {
    console.log(
      `Base ref "${opts.baseRef}" has no saved widget heights yet; checking against heights saved in this branch.`
    );
  }

  if (!result.ok) {
    console.error(`\n${result.message} (${elapsedSec}s)`);
    process.exit(1);
  }

  console.log(`${result.message} (${elapsedSec}s)`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
