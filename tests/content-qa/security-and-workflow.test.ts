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
import { clearNonArchitectActiveReleases } from '../../scripts/look-lock-verify';
import { seedMultiDomainCourseRelease } from '../course/seed-fixtures';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import {
  resolveCourseSweepPaths,
  resolveSweepCourses,
} from '../helpers/course-registry';
import { seedFullMockExamCourseRelease } from '../mocks/mock-fixture';
import { seedLookLockCourse } from '../visual/helpers';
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
  needs?: string | string[];
  environment?: string | { name?: string };
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  strategy?: {
    'fail-fast'?: boolean;
    matrix?: Record<string, unknown>;
  };
  env?: Record<string, string>;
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
  env?: Record<string, string>;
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

    it('defines companion fail-fast: false per-exam discovery and matrix jobs with secret-free PR, staging/SHA/safe-aggregate-only private, and DB-free hidden-vs-live invariants', async () => {
      const rawYaml = await fs.readFile(WORKFLOW_PATH, 'utf8');
      const doc = parseYaml(rawYaml) as WorkflowDoc;

      // Checked-in CI live-exams list starts empty until a non-Architect exam opens
      expect(doc.env?.CONTENT_QA_LIVE_EXAMS).toBe('');

      // Optional workflow_dispatch override for running --release-mode on selected exams
      const releaseModeInput = doc.on.workflow_dispatch?.inputs?.release_mode_exams;
      expect(releaseModeInput).toBeDefined();
      expect(releaseModeInput?.type).toBe('string');
      expect(releaseModeInput?.required).toBe(false);
      expect(releaseModeInput?.default).toBe('');

      // Existing fail-closed Architect Foundations (ccar-f) jobs stay independent and intact
      const publicCcarf = doc.jobs['content-qa-public'];
      const privateCcarf = doc.jobs['content-qa-private'];
      expect(publicCcarf?.needs).toBeUndefined();
      expect(privateCcarf?.needs).toBeUndefined();
      const publicCcarfUpload = publicCcarf.steps.find((s) =>
        s.uses?.startsWith('actions/upload-artifact@')
      );
      expect(publicCcarfUpload?.with?.name).toBe('public-fixture-qa-reports');
      const privateCcarfUpload = privateCcarf.steps.find((s) =>
        s.uses?.startsWith('actions/upload-artifact@')
      );
      expect(privateCcarfUpload?.with?.name).toBe('private-qa-safe-aggregate');

      // Companion jobs exist
      const publicDiscover = doc.jobs['content-qa-public-discover'];
      const publicCourses = doc.jobs['content-qa-public-courses'];
      const privateDiscover = doc.jobs['content-qa-private-discover'];
      const privateCourses = doc.jobs['content-qa-private-courses'];
      expect(publicDiscover).toBeDefined();
      expect(publicCourses).toBeDefined();
      expect(privateDiscover).toBeDefined();
      expect(privateCourses).toBeDefined();

      // Every job in the workflow enforces contents: read, 40-char SHA pinning on all Actions,
      // and persist-credentials: false on all checkouts.
      for (const [jobId, job] of Object.entries(doc.jobs)) {
        expect(job.permissions, `job "${jobId}" must scope permissions to contents: read`).toEqual({
          contents: 'read',
        });
        for (const step of job.steps) {
          if (step.uses) {
            expect(
              step.uses,
              `job "${jobId}" step "${step.name ?? step.uses}" must pin 40-char SHA`
            ).toMatch(/@[a-f0-9]{40}$/);
          }
          if (step.uses?.startsWith('actions/checkout@')) {
            expect(
              step.with?.['persist-credentials'],
              `job "${jobId}" checkout step "${step.name}" must set persist-credentials: false`
            ).toBe(false);
          }
          if (step.uses?.startsWith('actions/setup-node@')) {
            expect(String(step.with?.['node-version'])).toBe('26.15.0');
          }
          if ((step.run ?? '').includes('pnpm install')) {
            expect(step['working-directory']).toBeUndefined();
          }
        }
      }

      // All PR jobs MUST be 100% secret-free and never reference private content or staging secrets
      for (const prJobId of [
        'content-qa-public',
        'content-qa-public-discover',
        'content-qa-public-courses',
      ]) {
        const job = doc.jobs[prJobId];
        expect(job.if, `${prJobId} must be gated to pull_request`).toContain(
          "github.event_name == 'pull_request'"
        );
        expect(job.environment, `${prJobId} must not use a protected environment`).toBeUndefined();
        const serialized = JSON.stringify(job);
        expect(serialized).not.toMatch(/secrets\./i);
        expect(serialized).not.toMatch(/CONTENT_DEPLOY_KEY/i);
        expect(serialized).not.toMatch(/introspect-content/i);
        expect(serialized).not.toMatch(/content-private/i);
        expect(serialized).not.toMatch(/content-qa-report/i);
      }

      // Public discovery & matrix contract
      expect(publicDiscover.outputs?.exams).toBe('${{ steps.discover.outputs.exams }}');
      expect(publicDiscover.outputs?.has_exams).toBe('${{ steps.discover.outputs.has_exams }}');
      const publicDiscoverStep = publicDiscover.steps.find((s) => s.id === 'discover');
      expect(publicDiscoverStep?.run).toBeTruthy();

      const publicCoursesNeeds = Array.isArray(publicCourses.needs)
        ? publicCourses.needs
        : [publicCourses.needs];
      expect(publicCoursesNeeds).toContain('content-qa-public-discover');
      expect(publicCourses.if).toContain(
        "needs.content-qa-public-discover.outputs.has_exams == 'true'"
      );
      expect(publicCourses.strategy?.['fail-fast']).toBe(false);
      expect(publicCourses.strategy?.matrix?.exam).toBe(
        '${{ fromJson(needs.content-qa-public-discover.outputs.exams) }}'
      );

      const publicCoursesScripts = publicCourses.steps.map((s) => s.run ?? '').join('\n');
      expect(publicCoursesScripts).toContain('pnpm content:cli validate');
      expect(publicCoursesScripts).toContain('--exam');
      expect(publicCoursesScripts).toContain('--public-only');
      expect(publicCoursesScripts).toContain('--json');

      const publicCoursesUpload = publicCourses.steps.find((s) =>
        s.uses?.startsWith('actions/upload-artifact@')
      );
      expect(publicCoursesUpload?.with?.name).toBe(
        'public-course-qa-reports-${{ matrix.exam }}'
      );

      // All private jobs MUST enforce environment: staging, staging/dispatch trigger (no PR),
      // and 40-char immutable SHA guards before any checkout or secret access.
      for (const privJobId of [
        'content-qa-private',
        'content-qa-private-discover',
        'content-qa-private-courses',
      ]) {
        const job = doc.jobs[privJobId];
        expect(job.if).toContain(
          "github.event_name == 'push' && github.ref == 'refs/heads/staging'"
        );
        expect(job.if).toContain("github.event_name == 'workflow_dispatch'");
        expect(job.if).toContain(
          "github.ref == 'refs/heads/main' || github.ref == 'refs/heads/staging'"
        );
        expect(job.if).not.toContain('pull_request');
        const envName =
          typeof job.environment === 'string' ? job.environment : job.environment?.name;
        expect(envName, `${privJobId} must run in environment: staging`).toBe('staging');

        const dataRefsStep = job.steps[0];
        expect(dataRefsStep.id, `${privJobId} step 0 must validate immutable SHAs`).toBe(
          'data-refs'
        );
        expect(dataRefsStep.env?.PUBLIC_SHA).toBe(
          "${{ github.event_name == 'push' && github.sha || inputs.public_ref }}"
        );
        expect(dataRefsStep.env?.PRIVATE_SHA).toBe(
          "${{ github.event_name == 'push' && vars.STAGING_CONTENT_RC_SHA || inputs.private_ref }}"
        );
        expect(dataRefsStep.run).toBeTruthy();

        const scripts = job.steps.map((s) => s.run ?? '').join('\n');
        expect(scripts).not.toMatch(/git push/);
      }

      // Private discovery checks out pinned public data only (no deploy key needed)
      const privateDiscoverCheckout = privateDiscover.steps.find(
        (s) => s.with?.path === 'content-public-data'
      );
      expect(privateDiscoverCheckout?.with?.ref).toBe('${{ steps.data-refs.outputs.public_sha }}');
      expect(String(privateDiscoverCheckout?.with?.['sparse-checkout']).trim()).toBe('content');
      expect(JSON.stringify(privateDiscover)).not.toMatch(/CONTENT_DEPLOY_KEY|introspect-content/);
      expect(privateDiscover.outputs?.exams).toBe('${{ steps.discover.outputs.exams }}');
      expect(privateDiscover.outputs?.has_exams).toBe('${{ steps.discover.outputs.has_exams }}');
      const privateDiscoverStep = privateDiscover.steps.find((s) => s.id === 'discover');
      expect(privateDiscoverStep?.run).toBeTruthy();

      // Private matrix job contract
      const privateCoursesNeeds = Array.isArray(privateCourses.needs)
        ? privateCourses.needs
        : [privateCourses.needs];
      expect(privateCoursesNeeds).toContain('content-qa-private-discover');
      expect(privateCourses.if).toContain(
        "needs.content-qa-private-discover.outputs.has_exams == 'true'"
      );
      expect(privateCourses.strategy?.['fail-fast']).toBe(false);
      expect(privateCourses.strategy?.matrix?.exam).toBe(
        '${{ fromJson(needs.content-qa-private-discover.outputs.exams) }}'
      );

      const privCoursesCheckouts = privateCourses.steps.filter((s) =>
        s.uses?.startsWith('actions/checkout@')
      );
      expect(privCoursesCheckouts.length).toBeGreaterThanOrEqual(3);
      expect(privCoursesCheckouts[0].with?.ref).toBe('${{ github.sha }}');
      const privCoursesPublicData = privCoursesCheckouts.find(
        (s) => s.with?.path === 'content-public-data'
      );
      expect(privCoursesPublicData?.with?.ref).toBe('${{ steps.data-refs.outputs.public_sha }}');
      expect(String(privCoursesPublicData?.with?.['sparse-checkout']).trim()).toBe('content');
      const privCoursesPrivateData = privCoursesCheckouts.find(
        (s) => String(s.with?.repository ?? '') === 'SiddharthMuramkar/introspect-content'
      );
      expect(privCoursesPrivateData).toBeDefined();
      expect(privCoursesPrivateData?.with?.ref).toBe('${{ steps.data-refs.outputs.private_sha }}');
      expect(String(privCoursesPrivateData?.with?.['ssh-key'] ?? '')).toContain(
        'secrets.CONTENT_DEPLOY_KEY'
      );

      const privCoursesScripts = privateCourses.steps.map((s) => s.run ?? '').join('\n');
      expect(privCoursesScripts).toMatch(/CONTENT_DEPLOY_KEY/);
      expect(privCoursesScripts).toContain('pnpm content:cli validate');
      expect(privCoursesScripts).toContain('--exam "${EXAM_CODE}"');
      expect(privCoursesScripts).toContain(
        '--public-dir "content-public-data/content/courses/${EXAM_CODE}"'
      );
      expect(privCoursesScripts).toContain('--private-dir content-private');
      expect(privCoursesScripts).toContain('--safe-aggregate-only');
      expect(privCoursesScripts).toContain('--json');
      expect(privCoursesScripts).toContain('--release-mode');

      const privCoursesUpload = privateCourses.steps.find((s) =>
        s.uses?.startsWith('actions/upload-artifact@')
      );
      expect(privCoursesUpload).toBeDefined();
      expect(privCoursesUpload?.with?.name).toBe('private-qa-safe-aggregate-${{ matrix.exam }}');
      const privCoursesUploadPath = String(privCoursesUpload?.with?.path ?? '');
      expect(privCoursesUploadPath).toContain('aggregate');
      expect(privCoursesUploadPath).not.toContain('content-qa-report.json');

      // Exercise the real bash scripts for discovery (public & private), immutable SHA guards,
      // and DB-free hidden-vs-live validation mode selection.
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-ci-matrix-'));
      try {
        // 1. Public & private discovery scripts: empty, manifest-less, registered, unregistered, symlink
        for (const [label, script, coursesRelDir] of [
          ['public', publicDiscoverStep!.run!, 'content/courses'],
          ['private', privateDiscoverStep!.run!, 'content-public-data/content/courses'],
        ] as const) {
          const workRoot = path.join(tmpDir, `discover-${label}`);
          await fs.mkdir(workRoot, { recursive: true });
          const outFile = path.join(workRoot, 'gh-output');

          // Case A: courses directory does not exist -> empty matrix, has_exams=false
          await fs.writeFile(outFile, '', 'utf8');
          await execFileAsync('bash', ['-c', script], {
            cwd: workRoot,
            env: { ...process.env, GITHUB_OUTPUT: outFile },
          });
          expect(await fs.readFile(outFile, 'utf8')).toBe('exams=[]\nhas_exams=false\n');

          // Case B: directory exists without release-manifest.yaml -> still skipped cleanly
          await fs.mkdir(path.join(workRoot, coursesRelDir, 'ccdv-f'), { recursive: true });
          await fs.writeFile(outFile, '', 'utf8');
          await execFileAsync('bash', ['-c', script], {
            cwd: workRoot,
            env: { ...process.env, GITHUB_OUTPUT: outFile },
          });
          expect(await fs.readFile(outFile, 'utf8')).toBe('exams=[]\nhas_exams=false\n');

          // Case C: registered exams with release-manifest.yaml discovered sorted;
          // unregistered folders, ccar-f under courses/, and symlinks are ignored.
          await fs.writeFile(
            path.join(workRoot, coursesRelDir, 'ccdv-f', 'release-manifest.yaml'),
            'schema_version: 1\n',
            'utf8'
          );
          await fs.mkdir(path.join(workRoot, coursesRelDir, 'ccar-p'), { recursive: true });
          await fs.writeFile(
            path.join(workRoot, coursesRelDir, 'ccar-p', 'release-manifest.yaml'),
            'schema_version: 1\n',
            'utf8'
          );
          await fs.mkdir(path.join(workRoot, coursesRelDir, 'ccar-f'), { recursive: true });
          await fs.writeFile(
            path.join(workRoot, coursesRelDir, 'ccar-f', 'release-manifest.yaml'),
            'schema_version: 1\n',
            'utf8'
          );
          await fs.mkdir(path.join(workRoot, coursesRelDir, 'bogus-x'), { recursive: true });
          await fs.writeFile(
            path.join(workRoot, coursesRelDir, 'bogus-x', 'release-manifest.yaml'),
            'schema_version: 1\n',
            'utf8'
          );
          const outsideTarget = path.join(workRoot, 'symlink-target');
          await fs.mkdir(outsideTarget, { recursive: true });
          await fs.writeFile(
            path.join(outsideTarget, 'release-manifest.yaml'),
            'schema_version: 1\n',
            'utf8'
          );
          await fs.symlink(outsideTarget, path.join(workRoot, coursesRelDir, 'ccdv-p'));

          await fs.writeFile(outFile, '', 'utf8');
          await execFileAsync('bash', ['-c', script], {
            cwd: workRoot,
            env: { ...process.env, GITHUB_OUTPUT: outFile },
          });
          expect(await fs.readFile(outFile, 'utf8')).toBe(
            'exams=["ccar-p","ccdv-f"]\nhas_exams=true\n'
          );
        }

        // 2. Immutable 40-char SHA guards in both companion private jobs
        const shaOut = path.join(tmpDir, 'sha-out');
        const validPub = 'c'.repeat(40);
        const validPriv = 'd'.repeat(40);
        for (const privJob of [privateDiscover, privateCourses]) {
          const dataRefsRun = privJob.steps[0].run!;
          await fs.writeFile(shaOut, '', 'utf8');
          await expect(
            execFileAsync('bash', ['-c', dataRefsRun], {
              env: {
                ...process.env,
                GITHUB_OUTPUT: shaOut,
                PUBLIC_SHA: 'staging',
                PRIVATE_SHA: validPriv,
              },
            })
          ).rejects.toMatchObject({ code: 1 });
          await fs.writeFile(shaOut, '', 'utf8');
          await execFileAsync('bash', ['-c', dataRefsRun], {
            env: {
              ...process.env,
              GITHUB_OUTPUT: shaOut,
              PUBLIC_SHA: validPub,
              PRIVATE_SHA: validPriv,
            },
          });
          expect(await fs.readFile(shaOut, 'utf8')).toBe(
            `public_sha=${validPub}\nprivate_sha=${validPriv}\n`
          );
        }

        // 3. DB-free hidden-vs-live mode resolution in content-qa-private-courses
        const modeStep = privateCourses.steps.find((s) => s.id === 'validation-mode');
        expect(modeStep?.run).toBeTruthy();
        expect(modeStep?.env?.LIVE_EXAMS_CSV).toBe('${{ env.CONTENT_QA_LIVE_EXAMS }}');
        expect(modeStep?.env?.DISPATCH_RELEASE_MODE_EXAMS_CSV).toBe(
          "${{ github.event_name == 'workflow_dispatch' && inputs.release_mode_exams || '' }}"
        );

        const modeOut = path.join(tmpDir, 'mode-out');
        const runModeCheck = async (
          examCode: string,
          liveCsv: string,
          dispatchCsv: string
        ): Promise<string> => {
          await fs.writeFile(modeOut, '', 'utf8');
          await execFileAsync('bash', ['-c', modeStep!.run!], {
            env: {
              ...process.env,
              GITHUB_OUTPUT: modeOut,
              EXAM_CODE: examCode,
              LIVE_EXAMS_CSV: liveCsv,
              DISPATCH_RELEASE_MODE_EXAMS_CSV: dispatchCsv,
            },
          });
          return (await fs.readFile(modeOut, 'utf8')).trim();
        };

        // Default (both empty) -> hidden mode (omits --release-mode)
        expect(await runModeCheck('ccdv-f', '', '')).toBe('release_mode=false');
        // Checked-in live list activates --release-mode for matching exam only
        expect(await runModeCheck('ccdv-f', 'ccdv-f', '')).toBe('release_mode=true');
        expect(await runModeCheck('ccar-p', 'ccdv-f', '')).toBe('release_mode=false');
        // workflow_dispatch CSV activates --release-mode (trimmed, case-insensitive, exact match)
        expect(await runModeCheck('ccdv-f', '', ' CCDV-F , ccar-p ')).toBe('release_mode=true');
        expect(await runModeCheck('ccar-p', '', ' CCDV-F , ccar-p ')).toBe('release_mode=true');
        expect(await runModeCheck('ccdv-p', '', ' CCDV-F , ccar-p ')).toBe('release_mode=false');
        // Substring must never falsely enable --release-mode
        expect(await runModeCheck('ccdv-f', '', 'ccdv-f-extra')).toBe('release_mode=false');
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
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
    }, 60_000);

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

    it('validates real public courses cleanly with --public-only and rejects combining --public-only with --release-mode', async () => {
      const courses = resolveSweepCourses();
      expect(courses.length).toBeGreaterThan(0);

      for (const course of courses) {
        const { contentDir } = resolveCourseSweepPaths(course);
        const report = await validateContentRelease({
          publicDir: contentDir,
          publicOnly: true,
        });
        expect(report.ok, `${course.examCode}: ${JSON.stringify(report.blockers)}`).toBe(true);
        expect(report.blockers, `${course.examCode} blockers`).toHaveLength(0);
        expect(
          report.warnings.filter((w) => !w.code.startsWith('GUESSING_')),
          `${course.examCode} warnings`
        ).toHaveLength(0);
        expect(report.summary.lessons, `${course.examCode} lessons`).toBe(
          course.expectedLessonCount + course.expectedSharedLessonCount
        );
        if (course.examCode === 'ccar-f') {
          expect(report.summary.widgetAssets).toBeGreaterThanOrEqual(79);
        } else if (course.examCode === 'demo-f') {
          expect(report.summary.widgetAssets).toBe(10);
        }
        expect(report.summary.widgetDryRunsExecuted).toBe(report.summary.widgetAssets);

        await expect(
          validateContentRelease({
            publicDir: contentDir,
            publicOnly: true,
            releaseMode: true,
          })
        ).rejects.toThrow(/public-only.*release-mode|cannot be combined/i);
      }
    }, 120_000);
  });

  describe('single-course look-lock & seed cleanup (clears leftover non-Architect active_release rows)', () => {
    it('returns 0 cleanly on an unmigrated database where active_release does not yet exist', async () => {
      const emptyDb = await createIsolatedTestDatabase('t205_look_lock_unmigrated');
      try {
        expect(await clearNonArchitectActiveReleases(emptyDb.connectionString)).toBe(0);
      } finally {
        await emptyDb.drop();
      }
    });

    it('deletes leftover non-Architect active_release rows in look-lock and single-course seed helpers', async () => {
      const seedDb = await createIsolatedTestDatabase('t205_look_lock_cleanup');
      const seedPool = new Pool({ connectionString: seedDb.connectionString });
      try {
        await runMigrations({ connectionString: seedDb.connectionString });

        // Detect whether migration 0033's exam_id column is present so this test runs cleanly
        // both before and after migration 0033 lands.
        const colCheck = await seedPool.query<{ exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1
               FROM information_schema.columns
              WHERE table_schema = 'public'
                AND table_name = 'active_release'
                AND column_name = 'exam_id'
           ) AS exists`
        );
        const hasExamIdColumn = Boolean(colCheck.rows[0]?.exists);
        if (!hasExamIdColumn) {
          await seedPool.query(
            `ALTER TABLE active_release DROP CONSTRAINT IF EXISTS active_release_singleton_id_check`
          );
        }

        // Seed row 1 via look-lock first so row 1 is a valid subset Architect Foundations release.
        await seedLookLockCourse(seedDb.connectionString);

        const insertLeftoverNonArchitectRow = async (releaseId: string, namespace: string) => {
          if (hasExamIdColumn) {
            await seedPool.query(
              `INSERT INTO content_releases (
                 id, exam_id, manifest_hash, version_label, status, manifest_json, created_by
               ) VALUES ($1, 'ccdv-f', $2, 'v0-test', 'published', '{}'::jsonb, 'test-cleanup')
               ON CONFLICT (id) DO NOTHING`,
              [releaseId, 'e'.repeat(64)]
            );
          } else {
            await seedPool.query(
              `INSERT INTO content_releases (
                 id, manifest_hash, version_label, status, manifest_json, created_by
               ) VALUES ($1, $2, 'v0-test', 'published', '{}'::jsonb, 'test-cleanup')
               ON CONFLICT (id) DO NOTHING`,
              [releaseId, 'e'.repeat(64)]
            );
          }
          await seedPool.query(
            `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
             VALUES ($1, $2, '2026-12-23')
             ON CONFLICT (content_release_id, pinecone_namespace) DO NOTHING`,
            [releaseId, namespace]
          );
          if (hasExamIdColumn) {
            await seedPool.query(
              `INSERT INTO active_release (
                 singleton_id, exam_id, content_release_id, pinecone_namespace, activated_by
               ) VALUES (2, 'ccdv-f', $1, $2, 'test-cleanup')
               ON CONFLICT (singleton_id) DO UPDATE
                 SET content_release_id = EXCLUDED.content_release_id,
                     pinecone_namespace = EXCLUDED.pinecone_namespace`,
              [releaseId, namespace]
            );
          } else {
            await seedPool.query(
              `INSERT INTO active_release (
                 singleton_id, content_release_id, pinecone_namespace, activated_by
               ) VALUES (2, $1, $2, 'test-cleanup')
               ON CONFLICT (singleton_id) DO UPDATE
                 SET content_release_id = EXCLUDED.content_release_id,
                     pinecone_namespace = EXCLUDED.pinecone_namespace`,
              [releaseId, namespace]
            );
          }
        };

        const activeSingletonIds = async (): Promise<number[]> => {
          const res = await seedPool.query<{ singleton_id: number }>(
            `SELECT singleton_id FROM active_release ORDER BY singleton_id`
          );
          return res.rows.map((r) => Number(r.singleton_id));
        };

        // 1. clearNonArchitectActiveReleases (scripts/look-lock-verify.ts) clears row 2 and preserves row 1
        await insertLeftoverNonArchitectRow('rel-leftover-ccdvf-1', 'ns-leftover-ccdvf-1');
        expect(await activeSingletonIds()).toEqual([1, 2]);
        expect(await clearNonArchitectActiveReleases(seedDb.connectionString)).toBe(1);
        expect(await activeSingletonIds()).toEqual([1]);

        // 2. seedLookLockCourse (tests/visual/helpers.ts) clears row 2 before activating look-lock
        await insertLeftoverNonArchitectRow('rel-leftover-ccdvf-2', 'ns-leftover-ccdvf-2');
        expect(await activeSingletonIds()).toEqual([1, 2]);
        await seedLookLockCourse(seedDb.connectionString);
        expect(await activeSingletonIds()).toEqual([1]);

        // 3. seedMultiDomainCourseRelease (tests/course/seed-fixtures.ts) clears row 2 on activate
        await insertLeftoverNonArchitectRow('rel-leftover-ccdvf-3', 'ns-leftover-ccdvf-3');
        expect(await activeSingletonIds()).toEqual([1, 2]);
        await seedMultiDomainCourseRelease({
          connectionString: seedDb.connectionString,
          releaseId: 'rel-single-course-cleanup-course',
          namespace: 'ns-single-course-cleanup-course',
          activate: true,
        });
        expect(await activeSingletonIds()).toEqual([1]);

        // 4. seedFullMockExamCourseRelease (tests/mocks/mock-fixture.ts) clears row 2 on activate
        await insertLeftoverNonArchitectRow('rel-leftover-ccdvf-4', 'ns-leftover-ccdvf-4');
        expect(await activeSingletonIds()).toEqual([1, 2]);
        await seedFullMockExamCourseRelease({
          connectionString: seedDb.connectionString,
          releaseId: 'rel-single-course-cleanup-mock',
          namespace: 'ns-single-course-cleanup-mock',
          activate: true,
        });
        expect(await activeSingletonIds()).toEqual([1]);
      } finally {
        await seedPool.end();
        await seedDb.drop();
      }
    });
  });
});
