import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { DbQueryable } from '@/lib/content/projections';
import { GuideDifferencesDocumentSchema } from '@/lib/content/schemas';

export const DEFAULT_GUIDE_DIFFERENCES_PATH = path.resolve(
  process.cwd(),
  'content/guide-differences.yaml'
);

export const DEFAULT_DRIFT_BASELINES_PATH = path.resolve(
  process.cwd(),
  'src/lib/pinecone/drift-baselines.json'
);

const LlmsTxtBaselineSchema = z.object({
  portal: z.string().min(1),
  url: z.string().url(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  trackedUrls: z.array(z.string().url()).default([]),
});

const OfficialUrlBaselineSchema = z.object({
  docSlug: z.string().min(1),
  sourceUrl: z.string().url(),
  canonicalUrl: z.string().url(),
  sourcePortal: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

const ExamGuidePdfBaselineSchema = z.object({
  docSlug: z.string().min(1),
  url: z.string().url(),
  etag: z.string().nullable(),
  lastModified: z.string().nullable(),
  contentLength: z.number().int().nonnegative().nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
});

export const DriftBaselineConfigSchema = z.object({
  schemaVersion: z.literal(1),
  baselineVersion: z.string().min(1),
  capturedAt: z.string().min(1),
  llmsTxtManifests: z.array(LlmsTxtBaselineSchema).min(1),
  officialUrls: z.array(OfficialUrlBaselineSchema).min(1),
  examGuidePdf: ExamGuidePdfBaselineSchema,
});

export type DriftBaselineConfig = z.infer<typeof DriftBaselineConfigSchema>;

export interface DriftHttpFetcher {
  fetchText(url: string): Promise<{ status: number; body: string }>;
  checkPdf(url: string): Promise<{
    status: number;
    etag: string | null;
    lastModified: string | null;
    contentLength: number | null;
    sha256?: string | null;
  }>;
}

export interface DriftIssuePayload {
  title: string;
  body: string;
  labels: string[];
}

export type DriftIssueCreator = (
  payload: DriftIssuePayload
) => Promise<{ url: string; number?: number }>;

export interface LlmsTxtDriftItem {
  portal: string;
  url: string;
  driftKind: 'llms_txt_changed' | 'http_error';
  httpStatus: number;
  expectedSha256: string;
  actualSha256: string | null;
  removedTrackedUrls: string[];
  addedUrls: string[];
  impactedDocSlugs: string[];
}

export interface OfficialUrlDriftItem {
  docSlug: string;
  sourceUrl: string;
  canonicalUrl: string;
  sourcePortal: string;
  driftKind: 'content_sha256_changed' | 'http_error';
  httpStatus: number;
  expectedSha256: string;
  actualSha256: string | null;
}

export interface ExamGuidePdfDriftItem {
  docSlug: string;
  url: string;
  driftKind: 'exam_guide_pdf_changed' | 'http_error';
  httpStatus: number;
  changedFields: Array<'etag' | 'lastModified' | 'contentLength' | 'sha256' | 'httpStatus'>;
  baseline: {
    etag: string | null;
    lastModified: string | null;
    contentLength: number | null;
    sha256: string | null;
  };
  current: {
    etag: string | null;
    lastModified: string | null;
    contentLength: number | null;
    sha256: string | null;
  };
}

export interface ImpactedLessonRef {
  lessonId: string;
  topicId: string;
  title: string;
  slug: string;
  matchedRefs: string[];
  viaAssets: Array<{
    assetId: string;
    title: string;
    widgetKind: string;
    matchedRefs: string[];
  }>;
}

export interface ImpactedTopicTestRef {
  formId: string;
  stableFormId: string;
  topicId: string;
  title: string;
  slug: string;
  impactedItems: Array<{
    itemId: string;
    slotId: string | null;
    primaryTaskStatementId: string;
    matchedRefs: string[];
  }>;
}

export interface ImpactedMockExamRef {
  formId: string;
  stableFormId: string;
  title: string;
  slug: string;
  impactedScenarios: Array<{
    scenarioId: string;
    title: string;
    matchedRefs: string[];
  }>;
  impactedItems: Array<{
    itemId: string;
    scenarioId: string | null;
    primaryTaskStatementId: string;
    matchedRefs: string[];
  }>;
}

export interface ImpactedGuideDifferenceRef {
  diffId: string;
  situation: string;
  examObjective: string;
  docSlug: string;
  docUrl: string;
  lessonId: string;
  beatId: string;
  stepNumber: number;
}

export interface DriftMonitorReport {
  checkedAt: string;
  baselineVersion: string;
  activeRelease: {
    contentReleaseId: string;
    pineconeNamespace: string | null;
  } | null;
  hasDrift: boolean;
  driftedDocSlugs: string[];
  llmsTxtDrifts: LlmsTxtDriftItem[];
  urlDrifts: OfficialUrlDriftItem[];
  examGuidePdfDrift: ExamGuidePdfDriftItem | null;
  impacted: {
    lessons: ImpactedLessonRef[];
    topicTests: ImpactedTopicTestRef[];
    mockExams: ImpactedMockExamRef[];
    guideDifferences: ImpactedGuideDifferenceRef[];
  };
  issuePayload: DriftIssuePayload | null;
  createdIssue: { url: string; number?: number } | null;
}

function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Extracts all https:// URLs mentioned in an official llms.txt manifest.
 */
export function extractUrlsFromLlmsTxt(body: string): Set<string> {
  const urls = new Set<string>();
  const regex = /https:\/\/[^\s)\]>,"']+/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    const cleaned = match[0].replace(/[.,;]+$/, '');
    urls.add(cleaned);
  }
  return urls;
}

export async function loadDriftBaselines(
  filePath: string = DEFAULT_DRIFT_BASELINES_PATH
): Promise<DriftBaselineConfig> {
  const raw = await fs.readFile(filePath, 'utf8');
  return DriftBaselineConfigSchema.parse(JSON.parse(raw));
}

export function createHttpDriftFetcher(
  fetchImpl: typeof fetch = fetch,
  options?: { hashPdfBody?: boolean }
): DriftHttpFetcher {
  return {
    async fetchText(url) {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'Introspect-CCA-F-DriftMonitor/1.0' },
      });
      const body = res.ok ? await res.text() : '';
      return { status: res.status, body };
    },
    async checkPdf(url) {
      const headRes = await fetchImpl(url, {
        method: options?.hashPdfBody ? 'GET' : 'HEAD',
        headers: { 'User-Agent': 'Introspect-CCA-F-DriftMonitor/1.0' },
      });
      const etag = headRes.headers.get('etag');
      const lastModified = headRes.headers.get('last-modified');
      const rawLen = headRes.headers.get('content-length');
      const contentLength =
        rawLen !== null && /^\d+$/.test(rawLen.trim()) ? Number(rawLen.trim()) : null;

      let sha256: string | null = null;
      if (options?.hashPdfBody && headRes.ok) {
        const buf = Buffer.from(await headRes.arrayBuffer());
        sha256 = sha256Hex(buf);
      }

      return {
        status: headRes.status,
        etag,
        lastModified,
        contentLength,
        sha256,
      };
    },
  };
}

