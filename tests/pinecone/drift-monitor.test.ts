import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { runMigrations } from '@/lib/db/migrate';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  CURATED_CORPUS_MANIFEST,
  EXAM_GUIDE_V1_2_PDF_URL,
  OFFICIAL_LLMS_TXT_MANIFESTS,
} from '@/lib/pinecone/corpus-manifest';
import {
  formatDriftErrataIssue,
  loadDriftBaselines,
  runDriftMonitor,
  runDriftMonitorCli,
  type DriftBaselineConfig,
  type DriftHttpFetcher,
  type DriftIssueCreator,
} from '@/lib/pinecone/drift';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeFixtureBaselines(): {
  baselines: DriftBaselineConfig;
  llmsBodies: Record<string, string>;
  pageBodies: Record<string, string>;
} {
  const codeLlms = [
    '# Claude Code Docs',
    '- https://code.claude.com/docs/en/agent-sdk/hooks.md',
    '- https://code.claude.com/docs/en/hooks.md',
    '- https://code.claude.com/docs/en/agent-sdk/permissions.md',
  ].join('\n');

  const hooksMd = '# Claude Agent SDK — Hooks\n\nPreToolUse returns permissionDecision deny.';
  const ccHooksMd = '# Claude Code — Hooks Reference\n\nPreToolUse and PostToolUse reference.';
  const permsMd = '# Claude Agent SDK — Permissions\n\nPermission modes.';

  const llmsBodies: Record<string, string> = {
    'https://code.claude.com/docs/llms.txt': codeLlms,
  };
  const pageBodies: Record<string, string> = {
    'https://code.claude.com/docs/en/agent-sdk/hooks.md': hooksMd,
    'https://code.claude.com/docs/en/hooks.md': ccHooksMd,
    'https://code.claude.com/docs/en/agent-sdk/permissions.md': permsMd,
  };

  const baselines: DriftBaselineConfig = {
    schemaVersion: 1,
    baselineVersion: 'test-baseline-2026-12-23',
    capturedAt: '2026-12-23T06:00:00Z',
    llmsTxtManifests: [
      {
        portal: 'code_docs',
        url: 'https://code.claude.com/docs/llms.txt',
        sha256: sha256(codeLlms),
        trackedUrls: [
          'https://code.claude.com/docs/en/agent-sdk/hooks.md',
          'https://code.claude.com/docs/en/hooks.md',
          'https://code.claude.com/docs/en/agent-sdk/permissions.md',
        ],
      },
    ],
    officialUrls: [
      {
        docSlug: 'agent-sdk/hooks',
        sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks.md',
        canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks',
        sourcePortal: 'code_docs',
        sha256: sha256(hooksMd),
      },
      {
        docSlug: 'claude-code/hooks',
        sourceUrl: 'https://code.claude.com/docs/en/hooks.md',
        canonicalUrl: 'https://code.claude.com/docs/en/hooks',
        sourcePortal: 'code_docs',
        sha256: sha256(ccHooksMd),
      },
      {
        docSlug: 'agent-sdk/permissions',
        sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/permissions.md',
        canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/permissions',
        sourcePortal: 'code_docs',
        sha256: sha256(permsMd),
      },
    ],
    examGuidePdf: {
      docSlug: 'exam-guide/ccar-f-v1.2',
      url: EXAM_GUIDE_V1_2_PDF_URL,
      etag: '"exam-guide-v1.2-etag-abc"',
      lastModified: 'Tue, 01 Dec 2026 12:00:00 GMT',
      contentLength: 1450200,
      sha256: sha256('exam-guide-v1.2-pdf-bytes'),
    },
  };

  return { baselines, llmsBodies, pageBodies };
}

