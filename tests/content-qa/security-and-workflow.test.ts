import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import {
  formatSafeAggregateDraftPrMarkdown,
  formatSafeAggregateReleaseGatesMarkdown,
  toSafeAggregateDraftPrReport,
  toSafeAggregateReleaseGatesReport,
} from '@/lib/content/qa/safe-aggregate';
import { validateContentRelease } from '@/lib/content/qa/validator';
import {
  ReleaseGateError,
  activateRelease,
  publishRelease,
} from '@/lib/content/release-cli';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { createFullCourseFixture, type FullCourseFixtureHandle } from './full-course-fixture';

const execFileAsync = promisify(execFile);
const WORKFLOW_PATH = path.resolve(process.cwd(), '.github/workflows/content-qa.yml');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

interface WorkflowStep {
  id?: string;
  name?: string;
  uses?: string;
  if?: string;
  run?: string;
  'working-directory'?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

interface WorkflowJob {
  name?: string;
  if?: string;
  environment?: string | { name?: string };
  permissions?: Record<string, string>;
  services?: Record<string, { image?: string }>;
  steps: WorkflowStep[];
}

interface WorkflowDoc {
  name: string;
  on: {
    pull_request?: Record<string, unknown>;
    push?: { branches?: string[] };
    workflow_dispatch?: {
      inputs?: Record<string, Record<string, unknown>>;
    };
  };
  permissions?: Record<string, string>;
  jobs: Record<string, WorkflowJob>;
}

describe('Content QA security boundary, safe-aggregate-only output & private prerequisite fail-closed gates', () => {
  describe('.github/workflows/content-qa.yml security & pinning invariants', () => {
    it('keeps PR QA secret-free and pins protected private QA to immutable commits', async () => {
      const rawYaml = await fs.readFile(WORKFLOW_PATH, 'utf8');
      const doc = parseYaml(rawYaml) as WorkflowDoc;

      expect(doc.permissions).toEqual({ contents: 'read' });
      expect(doc.on.push?.branches).toEqual(['staging']);

      for (const name of ['public_ref', 'private_ref']) {
        const input = doc.on.workflow_dispatch?.inputs?.[name];
        expect(input?.required).toBe(true);
        expect(input?.default).toBeUndefined();
      }

      // 1. Public pull_request job MUST be 100% secret-free and NEVER touch introspect-content
      const publicJob = doc.jobs['content-qa-public'];
      expect(publicJob, 'Expected job "content-qa-public" in content-qa.yml').toBeDefined();
      expect(publicJob.if).toBe("github.event_name == 'pull_request'");

      const publicJobSerialized = JSON.stringify(publicJob);
      expect(publicJobSerialized).not.toMatch(/secrets\./i);
      expect(publicJobSerialized).not.toMatch(/CONTENT_DEPLOY_KEY/i);
      expect(publicJobSerialized).not.toMatch(/introspect-content/i);
      expect(publicJobSerialized).not.toMatch(/content-private/i);
      expect(publicJobSerialized).not.toMatch(/content-qa-report/i);

      // Pinned versions in public job (digest-pinned Postgres + SHA-pinned GitHub Actions)
      expect(publicJob.services?.postgres?.image).toMatch(
        /^postgres:18\.7-trixie@sha256:[a-f0-9]{64}$/
      );
      const pubPnpmStep = publicJob.steps.find((s) => s.uses?.startsWith('pnpm/action-setup@'));
      expect(pubPnpmStep?.uses).toMatch(/^pnpm\/action-setup@[a-f0-9]{40}$/);
      expect(pubPnpmStep?.with?.version).toBeUndefined();
      const pubNodeStep = publicJob.steps.find((s) => s.uses?.startsWith('actions/setup-node@'));
      expect(String(pubNodeStep?.with?.['node-version'])).toBe('26.15.0');
      expect(publicJob.steps.some((s) => (s.run ?? '').includes('pnpm install --frozen-lockfile'))).toBe(
        true
      );
      expect(
        publicJob.steps.some(
          (s) =>
            (s.run ?? '').includes('pnpm content:cli validate') &&
            (s.run ?? '').includes('--public-dir content') &&
            (s.run ?? '').includes('--public-only')
        )
      ).toBe(true);
      expect(
        publicJob.steps.some((s) => (s.run ?? '').includes('pnpm test tests/content-qa'))
      ).toBe(true);

      // Every GitHub Action across both jobs MUST be full 40-char commit-SHA pinned
      for (const job of Object.values(doc.jobs)) {
        for (const step of job.steps) {
          if (step.uses) {
            expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
          }
        }
      }

      // 2. Private QA authenticates only inside the protected staging environment.
      const privateJob = doc.jobs['content-qa-private'];
      expect(privateJob, 'Expected job "content-qa-private" in content-qa.yml').toBeDefined();
      expect(privateJob.if).toContain(
        "github.event_name == 'push' && github.ref == 'refs/heads/staging'"
      );
      expect(privateJob.if).toContain("github.event_name == 'workflow_dispatch'");
      expect(privateJob.if).toContain(
        "github.ref == 'refs/heads/main' || github.ref == 'refs/heads/staging'"
      );
      expect(privateJob.if).not.toContain('pull_request');
      const envName =
        typeof privateJob.environment === 'string'
          ? privateJob.environment
          : privateJob.environment?.name;
      expect(envName).toBe('staging');

      // Pinned versions in private job (pnpm version comes solely from package.json#packageManager)
      const privPnpmStep = privateJob.steps.find((s) => s.uses?.startsWith('pnpm/action-setup@'));
      expect(privPnpmStep?.uses).toMatch(/^pnpm\/action-setup@[a-f0-9]{40}$/);
      expect(privPnpmStep?.with?.version).toBeUndefined();
      const privNodeStep = privateJob.steps.find((s) => s.uses?.startsWith('actions/setup-node@'));
      expect(String(privNodeStep?.with?.['node-version'])).toBe('26.15.0');

      // The refs guard runs before there is any checkout or access to the deploy key.
      const dataRefs = privateJob.steps[0];
      expect(dataRefs.id).toBe('data-refs');
      expect(dataRefs.env?.PUBLIC_SHA).toBe(
        "${{ github.event_name == 'push' && github.sha || inputs.public_ref }}"
      );
      expect(dataRefs.env?.PRIVATE_SHA).toBe(
        "${{ github.event_name == 'push' && vars.STAGING_CONTENT_RC_SHA || inputs.private_ref }}"
      );
      expect(dataRefs.run).toBeTruthy();
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-ci-data-refs-'));
      try {
        const outputPath = path.join(tmpDir, 'outputs');
        const publicSha = 'a'.repeat(40);
        const privateSha = 'b'.repeat(40);
        const guardEnv = { ...process.env, GITHUB_OUTPUT: outputPath };
        for (const [publicRef, privateRef] of [
          ['main', privateSha],
          [publicSha, ''],
          [publicSha, 'abc123'],
        ]) {
          await expect(
            execFileAsync('bash', ['-c', dataRefs.run!], {
              env: { ...guardEnv, PUBLIC_SHA: publicRef, PRIVATE_SHA: privateRef },
            })
          ).rejects.toMatchObject({ code: 1 });
        }
        await execFileAsync('bash', ['-c', dataRefs.run!], {
          env: { ...guardEnv, PUBLIC_SHA: publicSha, PRIVATE_SHA: privateSha },
        });
        expect(await fs.readFile(outputPath, 'utf8')).toBe(
          `public_sha=${publicSha}\nprivate_sha=${privateSha}\n`
        );
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }

      // Trusted validator code is pinned to the workflow commit. Other checkouts are data.
      const checkoutSteps = privateJob.steps.filter((s) => s.uses?.startsWith('actions/checkout@'));
      expect(checkoutSteps.length).toBeGreaterThanOrEqual(3);
      const validatorCheckout = checkoutSteps[0];
      expect(validatorCheckout.with?.ref).toBe('${{ github.sha }}');
      const publicDataCheckout = checkoutSteps.find((s) => s.with?.path === 'content-public-data');
      expect(publicDataCheckout?.with?.ref).toBe('${{ steps.data-refs.outputs.public_sha }}');
      expect(String(publicDataCheckout?.with?.['sparse-checkout']).trim()).toBe('content');
      const privateContentCheckout = checkoutSteps.find(
        (s) => String(s.with?.repository ?? '') === 'SiddharthMuramkar/introspect-content'
      );
      expect(privateContentCheckout).toBeDefined();
      expect(privateContentCheckout?.with?.ref).toBe('${{ steps.data-refs.outputs.private_sha }}');
      expect(privateContentCheckout?.with?.['persist-credentials']).toBe(false);
      expect(String(privateContentCheckout?.with?.['ssh-key'] ?? '')).toContain(
        'secrets.CONTENT_DEPLOY_KEY'
      );

      // NEVER runs pnpm install inside content data or private content directories
      for (const step of privateJob.steps) {
        if ((step.run ?? '').includes('pnpm install')) {
          expect(step['working-directory']).toBeUndefined();
        }
      }

      // Require the protected deploy key. The dedicated verifier owns the read-only push proof.
      const privateScripts = privateJob.steps.map((s) => s.run ?? '').join('\n');
      expect(privateScripts).toMatch(/CONTENT_DEPLOY_KEY/);
      expect(privateScripts).not.toMatch(/git push/);

      // Fail-closed private prerequisite directory & sample fingerprints verification
      expect(privateScripts).toContain('topic-tests');
      expect(privateScripts).toContain('mock-exams');
      expect(privateScripts).toContain('approvals');
      expect(privateScripts).toContain('exam-guide-v1.2-samples');

      // Safe aggregate-only + release-mode enforced in private lane (never uploads unredacted private reports)
      expect(privateScripts).toContain('--safe-aggregate-only');
      expect(privateScripts).toContain('--release-mode');
      expect(rawYaml).toContain('environment protection');
      const uploadStep = privateJob.steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'));
      expect(uploadStep).toBeDefined();
      const uploadPath = String(uploadStep?.with?.path ?? '');
      expect(uploadPath).toContain('aggregate');
      expect(uploadPath).not.toContain('content-qa-report.json');
    });

    it('keeps verify-content-deploy-keys.yml scoped to staging/main with reviewer-gated read-only proof and no PR trigger', async () => {
      const verifierPath = path.resolve(
        process.cwd(),
        '.github/workflows/verify-content-deploy-keys.yml'
      );
      const rawYaml = await fs.readFile(verifierPath, 'utf8');
      const doc = parseYaml(rawYaml) as WorkflowDoc;

      expect(doc.permissions).toEqual({ contents: 'read' });
      expect(doc.on.pull_request).toBeUndefined();
      expect(doc.on.push?.branches).toEqual(['staging']);
      expect(doc.on.workflow_dispatch).toBeDefined();

      const repoAbsenceJob = doc.jobs['verify-repo-secret-absent'];
      expect(repoAbsenceJob).toBeDefined();
      expect(repoAbsenceJob.environment).toBeUndefined();
      expect(repoAbsenceJob.if).toContain(
        "github.event_name == 'push' && github.ref == 'refs/heads/staging'"
      );
      expect(repoAbsenceJob.if).not.toContain('pull_request');

      const stagingKeyJob = doc.jobs['verify-staging-env-key'];
      expect(stagingKeyJob).toBeDefined();
      const envName =
        typeof stagingKeyJob.environment === 'string'
          ? stagingKeyJob.environment
          : stagingKeyJob.environment?.name;
      expect(envName).toBe('staging');
      expect(stagingKeyJob.if).toContain(
        "github.event_name == 'push' && github.ref == 'refs/heads/staging'"
      );
      expect(stagingKeyJob.if).toContain(
        "github.ref == 'refs/heads/main' || github.ref == 'refs/heads/staging'"
      );
      expect(stagingKeyJob.if).not.toContain('pull_request');

      const checkoutStep = stagingKeyJob.steps.find((s) => s.uses?.startsWith('actions/checkout@'));
      expect(checkoutStep).toBeDefined();
      expect(checkoutStep?.uses).toMatch(/^actions\/checkout@[a-f0-9]{40}$/);
      expect(checkoutStep?.with?.repository).toBe('SiddharthMuramkar/introspect-content');
      expect(String(checkoutStep?.with?.['ssh-key'] ?? '')).toContain(
        'secrets.CONTENT_DEPLOY_KEY'
      );

      const scripts = stagingKeyJob.steps.map((s) => s.run ?? '').join('\n');
      expect(scripts).toMatch(/git push --dry-run/);
      expect(scripts).toMatch(/read only/i);
      expect(scripts).toMatch(/rm -rf \.git/);
    });

    it('pins pnpm once via package.json packageManager and omits conflicting with.version in all pnpm/action-setup workflows', async () => {
      const pkg = JSON.parse(
        await fs.readFile(path.resolve(process.cwd(), 'package.json'), 'utf8')
      ) as { packageManager?: string };
      expect(pkg.packageManager).toBe('pnpm@12.21.0');

      const workflowsDir = path.resolve(process.cwd(), '.github/workflows');
      const workflowFiles = (await fs.readdir(workflowsDir))
        .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
        .sort();

      const pnpmWorkflowsChecked: string[] = [];
      for (const file of workflowFiles) {
        const raw = await fs.readFile(path.join(workflowsDir, file), 'utf8');
        const doc = parseYaml(raw) as WorkflowDoc;
        let sawPnpmSetup = false;

        for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
          for (const step of job.steps ?? []) {
            if (step.uses?.startsWith('pnpm/action-setup@')) {
              sawPnpmSetup = true;
              expect(
                step.uses,
                `${file} job "${jobId}" must pin pnpm/action-setup to a full 40-char commit SHA`
              ).toMatch(/^pnpm\/action-setup@[a-f0-9]{40}$/);
              expect(
                step.with?.version,
                `${file} job "${jobId}" must not set with.version on pnpm/action-setup when package.json sets packageManager`
              ).toBeUndefined();
            }
          }
        }

        if (sawPnpmSetup) {
          pnpmWorkflowsChecked.push(file);
        }
      }

      expect(pnpmWorkflowsChecked).toEqual([
        'app-ci.yml',
        'content-qa.yml',
        'weekly-drift-monitor.yml',
      ]);
    });
  });

  describe('--safe-aggregate-only output sanitizer & zero private matched text on stdout', () => {
    it('never emits private matched text on stdout and supports local-only --private-diagnostics-out while keeping stdout/public artifacts strictly safe-aggregate-only', async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t38-safe-agg-'));
      try {
        await fs.cp(MILESTONE_1_DIR, tmpDir, { recursive: true });
        const ttPath = path.join(tmpDir, 'topic-tests/tt-1-3-end.yaml');
        const tt = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
          items: Array<{
            item_id: string;
            stem_markdown: string;
            options: Array<{ option_id: string; text_markdown: string }>;
            answer_key: {
              correct_option_id: string;
              explanation_summary: string;
              per_option_rationales: Record<string, string>;
            };
          }>;
        };

        const SENTINEL_STEM = 'SENTINEL_PRIVATE_STEM_TOKEN_88421_BEDROCK_VIOLATION';
        const SENTINEL_OPT = 'SENTINEL_PRIVATE_OPTION_TEXT_77319';
        const SENTINEL_RATIONALE = 'SENTINEL_PRIVATE_RATIONALE_TEXT_66208';
        const SENTINEL_EXPLANATION = 'SENTINEL_PRIVATE_EXPLANATION_55197';
        const SENTINEL_ITEM_ID = tt.items[0].item_id;
        const SENTINEL_KEY_OPT = tt.items[0].answer_key.correct_option_id;

        // Inject a §17 violation + option imbalance so BOTH blockers and warnings exist!
        tt.items[0].stem_markdown = `${SENTINEL_STEM} deploying on Amazon Bedrock with enterprise SSO.`;
        tt.items[0].options[0].text_markdown = `${SENTINEL_OPT} ${'extra verbose words '.repeat(35)}`;
        tt.items[0].answer_key.explanation_summary = SENTINEL_EXPLANATION;
        tt.items[0].answer_key.per_option_rationales[SENTINEL_KEY_OPT] = SENTINEL_RATIONALE;
        await fs.writeFile(ttPath, stringifyYaml(tt), 'utf8');

        // 1. Even standard Draft PR report MUST NOT echo private stem/option/rationale/matchedText!
        const rawReport = await validateContentRelease({ publicDir: tmpDir });
        expect(rawReport.ok).toBe(false);
        expect(rawReport.blockers.length).toBeGreaterThan(0);
        const rawSerialized = JSON.stringify(rawReport);
        expect(rawSerialized).not.toContain(SENTINEL_STEM);
        expect(rawSerialized).not.toContain(SENTINEL_OPT);
        expect(rawSerialized).not.toContain(SENTINEL_RATIONALE);
        expect(rawSerialized).not.toContain(SENTINEL_EXPLANATION);
        expect(rawSerialized).not.toContain('matched "Amazon Bedrock"');

        // 2. Programmatic safe-aggregate-only sanitizer strips item IDs, paths, messages, and details too!
        const safeReport = toSafeAggregateDraftPrReport(rawReport);
        const safeJson = JSON.stringify(safeReport);
        const safeMd = formatSafeAggregateDraftPrMarkdown(safeReport);

        for (const payload of [safeJson, safeMd]) {
          expect(payload).not.toContain(SENTINEL_STEM);
          expect(payload).not.toContain(SENTINEL_OPT);
          expect(payload).not.toContain(SENTINEL_RATIONALE);
          expect(payload).not.toContain(SENTINEL_EXPLANATION);
          expect(payload).not.toContain(SENTINEL_ITEM_ID);
          expect(payload).not.toContain(SENTINEL_KEY_OPT);
          expect(payload).not.toContain('Amazon Bedrock');
          expect(payload).not.toContain(tmpDir);
        }

        expect(safeReport.mode).toBe('safe_aggregate_only');
        expect(safeReport.ok).toBe(false);
        expect(safeReport.blockerCountsByCode['SECTION_17_EXCLUSION_VIOLATION']).toBeGreaterThanOrEqual(1);
        expect(safeReport.counts.totalItems).toBe(10);

        // 3. CLI subprocess with --safe-aggregate-only + local --private-diagnostics-out
        const outJson = path.join(tmpDir, 'agg.json');
        const outMd = path.join(tmpDir, 'agg.md');
        const privateDiagOut = path.join(tmpDir, 'private-diag.json');
        let exitCode: number | undefined;
        let stdout = '';
        try {
          await execFileAsync(
            'pnpm',
            [
              'exec',
              'tsx',
              'scripts/content-cli.ts',
              'validate',
              '--public-dir',
              tmpDir,
              '--safe-aggregate-only',
              '--json',
              '--out-json',
              outJson,
              '--out-md',
              outMd,
              '--private-diagnostics-out',
              privateDiagOut,
            ],
            { cwd: process.cwd() }
          );
        } catch (err) {
          const e = err as { code?: number; stdout?: string };
          exitCode = e.code;
          stdout = e.stdout ?? '';
        }

        expect(exitCode).toBe(1);
        const parsedStdout = JSON.parse(stdout.trim());
        expect(parsedStdout.mode).toBe('safe_aggregate_only');
        expect(parsedStdout.ok).toBe(false);

        const diskJson = await fs.readFile(outJson, 'utf8');
        const diskMd = await fs.readFile(outMd, 'utf8');
        for (const text of [stdout, diskJson, diskMd]) {
          expect(text).not.toContain(SENTINEL_STEM);
          expect(text).not.toContain(SENTINEL_OPT);
          expect(text).not.toContain(SENTINEL_RATIONALE);
          expect(text).not.toContain(SENTINEL_EXPLANATION);
          expect(text).not.toContain(SENTINEL_ITEM_ID);
          expect(text).not.toContain(SENTINEL_KEY_OPT);
          expect(text).not.toContain('Amazon Bedrock');
        }
        // Private local diagnostics file was written separately (not on stdout!)
        const privDiag = JSON.parse(await fs.readFile(privateDiagOut, 'utf8'));
        expect(Array.isArray(privDiag.blockers)).toBe(true);
        expect(privDiag.blockers.length).toBeGreaterThan(0);

        // 4. Release gates safe-aggregate sanitizer strips raw blocker messages/details too
        const safeGateReport = toSafeAggregateReleaseGatesReport(
          {
            ok: false,
            evaluatedAt: new Date().toISOString(),
            releaseProfile: 'full_course',
            namespace: 'cca-f-test-ns',
            gates: {
              privatePrerequisites: { passed: true, blockerCount: 0, sampleFingerprintsChecked: 12 },
              draftPrQa: { passed: false, blockerCount: 1, warningCount: 0 },
              inventoryAndSplits: { passed: true, blockerCount: 0 },
              approvalsAndAdjudications: { passed: true, blockerCount: 0 },
              pineconeAnchorsAndEval: {
                passed: true,
                blockerCount: 0,
                checkedSourceRefs: 5,
                unresolvedRefs: 0,
              },
            },
            blockers: [
              {
                code: 'SECTION_17_EXCLUSION_VIOLATION',
                severity: 'blocker',
                category: 'section_17',
                targetType: 'item',
                targetId: SENTINEL_ITEM_ID,
                message: `Leak test: ${SENTINEL_STEM} ${SENTINEL_RATIONALE}`,
                detail: { matchedText: SENTINEL_OPT, answerKey: SENTINEL_KEY_OPT },
              },
            ],
            warnings: [],
          },
          { manifestHash: 'a'.repeat(64) }
        );
        const gateJson = JSON.stringify(safeGateReport);
        const gateMd = formatSafeAggregateReleaseGatesMarkdown(safeGateReport);
        for (const text of [gateJson, gateMd]) {
          expect(text).not.toContain(SENTINEL_STEM);
          expect(text).not.toContain(SENTINEL_OPT);
          expect(text).not.toContain(SENTINEL_RATIONALE);
          expect(text).not.toContain(SENTINEL_ITEM_ID);
          expect(text).not.toContain(SENTINEL_KEY_OPT);
          expect(text).toContain('SECTION_17_EXCLUSION_VIOLATION');
        }
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('strict path containment (.. traversal & escaping symlink rejection)', () => {
    it('rejects .. traversal and escaping symlinks on lessons, assets, scenarios, approvals, and --fingerprints-file', async () => {
      const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t38-outside-'));
      const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t38-contain-'));
      try {
        await fs.cp(MILESTONE_1_DIR, workDir, { recursive: true });
        const outsideFile = path.join(outsideDir, 'escaped-secret.yaml');
        await fs.writeFile(outsideFile, 'schema_version: 1\nsamples: []\n', 'utf8');

        // 1. Escaping symlink inside lessons/ -> MUST be rejected via realpath containment!
        const escapedLesson = path.join(workDir, 'lessons/escaped-lesson.yaml');
        await fs.symlink(outsideFile, escapedLesson);
        const manifestPath = path.join(workDir, 'release-manifest.yaml');
        const origManifest = await fs.readFile(manifestPath, 'utf8');
        const m1 = parseYaml(origManifest) as { lessons: string[] };
        m1.lessons.push('lessons/escaped-lesson.yaml');
        await fs.writeFile(manifestPath, stringifyYaml(m1), 'utf8');

        const symLessonReport = await validateContentRelease({ publicDir: workDir });
        expect(symLessonReport.ok).toBe(false);
        expect(
          symLessonReport.blockers.some((b) => /containment|escapes|symlink/i.test(b.message))
        ).toBe(true);

        // Restore manifest & remove symlink
        await fs.writeFile(manifestPath, origManifest, 'utf8');
        await fs.rm(escapedLesson);

        // 2. Lexical .. traversal in release-manifest.yaml -> MUST be rejected!
        const m2 = parseYaml(origManifest) as { lessons: string[] };
        m2.lessons.push('../outside-lesson.yaml');
        await fs.writeFile(manifestPath, stringifyYaml(m2), 'utf8');
        const traversalReport = await validateContentRelease({ publicDir: workDir });
        expect(traversalReport.ok).toBe(false);
        expect(
          traversalReport.blockers.some((b) => /traversal|escapes/i.test(b.message))
        ).toBe(true);
        await fs.writeFile(manifestPath, origManifest, 'utf8');

        // 3. Escaping symlink for --fingerprints-file inside workDir -> MUST be rejected!
        const escapedFpLink = path.join(workDir, 'escaped-fp.yaml');
        await fs.symlink(outsideFile, escapedFpLink);
        const symFpReport = await validateContentRelease({
          publicDir: workDir,
          fingerprintsFile: escapedFpLink,
        });
        expect(symFpReport.ok).toBe(false);
        expect(
          symFpReport.blockers.some((b) => /containment|outside allowed/i.test(b.message))
        ).toBe(true);

        // 4. Relative .. traversal on --public-dir -> MUST be rejected!
        const badRelDirReport = await validateContentRelease({
          publicDir: '../../etc',
        });
        expect(badRelDirReport.ok).toBe(false);
        expect(
          badRelDirReport.blockers.some((b) => /traversal|escapes/i.test(b.message))
        ).toBe(true);
      } finally {
        await fs.rm(outsideDir, { recursive: true, force: true });
        await fs.rm(workDir, { recursive: true, force: true });
      }
    });
  });

  describe('fail-closed 12-sample fingerprints, immutable release binding & private prerequisites', () => {
    let db: IsolatedTestDatabase;
    let pool: Pool;
    let full: FullCourseFixtureHandle;

    beforeAll(async () => {
      db = await createIsolatedTestDatabase('t38_sec_prereq');
      await runMigrations({ connectionString: db.connectionString });
      pool = new Pool({ connectionString: db.connectionString });
      full = await createFullCourseFixture();
    });

    afterAll(async () => {
      await full.cleanup();
      await pool.end();
      await db.drop();
    });

    it('hard-blocks validate --release-mode, publish, and activate when < 12, duplicate, empty-shingle, missing, or mismatched sample fingerprints are provided', async () => {
      // 1a. validate --release-mode with 0 fingerprints -> MUST fail!
      const noFpValidate = await validateContentRelease({
        publicDir: MILESTONE_1_DIR,
        releaseMode: true,
      });
      expect(noFpValidate.ok).toBe(false);
      expect(
        noFpValidate.blockers.some((b) => b.code === 'GATE0_MISSING_SAMPLE_FINGERPRINTS')
      ).toBe(true);

      // 1b. validate --release-mode with 11 fingerprints (< 12) -> MUST fail!
      const elevenFp = await validateContentRelease({
        publicDir: MILESTONE_1_DIR,
        releaseMode: true,
        sampleFingerprints: full.sampleFingerprints.slice(0, 11),
      });
      expect(elevenFp.ok).toBe(false);
      expect(elevenFp.blockers.some((b) => b.code === 'GATE0_MISSING_SAMPLE_FINGERPRINTS')).toBe(
        true
      );

      // 1c. validate --release-mode with 12 entries containing duplicate stem_sha256 -> MUST fail!
      const dupHashFps = [
        ...full.sampleFingerprints.slice(0, 11),
        { ...full.sampleFingerprints[0], sample_id: 'eg_v1_2_dup_12' },
      ];
      const dupFpValidate = await validateContentRelease({
        publicDir: MILESTONE_1_DIR,
        releaseMode: true,
        sampleFingerprints: dupHashFps,
      });
      expect(dupFpValidate.ok).toBe(false);
      expect(
        dupFpValidate.blockers.some((b) => /duplicate.*stem_sha256|distinct/i.test(b.message))
      ).toBe(true);

      // 1d. validate --release-mode with 12 entries where one has empty shingle_hashes -> MUST fail!
      const emptyShingleFps = [
        ...full.sampleFingerprints.slice(0, 11),
        { ...full.sampleFingerprints[11], shingle_hashes: [] },
      ];
      const emptyShingleValidate = await validateContentRelease({
        publicDir: MILESTONE_1_DIR,
        releaseMode: true,
        sampleFingerprints: emptyShingleFps,
      });
      expect(emptyShingleValidate.ok).toBe(false);
      expect(
        emptyShingleValidate.blockers.some((b) => /shingle_hashes/i.test(b.message))
      ).toBe(true);

      // 1e. validate --release-mode on full-course fixture WITH 12 distinct canonical fingerprints -> PASSES!
      const validReleaseValidate = await validateContentRelease({
        publicDir: full.dir,
        releaseMode: true,
      });
      expect(validReleaseValidate.ok).toBe(true);

      // 2. Remove fingerprints reference from release-manifest.yaml -> publish MUST fail closed!
      const noFpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t38-nofp-'));
      try {
        await fs.cp(full.dir, noFpDir, { recursive: true });
        const manifestPath = path.join(noFpDir, 'release-manifest.yaml');
        const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as Record<string, unknown>;
        delete manifest.fingerprints;
        await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

        await expect(
          publishRelease({
            dir: noFpDir,
            releaseId: 'rel-no-fingerprints',
            namespace: full.namespace,
            databaseUrl: db.connectionString,
            releaseProfile: 'full_course',
            pineconeAdapter: full.pineconeAdapter,
          })
        ).rejects.toThrow(/GATE0_MISSING_SAMPLE_FINGERPRINTS|sample.*fingerprint/i);
      } finally {
        await fs.rm(noFpDir, { recursive: true, force: true });
      }

      // 3. Publish valid full-course release with explicit --fingerprints-file,
      //    then verify activate with exact matching --fingerprints-file PASSES,
      //    activate with DIFFERENT --fingerprints-file HARD-BLOCKS (binding mismatch!),
      //    and tampering with binding digest in Postgres HARD-BLOCKS!
      await publishRelease({
        dir: full.dir,
        fingerprintsFile: full.fingerprintsFile,
        releaseId: 'rel-activate-fp-check',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: full.pineconeAdapter,
      });

      // Outside-cwd --fingerprints-file WITHOUT explicit --private-dir MUST fail closed (path containment)
      await expect(
        activateRelease({
          releaseId: 'rel-activate-fp-check',
          namespace: full.namespace,
          fingerprintsFile: full.fingerprintsFile,
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter: full.pineconeAdapter,
        })
      ).rejects.toThrow(/Path containment violation/i);

      // Exact matching --fingerprints-file inside --private-dir on activate -> PASSES!
      const actOk = await activateRelease({
        releaseId: 'rel-activate-fp-check',
        namespace: full.namespace,
        privateDir: full.dir,
        fingerprintsFile: full.fingerprintsFile,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(actOk.ok).toBe(true);

      // Different 12-fingerprint file on activate -> HARD-BLOCKS (immutable release binding mismatch!)
      const altFpPath = path.join(full.dir, 'fingerprints', 'alt-12-samples.yaml');
      const altFps = full.sampleFingerprints.map((fp, i) => ({
        ...fp,
        sample_id: `alt_sample_${i + 1}`,
      }));
      await fs.writeFile(altFpPath, stringifyYaml({ schema_version: 1, samples: altFps }), 'utf8');
      try {
        await expect(
          activateRelease({
            releaseId: 'rel-activate-fp-check',
            namespace: full.namespace,
            privateDir: full.dir,
            fingerprintsFile: altFpPath,
            databaseUrl: db.connectionString,
            releaseProfile: 'full_course',
            pineconeAdapter: full.pineconeAdapter,
          })
        ).rejects.toThrow(/GATE0_SAMPLE_FINGERPRINTS_BINDING_MISMATCH|binding/i);
      } finally {
        await fs.rm(altFpPath, { force: true });
      }

      // Tampering with binding SHA-256 in Postgres -> HARD-BLOCKS!
      await pool.query(
        `UPDATE content_releases
            SET manifest_json = jsonb_set(manifest_json, '{qa_metadata,sample_fingerprints_binding_sha256}', '"${'0'.repeat(64)}"'::jsonb)
          WHERE id = $1`,
        ['rel-activate-fp-check']
      );
      await expect(
        activateRelease({
          releaseId: 'rel-activate-fp-check',
          namespace: full.namespace,
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter: full.pineconeAdapter,
        })
      ).rejects.toThrow(/GATE0_SAMPLE_FINGERPRINTS_BINDING_MISMATCH|binding/i);

      // Stripping sample_fingerprints_checked to 0 in Postgres -> HARD-BLOCKS!
      await pool.query(
        `UPDATE content_releases
            SET manifest_json = jsonb_set(manifest_json, '{qa_metadata,sample_fingerprints_checked}', '0'::jsonb)
          WHERE id = $1`,
        ['rel-activate-fp-check']
      );
      await expect(
        activateRelease({
          releaseId: 'rel-activate-fp-check',
          namespace: full.namespace,
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter: full.pineconeAdapter,
        })
      ).rejects.toThrow(/GATE0_MISSING_SAMPLE_FINGERPRINTS|sample.*fingerprint/i);
    });

    it('hard-blocks publish AND activate when private graded bank prerequisite is missing', async () => {
      // 1. Split manifest referencing private:topic-tests/... without --private-dir -> publish MUST fail closed!
      const splitPubDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t38-nopriv-'));
      try {
        await fs.cp(full.dir, splitPubDir, { recursive: true });
        await fs.rm(path.join(splitPubDir, 'topic-tests'), { recursive: true, force: true });
        const manifestPath = path.join(splitPubDir, 'release-manifest.yaml');
        const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
          topic_tests: string[];
        };
        manifest.topic_tests = manifest.topic_tests.map((p) => `private:${p}`);
        await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

        await expect(
          publishRelease({
            dir: splitPubDir,
            releaseId: 'rel-no-private-bank',
            namespace: full.namespace,
            databaseUrl: db.connectionString,
            releaseProfile: 'full_course',
            pineconeAdapter: full.pineconeAdapter,
          })
        ).rejects.toThrow(/private-dir|private path|GATE0_MISSING_PRIVATE_GRADED_BANK/i);

        // Also fails closed when --private-dir points to a non-existent directory
        await expect(
          publishRelease({
            dir: splitPubDir,
            privateDir: path.join(splitPubDir, 'nonexistent-private-dir'),
            releaseId: 'rel-missing-private-dir',
            namespace: full.namespace,
            databaseUrl: db.connectionString,
            releaseProfile: 'full_course',
            pineconeAdapter: full.pineconeAdapter,
          })
        ).rejects.toThrow(ReleaseGateError);
      } finally {
        await fs.rm(splitPubDir, { recursive: true, force: true });
      }

      // 2. Missing server-only item_keys in Postgres hard-blocks activateRelease!
      await publishRelease({
        dir: full.dir,
        releaseId: 'rel-missing-keys-act',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: full.pineconeAdapter,
      });

      await pool.query(
        `DELETE FROM item_keys WHERE content_release_id = $1 AND item_id = $2`,
        ['rel-missing-keys-act', 'item_tt_1_1_end_01_v1']
      );

      await expect(
        activateRelease({
          releaseId: 'rel-missing-keys-act',
          namespace: full.namespace,
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter: full.pineconeAdapter,
        })
      ).rejects.toThrow(/GATE0_MISSING_PRIVATE_GRADED_BANK|item_keys/i);
    });

    it('validates real public content/ cleanly with --public-only and rejects combining --public-only with --release-mode', async () => {
      const publicContentDir = path.resolve(process.cwd(), 'content');
      const report = await validateContentRelease({
        publicDir: publicContentDir,
        publicOnly: true,
      });
      expect(report.ok, JSON.stringify(report.blockers)).toBe(true);
      expect(report.blockers).toHaveLength(0);
      expect(report.warnings.filter((w) => !w.code.startsWith('GUESSING_'))).toHaveLength(0);
      expect(report.summary.lessons).toBe(38);
      expect(report.summary.widgetAssets).toBeGreaterThanOrEqual(79);
      expect(report.summary.widgetDryRunsExecuted).toBe(report.summary.widgetAssets);

      await expect(
        validateContentRelease({
          publicDir: publicContentDir,
          publicOnly: true,
          releaseMode: true,
        })
      ).rejects.toThrow(/public-only.*release-mode|cannot be combined/i);
    });
  });
});
