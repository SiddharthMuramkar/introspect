#!/usr/bin/env tsx
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import {
  evaluateAllowedChanges,
  fetchGitHubIssueRevisionHistory,
  readGitRefBaselineHashes,
  readGitRefFileBuffer,
  readGitRefFileUtf8,
  readWorkingTreeBaselineHashes,
  resolvePrFirstCommitIso,
  type LiveScreenshotMismatch,
} from '../src/lib/look-lock/allowed-changes';
import {
  checkDesignTokensForPr,
  extractStaticDesignSnapshot,
  type DesignTokenSnapshot,
  type RuntimeDesignSnapshot,
  type ViewportLayoutGeometry,
} from '../src/lib/look-lock/design-tokens';
import {
  LOOK_LOCK_ALLOWED_CHANGES_REL_PATH,
  LOOK_LOCK_BASELINES_REL_DIR,
  LOOK_LOCK_DESIGN_TOKENS_REL_PATH,
  LOOK_LOCK_FROZEN_SAMPLES_REL_DIR,
  LOOK_LOCK_SCREENSHOT_NAMES,
  LOOK_LOCK_VIEWPORTS,
  assertLinuxX64ForScreenshots,
  type LookLockViewportId,
} from '../src/lib/look-lock/manifest';
import { comparePngExact } from '../src/lib/look-lock/png';
import { checkPrivateContentOverlap } from '../src/lib/look-lock/private-overlap';
import { generateReviewerReport, type ReviewerReportEntryInput } from '../src/lib/look-lock/report';

interface CliOptions {
  mode: 'check' | 'update';
  baseRef: string | null;
  reportDir: string;
  captureDir: string;
  skipCapture: boolean;
}

function parseArgs(argv: string[], repoRoot: string): CliOptions {
  let mode: 'check' | 'update' = 'check';
  let baseRef: string | null = process.env.LOOK_LOCK_BASE_REF?.trim() || null;
  let reportDir =
    process.env.LOOK_LOCK_REPORT_DIR?.trim() || path.join(repoRoot, 'test-results/look-lock-report');
  let captureDir =
    process.env.LOOK_LOCK_CAPTURE_DIR?.trim() || '/tmp/introspect-look-lock-captures';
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
    } else if (arg === '--report-dir' && argv[i + 1]) {
      reportDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--capture-dir' && argv[i + 1]) {
      captureDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--skip-capture') {
      skipCapture = true;
    }
  }

  return { mode, baseRef, reportDir, captureDir, skipCapture };
}

function resolveGitHubOwnerRepo(repoRoot: string): { owner: string; repo: string } | null {
  const envRepo = process.env.GITHUB_REPOSITORY?.trim();
  if (envRepo && envRepo.includes('/')) {
    const [owner, repo] = envRepo.split('/');
    if (owner && repo) return { owner, repo };
  }
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const match = /github\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/i.exec(url);
    if (match) return { owner: match[1], repo: match[2] };
  } catch {
    // ignore
  }
  return null;
}

function getExpectedScreenshotNames(repoRoot: string): string[] {
  const names: string[] = [...LOOK_LOCK_SCREENSHOT_NAMES];
  const registryPath = path.join(repoRoot, LOOK_LOCK_FROZEN_SAMPLES_REL_DIR, 'registry.json');
  if (fs.existsSync(registryPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(registryPath, 'utf8')) as {
        samples?: Array<{ screenshotName?: string }>;
      };
      for (const s of parsed.samples ?? []) {
        if (s.screenshotName && !names.includes(s.screenshotName)) {
          names.push(s.screenshotName);
        }
      }
    } catch {
      // ignore malformed registry here; Playwright suite will surface it
    }
  }
  return names;
}

