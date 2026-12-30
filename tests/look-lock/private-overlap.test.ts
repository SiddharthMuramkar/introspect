import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEMO_F_PUBLIC_FIXTURE_REL_DIR,
  SECOND_EXAM_CONTENT_FIXTURE_REL_DIR,
  checkPrivateContentOverlap,
  matchesExamPrivateRelPath,
  resolveDefaultOverlapSampleDirs,
} from '@/lib/look-lock/private-overlap';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('Sample course private-content overlap check', () => {
  it('flags exact or overlapping graded wording without ever echoing private text in output', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-overlap-'));
    try {
      const sampleDir = path.join(tmpDir, 'sample');
      const privateDir = path.join(tmpDir, 'private');
      await fs.mkdir(path.join(sampleDir, 'topic-tests'), { recursive: true });
      await fs.mkdir(path.join(privateDir, 'topic-tests'), { recursive: true });

      const secretPhrase =
        'SENTINEL_GRADED_PHRASE_ALPHA configure orbital telemetry gateway before dispatching invoice retries';

      await fs.writeFile(
        path.join(privateDir, 'topic-tests/tt-private.yaml'),
        [
          'form_id: tt-priv-1',
          'items:',
          '  - item_id: item_priv_secret_01',
          `    stem_markdown: "${secretPhrase} across regional shards."`,
          '    options:',
          '      - option_id: opt_p1',
          '        text_markdown: "Route requests through a strict preflight gate before settlement."',
        ].join('\n'),
        'utf8'
      );

      await fs.writeFile(
        path.join(sampleDir, 'topic-tests/tt-sample.yaml'),
        [
          'form_id: tt-sample-1',
          'items:',
          '  - item_id: item_sample_01',
          `    stem_markdown: "In a test scenario, ${secretPhrase} immediately."`,
        ].join('\n'),
        'utf8'
      );

      const report = await checkPrivateContentOverlap({
        sampleDirs: [sampleDir],
        privateDir,
      });

      expect(report.ok).toBe(false);
      expect(report.skipped).toBe(false);
      expect(report.overlaps.length).toBeGreaterThan(0);
      expect(report.overlaps[0].privateItemId).toBe('item_priv_secret_01');

      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain('SENTINEL_GRADED_PHRASE_ALPHA');
      expect(serialized).not.toContain('orbital telemetry gateway');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('passes when sample content has completely distinct invented text', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-overlap-clean-'));
    try {
      const sampleDir = path.join(tmpDir, 'sample');
      const privateDir = path.join(tmpDir, 'private');
      await fs.mkdir(path.join(sampleDir, 'lessons'), { recursive: true });
      await fs.mkdir(path.join(privateDir, 'topic-tests'), { recursive: true });

      await fs.writeFile(
        path.join(privateDir, 'topic-tests/tt-private.yaml'),
        [
          'form_id: tt-priv-1',
          'items:',
          '  - item_id: item_priv_01',
          '    stem_markdown: "A maritime freight router balances container manifests across three customs brokers."',
        ].join('\n'),
        'utf8'
      );

      await fs.writeFile(
        path.join(sampleDir, 'lessons/lesson-1.yaml'),
        [
          'lesson_id: topic-1-1-lesson-1',
          'summary: "Birchwood Bakery counts flour sacks each morning before heating the ovens."',
        ].join('\n'),
        'utf8'
      );

      const report = await checkPrivateContentOverlap({
        sampleDirs: [sampleDir],
        privateDir,
      });

      expect(report.ok).toBe(true);
      expect(report.skipped).toBe(false);
      expect(report.overlaps).toEqual([]);
      expect(report.privateTextsScanned).toBeGreaterThan(0);
      expect(report.sampleTextsScanned).toBeGreaterThan(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('skips cleanly when private content directory does not exist', async () => {
    const report = await checkPrivateContentOverlap({
      sampleDirs: [process.cwd()],
      privateDir: path.join(os.tmpdir(), 'definitely-does-not-exist-introspect-private-dir'),
    });
    expect(report.ok).toBe(true);
    expect(report.skipped).toBe(true);
    expect(report.overlaps).toEqual([]);
  });

  it('finds zero graded wording overlap in the committed look-lock sample Course, tests/fixtures/demo-f, and content/fixtures/demo-f when private content is available', async () => {
    const report = await checkPrivateContentOverlap({
      repoRoot: REPO_ROOT,
    });
    expect(report.ok).toBe(true);
    expect(report.overlaps).toEqual([]);
    expect(report.sampleDirsScanned).toContain(DEMO_F_PUBLIC_FIXTURE_REL_DIR);
    expect(report.sampleDirsScanned).toContain(SECOND_EXAM_CONTENT_FIXTURE_REL_DIR);
  });
});

describe('Ticket #210/#214: unconditional public-side demo-f scanning, #205 per-exam private layout, fail-closed, and CLI gating', () => {
  it('always includes BOTH tests/fixtures/demo-f and content/fixtures/demo-f on the public side even when NODE_ENV=production and INTROSPECT_TEST_ADAPTERS is unset', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevTestAdapters = process.env.INTROSPECT_TEST_ADAPTERS;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-overlap-demof-pub-'));
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      delete process.env.INTROSPECT_TEST_ADAPTERS;

      const defaultDirs = resolveDefaultOverlapSampleDirs(REPO_ROOT);
      expect(defaultDirs).toContain(path.join(REPO_ROOT, DEMO_F_PUBLIC_FIXTURE_REL_DIR));
      expect(defaultDirs).toContain(path.join(REPO_ROOT, SECOND_EXAM_CONTENT_FIXTURE_REL_DIR));

      // Inject sentences from BOTH tests/fixtures/demo-f and content/fixtures/demo-f
      // into a synthetic private dir -> BOTH MUST be caught even in production env without test adapters!
      const privateDir = path.join(tmpDir, 'private');
      await fs.mkdir(path.join(privateDir, 'topic-tests'), { recursive: true });
      await fs.writeFile(
        path.join(privateDir, 'topic-tests/tt-ccar-f.yaml'),
        [
          'form_id: tt-ccar-f-probe',
          'items:',
          '  - item_id: item_probe_demof_01',
          '    stem_markdown: "The Messages API expects steady policy instructions in the top-level system field while messages accepts only user and assistant roles."',
          '  - item_id: item_probe_demof_content_02',
          '    stem_markdown: "Cedarbrook Municipal Library runs a web service that helps front-desk staff check books in and out across neighborhood branches."',
        ].join('\n'),
        'utf8'
      );

      const report = await checkPrivateContentOverlap({
        repoRoot: REPO_ROOT,
        privateDir,
      });
      expect(report.ok).toBe(false);
      expect(report.skipped).toBe(false);
      expect(report.sampleDirsScanned).toContain(DEMO_F_PUBLIC_FIXTURE_REL_DIR);
      expect(report.sampleDirsScanned).toContain(SECOND_EXAM_CONTENT_FIXTURE_REL_DIR);
      expect(
        report.overlaps.some(
          (o) =>
            o.sampleFile.startsWith(`${DEMO_F_PUBLIC_FIXTURE_REL_DIR}/`) &&
            o.privateItemId === 'item_probe_demof_01'
        )
      ).toBe(true);
      expect(
        report.overlaps.some(
          (o) =>
            o.sampleFile.startsWith(`${SECOND_EXAM_CONTENT_FIXTURE_REL_DIR}/`) &&
            o.privateItemId === 'item_probe_demof_content_02'
        )
      ).toBe(true);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      if (prevTestAdapters === undefined) {
        delete process.env.INTROSPECT_TEST_ADAPTERS;
      } else {
        process.env.INTROSPECT_TEST_ADAPTERS = prevTestAdapters;
      }
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('aligns with #205 per-exam private subfolders and fails closed on zero private files for required exams or explicit --exam targets', async () => {
    expect(matchesExamPrivateRelPath('topic-tests/tt-1-1.yaml', 'ccar-f')).toBe(true);
    expect(matchesExamPrivateRelPath('mock-exams/mock-1/scenarios/s1.yaml', 'ccar-f')).toBe(true);
    expect(matchesExamPrivateRelPath('topic-tests/demo-f/tt-demof.yaml', 'ccar-f')).toBe(false);
    expect(matchesExamPrivateRelPath('topic-tests/ccdv-f/tt-ccdvf.yaml', 'ccar-f')).toBe(false);
    expect(matchesExamPrivateRelPath('topic-tests/demo-f/tt-demof.yaml', 'demo-f')).toBe(true);
    expect(matchesExamPrivateRelPath('mock-exams/demo-f/m1/s1.yaml', 'demo-f')).toBe(true);
    expect(matchesExamPrivateRelPath('topic-tests/tt-1-1.yaml', 'demo-f')).toBe(false);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-overlap-failclosed-'));
    try {
      // 1. Empty synthetic private directory -> auto-scan FAILS CLOSED (ccar-f expectsRealPrivateFiles)
      const emptyPrivDir = path.join(tmpDir, 'empty-private');
      await fs.mkdir(path.join(emptyPrivDir, 'topic-tests'), { recursive: true });
      const emptyAuto = await checkPrivateContentOverlap({
        repoRoot: REPO_ROOT,
        privateDir: emptyPrivDir,
      });
      expect(emptyAuto.ok).toBe(false);
      expect(emptyAuto.skipped).toBe(false);
      expect(emptyAuto.privateFilesScanned).toBe(0);
      expect(emptyAuto.error).toMatch(/No private graded files found for required exam "ccar-f"/);

      // 2. Synthetic private dir with ONLY ccar-f files -> auto-scan PASSES (demo-f excluded because expectsRealPrivateFiles: false),
      //    while explicit examCode: 'demo-f' and 'ccdv-f' FAIL CLOSED (0 private files in their subfolder; zero bleed from ccar-f)!
      const ccarOnlyPrivDir = path.join(tmpDir, 'ccar-only-private');
      await fs.mkdir(path.join(ccarOnlyPrivDir, 'topic-tests'), { recursive: true });
      await fs.writeFile(
        path.join(ccarOnlyPrivDir, 'topic-tests/tt-ccar-only.yaml'),
        [
          'form_id: tt-ccar-only',
          'items:',
          '  - item_id: item_ccar_only_01',
          '    stem_markdown: "An alpine railway dispatcher checks signal relays along seven granite mountain passes."',
        ].join('\n'),
        'utf8'
      );

      const autoCcarOnly = await checkPrivateContentOverlap({
        repoRoot: REPO_ROOT,
        privateDir: ccarOnlyPrivDir,
      });
      expect(autoCcarOnly.ok).toBe(true);
      expect(autoCcarOnly.privateFilesScanned).toBe(1);

      const explicitDemoMissing = await checkPrivateContentOverlap({
        repoRoot: REPO_ROOT,
        privateDir: ccarOnlyPrivDir,
        examCode: 'demo-f',
      });
      expect(explicitDemoMissing.ok).toBe(false);
      expect(explicitDemoMissing.privateFilesScanned).toBe(0);
      expect(explicitDemoMissing.error).toMatch(/No private graded files found for exam "demo-f"/);

      const explicitCcdvMissing = await checkPrivateContentOverlap({
        repoRoot: REPO_ROOT,
        privateDir: ccarOnlyPrivDir,
        examCode: 'ccdv-f',
      });
      expect(explicitCcdvMissing.ok).toBe(false);
      expect(explicitCcdvMissing.privateFilesScanned).toBe(0);
      expect(explicitCcdvMissing.error).toMatch(/No private graded files found for exam "ccdv-f"/);

      // 3. Synthetic private dir with topic-tests/demo-f/ only -> auto-scan FAILS CLOSED (missing ccar-f),
      //    while explicit examCode: 'demo-f' PASSES (clean) and catches overlap against tests/fixtures/demo-f!
      const demoOnlyPrivDir = path.join(tmpDir, 'demo-only-private');
      await fs.mkdir(path.join(demoOnlyPrivDir, 'topic-tests', 'demo-f'), { recursive: true });
      await fs.writeFile(
        path.join(demoOnlyPrivDir, 'topic-tests', 'demo-f', 'tt-demof-clean.yaml'),
        [
          'form_id: demof-tt-clean',
          'items:',
          '  - item_id: demof_item_clean_01',
          '    stem_markdown: "A harbor lighthouse keeper polishes Fresnel prisms before autumn coastal storms arrive."',
        ].join('\n'),
        'utf8'
      );

      const autoDemoOnly = await checkPrivateContentOverlap({
        repoRoot: REPO_ROOT,
        privateDir: demoOnlyPrivDir,
      });
      expect(autoDemoOnly.ok).toBe(false);
      expect(autoDemoOnly.error).toMatch(/No private graded files found for required exam "ccar-f"/);

      const explicitDemoClean = await checkPrivateContentOverlap({
        repoRoot: REPO_ROOT,
        privateDir: demoOnlyPrivDir,
        examCode: 'demo-f',
      });
      expect(explicitDemoClean.ok).toBe(true);
      expect(explicitDemoClean.privateFilesScanned).toBe(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('CLI gates explicit --exam demo-f behind test adapters while allowing production --exam ccar-f in normal shells', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-overlap-cli-'));
    try {
      const privDir = path.join(tmpDir, 'private');
      await fs.mkdir(path.join(privDir, 'topic-tests', 'demo-f'), { recursive: true });
      await fs.writeFile(
        path.join(privDir, 'topic-tests', 'tt-ccar-cli.yaml'),
        [
          'form_id: tt-ccar-cli',
          'items:',
          '  - item_id: item_ccar_cli_01',
          '    stem_markdown: "A botanical greenhouse calibrates mist nozzles across fourteen terraced fern shelves."',
        ].join('\n'),
        'utf8'
      );
      await fs.writeFile(
        path.join(privDir, 'topic-tests', 'demo-f', 'tt-demof-cli.yaml'),
        [
          'form_id: demof-tt-cli',
          'items:',
          '  - item_id: demof_item_cli_01',
          '    stem_markdown: "A desert observatory aligns twin copper mirrors during dry winter equinoxes."',
        ].join('\n'),
        'utf8'
      );

      const baseNormalEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'development' };
      delete baseNormalEnv.INTROSPECT_TEST_ADAPTERS;
      delete baseNormalEnv.VERCEL_ENV;

      // 1. Production --exam ccar-f works in normal shell without INTROSPECT_TEST_ADAPTERS
      const prodCli = spawnSync(
        'pnpm',
        [
          'exec',
          'tsx',
          'scripts/check-look-lock-overlap.ts',
          '--private-dir',
          privDir,
          '--exam',
          'ccar-f',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8', env: baseNormalEnv }
      );
      expect(prodCli.status, prodCli.stderr).toBe(0);
      expect(prodCli.stdout).toContain(DEMO_F_PUBLIC_FIXTURE_REL_DIR);

      // 2. Explicit --exam demo-f FAILS CLOSED in normal shell without INTROSPECT_TEST_ADAPTERS
      const blockedDemoCli = spawnSync(
        'pnpm',
        [
          'exec',
          'tsx',
          'scripts/check-look-lock-overlap.ts',
          '--private-dir',
          privDir,
          '--exam',
          'demo-f',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8', env: baseNormalEnv }
      );
      expect(blockedDemoCli.status).not.toBe(0);
      expect(blockedDemoCli.stderr).toMatch(/Unknown exam code "demo-f"/);

      // 3. Explicit --exam demo-f SUCCEEDS when INTROSPECT_TEST_ADAPTERS=1 in non-production shell
      const allowedDemoCli = spawnSync(
        'pnpm',
        [
          'exec',
          'tsx',
          'scripts/check-look-lock-overlap.ts',
          '--private-dir',
          privDir,
          '--exam',
          'demo-f',
        ],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          env: { ...baseNormalEnv, INTROSPECT_TEST_ADAPTERS: '1' },
        }
      );
      expect(allowedDemoCli.status, allowedDemoCli.stderr).toBe(0);

      // 4. Explicit --exam demo-f FAILS CLOSED in production/preview even if INTROSPECT_TEST_ADAPTERS=1
      const prodBlockedDemoCli = spawnSync(
        'pnpm',
        [
          'exec',
          'tsx',
          'scripts/check-look-lock-overlap.ts',
          '--private-dir',
          privDir,
          '--exam',
          'demo-f',
        ],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          env: { ...baseNormalEnv, VERCEL_ENV: 'preview', INTROSPECT_TEST_ADAPTERS: '1' },
        }
      );
      expect(prodBlockedDemoCli.status).not.toBe(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);
});