/**
 * Default GitHub issue creator invoking `gh issue create` via stdin body-file.
 */
export const createGithubIssueViaGhCli: DriftIssueCreator = async (payload) => {
  const args = [
    'issue',
    'create',
    '--title',
    payload.title,
    '--body-file',
    '-',
  ];
  for (const label of payload.labels) {
    args.push('--label', label);
  }

  return new Promise((resolve, reject) => {
    const child = execFile(
      'gh',
      args,
      { maxBuffer: 5 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`gh issue create failed: ${stderr || err.message}`));
          return;
        }
        const url = stdout.trim().split('\n').pop()?.trim() ?? '';
        const numMatch = url.match(/\/issues\/(\d+)$/);
        resolve({
          url,
          number: numMatch ? Number(numMatch[1]) : undefined,
        });
      }
    );
    child.stdin?.end(payload.body, 'utf8');
  });
};

function normalizeComparableDocsUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const hashIdx = trimmed.indexOf('#');
  const withoutHash = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
  return withoutHash
    .replace(/\.md$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

async function loadGuideDifferencesForDrift(
  db: DbQueryable | undefined,
  contentReleaseId: string | null,
  guideDifferencesPath?: string
): Promise<ImpactedGuideDifferenceRef[]> {
  if (!guideDifferencesPath && db && contentReleaseId) {
    try {
      const res = await db.query<{
        diff_id: string;
        situation: string;
        exam_objective: string;
        doc_slug: string;
        doc_url: string;
        lesson_id: string;
        beat_id: string;
        step_number: number;
      }>(
        `SELECT diff_id, situation, exam_objective, doc_slug, doc_url, lesson_id, beat_id, step_number
           FROM guide_differences
          WHERE content_release_id = $1
          ORDER BY display_order ASC, diff_id ASC`,
        [contentReleaseId]
      );
      if (res.rows.length > 0) {
        return res.rows.map((row) => ({
          diffId: row.diff_id,
          situation: row.situation,
          examObjective: row.exam_objective,
          docSlug: row.doc_slug,
          docUrl: row.doc_url,
          lessonId: row.lesson_id,
          beatId: row.beat_id,
          stepNumber: Number(row.step_number),
        }));
      }
    } catch (err) {
      if ((err as { code?: string }).code !== '42P01') {
        throw err;
      }
    }
  }

  const targetPath = guideDifferencesPath ?? DEFAULT_GUIDE_DIFFERENCES_PATH;
  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    const parsed = GuideDifferencesDocumentSchema.parse(parseYaml(raw));
    return parsed.differences.map((entry) => ({
      diffId: entry.id,
      situation: entry.situation,
      examObjective: entry.exam_objective,
      docSlug: entry.doc_slug,
      docUrl: entry.doc_url,
      lessonId: entry.lesson_id,
      beatId: entry.beat_id,
      stepNumber: entry.step_number,
    }));
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') {
      return [];
    }
    throw err;
  }
}

function matchImpactedGuideDifferences(
  entries: readonly ImpactedGuideDifferenceRef[],
  driftedDocSlugs: ReadonlySet<string>,
  urlDrifts: readonly OfficialUrlDriftItem[] = []
): ImpactedGuideDifferenceRef[] {
  if (entries.length === 0 || (driftedDocSlugs.size === 0 && urlDrifts.length === 0)) {
    return [];
  }
  const driftedUrls = new Set<string>();
  for (const u of urlDrifts) {
    driftedUrls.add(normalizeComparableDocsUrl(u.canonicalUrl));
    driftedUrls.add(normalizeComparableDocsUrl(u.sourceUrl));
  }
  return entries.filter(
    (entry) =>
      driftedDocSlugs.has(entry.docSlug) ||
      driftedUrls.has(normalizeComparableDocsUrl(entry.docUrl))
  );
}

function refMatchesDriftedSlugs(
  refType: string,
  refValue: string,
  driftedDocSlugs: ReadonlySet<string>
): boolean {
  if (refType === 'doc_slug') {
    return driftedDocSlugs.has(refValue);
  }
  const hashIdx = refValue.indexOf('#');
  const slug = hashIdx === -1 ? refValue : refValue.slice(0, hashIdx);
  return driftedDocSlugs.has(slug);
}

/**
 * Queries real Postgres (`0003_content_releases.sql`) for the active (or specified) release
 * and maps every drifted official doc_slug to ALL referencing Lessons (including widget assets),
 * Topic Tests, and Mock Exams (including Scenarios and items).
 *
 * Strictly selects ONLY public identifiers and source_ref strings — NEVER answer keys,
 * correct_option_id, option IDs, or rationales.
 */
