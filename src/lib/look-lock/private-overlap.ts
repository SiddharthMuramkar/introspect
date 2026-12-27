import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  computeShingleHashes,
  computeTextFingerprint,
  normalizeQaText,
} from '@/lib/content/qa/fingerprints';
import {
  LOOK_LOCK_FROZEN_SAMPLES_REL_DIR,
  LOOK_LOCK_SAMPLE_COURSE_REL_DIR,
} from './manifest';

export interface PrivateOverlapFinding {
  kind: 'exact_text_match' | 'phrase_shingle_match' | 'high_similarity';
  sampleFile: string;
  samplePath: string;
  privateFile: string;
  privateItemId: string;
  privateField: string;
  similarity: number;
}

export interface PrivateOverlapReport {
  ok: boolean;
  skipped: boolean;
  privateDirUsed: string | null;
  sampleTextsScanned: number;
  privateTextsScanned: number;
  overlaps: PrivateOverlapFinding[];
}

interface TextRecord {
  file: string;
  itemId: string;
  field: string;
  normalized: string;
  wordCount: number;
  fingerprint: string;
  shingles3: Set<string>;
  shingles7: Set<string>;
}

const MIN_WORDS_FOR_COMPARISON = 6;
const JACCARD_THRESHOLD = 0.25;
const CONTAINMENT_THRESHOLD = 0.4;

function walkYamlFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  const walk = (cur: string): void => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        walk(full);
      } else if (entry.isFile() && /\.(?:ya?ml)$/i.test(entry.name)) {
        out.push(full);
      }
    }
  };
  walk(dir);
  return out.sort();
}

function makeTextRecord(file: string, itemId: string, field: string, rawText: string): TextRecord | null {
  const normalized = normalizeQaText(rawText);
  if (!normalized) return null;
  const words = normalized.split(' ').filter(Boolean);
  if (words.length < MIN_WORDS_FOR_COMPARISON) return null;

  return {
    file,
    itemId,
    field,
    normalized,
    wordCount: words.length,
    fingerprint: computeTextFingerprint(normalized),
    shingles3: new Set(computeShingleHashes(normalized, 3)),
    shingles7: new Set(computeShingleHashes(normalized, 7)),
  };
}

function parseGradedYamlDoc(relFile: string, rawYaml: string, records: TextRecord[]): void {
  let parsed: unknown;
  try {
    parsed = parseYaml(rawYaml);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== 'object') return;
  const doc = parsed as Record<string, unknown>;

  const baseId =
    (typeof doc.scenario_id === 'string' && doc.scenario_id) ||
    (typeof doc.form_id === 'string' && doc.form_id) ||
    relFile;

  if (typeof doc.body_markdown === 'string') {
    const rec = makeTextRecord(relFile, baseId, 'body_markdown', doc.body_markdown);
    if (rec) records.push(rec);
  }

  if (Array.isArray(doc.artifacts)) {
    for (let i = 0; i < doc.artifacts.length; i += 1) {
      const art = doc.artifacts[i] as Record<string, unknown> | null;
      if (art && typeof art.content === 'string') {
        const artId = typeof art.artifact_id === 'string' ? art.artifact_id : `${baseId}:artifact_${i}`;
        const rec = makeTextRecord(relFile, artId, 'artifact.content', art.content);
        if (rec) records.push(rec);
      }
    }
  }

  if (Array.isArray(doc.items)) {
    for (const rawItem of doc.items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as Record<string, unknown>;
      const itemId = typeof item.item_id === 'string' ? item.item_id : baseId;

      if (typeof item.stem_markdown === 'string') {
        const rec = makeTextRecord(relFile, itemId, 'stem_markdown', item.stem_markdown);
        if (rec) records.push(rec);
      }

      if (Array.isArray(item.options)) {
        for (const rawOpt of item.options) {
          if (!rawOpt || typeof rawOpt !== 'object') continue;
          const opt = rawOpt as Record<string, unknown>;
          const optId = typeof opt.option_id === 'string' ? opt.option_id : 'option';
          if (typeof opt.text_markdown === 'string') {
            const rec = makeTextRecord(relFile, itemId, `options.${optId}`, opt.text_markdown);
            if (rec) records.push(rec);
          }
        }
      }

      const ak = item.answer_key as Record<string, unknown> | undefined;
      if (ak && typeof ak === 'object') {
        if (typeof ak.explanation_summary === 'string') {
          const rec = makeTextRecord(relFile, itemId, 'answer_key.explanation_summary', ak.explanation_summary);
          if (rec) records.push(rec);
        }
        const rationales = ak.per_option_rationales as Record<string, unknown> | undefined;
        if (rationales && typeof rationales === 'object') {
          for (const [optId, text] of Object.entries(rationales)) {
            if (typeof text === 'string') {
              const rec = makeTextRecord(relFile, itemId, `answer_key.rationales.${optId}`, text);
              if (rec) records.push(rec);
            }
          }
        }
      }
    }
  }
}

