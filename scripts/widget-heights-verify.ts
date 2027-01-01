#!/usr/bin/env tsx
import { spawnSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LOOK_LOCK_VIEWPORTS,
  assertLinuxX64ForScreenshots,
} from '../src/lib/look-lock/manifest';
import {
  WIDGET_HEIGHTS_BASELINE_REL_PATH,
  buildWidgetHeightsBaseline,
  checkWidgetHeightsAgainstBase,
  loadMeasuredWidgetHeightsForCourses,
} from '../src/lib/widget-heights/check';
import {
  resolveSweepCourses,
  type CourseSweepEntry,
} from '../tests/helpers/course-registry';

export interface WidgetHeightsCliOptions {
  mode: 'check' | 'update';
  baseRef: string | null;
  outputDir: string;
  skipCapture: boolean;
  examCode: string | null;
}

export interface WidgetHeightsRunPlan {
  courses: readonly CourseSweepEntry[];
  childEnv: NodeJS.ProcessEnv;
  testAdaptersEnabled: boolean;
}

function isProductionOrPreviewEnv(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === 'production' ||
    env.VERCEL_ENV === 'production' ||
    env.VERCEL_ENV === 'preview'
  );
}

export function parseWidgetHeightsCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): WidgetHeightsCliOptions {
  let mode: 'check' | 'update' = 'check';
  let baseRef: string | null = env.WIDGET_HEIGHTS_BASE_REF?.trim() || null;
  let outputDir =
    env.WIDGET_HEIGHTS_OUTPUT_DIR?.trim() || '/tmp/introspect-widget-heights';
  let skipCapture = false;
  let examCode: string | null = env.EXAM_CODE?.trim() || null;

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mode' && argv[i + 1]) {
      const m = argv[i + 1];
      if (m !== 'check' && m !== 'update') {
        throw new Error(`Invalid --mode "${m}" (expected "check" or "update")`);
      }
      mode = m;
      i += 1;
    } else if (arg.startsWith('--mode=')) {
      const m = arg.slice('--mode='.length);
      if (m !== 'check' && m !== 'update') {
        throw new Error(`Invalid --mode "${m}" (expected "check" or "update")`);
      }
      mode = m;
    } else if (arg === '--base-ref' && argv[i + 1]) {
      baseRef = argv[i + 1].trim() || null;
      i += 1;
    } else if (arg.startsWith('--base-ref=')) {
      baseRef = arg.slice('--base-ref='.length).trim() || null;
    } else if (arg === '--output-dir' && argv[i + 1]) {
      outputDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--output-dir=')) {
      outputDir = path.resolve(arg.slice('--output-dir='.length));
    } else if (arg === '--exam') {
      const val = argv[i + 1]?.trim();
      if (!val || val.startsWith('--')) {
        throw new Error('Missing value for --exam');
      }
      examCode = val;
      i += 1;
    } else if (arg.startsWith('--exam=')) {
      const val = arg.slice('--exam='.length).trim();
      if (!val) {
        throw new Error('Missing value for --exam');
      }
      examCode = val;
    } else if (arg === '--skip-capture') {
      skipCapture = true;
    }
  }

  return { mode, baseRef, outputDir, skipCapture, examCode };
}

export function resolveWidgetHeightsRunPlan(
  opts: WidgetHeightsCliOptions,
  env: NodeJS.ProcessEnv = process.env
): WidgetHeightsRunPlan {
  const effectiveEnv: NodeJS.ProcessEnv = { ...env };
  const allowTestAdapters = !isProductionOrPreviewEnv(effectiveEnv);

  if (
    allowTestAdapters &&
    (effectiveEnv.INTROSPECT_TEST_ADAPTERS === undefined ||
      effectiveEnv.INTROSPECT_TEST_ADAPTERS.trim() === '')
  ) {
    effectiveEnv.INTROSPECT_TEST_ADAPTERS = '1';
  }

  const excludeTestOnly = opts.mode === 'update';
  const courses = resolveSweepCourses({
    examCode: opts.examCode,
    env: effectiveEnv,
    excludeTestOnly,
  }).filter((course) => course.expectedLessonCount > 0); // a Course with no Lessons has no widgets

  if (courses.length === 0) {
    if (excludeTestOnly && opts.examCode) {
      throw new Error(
        `Refusing to run widget-heights update mode for test-only exam "${opts.examCode}" so the committed baseline stays untouched.`
      );
    }
    throw new Error('No courses selected for widget-heights run.');
  }

  const childEnv: NodeJS.ProcessEnv = {
    ...effectiveEnv,
    WIDGET_HEIGHTS_OUTPUT_DIR: opts.outputDir,
  };

  if (opts.examCode) {
    childEnv.EXAM_CODE = courses[0].examCode;
  } else {
    delete childEnv.EXAM_CODE;
  }

  if (excludeTestOnly) {
    childEnv.WIDGET_HEIGHTS_EXCLUDE_TEST_ONLY = '1';
  } else {
    delete childEnv.WIDGET_HEIGHTS_EXCLUDE_TEST_ONLY;
  }

  const testAdaptersEnabled =
    allowTestAdapters &&
    (effectiveEnv.NODE_ENV === 'test' || effectiveEnv.INTROSPECT_TEST_ADAPTERS === '1');

  return {
    courses,
    childEnv,
    testAdaptersEnabled,
  };
}

async function runPlaywrightHeightsCapture(
  repoRoot: string,
  outputDir: string,
  childEnv: NodeJS.ProcessEnv
): Promise<void> {
  await fsp.rm(outputDir, { recursive: true, force: true });
  await fsp.mkdir(outputDir, { recursive: true });

  const child = spawnSync(
    'pnpm',
    ['exec', 'playwright', 'test', '-c', 'playwright.heights.config.ts'],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      env: childEnv,
    }
  );
  if (child.status !== 0) {
    throw new Error(
      `Playwright widget-heights capture exited with code ${child.status ?? 'unknown'}`
    );
  }
}

async function main() {
  const startedAt = Date.now();
  const repoRoot = process.cwd();
  const opts = parseWidgetHeightsCliArgs(process.argv, process.env);
  const plan = resolveWidgetHeightsRunPlan(opts, process.env);

  assertLinuxX64ForScreenshots();

  if (!opts.skipCapture) {
    await runPlaywrightHeightsCapture(repoRoot, opts.outputDir, plan.childEnv);
  }

  const measured = loadMeasuredWidgetHeightsForCourses({
    outputDir: opts.outputDir,
    examCodes: plan.courses.map((c) => c.examCode),
  });

  if (opts.mode === 'update') {
    const baseline = buildWidgetHeightsBaseline(measured);
    const dest = path.join(repoRoot, WIDGET_HEIGHTS_BASELINE_REL_PATH);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.writeFile(dest, JSON.stringify(baseline, null, 2) + '\n', 'utf8');
    const count = Object.keys(baseline.viewports['1512x850']).length;
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `Saved ${count} widget heights x ${LOOK_LOCK_VIEWPORTS.length} viewports (courses: ${plan.courses.map((c) => c.examCode).join(', ')}) to ${WIDGET_HEIGHTS_BASELINE_REL_PATH} in ${elapsedSec}s.`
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

  console.log(
    `${result.message} (courses: ${plan.courses.map((c) => c.examCode).join(', ')}; ${elapsedSec}s)`
  );
}

const isDirectCliExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectCliExecution) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