export async function lookupImpactedContentInPostgres(
  db: DbQueryable,
  driftedDocSlugs: ReadonlySet<string>,
  releaseIdOverride?: string
): Promise<{
  activeRelease: { contentReleaseId: string; pineconeNamespace: string | null } | null;
  impacted: DriftMonitorReport['impacted'];
}> {
  let contentReleaseId: string | null = null;
  let pineconeNamespace: string | null = null;

  if (releaseIdOverride) {
    const res = await db.query<{ id: string }>(
      `SELECT id FROM content_releases WHERE id = $1`,
      [releaseIdOverride]
    );
    contentReleaseId = res.rows[0]?.id ?? null;
    if (contentReleaseId) {
      const pairRes = await db.query<{ pinecone_namespace: string }>(
        `SELECT pinecone_namespace FROM release_pairs WHERE content_release_id = $1 LIMIT 1`,
        [contentReleaseId]
      );
      pineconeNamespace = pairRes.rows[0]?.pinecone_namespace ?? null;
    }
  } else {
    const res = await db.query<{ content_release_id: string; pinecone_namespace: string }>(
      'SELECT content_release_id, pinecone_namespace FROM active_release WHERE singleton_id = 1'
    );
    contentReleaseId = res.rows[0]?.content_release_id ?? null;
    pineconeNamespace = res.rows[0]?.pinecone_namespace ?? null;
  }

  const emptyImpact: DriftMonitorReport['impacted'] = {
    lessons: [],
    topicTests: [],
    mockExams: [],
    guideDifferences: [],
  };

  if (!contentReleaseId) {
    return { activeRelease: null, impacted: emptyImpact };
  }

  const activeRelease = { contentReleaseId, pineconeNamespace };
  if (driftedDocSlugs.size === 0) {
    return { activeRelease, impacted: emptyImpact };
  }

  // 1. Lessons (direct source_refs + via lesson_assets source_refs)
  const [lessonDirectRes, lessonAssetRes, scenarioRefsRes, itemRefsRes] = await Promise.all([
    db.query<{
      lesson_id: string;
      topic_id: string;
      title: string;
      slug: string;
      ref_type: string;
      ref_value: string;
    }>(
      `SELECT l.lesson_id, l.topic_id, l.title, l.slug, sr.ref_type, sr.ref_value
         FROM source_refs sr
         JOIN lessons l
           ON l.content_release_id = sr.content_release_id
          AND l.lesson_id = sr.owner_id
        WHERE sr.content_release_id = $1
          AND sr.owner_type = 'lesson'
        ORDER BY l.display_order ASC, l.lesson_id ASC, sr.display_order ASC`,
      [contentReleaseId]
    ),
    db.query<{
      lesson_id: string;
      topic_id: string;
      lesson_title: string;
      lesson_slug: string;
      asset_id: string;
      asset_title: string;
      widget_kind: string;
      ref_type: string;
      ref_value: string;
    }>(
      `SELECT l.lesson_id, l.topic_id, l.title AS lesson_title, l.slug AS lesson_slug,
              la.asset_id, la.title AS asset_title, la.widget_kind, sr.ref_type, sr.ref_value
         FROM source_refs sr
         JOIN lesson_assets la
           ON la.content_release_id = sr.content_release_id
          AND la.asset_id = sr.owner_id
         JOIN lessons l
           ON l.content_release_id = la.content_release_id
          AND l.lesson_id = la.lesson_id
        WHERE sr.content_release_id = $1
          AND sr.owner_type = 'lesson_asset'
        ORDER BY l.lesson_id ASC, la.display_order ASC, sr.display_order ASC`,
      [contentReleaseId]
    ),
    db.query<{
      form_id: string;
      stable_form_id: string;
      form_title: string;
      form_slug: string;
      scenario_id: string;
      scenario_title: string;
      ref_type: string;
      ref_value: string;
    }>(
      `SELECT af.form_id, af.stable_form_id, af.title AS form_title, af.slug AS form_slug,
              s.scenario_id, s.title AS scenario_title, sr.ref_type, sr.ref_value
         FROM source_refs sr
         JOIN scenarios s
           ON s.content_release_id = sr.content_release_id
          AND s.scenario_id = sr.owner_id
         JOIN assessment_forms af
           ON af.content_release_id = s.content_release_id
          AND af.form_id = s.form_id
        WHERE sr.content_release_id = $1
          AND sr.owner_type = 'scenario'
          AND af.form_kind = 'mock_exam'
        ORDER BY af.display_order ASC, s.display_order ASC, sr.display_order ASC`,
      [contentReleaseId]
    ),
    // Collect ALL official source references attached to active assessment items from:
    // (a) source_refs (owner_type = 'item'),
    // (b) items.source_refs_json,
    // (c) item_keys.grading_source_refs_json (ONLY ref_type & ref_value — NEVER keys or rationales!).
    db.query<{
      form_id: string;
      stable_form_id: string;
      form_kind: 'topic_test' | 'mock_exam';
      topic_id: string | null;
      form_title: string;
      form_slug: string;
      scenario_id: string | null;
      item_id: string;
      slot_id: string | null;
      primary_task_statement_id: string;
      ref_type: string;
      ref_value: string;
    }>(
      `WITH item_all_refs AS (
         SELECT sr.content_release_id, sr.owner_id AS item_id, sr.ref_type, sr.ref_value
           FROM source_refs sr
          WHERE sr.content_release_id = $1
            AND sr.owner_type = 'item'
         UNION ALL
         SELECT i.content_release_id, i.item_id,
                elem->>'ref_type' AS ref_type,
                elem->>'ref_value' AS ref_value
           FROM items i,
                LATERAL jsonb_array_elements(COALESCE(i.source_refs_json, '[]'::jsonb)) elem
          WHERE i.content_release_id = $1
         UNION ALL
         SELECT ik.content_release_id, ik.item_id,
                elem->>'ref_type' AS ref_type,
                elem->>'ref_value' AS ref_value
           FROM item_keys ik,
                LATERAL jsonb_array_elements(COALESCE(ik.grading_source_refs_json, '[]'::jsonb)) elem
          WHERE ik.content_release_id = $1
       )
       SELECT DISTINCT
              af.form_id,
              af.stable_form_id,
              af.form_kind,
              af.topic_id,
              af.title AS form_title,
              af.slug AS form_slug,
              fi.scenario_id,
              i.item_id,
              i.slot_id,
              i.primary_task_statement_id,
              r.ref_type,
              r.ref_value
         FROM item_all_refs r
         JOIN items i
           ON i.content_release_id = r.content_release_id
          AND i.item_id = r.item_id
         JOIN form_items fi
           ON fi.content_release_id = i.content_release_id
          AND fi.item_id = i.item_id
         JOIN assessment_forms af
           ON af.content_release_id = fi.content_release_id
          AND af.form_id = fi.form_id
        WHERE i.status = 'active'
          AND r.ref_type IS NOT NULL
          AND r.ref_value IS NOT NULL
        ORDER BY af.form_id ASC, i.item_id ASC, r.ref_value ASC`,
      [contentReleaseId]
    ),
  ]);

  // Aggregate Lessons
  const lessonsMap = new Map<
    string,
    {
      lessonId: string;
      topicId: string;
      title: string;
      slug: string;
      matchedRefs: Set<string>;
      assets: Map<
        string,
        { assetId: string; title: string; widgetKind: string; matchedRefs: Set<string> }
      >;
    }
  >();

  for (const row of lessonDirectRes.rows) {
    if (!refMatchesDriftedSlugs(row.ref_type, row.ref_value, driftedDocSlugs)) continue;
    let entry = lessonsMap.get(row.lesson_id);
    if (!entry) {
      entry = {
        lessonId: row.lesson_id,
        topicId: row.topic_id,
        title: row.title,
        slug: row.slug,
        matchedRefs: new Set(),
        assets: new Map(),
      };
      lessonsMap.set(row.lesson_id, entry);
    }
    entry.matchedRefs.add(row.ref_value);
  }

  for (const row of lessonAssetRes.rows) {
    if (!refMatchesDriftedSlugs(row.ref_type, row.ref_value, driftedDocSlugs)) continue;
    let entry = lessonsMap.get(row.lesson_id);
    if (!entry) {
      entry = {
        lessonId: row.lesson_id,
        topicId: row.topic_id,
        title: row.lesson_title,
        slug: row.lesson_slug,
        matchedRefs: new Set(),
        assets: new Map(),
      };
      lessonsMap.set(row.lesson_id, entry);
    }
    entry.matchedRefs.add(row.ref_value);
    let asset = entry.assets.get(row.asset_id);
    if (!asset) {
      asset = {
        assetId: row.asset_id,
        title: row.asset_title,
        widgetKind: row.widget_kind,
        matchedRefs: new Set(),
      };
      entry.assets.set(row.asset_id, asset);
    }
    asset.matchedRefs.add(row.ref_value);
  }

  // Aggregate Topic Tests & Mock Exams
  const topicTestsMap = new Map<
    string,
    {
      formId: string;
      stableFormId: string;
      topicId: string;
      title: string;
      slug: string;
      items: Map<
        string,
        {
          itemId: string;
          slotId: string | null;
          primaryTaskStatementId: string;
          matchedRefs: Set<string>;
        }
      >;
    }
  >();

  const mockExamsMap = new Map<
    string,
    {
      formId: string;
      stableFormId: string;
      title: string;
      slug: string;
      scenarios: Map<string, { scenarioId: string; title: string; matchedRefs: Set<string> }>;
      items: Map<
        string,
        {
          itemId: string;
          scenarioId: string | null;
          primaryTaskStatementId: string;
          matchedRefs: Set<string>;
        }
      >;
    }
  >();

  for (const row of scenarioRefsRes.rows) {
    if (!refMatchesDriftedSlugs(row.ref_type, row.ref_value, driftedDocSlugs)) continue;
    let mock = mockExamsMap.get(row.form_id);
    if (!mock) {
      mock = {
        formId: row.form_id,
        stableFormId: row.stable_form_id,
        title: row.form_title,
        slug: row.form_slug,
        scenarios: new Map(),
        items: new Map(),
      };
      mockExamsMap.set(row.form_id, mock);
    }
    let sc = mock.scenarios.get(row.scenario_id);
    if (!sc) {
      sc = { scenarioId: row.scenario_id, title: row.scenario_title, matchedRefs: new Set() };
      mock.scenarios.set(row.scenario_id, sc);
    }
    sc.matchedRefs.add(row.ref_value);
  }

  for (const row of itemRefsRes.rows) {
    if (!refMatchesDriftedSlugs(row.ref_type, row.ref_value, driftedDocSlugs)) continue;
    if (row.form_kind === 'topic_test') {
      let tt = topicTestsMap.get(row.form_id);
      if (!tt) {
        tt = {
          formId: row.form_id,
          stableFormId: row.stable_form_id,
          topicId: row.topic_id ?? '',
          title: row.form_title,
          slug: row.form_slug,
          items: new Map(),
        };
        topicTestsMap.set(row.form_id, tt);
      }
      let item = tt.items.get(row.item_id);
      if (!item) {
        item = {
          itemId: row.item_id,
          slotId: row.slot_id,
          primaryTaskStatementId: row.primary_task_statement_id,
          matchedRefs: new Set(),
        };
        tt.items.set(row.item_id, item);
      }
      item.matchedRefs.add(row.ref_value);
    } else {
      let mock = mockExamsMap.get(row.form_id);
      if (!mock) {
        mock = {
          formId: row.form_id,
          stableFormId: row.stable_form_id,
          title: row.form_title,
          slug: row.form_slug,
          scenarios: new Map(),
          items: new Map(),
        };
        mockExamsMap.set(row.form_id, mock);
      }
      let item = mock.items.get(row.item_id);
      if (!item) {
        item = {
          itemId: row.item_id,
          scenarioId: row.scenario_id,
          primaryTaskStatementId: row.primary_task_statement_id,
          matchedRefs: new Set(),
        };
        mock.items.set(row.item_id, item);
      }
      item.matchedRefs.add(row.ref_value);
    }
  }

  return {
    activeRelease,
    impacted: {
      lessons: Array.from(lessonsMap.values()).map((l) => ({
        lessonId: l.lessonId,
        topicId: l.topicId,
        title: l.title,
        slug: l.slug,
        matchedRefs: Array.from(l.matchedRefs).sort(),
        viaAssets: Array.from(l.assets.values()).map((a) => ({
          assetId: a.assetId,
          title: a.title,
          widgetKind: a.widgetKind,
          matchedRefs: Array.from(a.matchedRefs).sort(),
        })),
      })),
      topicTests: Array.from(topicTestsMap.values()).map((t) => ({
        formId: t.formId,
        stableFormId: t.stableFormId,
        topicId: t.topicId,
        title: t.title,
        slug: t.slug,
        impactedItems: Array.from(t.items.values()).map((i) => ({
          itemId: i.itemId,
          slotId: i.slotId,
          primaryTaskStatementId: i.primaryTaskStatementId,
          matchedRefs: Array.from(i.matchedRefs).sort(),
        })),
      })),
      mockExams: Array.from(mockExamsMap.values()).map((m) => ({
        formId: m.formId,
        stableFormId: m.stableFormId,
        title: m.title,
        slug: m.slug,
        impactedScenarios: Array.from(m.scenarios.values()).map((s) => ({
          scenarioId: s.scenarioId,
          title: s.title,
          matchedRefs: Array.from(s.matchedRefs).sort(),
        })),
        impactedItems: Array.from(m.items.values()).map((i) => ({
          itemId: i.itemId,
          scenarioId: i.scenarioId,
          primaryTaskStatementId: i.primaryTaskStatementId,
          matchedRefs: Array.from(i.matchedRefs).sort(),
        })),
      })),
      guideDifferences: matchImpactedGuideDifferences(
        await loadGuideDifferencesForDrift(db, contentReleaseId),
        driftedDocSlugs
      ),
    },
  };
}

