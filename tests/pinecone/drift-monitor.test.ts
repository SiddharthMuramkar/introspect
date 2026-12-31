import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { runMigrations } from '@/lib/db/migrate';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { UnknownExamCodeError } from '@/lib/content/exam-registry';
import {
  CURATED_CORPUS_MANIFEST,
  EXAM_GUIDE_V1_2_PDF_URL,
  OFFICIAL_LLMS_TXT_MANIFESTS,
} from '@/lib/pinecone/corpus-manifest';
import {
  DriftBaselineConfigSchema,
  OFFICIAL_CERTIFICATIONS_PAGE_URL,
  STALE_EXAM_GUIDE_HOST_FRAGMENT,
  buildUrlToExamDocSlugsMap,
  fetchCertificationPageWithPlaywright,
  formatDriftErrataIssue,
  loadDriftBaselines,
  parseExamGuideLinksFromCertificationHtml,
  resolveExamGuideBaselines,
  runDriftMonitor,
  runDriftMonitorCli,
  type DriftBaselineConfig,
  type DriftHttpFetcher,
  type DriftIssueCreator,
} from '@/lib/pinecone/drift';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

const LIVE_CCAR_F_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161298/Claude_Certified_Architect_-_Foundations_Exam_Guide_v1.2.pdf';
const LIVE_CCDV_F_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161303/Claude_Certified_Developer_-_Foundations_Exam_Guide_Updated_Dec_7.pdf';
const LIVE_CCAR_P_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161304/Claude_Certified_Architect_-_Professional_Exam_Guide_Updated_Dec_7.pdf';
const LIVE_CCDV_P_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161300/Claude_Certified_Developer-Professional_Exam_Guide.pdf';

/**
 * Sanitized offline fixture reproducing Anthropic's Skilljar `#sj-cert-table`
 * static HTML (stale `everpath-course-content.s3` links, missing Developer - Professional,
 * untracked Associate - Foundations and Japanese rows) and client-side JS hydration
 * (`certGuidesApply` + `certAddToHome`).
 */
