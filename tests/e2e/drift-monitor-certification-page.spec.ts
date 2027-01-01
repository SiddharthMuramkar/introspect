import { execFile } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import {
  OFFICIAL_CERTIFICATIONS_PAGE_URL,
  STALE_EXAM_GUIDE_HOST_FRAGMENT,
  fetchCertificationPageWithPlaywright,
  parseExamGuideLinksFromCertificationHtml,
} from '../../src/lib/pinecone/drift';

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
function buildSanitizedSkilljarCertPageHtml(
  mode: 'hydrated' | 'stale' | 'missing-ccdv-p',
  hydrationDelayMs = 35
): string {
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
}, ${hydrationDelayMs});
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
    if (pathname === '/hydrated-late') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(buildSanitizedSkilljarCertPageHtml('hydrated', 1_500));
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
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}

test.describe('Issue #222 — Drift monitor Skilljar certification page hydration in headless Chromium', () => {
  test('hydrates #sj-cert-table against a sanitized offline fixture, extracts all 4 English guides, ignores untracked/Japanese rows, and rejects stale/missing/non-2xx pages', async () => {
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

  test('waits for a late table when run through tsx, as the weekly workflow runs it', async () => {
    const server = await startLocalCertFixtureServer();
    try {
      // tsx compiles the page callback differently from Playwright, so it needs its own run.
      const script = `
        import { fetchCertificationPageWithPlaywright } from './src/lib/pinecone/drift';
        fetchCertificationPageWithPlaywright(process.env.CERT_PAGE_URL, { timeoutMs: 10_000 }).then(
          (result) => process.stdout.write(JSON.stringify(result))
        );`;
      const { stdout } = await promisify(execFile)(
        path.resolve('node_modules/.bin/tsx'),
        ['--eval', script],
        { env: { ...process.env, CERT_PAGE_URL: `${server.baseUrl}/hydrated-late` } }
      );
      const result = JSON.parse(stdout) as { error: string | null; html: string };
      expect(result.error).toBeNull();
      const parsed = parseExamGuideLinksFromCertificationHtml(result.html);
      expect(parsed.missingExams).toEqual([]);
      expect(parsed.staleExams).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