/**
 * Formats a structured, secret-free GitHub errata issue listing all drifted official
 * sources and every impacted Lesson, Topic Test, and Mock Exam.
 */
export function formatDriftErrataIssue(
  report: DriftMonitorReport,
  publicSafeOnly = false
): DriftIssuePayload {
  const dateTag = report.checkedAt.slice(0, 10);
  const totalSources =
    report.llmsTxtDrifts.length +
    report.urlDrifts.length +
    (report.examGuidePdfDrift ? 1 : 0);

  const title = `[Corpus Drift] Upstream official documentation changes detected (${dateTag}) — ${totalSources} source(s) impacted`;

  const lines: string[] = [
    '## Weekly Official-Source Drift Report',
    '',
    `- **Checked At:** ${report.checkedAt}`,
    `- **Baseline Version:** \`${report.baselineVersion}\``,
    `- **Active Content Release:** ${report.activeRelease ? `\`${report.activeRelease.contentReleaseId}\`` : '_none_'}`,
    `- **Active Pinecone Namespace:** ${report.activeRelease?.pineconeNamespace ? `\`${report.activeRelease.pineconeNamespace}\`` : '_none_'}`,
    `- **Drifted Official Doc Slugs (${report.driftedDocSlugs.length}):** ${report.driftedDocSlugs.length > 0 ? report.driftedDocSlugs.map((s) => `\`${s}\``).join(', ') : '_none_'}`,
    `- **Impacted Course Content:** ${report.impacted.lessons.length} Lesson(s), ${report.impacted.topicTests.length} Topic Test(s), ${report.impacted.mockExams.length} Mock Exam(s), ${report.impacted.guideDifferences.length} Guide Difference(s)`,
    '',
    '## 1. Drifted Official References',
    '',
  ];

  if (report.llmsTxtDrifts.length > 0) {
    lines.push('### `llms.txt` Manifest Changes', '');
    for (const d of report.llmsTxtDrifts) {
      lines.push(
        `- **${d.portal}** (${d.url}) — \`${d.driftKind}\` (HTTP ${d.httpStatus}, baseline \`${d.expectedSha256.slice(0, 12)}\` -> current \`${d.actualSha256 ? d.actualSha256.slice(0, 12) : 'n/a'}\`)`
      );
      if (d.removedTrackedUrls.length > 0) {
        lines.push(`  - Removed tracked URLs: ${d.removedTrackedUrls.join(', ')}`);
      }
      if (d.addedUrls.length > 0) {
        lines.push(
          `  - Added URLs (${d.addedUrls.length}): ${d.addedUrls.slice(0, 10).join(', ')}`
        );
      }
    }
    lines.push('');
  }

  if (report.urlDrifts.length > 0) {
    lines.push('### Official Documentation URL Hash Changes', '');
    lines.push('| Doc Slug | Portal | Drift Kind | HTTP | Baseline SHA-256 | Current SHA-256 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const u of report.urlDrifts) {
      lines.push(
        `| \`${u.docSlug}\` | \`${u.sourcePortal}\` | \`${u.driftKind}\` | ${u.httpStatus} | \`${u.expectedSha256.slice(0, 12)}\` | \`${u.actualSha256 ? u.actualSha256.slice(0, 12) : 'n/a'}\` |`
      );
    }
    lines.push('');
  }

  if (report.examGuidePdfDrift) {
    const pdf = report.examGuidePdfDrift;
    lines.push('### Exam Guide v1.2 PDF Change Detection', '');
    lines.push(`- **Doc Slug:** \`${pdf.docSlug}\``);
    lines.push(`- **URL:** ${pdf.url}`);
    lines.push(`- **Changed Fields:** ${pdf.changedFields.map((f) => `\`${f}\``).join(', ')}`);
    lines.push(
      `- **ETag:** \`${pdf.baseline.etag ?? 'null'}\` -> \`${pdf.current.etag ?? 'null'}\``
    );
    lines.push(
      `- **Last-Modified:** \`${pdf.baseline.lastModified ?? 'null'}\` -> \`${pdf.current.lastModified ?? 'null'}\``
    );
    lines.push(
      `- **Content-Length:** \`${pdf.baseline.contentLength ?? 'null'}\` -> \`${pdf.current.contentLength ?? 'null'}\``
    );
    lines.push(
      `- **SHA-256:** \`${pdf.baseline.sha256 ? pdf.baseline.sha256.slice(0, 12) : 'null'}\` -> \`${pdf.current.sha256 ? pdf.current.sha256.slice(0, 12) : 'null'}\``
    );
    lines.push('');
  }

  lines.push('## 2. Impacted Lessons', '');
  if (report.impacted.lessons.length === 0) {
    lines.push('_No active Lessons reference the drifted official sources._', '');
  } else {
    for (const lesson of report.impacted.lessons) {
      lines.push(
        `- **${lesson.title}** (\`${lesson.lessonId}\`, Topic \`${lesson.topicId}\`)`
      );
      lines.push(`  - Referenced anchors: ${lesson.matchedRefs.map((r) => `\`${r}\``).join(', ')}`);
      for (const asset of lesson.viaAssets) {
        lines.push(
          `  - Widget asset \`${asset.assetId}\` (${asset.widgetKind}: ${asset.title}): ${asset.matchedRefs.map((r) => `\`${r}\``).join(', ')}`
        );
      }
    }
    lines.push('');
  }

  lines.push('## 3. Impacted Topic Tests', '');
  if (report.impacted.topicTests.length === 0) {
    lines.push('_No active Topic Tests reference the drifted official sources._', '');
  } else {
    for (const tt of report.impacted.topicTests) {
      lines.push(`- **${tt.title}** (\`${tt.formId}\`, Topic \`${tt.topicId}\`)`);
      if (publicSafeOnly) {
        lines.push(`  - Affected items ${tt.impactedItems.length}`);
        continue;
      }
      for (const item of tt.impactedItems) {
        lines.push(
          `  - Item \`${item.itemId}\` (slot \`${item.slotId ?? 'n/a'}\`, TS \`${item.primaryTaskStatementId}\`): ${item.matchedRefs.map((r) => `\`${r}\``).join(', ')}`
        );
      }
    }
    lines.push('');
  }

  lines.push('## 4. Impacted Mock Exams', '');
  if (report.impacted.mockExams.length === 0) {
    lines.push('_No active Mock Exams reference the drifted official sources._', '');
  } else {
    for (const mock of report.impacted.mockExams) {
      lines.push(`- **${mock.title}** (\`${mock.formId}\`)`);
      if (publicSafeOnly) {
        lines.push(`  - Affected scenarios ${mock.impactedScenarios.length}, affected items ${mock.impactedItems.length}`);
        continue;
      }
      for (const sc of mock.impactedScenarios) {
        lines.push(
          `  - Scenario \`${sc.scenarioId}\` (${sc.title}): ${sc.matchedRefs.map((r) => `\`${r}\``).join(', ')}`
        );
      }
      for (const item of mock.impactedItems) {
        lines.push(
          `  - Item \`${item.itemId}\` (scenario \`${item.scenarioId ?? 'n/a'}\`, TS \`${item.primaryTaskStatementId}\`): ${item.matchedRefs.map((r) => `\`${r}\``).join(', ')}`
        );
      }
    }
    lines.push('');
  }

  lines.push("## 5. Impacted Exam Guide vs. Today's Docs Differences", '');
  if (report.impacted.guideDifferences.length === 0) {
    lines.push("_No Exam Guide vs. Today's Docs entries link to the drifted official sources._", '');
  } else {
    for (const diff of report.impacted.guideDifferences) {
      lines.push(
        `- **${diff.situation}** (\`${diff.diffId}\`, objective \`${diff.examObjective}\`, \`${diff.docSlug}\`)`
      );
      lines.push(
        `  - Lesson \`${diff.lessonId}\`, Step ${diff.stepNumber} (\`${diff.beatId}\`) · ${diff.docUrl}`
      );
    }
    lines.push('');
  }

  lines.push(
    '## 6. Operator Errata Checklist',
    '',
    '- [ ] Re-ingest drifted official sources into a candidate versioned Pinecone namespace via `scripts/corpus-ingest.ts`.',
    '- [ ] Run `scripts/eval-retrieval.ts` against the candidate namespace and confirm `Recall@5 >= 90%`, `MRR@5 >= 0.75`, 0 anchor regressions, and warm p95 within budget.',
    '- [ ] Review and update impacted Lessons, Topic Tests, and Mock Exams in content YAML + exact-revision `approvals.yaml`.',
    '- [ ] Review and update impacted entries in `content/guide-differences.yaml` (and refresh `checked_date`).',
    '- [ ] Publish and atomically activate the paired `(content_release_id, pinecone_namespace)` release.',
    '- [ ] Update `src/lib/pinecone/drift-baselines.json` with the new verified baselines.',
    ''
  );

  return {
    title,
    body: lines.join('\n'),
    labels: ['corpus-drift', 'errata'],
  };
}