function buildSanitizedSkilljarCertPageHtml(mode: 'hydrated' | 'stale' | 'missing-ccdv-p'): string {
  const hydrationScript =
    mode === 'stale'
      ? `<!-- Hydration disabled: links remain on ${STALE_EXAM_GUIDE_HOST_FRAGMENT} -->`
      : `<script>
setTimeout(function () {
  var table = document.getElementById('sj-cert-table');
  if (!table) return;
  var header = table.querySelector('.sj-table-header');
  var cols = Array.from(header.children);
  var guideCol = cols.findIndex(function (c) {
    return (c.textContent || '').trim().toLowerCase() === 'exam guide';
  });
  var updates = {
    'Claude Certified Architect – Foundations': ${JSON.stringify(LIVE_CCAR_F_PDF_URL)},
    'Claude Certified Developer — Foundations': ${JSON.stringify(LIVE_CCDV_F_PDF_URL)},
    'Claude Certified Architect - Professional': ${JSON.stringify(LIVE_CCAR_P_PDF_URL)}
  };
  Array.from(table.querySelectorAll('.sj-table-row')).forEach(function (row) {
    var nameEl = row.querySelector('.sj-cert-name');
    var title = nameEl ? nameEl.textContent.trim() : '';
    if (updates[title] && guideCol >= 0) {
      var a = document.createElement('a');
      a.className = 'sj-table-link';
      a.href = updates[title];
      a.setAttribute('data-track', 'exam_guide_home');
      a.textContent = 'Exam guide';
      row.children[guideCol].replaceWith(a);
    }
  });
  ${
    mode === 'hydrated'
      ? `var devProRow = document.createElement('div');
  devProRow.className = 'sj-table-row';
  devProRow.innerHTML =
    '<div class="sj-cert-cell"><span class="sj-cert-name">Claude Certified   Developer–Professional</span></div>' +
    '<div>90 min</div>' +
    '<a class="sj-table-link" href="' + ${JSON.stringify(LIVE_CCDV_P_PDF_URL)} + '" data-track="exam_guide_home">Exam guide</a>';
  table.appendChild(devProRow);`
      : ''
  }
  table.setAttribute('data-aa-guides', '');
}, 35);
</script>`;

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Anthropic Partner Certifications (Offline Fixture)</title></head>
<body>
  <main>
    <div id="sj-cert-table">
      <div class="sj-table-header">
        <div>Certification</div>
        <div>Duration</div>
        <div>Exam guide</div>
      </div>
      <div class="sj-table-row">
        <div class="sj-cert-cell"><span class="sj-cert-name">Claude Certified Associate &ndash; Foundations</span></div>
        <div>60 min</div>
        <a class="sj-table-link" href="https://cc.sj-cdn.net/instructor/example/Associate_Guide.pdf">Exam guide</a>
      </div>
      <div class="sj-table-row" lang="ja" data-lang="ja">
        <div class="sj-cert-cell"><span class="sj-cert-name">Claude 認定アーキテクト &ndash; Foundations</span></div>
        <div>120 min</div>
        <a class="sj-table-link" href="https://cc.sj-cdn.net/instructor/example/ja-ccar-f.pdf">Exam guide</a>
      </div>
      <div class="sj-table-row" data-lang="ja">
        <div class="sj-cert-cell"><span class="sj-cert-name">Claude Certified Architect &ndash; Foundations</span></div>
        <div>120 min</div>
        <a class="sj-table-link" href="https://cc.sj-cdn.net/instructor/example/ja-labeled-ccar-f.pdf">Exam guide</a>
      </div>
      <div class="sj-table-row">
        <div class="sj-cert-cell"><span class="sj-cert-name">Claude Certified Architect &ndash; Foundations</span></div>
        <div>120 min</div>
        <div><a href="https://everpath-course-content.s3-accelerate.amazonaws.com/instructor/stale-ccar-f-v1.0.pdf">Exam guide</a></div>
      </div>
      <div class="sj-table-row">
        <div class="sj-cert-cell"><span class="sj-cert-name">Claude Certified Developer &mdash; Foundations</span></div>
        <div>90 min</div>
        <div><a href="https://everpath-course-content.s3-accelerate.amazonaws.com/instructor/stale-ccdv-f-v1.0.pdf">Exam guide</a></div>
      </div>
      <div class="sj-table-row">
        <div class="sj-cert-cell"><span class="sj-cert-name">Claude Certified Architect - Professional</span></div>
        <div>120 min</div>
        <div><a href="https://everpath-course-content.s3-accelerate.amazonaws.com/instructor/stale-ccar-p-v1.0.pdf">Exam guide</a></div>
      </div>
    </div>
  </main>
  ${hydrationScript}
</body>
</html>`;
}

async function startLocalCertFixtureServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer((req, res) => {
    const pathname = req.url ?? '/';
    if (pathname === '/hydrated') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(buildSanitizedSkilljarCertPageHtml('hydrated'));
      return;
    }
    if (pathname === '/stale') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(buildSanitizedSkilljarCertPageHtml('stale'));
      return;
    }
    if (pathname === '/missing-ccdv-p') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(buildSanitizedSkilljarCertPageHtml('missing-ccdv-p'));
      return;
    }
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Service Unavailable');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind local fixture server');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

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
    // Preserve Architect Foundations' legacy baseline entry untouched (URL + 382,498-byte size + etag/sha256)
    expect(baselines.examGuidePdf.url).toContain('/public/1796944047/');
    expect(baselines.examGuidePdf.contentLength).toBe(382498);
    expect(baselines.examGuidePdf.etag).toBe('"bd301532b0f39bc1c213851d2d1ea9cd"');
    expect(baselines.examGuidePdf.sha256).toBe(
      '61dd1d423343aa63a46ee2a536d9f3fcb7b0ffd7f0753782d24fcf6968608900'
    );

    // Verify all officialUrls are tagged with exams (defaulting to ['ccar-f'])
    for (const entry of baselines.officialUrls) {
      expect(entry.exams).toEqual(['ccar-f']);
    }

    // Verify the 4-entry per-exam guide list alongside the legacy entry
    expect(baselines.examGuidePdfs).toHaveLength(4);
    expect(baselines.examGuidePdfs?.map((g) => g.exam)).toEqual([
      'ccar-f',
      'ccdv-f',
      'ccar-p',
      'ccdv-p',
    ]);
    const [ccarGuide, ccdvFGuide, ccarPGuide, ccdvPGuide] = baselines.examGuidePdfs!;
    expect(ccarGuide).toEqual({ exam: 'ccar-f', ...baselines.examGuidePdf });
    expect(ccdvFGuide).toEqual({
      exam: 'ccdv-f',
      docSlug: 'exam-guide/ccdv-f-v1.1',
      url: LIVE_CCDV_F_PDF_URL,
      etag: null,
      lastModified: null,
      contentLength: null,
      sha256: null,
    });
    expect(ccarPGuide).toEqual({
      exam: 'ccar-p',
      docSlug: 'exam-guide/ccar-p-v1.1',
      url: LIVE_CCAR_P_PDF_URL,
      etag: null,
      lastModified: null,
      contentLength: null,
      sha256: null,
    });
    expect(ccdvPGuide).toEqual({
      exam: 'ccdv-p',
      docSlug: 'exam-guide/ccdv-p-v1.0',
      url: LIVE_CCDV_P_PDF_URL,
      etag: null,
      lastModified: null,
      contentLength: null,
      sha256: null,
    });

    // Verify GitHub Actions workflow YAML schedule, optional exam input, and Playwright Chromium installation
    const workflowRaw = await fs.readFile(
      path.resolve(process.cwd(), '.github/workflows/weekly-drift-monitor.yml'),
      'utf8'
    );
    const workflow = parseYaml(workflowRaw) as {
      on?: {
        schedule?: Array<{ cron: string }>;
        workflow_dispatch?: { inputs?: Record<string, Record<string, unknown>> };
      };
      jobs?: Record<
        string,
        {
          'runs-on'?: string;
          steps?: Array<{ name?: string; uses?: string; run?: string; with?: Record<string, unknown> }>;
        }
      >;
    };
    expect(workflow.on?.schedule?.[0]?.cron).toBe('0 6 * * 1');
    expect(workflow.on?.workflow_dispatch).toBeDefined();
    expect(workflow.on?.workflow_dispatch?.inputs?.exam).toMatchObject({
      type: 'string',
      required: false,
      default: '',
    });
    const driftJob = workflow.jobs?.['drift-check'];
    expect(driftJob?.['runs-on']).toBe('ubuntu-24.04');
    const pnpmStep = driftJob?.steps?.find((s) => s.uses?.startsWith('pnpm/action-setup@'));
    expect(pnpmStep?.uses).toMatch(/^pnpm\/action-setup@[a-f0-9]{40}$/);
    expect(pnpmStep?.with?.version).toBeUndefined();
    expect(
      driftJob?.steps?.some((s) =>
        (s.run ?? '').includes('pnpm exec playwright install --with-deps chromium')
      )
    ).toBe(true);
    expect(workflowRaw).toContain('scripts/drift-monitor.ts');
    expect(workflowRaw).toContain('--exam "${EXAM_OVERRIDE}"');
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

describe('Four-guide certification page hydration & offline HTML/PDF fixture checks (#222)', () => {
  it('hydrates #sj-cert-table in real headless Chromium against a sanitized offline fixture, extracts all 4 English guides, ignores untracked/Japanese rows, and rejects stale/missing/non-2xx pages', async () => {
    const server = await startLocalCertFixtureServer();
    try {
      // 1. Hydrated Skilljar fixture succeeds in real Chromium and extracts all 4 exact URLs
      const hydrated = await fetchCertificationPageWithPlaywright(`${server.baseUrl}/hydrated`, {
        timeoutMs: 10_000,
      });
      expect(hydrated.status).toBe(200);
      expect(hydrated.error).toBeNull();

      const parsed = parseExamGuideLinksFromCertificationHtml(
        hydrated.html,
        OFFICIAL_CERTIFICATIONS_PAGE_URL
      );
      expect(parsed.tableFound).toBe(true);
      expect(parsed.error).toBeNull();
      expect(parsed.missingExams).toEqual([]);
      expect(parsed.staleExams).toEqual([]);
      expect(parsed.guides['ccar-f']?.url).toBe(LIVE_CCAR_F_PDF_URL);
      expect(parsed.guides['ccdv-f']?.url).toBe(LIVE_CCDV_F_PDF_URL);
      expect(parsed.guides['ccar-p']?.url).toBe(LIVE_CCAR_P_PDF_URL);
      expect(parsed.guides['ccdv-p']?.url).toBe(LIVE_CCDV_P_PDF_URL);
      // Untracked rows (Associate - Foundations + both Japanese rows) were ignored
      expect(parsed.ignoredRows).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/Associate/i),
          expect.stringMatching(/認定アーキテクト/),
        ])
      );

      // 2. Stale everpath-course-content.s3 links fail hydration and report stale_link errors
      const staleRes = await fetchCertificationPageWithPlaywright(`${server.baseUrl}/stale`, {
        timeoutMs: 800,
      });
      expect(staleRes.status).toBe(200);
      expect(staleRes.error).toMatch(new RegExp(STALE_EXAM_GUIDE_HOST_FRAGMENT));
      const staleParsed = parseExamGuideLinksFromCertificationHtml(staleRes.html);
      expect(staleParsed.staleExams).toEqual(['ccar-f', 'ccdv-f', 'ccar-p']);
      expect(staleParsed.missingExams).toEqual(['ccdv-p']);

      // 3. Missing tracked row (Developer - Professional omitted) reports missing_row error
      const missingRes = await fetchCertificationPageWithPlaywright(
        `${server.baseUrl}/missing-ccdv-p`,
        { timeoutMs: 800 }
      );
      expect(missingRes.status).toBe(200);
      expect(missingRes.error).toContain('ccdv-p');
      const missingParsed = parseExamGuideLinksFromCertificationHtml(missingRes.html);
      expect(missingParsed.missingExams).toEqual(['ccdv-p']);
      expect(missingParsed.staleExams).toEqual([]);

      // 4. Non-2xx HTTP status reports a certification page error
      const errorRes = await fetchCertificationPageWithPlaywright(`${server.baseUrl}/error-503`, {
        timeoutMs: 5_000,
      });
      expect(errorRes.status).toBe(503);
      expect(errorRes.error).toContain('HTTP 503');
    } finally {
      await server.close();
    }
  });

  it('flags moved URLs even on HTTP 200, handles null vs populated headers/hashes, rejects missing/stale/page errors, reads legacy baselines as ccar-f, and validates baseline schema invariants', async () => {
    const hydratedHtml = `<!doctype html><html><body>
      <table id="sj-cert-table">
        <thead><tr><th>Certification</th><th>Exam guide</th></tr></thead>
        <tbody>
          <tr><td>Claude Certified Associate – Foundations</td><td><a href="https://cc.sj-cdn.net/ignored/assoc.pdf">Exam guide</a></td></tr>
          <tr lang="ja"><td>Claude Certified Architect – Foundations</td><td><a href="https://cc.sj-cdn.net/ignored/ja.pdf">Exam guide</a></td></tr>
          <tr><td>Claude Certified Architect – Foundations</td><td><a href="${LIVE_CCAR_F_PDF_URL}">Exam guide</a></td></tr>
          <tr><td>Claude Certified Developer – Foundations</td><td><a href="${LIVE_CCDV_F_PDF_URL}">Exam guide</a></td></tr>
          <tr><td>Claude Certified Architect — Professional</td><td><a href="${LIVE_CCAR_P_PDF_URL}">Exam guide</a></td></tr>
          <tr><td>Claude Certified Developer-Professional</td><td><a href="${LIVE_CCDV_P_PDF_URL}">Exam guide</a></td></tr>
        </tbody>
      </table>
    </body></html>`;

    const checkedIn = await loadDriftBaselines();
    // Minimal clean subset using the checked-in examGuidePdf + examGuidePdfs so officialUrls stay quiet
    const { baselines: baseFixture, llmsBodies, pageBodies } = makeFixtureBaselines();
    const fourGuideBaselines: DriftBaselineConfig = {
      ...baseFixture,
      examGuidePdf: checkedIn.examGuidePdf,
      examGuidePdfs: checkedIn.examGuidePdfs,
    };

    // 1. Live certification page shows the moved ccar-f URL (HTTP 200!) and unchanged URLs for the other 3 (null headers/hashes)
    const report = await runDriftMonitor({
      baselines: fourGuideBaselines,
      fetcher: {
        async fetchText(url) {
          const body = llmsBodies[url] ?? pageBodies[url];
          return body ? { status: 200, body } : { status: 404, body: '' };
        },
        async fetchCertificationPage() {
          return { status: 200, html: hydratedHtml, url: OFFICIAL_CERTIFICATIONS_PAGE_URL };
        },
        async checkPdf(url) {
          if (url === LIVE_CCAR_F_PDF_URL) {
            return {
              status: 200,
              etag: checkedIn.examGuidePdf.etag, // even if headers match, URL move MUST flag drift!
              lastModified: checkedIn.examGuidePdf.lastModified,
              contentLength: 400680,
              sha256: null,
            };
          }
          return {
            status: 200,
            etag: '"fresh-etag"',
            lastModified: 'Mon, 28 Dec 2026 00:00:00 GMT',
            contentLength: 512000,
            sha256: sha256(url),
          };
        },
      },
    });

    expect(report.hasDrift).toBe(true);
    expect(report.examGuidePdfDrifts).toHaveLength(1);
    expect(report.examGuidePdfDrifts?.[0]).toMatchObject({
      exam: 'ccar-f',
      docSlug: 'exam-guide/ccar-f-v1.2',
      driftKind: 'exam_guide_pdf_changed',
      httpStatus: 200,
      baselineUrl: checkedIn.examGuidePdf.url,
      liveUrl: LIVE_CCAR_F_PDF_URL,
    });
    expect(report.examGuidePdfDrifts?.[0].changedFields).toEqual(['url', 'contentLength']);
    expect(report.affectedExams).toEqual(['ccar-f']);
    expect(report.issuePayload?.title).toContain('[ccar-f]');
    expect(report.issuePayload?.body).toContain(LIVE_CCAR_F_PDF_URL);
    expect(report.issuePayload?.body).toContain('--exam ccar-f');

    // 2. Moving ccdv-f's URL (even with HTTP 200 and null baseline headers/hashes) immediately flags ccdv-f!
    const movedCcdvFUrl =
      'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1999999999/Claude_Certified_Developer_-_Foundations_Exam_Guide_v1.2.pdf';
    const movedCcdvReport = await runDriftMonitor({
      baselines: fourGuideBaselines,
      exam: 'ccdv-f',
      fetcher: {
        async fetchText() {
          throw new Error('should not fetch ccar-f-only officialUrls under --exam ccdv-f');
        },
        async fetchCertificationPage() {
          return {
            status: 200,
            html: hydratedHtml.replace(LIVE_CCDV_F_PDF_URL, movedCcdvFUrl),
            url: OFFICIAL_CERTIFICATIONS_PAGE_URL,
          };
        },
        async checkPdf() {
          return {
            status: 200,
            etag: '"new-ccdv-etag"',
            lastModified: 'Tue, 29 Dec 2026 00:00:00 GMT',
            contentLength: 390000,
            sha256: null,
          };
        },
      },
    });
    expect(movedCcdvReport.hasDrift).toBe(true);
    expect(movedCcdvReport.examGuidePdfDrifts).toHaveLength(1);
    expect(movedCcdvReport.examGuidePdfDrifts?.[0]).toMatchObject({
      exam: 'ccdv-f',
      driftKind: 'exam_guide_pdf_changed',
      changedFields: ['url'],
      baselineUrl: LIVE_CCDV_F_PDF_URL,
      liveUrl: movedCcdvFUrl,
    });
    expect(movedCcdvReport.issuePayload?.title).toContain('[ccdv-f]');
    expect(movedCcdvReport.issuePayload?.body).toContain('--exam ccdv-f');

    // 3. Stale everpath-course-content.s3 link and missing row are both flagged explicitly
    const staleAndMissingReport = await runDriftMonitor({
      baselines: fourGuideBaselines,
      fetcher: {
        async fetchText(url) {
          const body = llmsBodies[url] ?? pageBodies[url];
          return body ? { status: 200, body } : { status: 404, body: '' };
        },
        async fetchCertificationPage() {
          return {
            status: 200,
            html: buildSanitizedSkilljarCertPageHtml('stale'),
            url: OFFICIAL_CERTIFICATIONS_PAGE_URL,
            error: 'Timed out waiting for #sj-cert-table hydration',
          };
        },
        async checkPdf() {
          throw new Error('checkPdf must not be called for stale or missing rows');
        },
      },
    });
    expect(staleAndMissingReport.hasDrift).toBe(true);
    expect(staleAndMissingReport.certificationPageError).toContain('Timed out');
    expect(
      staleAndMissingReport.examGuidePdfDrifts?.map((d) => ({ exam: d.exam, kind: d.driftKind }))
    ).toEqual([
      { exam: 'ccar-f', kind: 'stale_link' },
      { exam: 'ccdv-f', kind: 'stale_link' },
      { exam: 'ccar-p', kind: 'stale_link' },
      { exam: 'ccdv-p', kind: 'missing_row' },
    ]);

    // 4. Non-2xx certification page fetch flags page_error across all 4 guides
    const pageErrorReport = await runDriftMonitor({
      baselines: fourGuideBaselines,
      fetcher: {
        async fetchText(url) {
          const body = llmsBodies[url] ?? pageBodies[url];
          return body ? { status: 200, body } : { status: 404, body: '' };
        },
        async fetchCertificationPage() {
          return {
            status: 502,
            html: '',
            url: OFFICIAL_CERTIFICATIONS_PAGE_URL,
            error: 'Certification page returned HTTP 502',
          };
        },
        async checkPdf() {
          throw new Error('checkPdf must not be called on page_error');
        },
      },
    });
    expect(pageErrorReport.hasDrift).toBe(true);
    expect(pageErrorReport.certificationPageError).toContain('HTTP 502');
    expect(pageErrorReport.examGuidePdfDrifts).toHaveLength(4);
    expect(pageErrorReport.examGuidePdfDrifts?.every((d) => d.driftKind === 'page_error')).toBe(true);

    // 5. Legacy single-entry baseline file (no examGuidePdfs, no exams tags) still loads as ccar-f
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-legacy-baseline-'));
    try {
      const legacyPath = path.join(tmpDir, 'legacy.json');
      await fs.writeFile(legacyPath, JSON.stringify(baseFixture, null, 2), 'utf8');
      const loadedLegacy = await loadDriftBaselines(legacyPath);
      expect(loadedLegacy.examGuidePdfs).toBeUndefined();
      expect(resolveExamGuideBaselines(loadedLegacy)).toEqual([
        { exam: 'ccar-f', ...baseFixture.examGuidePdf },
      ]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }

    // 6. Schema rejects mismatched ccar-f entry vs legacy examGuidePdf
    expect(() =>
      DriftBaselineConfigSchema.parse({
        ...fourGuideBaselines,
        examGuidePdfs: [
          { ...checkedIn.examGuidePdf, exam: 'ccar-f', contentLength: 999999 },
          ...checkedIn.examGuidePdfs!.slice(1),
        ],
      })
    ).toThrow(/must exactly match the legacy examGuidePdf/i);
  });
});

describe('Multi-exam Postgres drift checks: shared URLs, hidden vs live visibility, --exam/--release-id, flat mocks & column-restricted scenarios (#222)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  const SHARED_CACHING_URL =
    'https://platform.claude.com/docs/en/build-with-claude/prompt-caching.md';
  const SHARED_CACHING_CANONICAL =
    'https://platform.claude.com/docs/en/build-with-claude/prompt-caching';
  const PLATFORM_LLMS_URL = 'https://platform.claude.com/docs/llms.txt';
  const DEMO_RELEASE_ID = 'rel-t27-demo-flat-1';
  const DEMO_NAMESPACE = 'demo-f-knowledge-t27-1';
  const SECRET_SCENARIO_TITLE_MARKER = 'Milestone 1'; // real scenarios.title is fetched below

  let realCcarScenarioTitle = '';

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t222_multi');
    await runMigrations({ connectionString: db.connectionString });
    pool = new Pool({ connectionString: db.connectionString });

    // 1. Seed & activate ccar-f (row 1, always live)
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t27-ccar-1',
      namespace: 'cca-f-knowledge-t27-1',
      actor: 't222-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t27-ccar-1',
      namespace: 'cca-f-knowledge-t27-1',
      actor: 't222-test',
      reason: 'Seed ccar-f active release for #222 multi-exam drift tests',
      databaseUrl: db.connectionString,
    });

    // Attach platform/prompt-caching-overview ref to ccar-f lesson topic-1-3-lesson-3
    await pool.query(
      `INSERT INTO source_refs (
         content_release_id, owner_type, owner_id, ref_type, ref_value, display_order
       ) VALUES ($1, 'lesson', 'topic-1-3-lesson-3', 'section_key', 'platform/prompt-caching-overview#cache-overview', 99)
       ON CONFLICT DO NOTHING`,
      ['rel-t27-ccar-1']
    );

    // Read the actual authored scenarios.title for mock-1-fixture-s1 to verify private vs public-safe!
    const scenRes = await pool.query<{ title: string }>(
      `SELECT title FROM scenarios WHERE content_release_id = $1 AND scenario_id = 'mock-1-fixture-s1'`,
      ['rel-t27-ccar-1']
    );
    realCcarScenarioTitle = scenRes.rows[0]?.title ?? SECRET_SCENARIO_TITLE_MARKER;
    expect(realCcarScenarioTitle.length).toBeGreaterThan(3);

    // 2. Seed demo-f release (row 90, initially HIDDEN: live_since = NULL) with flat mock + topic test + lesson + guide difference
    await pool.query(
      `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES ($1, 'demo-f', 'hash_t222_demo_1', 'demo-f-v1.0', 'published', '{}'::jsonb, 't222-test')`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace)
       VALUES ($1, $2)`,
      [DEMO_RELEASE_ID, DEMO_NAMESPACE]
    );
    await pool.query(
      `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
       VALUES ($1, 'demof-course', 'Demo Foundations Course', 'DEMO-F', 'v1.0')`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ($1, 'demof-d1', 'demof-course', 'Demo Domain 1', 100, 1)`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order
       ) VALUES ($1, 'demof-ts-1', 'demof-d1', 'Demo prompt caching skill', 'Apply prompt caching breakpoints accurately.', 'v1.0', 1)`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
       VALUES ($1, 'demof-topic-1', 'demof-d1', 'Demo Caching Topic', 1)`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256
       ) VALUES ($1, 'demof-lesson-caching', 'demof-topic-1', 'Demo Prompt Caching Deep Dive', 'demof-lesson-caching', 1, FALSE, '{}'::jsonb, 'sha_demof_l1')`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO source_refs (
         content_release_id, owner_type, owner_id, ref_type, ref_value, display_order
       ) VALUES ($1, 'lesson', 'demof-lesson-caching', 'section_key', 'platform/prompt-caching#breakpoints', 1)`,
      [DEMO_RELEASE_ID]
    );
    // Topic Test
    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, form_kind, stable_form_id, topic_id, title, slug, time_limit_seconds, display_order, form_role
       ) VALUES ($1, 'demof-tt-1', 'topic_test', 'demof-tt-1-stable', 'demof-topic-1', 'Demo Topic Test 1', 'demof-tt-1', NULL, 1, 'end_of_topic')`,
      [DEMO_RELEASE_ID]
    );
    // Flat Mock Exam (NO scenarios rows; scenario_id = NULL on form_items!)
    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, form_kind, stable_form_id, topic_id, title, slug, time_limit_seconds, display_order, form_role
       ) VALUES ($1, 'demof-mock-1', 'mock_exam', 'demof-mock-1-stable', NULL, 'Demo Flat Mock Exam 1', 'demof-mock-1', 1800, 1, 'mock')`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO items (
         content_release_id, item_id, content_version, content_sha256, item_kind, slot_id,
         primary_task_statement_id, difficulty, stem_markdown, source_refs_json, status
       ) VALUES
         ($1, 'item_demof_tt_secret_01', 1, 'sha_demof_tt_1', 'topic_test', 'demof-slot-1',
          'demof-ts-1', 'medium', 'PRIVATE_GRADED_STEM_TT_WORDING',
          '[{"ref_type":"section_key","ref_value":"platform/prompt-caching#breakpoints"}]'::jsonb, 'active'),
         ($1, 'item_demof_mock_secret_01', 1, 'sha_demof_mock_1', 'mock_exam', NULL,
          'demof-ts-1', 'hard', 'PRIVATE_GRADED_STEM_MOCK_WORDING',
          '[{"ref_type":"section_key","ref_value":"platform/prompt-caching#breakpoints"}]'::jsonb, 'active')`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
       VALUES
         ($1, 'demof-tt-1', NULL, 'item_demof_tt_secret_01', 1),
         ($1, 'demof-mock-1', NULL, 'item_demof_mock_secret_01', 1)`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO item_options (
         content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
       ) VALUES
         ($1, 'item_demof_tt_secret_01', 'opt_secret_demof_tt', 'Correct TT option text', NULL, 1),
         ($1, 'item_demof_mock_secret_01', 'opt_secret_demof_mock', 'Correct Mock option text', NULL, 1)`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO item_keys (
         content_release_id, item_id, correct_option_id, per_option_rationales_json, explanation_summary, grading_source_refs_json
       ) VALUES
         ($1, 'item_demof_tt_secret_01', 'opt_secret_demof_tt', '{"opt_secret_demof_tt":"PRIVATE_RATIONALE_TT"}'::jsonb,
          'PRIVATE_EXPLANATION_SUMMARY_TT',
          '[{"ref_type":"section_key","ref_value":"platform/prompt-caching#breakpoints"}]'::jsonb),
         ($1, 'item_demof_mock_secret_01', 'opt_secret_demof_mock', '{"opt_secret_demof_mock":"PRIVATE_RATIONALE_MOCK"}'::jsonb,
          'PRIVATE_EXPLANATION_SUMMARY_MOCK',
          '[{"ref_type":"section_key","ref_value":"platform/prompt-caching#breakpoints"}]'::jsonb)`,
      [DEMO_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO guide_differences (
         content_release_id, diff_id, domain_id, exam_objective, situation,
         exam_guide_says, today_says, lesson_id, lesson_title, beat_id, step_number,
         doc_title, doc_url, doc_slug, checked_date, display_order
       ) VALUES (
         $1, 'demof-diff-caching', 'demof-d1', 'Demo caching skill', 'Prompt caching breakpoint count',
         'Demo guide says 4 breakpoints.', 'Docs updated breakpoints.',
         'demof-lesson-caching', 'Demo Prompt Caching Deep Dive', 'beat_1', 1,
         'Prompt caching', $2, 'platform/prompt-caching', '2026-12-28', 1
       )`,
      [DEMO_RELEASE_ID, SHARED_CACHING_CANONICAL]
    );
    // Activate demo-f as a HIDDEN Course (live_since IS NULL)
    await pool.query(
      `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since)
       VALUES (90, 'demo-f', $1, $2, NULL)`,
      [DEMO_RELEASE_ID, DEMO_NAMESPACE]
    );
  });

  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  function makeSharedUrlBaselines(): {
    baselines: DriftBaselineConfig;
    llmsOld: string;
    cachingOld: string;
    hooksOld: string;
  } {
    const llmsOld = `# Platform Docs\n- ${SHARED_CACHING_URL}\n- https://code.claude.com/docs/en/agent-sdk/hooks.md`;
    const cachingOld = '# Prompt Caching v1';
    const hooksOld = '# Agent SDK Hooks v1';
    const baselines: DriftBaselineConfig = {
      schemaVersion: 1,
      baselineVersion: 'multi-exam-shared-url-test',
      capturedAt: '2026-12-28T00:00:00Z',
      llmsTxtManifests: [
        {
          portal: 'platform_docs',
          url: PLATFORM_LLMS_URL,
          sha256: sha256(llmsOld),
          trackedUrls: [SHARED_CACHING_URL],
        },
      ],
      officialUrls: [
        {
          docSlug: 'platform/prompt-caching-overview',
          sourceUrl: SHARED_CACHING_URL,
          canonicalUrl: SHARED_CACHING_CANONICAL,
          sourcePortal: 'platform_docs',
          sha256: sha256(cachingOld),
          exams: ['ccar-f'],
        },
        {
          docSlug: 'platform/prompt-caching',
          sourceUrl: SHARED_CACHING_URL,
          canonicalUrl: SHARED_CACHING_CANONICAL,
          sourcePortal: 'platform_docs',
          sha256: sha256(cachingOld),
          exams: ['demo-f'],
        },
        {
          docSlug: 'agent-sdk/hooks',
          sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks.md',
          canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks',
          sourcePortal: 'code_docs',
          sha256: sha256(hooksOld),
          exams: ['ccar-f'],
        },
      ],
      examGuidePdf: {
        docSlug: 'exam-guide/ccar-f-v1.2',
        url: EXAM_GUIDE_V1_2_PDF_URL,
        etag: '"ccar-etag-1"',
        lastModified: 'Thu, 10 Dec 2026 23:07:30 GMT',
        contentLength: 382498,
        sha256: sha256('ccar-pdf'),
      },
    };
    return { baselines, llmsOld, cachingOld, hooksOld };
  }

  it('preserves every (exam, docSlug) pair on shared official URLs without overwriting, inspects hidden + live releases in private dry-runs, handles flat mocks, and enforces --exam / --release-id / public-safe visibility', async () => {
    const { baselines } = makeSharedUrlBaselines();

    // 1. URL map preserves BOTH (ccar-f, platform/prompt-caching-overview) and (demo-f, platform/prompt-caching)
    const urlMap = buildUrlToExamDocSlugsMap(baselines.officialUrls);
    expect(urlMap.get(SHARED_CACHING_URL)).toEqual([
      { exam: 'ccar-f', docSlug: 'platform/prompt-caching-overview' },
      { exam: 'demo-f', docSlug: 'platform/prompt-caching' },
    ]);

    const fetchCalls: string[] = [];
    const driftingFetcher: DriftHttpFetcher = {
      async fetchText(url) {
        fetchCalls.push(url);
        if (url === PLATFORM_LLMS_URL) {
          // Removed SHARED_CACHING_URL from llms.txt too!
          return { status: 200, body: '# Platform Docs\n- https://platform.claude.com/docs/en/new.md' };
        }
        if (url === SHARED_CACHING_URL) {
          return { status: 200, body: '# Prompt Caching v2 CHANGED' };
        }
        if (url === 'https://code.claude.com/docs/en/agent-sdk/hooks.md') {
          return { status: 200, body: '# Agent SDK Hooks v2 CHANGED' };
        }
        return { status: 404, body: '' };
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

    // 2. Reject combining --exam and --release-id, and reject unknown --exam
    await expect(
      runDriftMonitor({ baselines, db: pool, fetcher: driftingFetcher, exam: 'ccar-f', releaseId: 'rel-t27-ccar-1' })
    ).rejects.toThrow(/Cannot combine --exam and --release-id/i);
    await expect(
      runDriftMonitorCli(['--exam', 'ccar-f', '--release-id', 'rel-t27-ccar-1'], { db: pool, fetcher: driftingFetcher })
    ).rejects.toThrow(/Cannot combine --exam and --release-id/i);
    await expect(
      runDriftMonitor({ baselines, db: pool, fetcher: driftingFetcher, exam: 'nonexistent-exam' })
    ).rejects.toThrow(UnknownExamCodeError);

    // 3. Private dry-run (no --exam, demo-f HIDDEN): inspects ALL active releases (both ccar-f and hidden demo-f!)
    fetchCalls.length = 0;
    const privateDryRun = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher: driftingFetcher,
      createIssue: false,
      publicSafeOnly: false,
    });
    // Shared URL was fetched only ONCE within the run (cached), yet BOTH (exam, docSlug) entries drifted!
    expect(fetchCalls.filter((u) => u === SHARED_CACHING_URL)).toHaveLength(1);
    expect(privateDryRun.urlDrifts.map((u) => ({ docSlug: u.docSlug, exams: u.exams }))).toEqual([
      { docSlug: 'platform/prompt-caching-overview', exams: ['ccar-f'] },
      { docSlug: 'platform/prompt-caching', exams: ['demo-f'] },
      { docSlug: 'agent-sdk/hooks', exams: ['ccar-f'] },
    ]);
    expect(privateDryRun.llmsTxtDrifts[0].impactedRefs).toEqual([
      { exam: 'ccar-f', docSlug: 'platform/prompt-caching-overview' },
      { exam: 'demo-f', docSlug: 'platform/prompt-caching' },
    ]);
    expect(privateDryRun.activeReleases?.map((r) => ({ exam: r.examCode, vis: r.visibility }))).toEqual([
      { exam: 'ccar-f', vis: 'live' },
      { exam: 'demo-f', vis: 'hidden' },
    ]);
    // Both ccar-f and demo-f content impacted & labeled; flat mock handled cleanly; private dry-run retains authored scenario title!
    expect(privateDryRun.impacted.lessons.map((l) => `${l.examCode}:${l.lessonId}`)).toEqual(
      expect.arrayContaining(['ccar-f:topic-1-3-lesson-3', 'demo-f:demof-lesson-caching'])
    );
    const ccarMock = privateDryRun.impacted.mockExams.find((m) => m.formId === 'mock-1-fixture')!;
    expect(ccarMock.examCode).toBe('ccar-f');
    expect(ccarMock.impactedScenarios[0].title).toBe(realCcarScenarioTitle);

    const demoFlatMock = privateDryRun.impacted.mockExams.find((m) => m.formId === 'demof-mock-1')!;
    expect(demoFlatMock.examCode).toBe('demo-f');
    expect(demoFlatMock.impactedScenarios).toEqual([]);
    expect(demoFlatMock.impactedItems).toHaveLength(1);
    expect(demoFlatMock.impactedItems[0].scenarioId).toBeNull();
    expect(privateDryRun.impacted.guideDifferences.map((d) => `${d.examCode}:${d.diffId}`)).toContain(
      'demo-f:demof-diff-caching'
    );
    expect(privateDryRun.issuePayload?.body).toContain(realCcarScenarioTitle);
    expect(privateDryRun.issuePayload?.body).toContain('--exam ccar-f');
    expect(privateDryRun.issuePayload?.body).toContain('--exam demo-f');

    // 4. With demo-f HIDDEN: --public-safe-only and --create-issue SKIP hidden demo-f when --exam is omitted
    const issueCreator = vi.fn(async () => ({
      url: 'https://github.com/SiddharthMuramkar/introspect/issues/1001',
      number: 1001,
    }));
    const publicWhileHidden = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher: driftingFetcher,
      publicSafeOnly: true,
      createIssue: true,
      issueCreator,
    });
    expect(publicWhileHidden.activeReleases?.map((r) => r.examCode)).toEqual(['ccar-f']);
    expect(publicWhileHidden.impacted.lessons.every((l) => l.examCode === 'ccar-f')).toBe(true);
    expect(publicWhileHidden.impacted.mockExams.every((m) => m.examCode === 'ccar-f')).toBe(true);
    expect(publicWhileHidden.issuePayload?.body).not.toContain(DEMO_RELEASE_ID);
    expect(publicWhileHidden.issuePayload?.body).not.toContain('demof-lesson-caching');
    expect(publicWhileHidden.issuePayload?.body).not.toContain('demof-mock-1');
    expect(publicWhileHidden.issuePayload?.body).not.toContain(realCcarScenarioTitle);
    expect(publicWhileHidden.issuePayload?.body).not.toContain('mock-1-fixture-s1');
    expect(publicWhileHidden.issuePayload?.body).not.toContain('item_tt_d1_t3_01_v1');

    // 5. With demo-f HIDDEN: targeting --exam demo-f or --release-id <demo> under --public-safe-only or --create-issue REJECTS!
    await expect(
      runDriftMonitor({ baselines, db: pool, fetcher: driftingFetcher, exam: 'demo-f', publicSafeOnly: true })
    ).rejects.toThrow(/hidden exam "demo-f"/i);
    await expect(
      runDriftMonitor({ baselines, db: pool, fetcher: driftingFetcher, exam: 'demo-f', createIssue: true, issueCreator })
    ).rejects.toThrow(/hidden exam "demo-f"/i);
    await expect(
      runDriftMonitor({ baselines, db: pool, fetcher: driftingFetcher, releaseId: DEMO_RELEASE_ID, publicSafeOnly: true })
    ).rejects.toThrow(/hidden release/i);
    await expect(
      runDriftMonitor({ baselines, db: pool, fetcher: driftingFetcher, releaseId: DEMO_RELEASE_ID, createIssue: true, issueCreator })
    ).rejects.toThrow(/hidden release/i);

    // 6. Private dry-run with --exam demo-f filters ONLY to demo-f's tagged URLs and release (no ccar-f bleed!)
    fetchCalls.length = 0;
    const privateDemoOnly = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher: driftingFetcher,
      exam: 'demo-f',
      createIssue: false,
      publicSafeOnly: false,
    });
    expect(fetchCalls).not.toContain('https://code.claude.com/docs/en/agent-sdk/hooks.md');
    expect(privateDemoOnly.examFilter).toBe('demo-f');
    expect(privateDemoOnly.urlDrifts.map((u) => u.docSlug)).toEqual(['platform/prompt-caching']);
    expect(privateDemoOnly.activeReleases?.map((r) => r.examCode)).toEqual(['demo-f']);
    expect(privateDemoOnly.impacted.lessons.map((l) => l.lessonId)).toEqual(['demof-lesson-caching']);
    expect(privateDemoOnly.impacted.mockExams.map((m) => m.formId)).toEqual(['demof-mock-1']);
    expect(privateDemoOnly.impacted.guideDifferences.map((d) => d.diffId)).toEqual([
      'demof-diff-caching',
    ]);

    // 7. Private dry-run with --release-id alone reads content_releases.exam_id for Exam labeling
    const releaseIdOnly = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher: driftingFetcher,
      releaseId: DEMO_RELEASE_ID,
      createIssue: false,
      publicSafeOnly: false,
    });
    expect(releaseIdOnly.activeRelease?.examCode).toBe('demo-f');
    expect(releaseIdOnly.examFilter).toBe('demo-f');
    expect(releaseIdOnly.impacted.mockExams[0].examCode).toBe('demo-f');
    expect(releaseIdOnly.issuePayload?.body).toContain('`demo-f`');

    // 8. Flip demo-f LIVE (live_since IS NOT NULL) -> now included under --public-safe-only, with ZERO private wording/IDs!
    await pool.query(`UPDATE active_release SET live_since = NOW() WHERE singleton_id = 90`);
    const publicBothLive = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher: driftingFetcher,
      publicSafeOnly: true,
    });
    expect(publicBothLive.activeReleases?.map((r) => r.examCode)).toEqual(['ccar-f', 'demo-f']);
    expect(publicBothLive.impacted.mockExams.map((m) => `${m.examCode}:${m.formId}`)).toEqual(
      expect.arrayContaining(['ccar-f:mock-1-fixture', 'demo-f:demof-mock-1'])
    );
    const body = publicBothLive.issuePayload!.body;
    expect(body).toContain('`ccar-f`');
    expect(body).toContain('`demo-f`');
    expect(body).toContain('demof-mock-1');
    expect(body).toContain('Affected scenarios 0, affected items 1');
    expect(body).toContain('--exam ccar-f');
    expect(body).toContain('--exam demo-f');
    // Strict zero leakage of graded item IDs, scenario IDs/titles, answer keys, or graded wording!
    expect(body).not.toContain('item_demof_tt_secret_01');
    expect(body).not.toContain('item_demof_mock_secret_01');
    expect(body).not.toContain('opt_secret_demof_tt');
    expect(body).not.toContain('opt_secret_demof_mock');
    expect(body).not.toContain('PRIVATE_GRADED_STEM_TT_WORDING');
    expect(body).not.toContain('PRIVATE_GRADED_STEM_MOCK_WORDING');
    expect(body).not.toContain('PRIVATE_RATIONALE_TT');
    expect(body).not.toContain('PRIVATE_RATIONALE_MOCK');
    expect(body).not.toContain('mock-1-fixture-s1');
    expect(body).not.toContain(realCcarScenarioTitle);

    // Targeting live demo-f via --exam or --release-id now succeeds under --public-safe-only!
    const publicDemoLiveByExam = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher: driftingFetcher,
      exam: 'demo-f',
      publicSafeOnly: true,
    });
    expect(publicDemoLiveByExam.activeRelease?.contentReleaseId).toBe(DEMO_RELEASE_ID);
    const publicDemoLiveByReleaseId = await runDriftMonitor({
      baselines,
      db: pool,
      fetcher: driftingFetcher,
      releaseId: DEMO_RELEASE_ID,
      publicSafeOnly: true,
    });
    expect(publicDemoLiveByReleaseId.activeRelease?.examCode).toBe('demo-f');
  });

  it('succeeds under --public-safe-only with a column-restricted Postgres role lacking SELECT on scenarios.title (while private dry-run retains scenarios.title)', async () => {
    const roleName = `drift_pub_ro_${crypto.randomBytes(6).toString('hex')}`;
    const rolePass = crypto.randomBytes(12).toString('hex');
    const parsedUrl = new URL(db.connectionString);
    const dbName = parsedUrl.pathname.replace(/^\//, '');

    await pool.query(`CREATE ROLE ${roleName} LOGIN PASSWORD '${rolePass}'`);
    await pool.query(`GRANT CONNECT ON DATABASE "${dbName}" TO ${roleName}`);
    await pool.query(`GRANT USAGE ON SCHEMA public TO ${roleName}`);
    await pool.query(
      `GRANT SELECT ON
         active_release,
         content_releases,
         release_pairs,
         source_refs,
         lessons,
         lesson_assets,
         assessment_forms,
         form_items,
         items,
         item_keys,
         guide_differences
       TO ${roleName}`
    );
    // Explicitly grant ONLY (content_release_id, scenario_id, form_id, display_order) on scenarios — NO scenarios.title!
    await pool.query(
      `GRANT SELECT (content_release_id, scenario_id, form_id, display_order)
         ON scenarios TO ${roleName}`
    );

    const restrictedUrl = new URL(db.connectionString);
    restrictedUrl.username = roleName;
    restrictedUrl.password = rolePass;
    const restrictedPool = new Pool({ connectionString: restrictedUrl.toString() });

    const { baselines } = makeSharedUrlBaselines();
    const hooksDriftingFetcher: DriftHttpFetcher = {
      async fetchText(url) {
        if (url === 'https://code.claude.com/docs/en/agent-sdk/hooks.md') {
          return { status: 200, body: '# Hooks Changed for Restricted Role Test' };
        }
        if (url === PLATFORM_LLMS_URL) {
          return { status: 200, body: `# Platform Docs\n- ${SHARED_CACHING_URL}` };
        }
        if (url === SHARED_CACHING_URL) {
          return { status: 200, body: '# Prompt Caching v1' };
        }
        return { status: 404, body: '' };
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

    try {
      // 1. Public-safe path SUCCEEDS without SELECT on scenarios.title and uses a neutral internal label!
      const publicReport = await runDriftMonitor({
        baselines,
        db: restrictedPool,
        exam: 'ccar-f',
        fetcher: hooksDriftingFetcher,
        publicSafeOnly: true,
      });

      const mock = publicReport.impacted.mockExams.find((m) => m.formId === 'mock-1-fixture')!;
      expect(mock.impactedScenarios).toHaveLength(1);
      expect(mock.impactedScenarios[0].title).toMatch(/^Scenario \d+$/);
      expect(mock.impactedScenarios[0].title).not.toBe(realCcarScenarioTitle);
      expect(publicReport.issuePayload?.body).toContain('Affected scenarios 1');
      expect(publicReport.issuePayload?.body).not.toContain(realCcarScenarioTitle);
      expect(publicReport.issuePayload?.body).not.toContain('mock-1-fixture-s1');

      // 2. Private dry-run against the SAME restricted role FAILS with permission denied on scenarios.title,
      //    proving private dry-run queries scenarios.title while public-safe never touches it!
      await expect(
        runDriftMonitor({
          baselines,
          db: restrictedPool,
          exam: 'ccar-f',
          fetcher: hooksDriftingFetcher,
          publicSafeOnly: false,
          createIssue: false,
        })
      ).rejects.toThrow(/permission denied for table scenarios/i);

      // 3. Private dry-run against an unrestricted role retains the real authored scenarios.title!
      const privateReport = await runDriftMonitor({
        baselines,
        db: pool,
        exam: 'ccar-f',
        fetcher: hooksDriftingFetcher,
        publicSafeOnly: false,
        createIssue: false,
      });
      const privateMock = privateReport.impacted.mockExams.find(
        (m) => m.formId === 'mock-1-fixture'
      )!;
      expect(privateMock.impactedScenarios[0].title).toBe(realCcarScenarioTitle);
    } finally {
      await restrictedPool.end();
      await pool.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${roleName}`);
      await pool.query(`REVOKE USAGE ON SCHEMA public FROM ${roleName}`);
      await pool.query(`REVOKE CONNECT ON DATABASE "${dbName}" FROM ${roleName}`);
      await pool.query(`DROP ROLE IF EXISTS ${roleName}`);
    }
  });
});