function extractPrivateGradedTextsFromGitRefs(privateDir: string): TextRecord[] {
  if (!fs.existsSync(path.join(privateDir, '.git'))) return [];
  const records: TextRecord[] = [];
  let refsOut = '';
  try {
    refsOut = execFileSync(
      'git',
      ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes/origin'],
      { cwd: privateDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } catch {
    return [];
  }

  const refs = refsOut
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter((r) => r && !r.endsWith('/HEAD'));

  // Prefer latest v2/v1 content RC or any ref containing graded YAMLs
  const orderedRefs = [
    ...refs.filter((r) => /content-rc/i.test(r)).sort().reverse(),
    ...refs.filter((r) => !/content-rc/i.test(r)),
  ];

  const seenBlobs = new Set<string>();
  for (const ref of orderedRefs) {
    let treeOut = '';
    try {
      treeOut = execFileSync(
        'git',
        ['ls-tree', '-r', ref, '--', 'topic-tests', 'mock-exams'],
        { cwd: privateDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
    } catch {
      continue;
    }

    for (const line of treeOut.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const tabIdx = line.indexOf('\t');
      if (tabIdx === -1) continue;
      const meta = line.slice(0, tabIdx).trim().split(/\s+/);
      const relFile = line.slice(tabIdx + 1).trim();
      const blobSha = meta[2];
      if (!blobSha || !/\.(?:ya?ml)$/i.test(relFile) || seenBlobs.has(blobSha)) continue;
      seenBlobs.add(blobSha);

      try {
        const raw = execFileSync('git', ['cat-file', '-p', blobSha], {
          cwd: privateDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: 10 * 1024 * 1024,
        });
        parseGradedYamlDoc(`${ref}:${relFile}`, raw, records);
      } catch {
        // skip unreadable blob
      }
    }
  }
  return records;
}

function extractPrivateGradedTexts(privateDir: string): TextRecord[] {
  const records: TextRecord[] = [];
  const subdirs = ['topic-tests', 'mock-exams'];
  const yamlFiles: string[] = [];

  for (const sub of subdirs) {
    yamlFiles.push(...walkYamlFiles(path.join(privateDir, sub)));
  }

  for (const absFile of yamlFiles) {
    const relFile = path.relative(privateDir, absFile).replace(/\\/g, '/');
    parseGradedYamlDoc(relFile, fs.readFileSync(absFile, 'utf8'), records);
  }

  if (records.length === 0) {
    return extractPrivateGradedTextsFromGitRefs(privateDir);
  }
  return records;
}

const IGNORED_SAMPLE_KEYS = new Set([
  'ref_value',
  'source_refs',
  'core_source_refs',
  'grading_source_refs',
  'content_sha256',
  'bundle_sha256',
]);

function extractSampleTexts(sampleDirs: readonly string[], repoRoot: string): TextRecord[] {
  const records: TextRecord[] = [];

  for (const dir of sampleDirs) {
    const yamlFiles = walkYamlFiles(dir);
    for (const absFile of yamlFiles) {
      if (path.basename(absFile) === 'approvals.yaml' || path.basename(absFile) === 'release-manifest.yaml') {
        continue;
      }
      const relFile = path.relative(repoRoot, absFile).replace(/\\/g, '/');
      let parsed: unknown;
      try {
        parsed = parseYaml(fs.readFileSync(absFile, 'utf8'));
      } catch {
        continue;
      }

      const visit = (node: unknown, currentPath: string): void => {
        if (typeof node === 'string') {
          const rec = makeTextRecord(relFile, relFile, currentPath || 'root', node);
          if (rec) records.push(rec);
          return;
        }
        if (Array.isArray(node)) {
          for (let i = 0; i < node.length; i += 1) {
            visit(node[i], `${currentPath}[${i}]`);
          }
          return;
        }
        if (node && typeof node === 'object') {
          for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
            if (IGNORED_SAMPLE_KEYS.has(key)) continue;
            visit(value, currentPath ? `${currentPath}.${key}` : key);
          }
        }
      };

      visit(parsed, '');
    }
  }

  return records;
}

export function resolvePrivateContentDir(repoRoot: string, explicitDir?: string | null): string | null {
  const candidates: string[] = [];
  if (explicitDir && explicitDir.trim().length > 0) {
    candidates.push(path.resolve(explicitDir));
  } else if (process.env.INTROSPECT_PRIVATE_CONTENT_DIR?.trim()) {
    candidates.push(path.resolve(process.env.INTROSPECT_PRIVATE_CONTENT_DIR.trim()));
  } else {
    candidates.push(
      path.join(repoRoot, 'content-private'),
      path.resolve(repoRoot, '..', 'introspect-content'),
      // When running from `.claude/worktrees/<name>`, sibling of main repo root is 4 levels up
      path.resolve(repoRoot, '..', '..', '..', '..', 'introspect-content')
    );
  }

  for (const candidate of candidates) {
    if (
      fs.existsSync(candidate) &&
      (fs.existsSync(path.join(candidate, 'topic-tests')) ||
        fs.existsSync(path.join(candidate, 'mock-exams')))
    ) {
      return candidate;
    }
  }
  return null;
}

/**
 * Compares all sample Course / frozen-sample YAML text against the private graded bank
 * when available. Emits ONLY file paths, item IDs, and numeric similarity scores —
 * NEVER any private graded wording.
 */
export async function checkPrivateContentOverlap(params?: {
  repoRoot?: string;
  sampleDirs?: readonly string[];
  privateDir?: string | null;
}): Promise<PrivateOverlapReport> {
  const repoRoot = params?.repoRoot ?? process.cwd();
  const sampleDirs = params?.sampleDirs ?? [
    path.join(repoRoot, LOOK_LOCK_SAMPLE_COURSE_REL_DIR),
    path.join(repoRoot, LOOK_LOCK_FROZEN_SAMPLES_REL_DIR),
  ];

  const resolvedPrivateDir =
    params?.privateDir !== undefined
      ? params.privateDir && fs.existsSync(params.privateDir)
        ? path.resolve(params.privateDir)
        : null
      : resolvePrivateContentDir(repoRoot);

  if (!resolvedPrivateDir) {
    return {
      ok: true,
      skipped: true,
      privateDirUsed: null,
      sampleTextsScanned: 0,
      privateTextsScanned: 0,
      overlaps: [],
    };
  }

  const privateRecords = extractPrivateGradedTexts(resolvedPrivateDir);
  const sampleRecords = extractSampleTexts(sampleDirs, repoRoot);

  // Build inverted indices on exact fingerprints and 7-word shingles for O(1) lookup,
  // plus 3-word shingle inverted index for Jaccard/containment similarity.
  const privByFp = new Map<string, TextRecord[]>();
  const privByShingle7 = new Map<string, TextRecord[]>();
  const privByShingle3 = new Map<string, TextRecord[]>();

  for (const rec of privateRecords) {
    const fpList = privByFp.get(rec.fingerprint) ?? [];
    fpList.push(rec);
    privByFp.set(rec.fingerprint, fpList);

    for (const h of rec.shingles7) {
      const list = privByShingle7.get(h) ?? [];
      list.push(rec);
      privByShingle7.set(h, list);
    }

    for (const h of rec.shingles3) {
      const list = privByShingle3.get(h) ?? [];
      list.push(rec);
      privByShingle3.set(h, list);
    }
  }

  const overlaps: PrivateOverlapFinding[] = [];
  const seenPair = new Set<string>();

  for (const sample of sampleRecords) {
    // 1. Exact text match
    for (const priv of privByFp.get(sample.fingerprint) ?? []) {
      const key = `${sample.file}|${sample.field}|${priv.file}|${priv.itemId}|${priv.field}`;
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      overlaps.push({
        kind: 'exact_text_match',
        sampleFile: sample.file,
        samplePath: sample.field,
        privateFile: priv.file,
        privateItemId: priv.itemId,
        privateField: priv.field,
        similarity: 1,
      });
    }

    // 2. Identical 7-word phrase match
    const matched7 = new Set<TextRecord>();
    for (const h of sample.shingles7) {
      for (const priv of privByShingle7.get(h) ?? []) {
        matched7.add(priv);
      }
    }
    for (const priv of matched7) {
      const key = `${sample.file}|${sample.field}|${priv.file}|${priv.itemId}|${priv.field}`;
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      overlaps.push({
        kind: 'phrase_shingle_match',
        sampleFile: sample.file,
        samplePath: sample.field,
        privateFile: priv.file,
        privateItemId: priv.itemId,
        privateField: priv.field,
        similarity: 1,
      });
    }

    // 3. 3-word shingle Jaccard / containment overlap
    const sharedCounts = new Map<TextRecord, number>();
    for (const h of sample.shingles3) {
      for (const priv of privByShingle3.get(h) ?? []) {
        sharedCounts.set(priv, (sharedCounts.get(priv) ?? 0) + 1);
      }
    }
    for (const [priv, shared] of sharedCounts) {
      const key = `${sample.file}|${sample.field}|${priv.file}|${priv.itemId}|${priv.field}`;
      if (seenPair.has(key)) continue;
      const union = sample.shingles3.size + priv.shingles3.size - shared;
      const jaccard = union > 0 ? shared / union : 0;
      const minSize = Math.min(sample.shingles3.size, priv.shingles3.size);
      const containment = minSize > 0 ? shared / minSize : 0;
      if (jaccard >= JACCARD_THRESHOLD || containment >= CONTAINMENT_THRESHOLD) {
        seenPair.add(key);
        overlaps.push({
          kind: 'high_similarity',
          sampleFile: sample.file,
          samplePath: sample.field,
          privateFile: priv.file,
          privateItemId: priv.itemId,
          privateField: priv.field,
          similarity: Number(Math.max(jaccard, containment).toFixed(3)),
        });
      }
    }
  }

  return {
    ok: overlaps.length === 0,
    skipped: false,
    privateDirUsed: path.basename(resolvedPrivateDir),
    sampleTextsScanned: sampleRecords.length,
    privateTextsScanned: privateRecords.length,
    overlaps,
  };
}