export interface RunDriftMonitorOptions {
  baselines?: DriftBaselineConfig;
  baselinesPath?: string;
  guideDifferencesPath?: string;
  db?: DbQueryable;
  releaseId?: string;
  fetcher?: DriftHttpFetcher;
  createIssue?: boolean;
  publicSafeOnly?: boolean;
  issueCreator?: DriftIssueCreator;
}

/**
 * Compares upstream official `llms.txt` manifests, referenced official URL SHA-256 hashes,
 * and Exam Guide v1.2 PDF change headers against stored baselines, joins drifted sources
 * to real Postgres Lessons / Topic Tests / Mock Exams, and optionally emits a GitHub errata issue.
 */
export async function runDriftMonitor(
  options: RunDriftMonitorOptions = {}
): Promise<DriftMonitorReport> {
  const baselines =
    options.baselines ?? (await loadDriftBaselines(options.baselinesPath));
  const fetcher = options.fetcher ?? createHttpDriftFetcher();

  const urlToDocSlug = new Map<string, string>();
  for (const u of baselines.officialUrls) {
    urlToDocSlug.set(u.sourceUrl, u.docSlug);
    urlToDocSlug.set(u.canonicalUrl, u.docSlug);
  }

  const driftedDocSlugs = new Set<string>();
  const llmsTxtDrifts: LlmsTxtDriftItem[] = [];
  const urlDrifts: OfficialUrlDriftItem[] = [];
  let examGuidePdfDrift: ExamGuidePdfDriftItem | null = null;

  // 1. Check official llms.txt manifests
  for (const manifest of baselines.llmsTxtManifests) {
    const res = await fetcher.fetchText(manifest.url);
    if (res.status < 200 || res.status >= 300) {
      const impactedSlugs = manifest.trackedUrls
        .map((u) => urlToDocSlug.get(u))
        .filter((s): s is string => Boolean(s));
      for (const s of impactedSlugs) driftedDocSlugs.add(s);
      llmsTxtDrifts.push({
        portal: manifest.portal,
        url: manifest.url,
        driftKind: 'http_error',
        httpStatus: res.status,
        expectedSha256: manifest.sha256,
        actualSha256: null,
        removedTrackedUrls: [...manifest.trackedUrls],
        addedUrls: [],
        impactedDocSlugs: impactedSlugs,
      });
      continue;
    }

    const actualHash = sha256Hex(res.body);
    const liveUrls = extractUrlsFromLlmsTxt(res.body);
    const trackedSet = new Set(manifest.trackedUrls);
    const removedTrackedUrls = manifest.trackedUrls.filter((u) => !liveUrls.has(u));
    const addedUrls = Array.from(liveUrls).filter((u) => !trackedSet.has(u)).sort();

    if (actualHash !== manifest.sha256 || removedTrackedUrls.length > 0) {
      const impactedSlugs = removedTrackedUrls
        .map((u) => urlToDocSlug.get(u))
        .filter((s): s is string => Boolean(s));
      for (const s of impactedSlugs) driftedDocSlugs.add(s);

      llmsTxtDrifts.push({
        portal: manifest.portal,
        url: manifest.url,
        driftKind: 'llms_txt_changed',
        httpStatus: res.status,
        expectedSha256: manifest.sha256,
        actualSha256: actualHash,
        removedTrackedUrls,
        addedUrls,
        impactedDocSlugs: impactedSlugs,
      });
    }
  }

  // 2. Check referenced official URLs (SHA-256)
  for (const entry of baselines.officialUrls) {
    const res = await fetcher.fetchText(entry.sourceUrl);
    if (res.status < 200 || res.status >= 300) {
      driftedDocSlugs.add(entry.docSlug);
      urlDrifts.push({
        docSlug: entry.docSlug,
        sourceUrl: entry.sourceUrl,
        canonicalUrl: entry.canonicalUrl,
        sourcePortal: entry.sourcePortal,
        driftKind: 'http_error',
        httpStatus: res.status,
        expectedSha256: entry.sha256,
        actualSha256: null,
      });
      continue;
    }

    const actualHash = sha256Hex(res.body);
    if (actualHash !== entry.sha256) {
      driftedDocSlugs.add(entry.docSlug);
      urlDrifts.push({
        docSlug: entry.docSlug,
        sourceUrl: entry.sourceUrl,
        canonicalUrl: entry.canonicalUrl,
        sourcePortal: entry.sourcePortal,
        driftKind: 'content_sha256_changed',
        httpStatus: res.status,
        expectedSha256: entry.sha256,
        actualSha256: actualHash,
      });
    }
  }

  // 3. Check Exam Guide v1.2 PDF headers (ETag, Last-Modified, Content-Length) & SHA-256
  const pdfBase = baselines.examGuidePdf;
  const pdfRes = await fetcher.checkPdf(pdfBase.url);
  if (pdfRes.status < 200 || pdfRes.status >= 300) {
    driftedDocSlugs.add(pdfBase.docSlug);
    examGuidePdfDrift = {
      docSlug: pdfBase.docSlug,
      url: pdfBase.url,
      driftKind: 'http_error',
      httpStatus: pdfRes.status,
      changedFields: ['httpStatus'],
      baseline: {
        etag: pdfBase.etag,
        lastModified: pdfBase.lastModified,
        contentLength: pdfBase.contentLength,
        sha256: pdfBase.sha256 ?? null,
      },
      current: {
        etag: pdfRes.etag,
        lastModified: pdfRes.lastModified,
        contentLength: pdfRes.contentLength,
        sha256: pdfRes.sha256 ?? null,
      },
    };
  } else {
    const changedFields: ExamGuidePdfDriftItem['changedFields'] = [];
    if (pdfBase.etag !== null && pdfRes.etag !== null && pdfBase.etag !== pdfRes.etag) {
      changedFields.push('etag');
    }
    if (
      pdfBase.lastModified !== null &&
      pdfRes.lastModified !== null &&
      pdfBase.lastModified !== pdfRes.lastModified
    ) {
      changedFields.push('lastModified');
    }
    if (
      pdfBase.contentLength !== null &&
      pdfRes.contentLength !== null &&
      pdfBase.contentLength !== pdfRes.contentLength
    ) {
      changedFields.push('contentLength');
    }
    if (pdfBase.sha256 && pdfRes.sha256 && pdfBase.sha256 !== pdfRes.sha256) {
      changedFields.push('sha256');
    }

    if (changedFields.length > 0) {
      driftedDocSlugs.add(pdfBase.docSlug);
      examGuidePdfDrift = {
        docSlug: pdfBase.docSlug,
        url: pdfBase.url,
        driftKind: 'exam_guide_pdf_changed',
        httpStatus: pdfRes.status,
        changedFields,
        baseline: {
          etag: pdfBase.etag,
          lastModified: pdfBase.lastModified,
          contentLength: pdfBase.contentLength,
          sha256: pdfBase.sha256 ?? null,
        },
        current: {
          etag: pdfRes.etag,
          lastModified: pdfRes.lastModified,
          contentLength: pdfRes.contentLength,
          sha256: pdfRes.sha256 ?? null,
        },
      };
    }
  }

  const hasDrift =
    llmsTxtDrifts.length > 0 || urlDrifts.length > 0 || examGuidePdfDrift !== null;

  // 4. Query Postgres to map drifted official refs to Lessons, Topic Tests, Mock Exams, and Guide Differences
  const pgImpact = options.db
    ? await lookupImpactedContentInPostgres(options.db, driftedDocSlugs, options.releaseId)
    : {
        activeRelease: null,
        impacted: { lessons: [], topicTests: [], mockExams: [], guideDifferences: [] },
      };
  if (options.publicSafeOnly && !pgImpact.activeRelease) {
    throw new Error('The public drift monitor requires an active release in its read-only database.');
  }

  const allGuideDifferences = hasDrift
    ? await loadGuideDifferencesForDrift(
        options.db,
        pgImpact.activeRelease?.contentReleaseId ?? null,
        options.guideDifferencesPath
      )
    : [];
  const impactedGuideDifferences = matchImpactedGuideDifferences(
    allGuideDifferences,
    driftedDocSlugs,
    urlDrifts
  );
  const impacted: DriftMonitorReport['impacted'] = {
    ...pgImpact.impacted,
    guideDifferences: impactedGuideDifferences,
  };

  const report: DriftMonitorReport = {
    checkedAt: new Date().toISOString(),
    baselineVersion: baselines.baselineVersion,
    activeRelease: pgImpact.activeRelease,
    hasDrift,
    driftedDocSlugs: Array.from(driftedDocSlugs).sort(),
    llmsTxtDrifts,
    urlDrifts,
    examGuidePdfDrift,
    impacted,
    issuePayload: null,
    createdIssue: null,
  };

  if (hasDrift) {
    const issuePayload = formatDriftErrataIssue(
      report,
      options.publicSafeOnly || options.createIssue
    );
    report.issuePayload = issuePayload;

    if (options.createIssue) {
      const creator = options.issueCreator ?? createGithubIssueViaGhCli;
      report.createdIssue = await creator(issuePayload);
    }
  }

  return report;
}