describe('Weekly Upstream Drift Monitor against real Postgres (0003_content_releases)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t27');
    const mig = await runMigrations({ connectionString: db.connectionString });
    expect(mig.applied).toContain('0003_content_releases.sql');
    pool = new Pool({ connectionString: db.connectionString });

    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t27-m1',
      namespace: 'cca-f-knowledge-t27-m1',
      actor: 't27-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t27-m1',
      namespace: 'cca-f-knowledge-t27-m1',
      actor: 't27-test',
      reason: 'Seed active release for drift monitor integration test',
      databaseUrl: db.connectionString,
    });
  });

  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  it('loads and validates the checked-in drift-baselines.json file in sync with CURATED_CORPUS_MANIFEST and weekly workflow YAML', async () => {
    const baselines = await loadDriftBaselines();
    expect(baselines.schemaVersion).toBe(1);
    expect(baselines.llmsTxtManifests.map((m) => m.url).sort()).toEqual(
      OFFICIAL_LLMS_TXT_MANIFESTS.map((m) => m.url).sort()
    );

    const expectedSources = CURATED_CORPUS_MANIFEST.filter((entry) => entry.kind !== 'exam_guide_pdf')
      .map(({ docSlug, sourceUrl, canonicalUrl, sourcePortal }) =>
        ({ docSlug, sourceUrl, canonicalUrl, sourcePortal }))
      .sort((a, b) => a.docSlug.localeCompare(b.docSlug));
    const trackedSources = baselines.officialUrls
      .map(({ docSlug, sourceUrl, canonicalUrl, sourcePortal }) =>
        ({ docSlug, sourceUrl, canonicalUrl, sourcePortal }))
      .sort((a, b) => a.docSlug.localeCompare(b.docSlug));
    expect(trackedSources).toEqual(expectedSources);
    expect(baselines.examGuidePdf.docSlug).toBe('exam-guide/ccar-f-v1.2');
    expect(baselines.examGuidePdf.url).toBe(EXAM_GUIDE_V1_2_PDF_URL);

    // Verify GitHub Actions workflow YAML schedule + manual trigger
    const workflowRaw = await fs.readFile(
      path.resolve(process.cwd(), '.github/workflows/weekly-drift-monitor.yml'),
      'utf8'
    );
    const workflow = parseYaml(workflowRaw) as {
      on?: { schedule?: Array<{ cron: string }>; workflow_dispatch?: unknown };
      jobs?: Record<string, unknown>;
    };
    expect(workflow.on?.schedule?.[0]?.cron).toBe('0 6 * * 1');
    expect(workflow.on?.workflow_dispatch).toBeDefined();
    expect(workflowRaw).toContain('scripts/drift-monitor.ts');
  });

  it('reports zero drift and creates no issue when llms.txt, page hashes, and Exam Guide PDF headers all match baselines', async () => {
    const { baselines, llmsBodies, pageBodies } = makeFixtureBaselines();
    const issueCreator = vi.fn();

    const fetcher: DriftHttpFetcher = {
      async fetchText(url) {
        const body = llmsBodies[url] ?? pageBodies[url];
        if (!body) return { status: 404, body: '' };
        return { status: 200, body };
      },
      async checkPdf() {
        return {
          status: 200,
          etag: baselines.examGuidePdf.etag,
          lastModified: baselines.examGuidePdf.lastModified,
          contentLength: baselines.examGuidePdf.contentLength,
          sha256: baselines.examGuidePdf.sha256,
        };
      },
    };

    const report = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher,
      createIssue: true,
      issueCreator,
    });

    expect(report.hasDrift).toBe(false);
    expect(report.activeRelease?.contentReleaseId).toBe('rel-t27-m1');
    expect(report.activeRelease?.pineconeNamespace).toBe('cca-f-knowledge-t27-m1');
    expect(report.llmsTxtDrifts).toHaveLength(0);
    expect(report.urlDrifts).toHaveLength(0);
    expect(report.examGuidePdfDrift).toBeNull();
    expect(report.impacted.lessons).toHaveLength(0);
    expect(report.impacted.topicTests).toHaveLength(0);
    expect(report.impacted.mockExams).toHaveLength(0);
    expect(report.createdIssue).toBeNull();
    expect(issueCreator).not.toHaveBeenCalled();
  });

  it('detects llms.txt, page SHA-256, and Exam Guide PDF header drift, maps to real Postgres Lessons, Topic Tests, and Mock Exams, and formats/emits a secret-free GitHub errata issue', async () => {
    const { baselines, llmsBodies, pageBodies } = makeFixtureBaselines();
    const updatedCodeLlms = [
      '# Claude Code Docs (Updated)',
      '- https://code.claude.com/docs/en/agent-sdk/hooks.md',
      '- https://code.claude.com/docs/en/hooks.md',
      '- https://code.claude.com/docs/en/agent-sdk/new-feature.md',
      // Notice permissions.md was removed from llms.txt!
    ].join('\n');
    const updatedHooksMd =
      '# Claude Agent SDK — Hooks (Updated v2)\n\nPreToolUse hookSpecificOutput updated schema.';

    const fetcher: DriftHttpFetcher = {
      async fetchText(url) {
        if (url === 'https://code.claude.com/docs/llms.txt') {
          return { status: 200, body: updatedCodeLlms };
        }
        if (url === 'https://code.claude.com/docs/en/agent-sdk/hooks.md') {
          return { status: 200, body: updatedHooksMd };
        }
        const body = llmsBodies[url] ?? pageBodies[url];
        return body ? { status: 200, body } : { status: 404, body: '' };
      },
      async checkPdf() {
        return {
          status: 200,
          etag: '"exam-guide-v1.3-etag-xyz"',
          lastModified: 'Mon, 04 Jan 2027 09:00:00 GMT',
          contentLength: 1502400,
          sha256: sha256('exam-guide-v1.3-new-pdf-bytes'),
        };
      },
    };

    const createdIssues: Array<{ title: string; body: string; labels: string[] }> = [];
    const issueCreator: DriftIssueCreator = async (payload) => {
      createdIssues.push(payload);
      return { url: 'https://github.com/SiddharthMuramkar/introspect/issues/999', number: 999 };
    };

    // First verify dry-run default does NOT call issueCreator
    const dryReport = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher,
      createIssue: false,
      issueCreator,
    });
    expect(dryReport.hasDrift).toBe(true);
    expect(dryReport.createdIssue).toBeNull();
    expect(createdIssues).toHaveLength(0);

    // Now verify --create-issue emits the issue
    const report = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher,
      createIssue: true,
      issueCreator,
    });

    // 1. All 3 drift channels detected
    expect(report.llmsTxtDrifts).toHaveLength(1);
    expect(report.llmsTxtDrifts[0].removedTrackedUrls).toContain(
      'https://code.claude.com/docs/en/agent-sdk/permissions.md'
    );
    expect(report.llmsTxtDrifts[0].addedUrls).toContain(
      'https://code.claude.com/docs/en/agent-sdk/new-feature.md'
    );

    expect(report.urlDrifts.map((u) => u.docSlug)).toContain('agent-sdk/hooks');
    expect(report.examGuidePdfDrift).not.toBeNull();
    expect(report.examGuidePdfDrift?.changedFields).toEqual(
      expect.arrayContaining(['etag', 'lastModified', 'contentLength', 'sha256'])
    );

    // 2. Real Postgres impact joins found exact Lesson, Topic Test, AND Mock Exam from Milestone 1!
    expect(report.impacted.lessons.map((l) => l.lessonId)).toContain('topic-1-3-lesson-3');
    const impactedLesson = report.impacted.lessons.find(
      (l) => l.lessonId === 'topic-1-3-lesson-3'
    )!;
    expect(impactedLesson.matchedRefs.some((r) => r.startsWith('agent-sdk/hooks#'))).toBe(true);
    expect(impactedLesson.matchedRefs.some((r) => r.startsWith('exam-guide/ccar-f-v1.2#'))).toBe(
      true
    );
    expect(impactedLesson.viaAssets.map((a) => a.assetId)).toContain('asset_ex1_hook_lifecycle_sim');

    expect(report.impacted.topicTests.map((t) => t.formId)).toContain('tt-1-3-end');
    const impactedTt = report.impacted.topicTests.find((t) => t.formId === 'tt-1-3-end')!;
    expect(impactedTt.impactedItems.map((i) => i.itemId)).toEqual(
      expect.arrayContaining(['item_tt_d1_t3_01_v1', 'item_tt_d1_t3_02_v1', 'item_tt_d1_t3_06_v1'])
    );

    expect(report.impacted.mockExams.map((m) => m.formId)).toContain('mock-1-fixture');
    const impactedMock = report.impacted.mockExams.find((m) => m.formId === 'mock-1-fixture')!;
    expect(impactedMock.impactedScenarios.map((s) => s.scenarioId)).toContain('mock-1-fixture-s1');
    expect(impactedMock.impactedItems.length).toBeGreaterThan(0);

    // 3. GitHub errata issue formatted and emitted without leaking any answer keys or rationales
    expect(report.createdIssue?.url).toBe(
      'https://github.com/SiddharthMuramkar/introspect/issues/999'
    );
    expect(createdIssues).toHaveLength(1);
    const issue = formatDriftErrataIssue(report);
    expect(issue.title).toContain('[Corpus Drift]');
    expect(issue.body).toContain('rel-t27-m1');
    expect(issue.body).toContain('agent-sdk/hooks');
    expect(issue.body).toContain('exam-guide/ccar-f-v1.2');
    expect(issue.body).toContain('topic-1-3-lesson-3');
    expect(issue.body).toContain('tt-1-3-end');
    expect(issue.body).toContain('mock-1-fixture');
    expect(issue.body).toContain('mock-1-fixture-s1');

    // Public GitHub issue security check: ZERO answer keys, option IDs, or rationales leaked!
    expect(issue.body).not.toContain('opt_k7m2p9x4');
    expect(issue.body).not.toContain('opt_f4k9p2w7');
    expect(issue.body).not.toContain('correct_option_id');
    expect(issue.body).not.toContain('per_option_rationales');

    // The scheduled public issue lists all impacted forms without pairing a
    // graded item or scenario with the official reference that grades it.
    const publicReport = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher,
      createIssue: true,
      publicSafeOnly: true,
      issueCreator,
    });
    expect(publicReport.issuePayload).toEqual(createdIssues[1]);
    const publicBody = createdIssues[1].body;
    expect(publicBody).toContain('agent-sdk/hooks');
    expect(publicBody).toContain('topic-1-3-lesson-3');
    expect(publicBody).toContain('tt-1-3-end');
    expect(publicBody).toContain('mock-1-fixture');
    expect(publicBody).toContain(`Affected items ${impactedTt.impactedItems.length}`);
    expect(publicBody).not.toContain('mock-1-fixture-s1');
    expect(publicBody).not.toContain('item_tt_d1_t3_01_v1');
  });

  it('executes runDriftMonitorCli writing JSON and Markdown reports with dry-run default', async () => {
    const { baselines, llmsBodies, pageBodies } = makeFixtureBaselines();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t27-drift-'));
    const baselinesPath = path.join(tmpDir, 'baselines.json');
    const outJson = path.join(tmpDir, 'drift.json');
    const outMd = path.join(tmpDir, 'drift.md');
    await fs.writeFile(baselinesPath, JSON.stringify(baselines, null, 2), 'utf8');

    try {
      const issueCreator = vi.fn();
      const res = await runDriftMonitorCli(
        [
          '--baselines',
          baselinesPath,
          '--database-url',
          db.connectionString,
          '--out-json',
          outJson,
          '--out-md',
          outMd,
        ],
        {
          fetcher: {
            async fetchText(url) {
              if (url === 'https://code.claude.com/docs/en/agent-sdk/hooks.md') {
                return { status: 200, body: '# Hooks Changed!' };
              }
              const body = llmsBodies[url] ?? pageBodies[url];
              return body ? { status: 200, body } : { status: 404, body: '' };
            },
            async checkPdf() {
              return {
                status: 200,
                etag: baselines.examGuidePdf.etag,
                lastModified: baselines.examGuidePdf.lastModified,
                contentLength: baselines.examGuidePdf.contentLength,
                sha256: baselines.examGuidePdf.sha256,
              };
            },
          },
          issueCreator,
        }
      );

      expect(res.report.hasDrift).toBe(true);
      expect(res.report.createdIssue).toBeNull();
      expect(issueCreator).not.toHaveBeenCalled();

      const writtenJson = JSON.parse(await fs.readFile(outJson, 'utf8'));
      const writtenMd = await fs.readFile(outMd, 'utf8');
      expect(writtenJson.hasDrift).toBe(true);
      expect(writtenMd).toContain('topic-1-3-lesson-3');
      expect(writtenMd).toContain('tt-1-3-end');
      expect(writtenMd).toContain('mock-1-fixture');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