function loadRuntimeDesignSnapshot(captureDir: string): RuntimeDesignSnapshot {
  let resolvedSharedClasses: Record<string, Record<string, string>> = {};
  const layoutGeometry = {} as Record<LookLockViewportId, ViewportLayoutGeometry>;

  for (const vp of LOOK_LOCK_VIEWPORTS) {
    const filePath = path.join(captureDir, `runtime-design-${vp.id}.json`);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing runtime design measurements at ${filePath}`);
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      resolvedSharedClasses: Record<string, Record<string, string>>;
      layoutGeometry: ViewportLayoutGeometry;
    };
    if (Object.keys(resolvedSharedClasses).length === 0) {
      resolvedSharedClasses = parsed.resolvedSharedClasses;
    }
    layoutGeometry[vp.id] = parsed.layoutGeometry;
  }

  return { resolvedSharedClasses, layoutGeometry };
}

function listCapturedPngs(captureDir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const vp of LOOK_LOCK_VIEWPORTS) {
    const dir = path.join(captureDir, vp.id);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).sort()) {
      if (!file.endsWith('.png')) continue;
      out.set(`${vp.id}/${file}`, fs.readFileSync(path.join(dir, file)));
    }
  }
  return out;
}

function resolveLookLockDbUrl(): string {
  return (
    process.env.TEST_DATABASE_URL ||
    process.env.DATABASE_URL ||
    'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test'
  );
}

/**
 * Deletes any leftover non-Architect `active_release` rows (`singleton_id <> 1`)
 * before activating the single-course look-lock fixture so earlier multi-exam runs
 * never pollute single-course screenshots or tests. Safe on unmigrated databases.
 */
export async function clearNonArchitectActiveReleases(
  dbUrl: string = resolveLookLockDbUrl()
): Promise<number> {
  const pool = new Pool({ connectionString: dbUrl });
  try {
    const tableCheck = await pool.query<{ tbl: string | null }>(
      `SELECT to_regclass('public.active_release')::text AS tbl`
    );
    if (!tableCheck.rows[0]?.tbl) {
      return 0;
    }
    const res = await pool.query(`DELETE FROM active_release WHERE singleton_id <> 1`);
    return res.rowCount ?? 0;
  } finally {
    await pool.end();
  }
}

async function runPlaywrightCapture(repoRoot: string, captureDir: string): Promise<void> {
  await fsp.rm(captureDir, { recursive: true, force: true });
  await fsp.mkdir(captureDir, { recursive: true });

  const child = spawnSync(
    'pnpm',
    ['exec', 'playwright', 'test', '-c', 'playwright.visual.config.ts'],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        LOOK_LOCK_CAPTURE_DIR: captureDir,
      },
    }
  );
  if (child.status !== 0) {
    throw new Error(`Playwright visual capture exited with code ${child.status ?? 'unknown'}`);
  }
}

async function main() {
  const startedAt = Date.now();
  const repoRoot = process.cwd();
  const opts = parseArgs(process.argv, repoRoot);

  // Refuse direct macOS / non-linux-x64 screenshot runs
  assertLinuxX64ForScreenshots();

  if (!opts.skipCapture) {
    const removed = await clearNonArchitectActiveReleases();
    if (removed > 0) {
      console.log(`Cleared ${removed} non-Architect active_release row(s) before look-lock capture.`);
    }
    await runPlaywrightCapture(repoRoot, opts.captureDir);
  }

  const expectedNames = getExpectedScreenshotNames(repoRoot);
  const captured = listCapturedPngs(opts.captureDir);
  const runtimeDesign = loadRuntimeDesignSnapshot(opts.captureDir);

  // Verify every canonical screenshot exists at both laptop sizes
  const missingCaptured: string[] = [];
  for (const vp of LOOK_LOCK_VIEWPORTS) {
    for (const name of expectedNames) {
      const key = `${vp.id}/${name}.png`;
      if (!captured.has(key)) {
        missingCaptured.push(key);
      }
    }
  }
  if (missingCaptured.length > 0) {
    throw new Error(
      `Visual capture did not produce all expected screenshots (${missingCaptured.length} missing): ${missingCaptured.join(', ')}`
    );
  }

  // UPDATE MODE: write reference pictures + saved design-tokens copy
  if (opts.mode === 'update') {
    const baselinesRoot = path.join(repoRoot, LOOK_LOCK_BASELINES_REL_DIR);
    await fsp.mkdir(baselinesRoot, { recursive: true });
    for (const [key, bytes] of captured.entries()) {
      const dest = path.join(baselinesRoot, key);
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.writeFile(dest, bytes);
    }

    const staticSnap = extractStaticDesignSnapshot(repoRoot);
    const fullSnap: DesignTokenSnapshot = {
      schemaVersion: 1,
      ...staticSnap,
      ...runtimeDesign,
    };
    const tokenPath = path.join(repoRoot, LOOK_LOCK_DESIGN_TOKENS_REL_PATH);
    await fsp.mkdir(path.dirname(tokenPath), { recursive: true });
    await fsp.writeFile(tokenPath, JSON.stringify(fullSnap, null, 2) + '\n', 'utf8');

    const overlap = await checkPrivateContentOverlap({ repoRoot });
    if (!overlap.ok) {
      console.error(JSON.stringify(overlap, null, 2));
      throw new Error('Sample content overlaps with private graded wording.');
    }

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `Updated ${captured.size} reference screenshots and ${LOOK_LOCK_DESIGN_TOKENS_REL_PATH} in ${elapsedSec}s.`
    );
    return;
  }

  // CHECK MODE
  const failures: string[] = [];

  // 1. Part 4: Zero-tolerance comparison of every live screenshot against committed baselines
  const liveMismatches: LiveScreenshotMismatch[] = [];
  const baselinesRoot = path.join(repoRoot, LOOK_LOCK_BASELINES_REL_DIR);
  const localBaselines = new Map<string, Buffer>();

  for (const [key, actualBytes] of captured.entries()) {
    const [viewport, filename] = key.split('/');
    const name = filename.replace(/\.png$/i, '');
    const baselinePath = path.join(baselinesRoot, key);

    if (!fs.existsSync(baselinePath)) {
      liveMismatches.push({
        viewport,
        name,
        diffPixelCount: -1,
        reason: 'missing reference picture in tests/visual/baselines',
      });
      continue;
    }

    const expectedBytes = fs.readFileSync(baselinePath);
    localBaselines.set(key, expectedBytes);
    const cmp = comparePngExact(expectedBytes, actualBytes);
    if (!cmp.identical) {
      liveMismatches.push({
        viewport,
        name,
        diffPixelCount: cmp.diffPixelCount,
        reason: cmp.dimensionMismatch
          ? `dimension mismatch (${cmp.expectedWidth}x${cmp.expectedHeight} vs ${cmp.actualWidth}x${cmp.actualHeight}, ${cmp.diffPixelCount} differing pixels)`
          : `${cmp.diffPixelCount} differing pixels`,
      });
    }
  }

  // Also check if any committed baseline file exists that was NOT captured
  const headReferenceHashes = readWorkingTreeBaselineHashes(repoRoot);
  for (const key of headReferenceHashes.keys()) {
    if (!captured.has(key)) {
      const [viewport, filename] = key.split('/');
      const name = filename.replace(/\.png$/i, '');
      liveMismatches.push({
        viewport,
        name,
        diffPixelCount: -1,
        reason: 'committed reference picture was not produced by the suite',
      });
    }
  }

  // 2. Part 7: Neutral reviewer report (old vs new vs diff for EVERY changed screenshot)
  const baseReferenceHashes = opts.baseRef
    ? readGitRefBaselineHashes(repoRoot, opts.baseRef)
    : new Map<string, string>();
  const useBaseRefForReport = Boolean(opts.baseRef && baseReferenceHashes.size > 0);

  const reportKeys = new Set<string>([
    ...captured.keys(),
    ...(useBaseRefForReport ? baseReferenceHashes.keys() : localBaselines.keys()),
  ]);

  const reportEntries: ReviewerReportEntryInput[] = [];
  for (const key of [...reportKeys].sort()) {
    const [viewport, filename] = key.split('/');
    if (!viewport || !filename?.endsWith('.png')) continue;
    const name = filename.replace(/\.png$/i, '');

    const oldPng = useBaseRefForReport
      ? readGitRefFileBuffer(repoRoot, opts.baseRef!, `${LOOK_LOCK_BASELINES_REL_DIR}/${key}`)
      : (localBaselines.get(key) ?? null);
    const newPng = captured.get(key) ?? null;
    reportEntries.push({ viewport, name, oldPng, newPng });
  }

  const reportSummary = await generateReviewerReport({
    outputDir: opts.reportDir,
    entries: reportEntries,
  });

  // 3. Part 5: Allowed changes gate (on PRs with --base-ref) + live identity check (always)
  const prHeadRef = process.env.LOOK_LOCK_PR_HEAD_SHA?.trim() || 'HEAD';
  const prFirstCommitAt = opts.baseRef
    ? resolvePrFirstCommitIso(repoRoot, opts.baseRef, prHeadRef)
    : null;
  const ownerRepo = resolveGitHubOwnerRepo(repoRoot);
  const ghToken = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim() || '';
  const fetchIssueHistory = async (issueNumber: number) => {
    if (!ownerRepo || !ghToken) {
      throw new Error(
        `GITHUB_TOKEN and GITHUB_REPOSITORY are required to verify issue #${issueNumber} on pull requests.`
      );
    }
    return fetchGitHubIssueRevisionHistory({
      owner: ownerRepo.owner,
      repo: ownerRepo.repo,
      issueNumber,
      token: ghToken,
    });
  };

  if (opts.baseRef) {
    const baseAllowedChangesText = readGitRefFileUtf8(
      repoRoot,
      opts.baseRef,
      LOOK_LOCK_ALLOWED_CHANGES_REL_PATH
    );
    const headAllowedPath = path.join(repoRoot, LOOK_LOCK_ALLOWED_CHANGES_REL_PATH);
    const headAllowedChangesText = fs.existsSync(headAllowedPath)
      ? fs.readFileSync(headAllowedPath, 'utf8')
      : null;

    const allowedResult = await evaluateAllowedChanges({
      baseReferenceHashes,
      headReferenceHashes,
      baseAllowedChangesText,
      headAllowedChangesText,
      liveMismatches,
      prFirstCommitAt,
      fetchIssueHistory,
    });

    if (allowedResult.skippedInitialBaseline) {
      console.log(
        `Part 5: Base ref "${opts.baseRef}" has no reference pictures yet; skipped PR diff allow-list check.`
      );
    } else if (allowedResult.ok) {
      console.log(
        `Part 5: Allowed changes check passed (${allowedResult.changedNames.length} changed screenshot name(s)).`
      );
    }
    failures.push(...allowedResult.errors);
  } else {
    for (const m of liveMismatches) {
      failures.push(
        `Screenshot "${m.viewport}/${m.name}" does not match its reference picture (${m.reason ?? `${m.diffPixelCount} differing pixels`}).`
      );
    }
  }

  // 4. Part 6: Design token & layout lock (reads from baseRef on PRs, with pre-commit issue-verified migration support)
  const tokenResult = await checkDesignTokensForPr({
    repoRoot,
    baseRef: opts.baseRef,
    currentRuntime: runtimeDesign,
    prFirstCommitAt,
    fetchIssueHistory: opts.baseRef ? fetchIssueHistory : undefined,
  });
  if (tokenResult.ok) {
    console.log(`Part 6: ${tokenResult.message}`);
  } else {
    failures.push(tokenResult.message);
  }

  // 5. Private content overlap check (when private repo is available)
  const overlap = await checkPrivateContentOverlap({ repoRoot });
  if (overlap.skipped) {
    console.log('Private overlap check: private content directory not present; skipped.');
  } else if (!overlap.ok) {
    failures.push(
      `Private overlap check failed: ${overlap.overlaps.length} overlap(s) found between sample Course and private graded items.`
    );
  } else {
    console.log(
      `Private overlap check: 0 overlaps (${overlap.sampleTextsScanned} sample texts vs ${overlap.privateTextsScanned} private texts).`
    );
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `Look-lock summary: ${captured.size} screenshots checked, ${reportSummary.changedCount} changed in reviewer report (${opts.reportDir}), elapsed ${elapsedSec}s.`
  );

  if (failures.length > 0) {
    console.error('\nLook-lock check FAILED:');
    for (const f of failures) {
      console.error(`\n${f}`);
    }
    process.exit(1);
  }

  console.log('Look-lock check PASSED (0 pixel diffs, design tokens locked).');
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectEntrypoint()) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