export interface RunDriftMonitorCliDeps {
  fetcher?: DriftHttpFetcher;
  issueCreator?: DriftIssueCreator;
  db?: DbQueryable;
}

/**
 * CLI runner for `scripts/drift-monitor.ts`.
 * Defaults to dry-run (`createIssue: false`); pass `--create-issue` to open a GitHub errata issue.
 */
export async function runDriftMonitorCli(
  argv: ReadonlyArray<string>,
  deps?: RunDriftMonitorCliDeps
): Promise<{ exitCode: number; report: DriftMonitorReport; markdown: string }> {
  let baselinesPath: string = DEFAULT_DRIFT_BASELINES_PATH;
  let releaseId: string | undefined;
  let databaseUrl: string | undefined =
    process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL;
  let createIssue = false;
  let publicSafeOnly = false;
  let failOnDrift = false;
  let outJsonPath: string | undefined;
  let outMdPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--baselines') {
      baselinesPath = path.resolve(process.cwd(), argv[++i] ?? '');
    } else if (arg === '--release-id') {
      releaseId = argv[++i];
    } else if (arg === '--database-url') {
      databaseUrl = argv[++i];
    } else if (arg === '--create-issue') {
      createIssue = true;
    } else if (arg === '--public-safe-only') {
      publicSafeOnly = true;
    } else if (arg === '--fail-on-drift') {
      failOnDrift = true;
    } else if (arg === '--out-json') {
      outJsonPath = argv[++i];
    } else if (arg === '--out-md') {
      outMdPath = argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      throw new Error(
        'Usage: tsx scripts/drift-monitor.ts [--baselines <path>] [--release-id <id>] [--database-url <url>] [--create-issue] [--public-safe-only] [--fail-on-drift] [--out-json <path>] [--out-md <path>]'
      );
    } else {
      throw new Error(`Unknown flag "${arg}"`);
    }
  }

  if (publicSafeOnly && outJsonPath) {
    throw new Error('The public drift monitor emits only a Markdown report.');
  }
  if (publicSafeOnly && !deps?.db && !databaseUrl) {
    throw new Error('The public drift monitor requires a read-only database connection.');
  }

  let ownPool: Pool | null = null;
  let db: DbQueryable | undefined = deps?.db;
  if (!db && databaseUrl) {
    ownPool = new Pool({ connectionString: databaseUrl });
    db = ownPool;
  }

  try {
    const report = await runDriftMonitor({
      baselinesPath,
      releaseId,
      db,
      fetcher: deps?.fetcher,
      createIssue,
      publicSafeOnly,
      issueCreator: deps?.issueCreator,
    });

    const markdown =
      report.issuePayload?.body ??
      [
        '## Weekly Official-Source Drift Report',
        '',
        `- **Checked At:** ${report.checkedAt}`,
        `- **Baseline Version:** \`${report.baselineVersion}\``,
        '- **Status:** No upstream drift detected.',
        '',
      ].join('\n');

    if (outJsonPath) {
      const resolved = path.resolve(process.cwd(), outJsonPath);
      await fs.mkdir(path.dirname(resolved), { recursive: true });
      await fs.writeFile(resolved, JSON.stringify(report, null, 2), 'utf8');
    }
    if (outMdPath) {
      const resolved = path.resolve(process.cwd(), outMdPath);
      await fs.mkdir(path.dirname(resolved), { recursive: true });
      await fs.writeFile(resolved, markdown, 'utf8');
    }

    return {
      exitCode: failOnDrift && report.hasDrift ? 1 : 0,
      report,
      markdown,
    };
  } finally {
    if (ownPool) {
      await ownPool.end();
    }
  }
}
