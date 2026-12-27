import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LOOK_LOCK_ALLOWED_CHANGES_REL_PATH, LOOK_LOCK_BASELINES_REL_DIR } from './manifest';

export interface AllowedChangeEntry {
  name: string;
  issueNumber: number;
  lineNumber: number;
}

export interface ParsedAllowedChanges {
  entries: AllowedChangeEntry[];
  errors: string[];
}

export interface IssueBodyRevision {
  effectiveAt: string;
  body: string;
}

export interface IssueRevisionHistory {
  number: number;
  createdAt: string;
  body: string;
  /**
   * All recorded full-body revisions (e.g. from GitHub GraphQL `userContentEdits`).
   * If empty, the issue was never edited and `body` has been in effect since `createdAt`.
   */
  revisions: IssueBodyRevision[];
}

export interface LiveScreenshotMismatch {
  viewport: string;
  name: string;
  diffPixelCount: number;
  reason?: string;
}

export interface ReferencePictureDiff {
  key: string; // "<viewport>/<name>.png"
  viewport: string;
  name: string;
  kind: 'added' | 'replaced' | 'removed';
}

export interface EvaluateAllowedChangesInput {
  /** Map of "<viewport>/<name>.png" -> sha256 on the PR base branch. Empty map means base has no references yet. */
  baseReferenceHashes: ReadonlyMap<string, string>;
  /** Map of "<viewport>/<name>.png" -> sha256 on the PR head branch. */
  headReferenceHashes: ReadonlyMap<string, string>;
  baseAllowedChangesText: string | null;
  headAllowedChangesText: string | null;
  liveMismatches: readonly LiveScreenshotMismatch[];
  /** ISO-8601 timestamp of the PR's first commit. */
  prFirstCommitAt: string | null;
  fetchIssueHistory: (issueNumber: number) => Promise<IssueRevisionHistory | null>;
}

export interface EvaluateAllowedChangesResult {
  ok: boolean;
  skippedInitialBaseline: boolean;
  changedReferences: ReferencePictureDiff[];
  changedNames: string[];
  newlyAddedEntries: AllowedChangeEntry[];
  errors: string[];
}

const ALLOWED_LINE_RE = /^([a-z0-9][a-z0-9-]*)\s+#([1-9][0-9]*)(?:\s+#.*)?$/;
const SECTION_HEADING_RE = /^(#{1,6})\s+Screenshots this ticket may change\s*$/im;
const IDENTIFIER_TOKEN_RE = /(?<![a-z0-9-])([a-z0-9]+(?:-[a-z0-9]+)*)(?![a-z0-9-])/g;

export function parseAllowedChanges(raw: string | null | undefined): ParsedAllowedChanges {
  const entries: AllowedChangeEntry[] = [];
  const errors: string[] = [];
  if (!raw) return { entries, errors };

  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = ALLOWED_LINE_RE.exec(trimmed);
    if (!match) {
      errors.push(
        `${LOOK_LOCK_ALLOWED_CHANGES_REL_PATH}:${i + 1}: invalid format "${trimmed}" (expected "<screenshot-name> #<issue-number>").`
      );
      continue;
    }
    entries.push({
      name: match[1],
      issueNumber: Number.parseInt(match[2], 10),
      lineNumber: i + 1,
    });
  }
  return { entries, errors };
}

/**
 * Extracts exact screenshot names listed under the markdown heading
 * "Screenshots this ticket may change" up to the next heading of equal or higher level.
 * Uses boundary-anchored token matching so e.g. `walkthrough` never matches `walkthrough-outcome`.
 */
export function extractAllowedScreenshotsFromIssueBody(body: string): Set<string> {
  const found = new Set<string>();
  const headingMatch = SECTION_HEADING_RE.exec(body);
  if (!headingMatch || headingMatch.index === undefined) {
    return found;
  }

  const level = headingMatch[1].length;
  const sectionStart = headingMatch.index + headingMatch[0].length;
  const remainder = body.slice(sectionStart);

  // Stop at the next heading of same or higher level (#{1,level}\s+)
  const nextHeadingRe = new RegExp(`^#{1,${level}}\\s+`, 'm');
  const nextMatch = nextHeadingRe.exec(remainder);
  const sectionText = nextMatch && nextMatch.index !== undefined
    ? remainder.slice(0, nextMatch.index)
    : remainder;

  // First prefer backticked spans and bare tokens line-by-line (lowercased)
  const lowered = sectionText.toLowerCase();
  for (const match of lowered.matchAll(IDENTIFIER_TOKEN_RE)) {
    const token = match[1];
    if (token) {
      found.add(token);
    }
  }
  return found;
}

function parseReferenceKey(key: string): { viewport: string; name: string } | null {
  const normalized = key.replace(/\\/g, '/');
  const match = /^([^/]+)\/([a-z0-9][a-z0-9-]*)\.png$/i.exec(normalized);
  if (!match) return null;
  return { viewport: match[1], name: match[2] };
}

function computeAddedEntries(
  baseEntries: readonly AllowedChangeEntry[],
  headEntries: readonly AllowedChangeEntry[]
): AllowedChangeEntry[] {
  const baseCounts = new Map<string, number>();
  for (const e of baseEntries) {
    const k = `${e.name}#${e.issueNumber}`;
    baseCounts.set(k, (baseCounts.get(k) ?? 0) + 1);
  }

  const remainingBase = new Map(baseCounts);
  const added: AllowedChangeEntry[] = [];
  for (const e of headEntries) {
    const k = `${e.name}#${e.issueNumber}`;
    const prev = remainingBase.get(k) ?? 0;
    if (prev > 0) {
      remainingBase.set(k, prev - 1);
    } else {
      added.push(e);
    }
  }
  return added;
}

function resolveRevisionAtOrBefore(
  history: IssueRevisionHistory,
  cutoffMs: number
): IssueBodyRevision | null {
  const timeline: IssueBodyRevision[] =
    history.revisions.length > 0
      ? [...history.revisions]
      : [{ effectiveAt: history.createdAt, body: history.body }];

  const sorted = timeline
    .map((rev) => ({ rev, ms: Date.parse(rev.effectiveAt) }))
    .filter((x) => Number.isFinite(x.ms))
    .sort((a, b) => a.ms - b.ms);

  let latestBeforeOrAt: IssueBodyRevision | null = null;
  for (const item of sorted) {
    if (item.ms <= cutoffMs) {
      latestBeforeOrAt = item.rev;
    } else {
      break;
    }
  }
  return latestBeforeOrAt;
}

export async function evaluateAllowedChanges(
  input: EvaluateAllowedChangesInput
): Promise<EvaluateAllowedChangesResult> {
  const errors: string[] = [];

  // Rule 1: Live captures MUST be pixel-identical to committed reference pictures, listed or not.
  for (const mismatch of input.liveMismatches) {
    errors.push(
      `Screenshot "${mismatch.viewport}/${mismatch.name}" is not identical to its committed reference picture ` +
        `(${mismatch.reason ?? `${mismatch.diffPixelCount} differing pixels`}). ` +
        `Update the reference picture with \`pnpm look:update\` if the change is intended.`
    );
  }

  // Initial PR exception: if base branch has NO reference pictures yet, skip PR base-diff checks.
  if (input.baseReferenceHashes.size === 0) {
    return {
      ok: errors.length === 0,
      skippedInitialBaseline: true,
      changedReferences: [],
      changedNames: [],
      newlyAddedEntries: [],
      errors,
    };
  }

  const parsedBase = parseAllowedChanges(input.baseAllowedChangesText);
  const parsedHead = parseAllowedChanges(input.headAllowedChangesText);
  errors.push(...parsedHead.errors);

  const newlyAddedEntries = computeAddedEntries(parsedBase.entries, parsedHead.entries);

  // Diff reference pictures between base and head (added, replaced, removed)
  const changedReferences: ReferencePictureDiff[] = [];
  const allKeys = new Set<string>([
    ...input.baseReferenceHashes.keys(),
    ...input.headReferenceHashes.keys(),
  ]);

  for (const key of [...allKeys].sort()) {
    const parsedKey = parseReferenceKey(key);
    if (!parsedKey) continue;
    const baseHash = input.baseReferenceHashes.get(key);
    const headHash = input.headReferenceHashes.get(key);
    if (baseHash === undefined && headHash !== undefined) {
      changedReferences.push({ key, ...parsedKey, kind: 'added' });
    } else if (baseHash !== undefined && headHash === undefined) {
      changedReferences.push({ key, ...parsedKey, kind: 'removed' });
    } else if (baseHash !== headHash) {
      changedReferences.push({ key, ...parsedKey, kind: 'replaced' });
    }
  }

  const changedNames = [...new Set(changedReferences.map((c) => c.name))].sort();

  const prFirstCommitMs = input.prFirstCommitAt ? Date.parse(input.prFirstCommitAt) : Number.NaN;
  const issueCache = new Map<number, IssueRevisionHistory | null>();

  async function getIssue(issueNumber: number): Promise<IssueRevisionHistory | null> {
    if (!issueCache.has(issueNumber)) {
      issueCache.set(issueNumber, await input.fetchIssueHistory(issueNumber));
    }
    return issueCache.get(issueNumber) ?? null;
  }

  // Rule 2 & Rule 3: Every added, replaced, or removed reference picture requires a NEW line
  // in this PR's allowed-changes list referencing an issue that named it under
  // "Screenshots this ticket may change" BEFORE the PR's first commit.
  for (const name of changedNames) {
    const matchingNewEntries = newlyAddedEntries.filter((e) => e.name === name);
    if (matchingNewEntries.length === 0) {
      const kinds = [
        ...new Set(changedReferences.filter((c) => c.name === name).map((c) => c.kind)),
      ].join('/');
      errors.push(
        `Reference picture "${name}" was ${kinds}, but no new line in ${LOOK_LOCK_ALLOWED_CHANGES_REL_PATH} names it for this pull request (older lines allow nothing).`
      );
      continue;
    }

    let authorized = false;
    const failureReasons: string[] = [];

    for (const entry of matchingNewEntries) {
      const issue = await getIssue(entry.issueNumber);
      if (!issue) {
        failureReasons.push(`issue #${entry.issueNumber} could not be fetched`);
        continue;
      }

      const currentAllowed = extractAllowedScreenshotsFromIssueBody(issue.body);
      if (!currentAllowed.has(name)) {
        failureReasons.push(
          `issue #${entry.issueNumber} does not name "${name}" under "Screenshots this ticket may change"`
        );
        continue;
      }

      if (!Number.isFinite(prFirstCommitMs)) {
        failureReasons.push(
          `could not determine this pull request's first commit timestamp to verify issue #${entry.issueNumber}`
        );
        continue;
      }

      const revisionAtFirstCommit = resolveRevisionAtOrBefore(issue, prFirstCommitMs);
      if (!revisionAtFirstCommit) {
        failureReasons.push(
          `issue #${entry.issueNumber} was created after the pull request's first commit (${input.prFirstCommitAt})`
        );
        continue;
      }

      const allowedAtFirstCommit = extractAllowedScreenshotsFromIssueBody(
        revisionAtFirstCommit.body
      );
      if (!allowedAtFirstCommit.has(name)) {
        failureReasons.push(
          `"${name}" was added to issue #${entry.issueNumber} under "Screenshots this ticket may change" after the pull request's first commit (${input.prFirstCommitAt})`
        );
        continue;
      }

      authorized = true;
      break;
    }

    if (!authorized) {
      errors.push(
        `Change to reference picture "${name}" is not allowed: ${failureReasons.join('; ')}.`
      );
    }
  }

  return {
    ok: errors.length === 0,
    skippedInitialBaseline: false,
    changedReferences,
    changedNames,
    newlyAddedEntries,
    errors,
  };
}

/**
 * Fetches an issue's body and full edit revision history from GitHub GraphQL API.
 */
export async function fetchGitHubIssueRevisionHistory(params: {
  owner: string;
  repo: string;
  issueNumber: number;
  token: string;
}): Promise<IssueRevisionHistory | null> {
  const { owner, repo, issueNumber, token } = params;
  const query = `
    query($owner: String!, $repo: String!, $number: Int!, $after: String) {
      repository(owner: $owner, name: $repo) {
        issue(number: $number) {
          number
          createdAt
          lastEditedAt
          body
          userContentEdits(first: 100, after: $after) {
            pageInfo {
              hasNextPage
              endCursor
            }
            nodes {
              createdAt
              editedAt
              diff
            }
          }
        }
      }
    }
  `;

  const revisions: IssueBodyRevision[] = [];
  let issueMeta: { number: number; createdAt: string; body: string; lastEditedAt: string | null } | null = null;
  let after: string | null = null;

  for (let page = 0; page < 10; page += 1) {
    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'introspect-look-lock',
      },
      body: JSON.stringify({
        query,
        variables: { owner, repo, number: issueNumber, after },
      }),
    });

    if (!res.ok) {
      throw new Error(`GitHub GraphQL error ${res.status} fetching issue #${issueNumber}`);
    }

    const payload = (await res.json()) as {
      data?: {
        repository?: {
          issue?: {
            number: number;
            createdAt: string;
            lastEditedAt: string | null;
            body: string;
            userContentEdits?: {
              pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
              nodes?: Array<{
                createdAt?: string | null;
                editedAt?: string | null;
                diff?: string | null;
              } | null>;
            };
          } | null;
        };
      };
      errors?: Array<{ message?: string }>;
    };

    if (payload.errors && payload.errors.length > 0) {
      const msg = payload.errors.map((e) => e.message).join('; ');
      throw new Error(`GitHub GraphQL error for issue #${issueNumber}: ${msg}`);
    }

    const issue = payload.data?.repository?.issue;
    if (!issue) return null;

    if (!issueMeta) {
      issueMeta = {
        number: issue.number,
        createdAt: issue.createdAt,
        lastEditedAt: issue.lastEditedAt,
        body: issue.body,
      };
    }

    for (const node of issue.userContentEdits?.nodes ?? []) {
      if (!node || typeof node.diff !== 'string') continue;
      const effectiveAt = node.editedAt ?? node.createdAt;
      if (effectiveAt) {
        revisions.push({ effectiveAt, body: node.diff });
      }
    }

    const pageInfo = issue.userContentEdits?.pageInfo;
    if (!pageInfo?.hasNextPage || !pageInfo.endCursor) {
      break;
    }
    after = pageInfo.endCursor;
  }

  if (!issueMeta) return null;

  return {
    number: issueMeta.number,
    createdAt: issueMeta.createdAt,
    body: issueMeta.body,
    revisions,
  };
}

const GIT_MISSING_PATH_RE =
  /^fatal: path '.*' (?:does not exist in|exists on disk, but not in|exists, but not) /m;

function extractGitStderr(err: unknown): string {
  if (err && typeof err === 'object' && 'stderr' in err) {
    const stderr = (err as { stderr?: string | Buffer | null }).stderr;
    if (typeof stderr === 'string' && stderr.trim()) return stderr.trim();
    if (Buffer.isBuffer(stderr) && stderr.toString('utf8').trim()) {
      return stderr.toString('utf8').trim();
    }
  }
  return err instanceof Error ? err.message : String(err);
}

function isGitMissingPathError(err: unknown): boolean {
  const status =
    err && typeof err === 'object' && 'status' in err
      ? (err as { status?: unknown }).status
      : undefined;
  if (status !== 128) return false;
  return GIT_MISSING_PATH_RE.test(extractGitStderr(err));
}

function execGit(
  repoRoot: string,
  args: string[],
  options: { encoding: 'utf8'; maxBuffer?: number }
): string;
function execGit(
  repoRoot: string,
  args: string[],
  options?: { encoding?: undefined; maxBuffer?: number }
): Buffer;
function execGit(
  repoRoot: string,
  args: string[],
  options?: { encoding?: 'utf8'; maxBuffer?: number }
): string | Buffer {
  const resolvedRoot = path.resolve(repoRoot);
  let realRoot = resolvedRoot;
  try {
    realRoot = fs.realpathSync(resolvedRoot);
  } catch {
    // Let git surface any missing-directory error cleanly
  }

  const safeDirArgs =
    realRoot !== resolvedRoot
      ? ['-c', `safe.directory=${resolvedRoot}`, '-c', `safe.directory=${realRoot}`]
      : ['-c', `safe.directory=${resolvedRoot}`];

  const env = { ...process.env, LC_ALL: 'C' };
  const maxBufferOption = options?.maxBuffer ? { maxBuffer: options.maxBuffer } : {};

  if (options?.encoding === 'utf8') {
    return execFileSync('git', [...safeDirArgs, ...args], {
      cwd: resolvedRoot,
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...maxBufferOption,
    });
  }

  return execFileSync('git', [...safeDirArgs, ...args], {
    cwd: resolvedRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...maxBufferOption,
  });
}

/**
 * Verifies that `gitRef` resolves to a readable commit in `repoRoot`.
 * Throws loudly (with git's stderr) on dubious ownership, shallow fetches missing
 * the commit, invalid refs, or non-git directories so CI never silently skips checks.
 */
export function assertGitRefReadable(repoRoot: string, gitRef: string): void {
  if (!gitRef || !gitRef.trim()) {
    throw new Error(`Cannot read git ref in "${repoRoot}": gitRef is empty.`);
  }
  try {
    execGit(repoRoot, ['cat-file', '-e', `${gitRef}^{commit}`], { encoding: 'utf8' });
  } catch (err) {
    throw new Error(
      `Git ref "${gitRef}" is not readable as a commit in "${repoRoot}": ${extractGitStderr(err)}`
    );
  }
}

/**
 * Reads git blob hashes of all baseline PNGs at a git ref (e.g. `origin/main`).
 */
export function readGitRefBaselineHashes(
  repoRoot: string,
  gitRef: string
): Map<string, string> {
  assertGitRefReadable(repoRoot, gitRef);

  const map = new Map<string, string>();
  // On a valid commit, `git ls-tree` exits 0 with empty stdout when the path does not exist.
  const lsTreeOut = execGit(
    repoRoot,
    ['ls-tree', '-r', '--full-tree', gitRef, '--', LOOK_LOCK_BASELINES_REL_DIR],
    { encoding: 'utf8' }
  );

  const prefix = `${LOOK_LOCK_BASELINES_REL_DIR}/`;
  for (const line of lsTreeOut.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const tabIdx = line.indexOf('\t');
    if (tabIdx === -1) continue;
    const meta = line.slice(0, tabIdx).trim().split(/\s+/);
    const filePath = line.slice(tabIdx + 1).trim();
    if (!filePath.startsWith(prefix) || !filePath.endsWith('.png')) continue;
    const blobSha = meta[2];
    const relKey = filePath.slice(prefix.length);
    if (blobSha) {
      // Git blob SHA uniquely identifies exact file bytes!
      map.set(relKey, blobSha);
    }
  }
  return map;
}

/**
 * Reads exact git-style blob sha1 OR file content hashes from disk in working tree
 * (using `git hash-object` or computing git blob sha1 directly so it matches `git ls-tree`!).
 */
export function readWorkingTreeBaselineHashes(repoRoot: string): Map<string, string> {
  const map = new Map<string, string>();
  const baseDir = path.join(repoRoot, LOOK_LOCK_BASELINES_REL_DIR);
  if (!fs.existsSync(baseDir)) return map;

  const walk = (dir: string, relPrefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(fullPath, rel);
      } else if (entry.isFile() && entry.name.endsWith('.png')) {
        const bytes = fs.readFileSync(fullPath);
        const header = Buffer.from(`blob ${bytes.length}\0`, 'utf8');
        const gitBlobSha = crypto
          .createHash('sha1')
          .update(header)
          .update(bytes)
          .digest('hex');
        map.set(rel, gitBlobSha);
      }
    }
  };
  walk(baseDir, '');
  return map;
}

export function readGitRefFileUtf8(
  repoRoot: string,
  gitRef: string,
  relPath: string
): string | null {
  assertGitRefReadable(repoRoot, gitRef);

  try {
    return execGit(repoRoot, ['show', `${gitRef}:${relPath}`], { encoding: 'utf8' });
  } catch (err) {
    if (isGitMissingPathError(err)) {
      return null;
    }
    throw new Error(
      `Failed to read "${relPath}" at git ref "${gitRef}" in "${repoRoot}": ${extractGitStderr(err)}`
    );
  }
}

export function readGitRefFileBuffer(
  repoRoot: string,
  gitRef: string,
  relPath: string
): Buffer | null {
  assertGitRefReadable(repoRoot, gitRef);

  try {
    return execGit(repoRoot, ['show', `${gitRef}:${relPath}`], {
      maxBuffer: 50 * 1024 * 1024,
    });
  } catch (err) {
    if (isGitMissingPathError(err)) {
      return null;
    }
    throw new Error(
      `Failed to read "${relPath}" at git ref "${gitRef}" in "${repoRoot}": ${extractGitStderr(err)}`
    );
  }
}

/**
 * Determines the earliest commit timestamp on HEAD since diverging from baseRef.
 * Takes the minimum of author date and committer date of the first commit on the PR
 * so backdating cannot loosen the issue timestamp check.
 */
export function resolvePrFirstCommitIso(
  repoRoot: string,
  baseRef: string,
  headRef: string = 'HEAD'
): string | null {
  assertGitRefReadable(repoRoot, baseRef);
  assertGitRefReadable(repoRoot, headRef);

  const out = execGit(
    repoRoot,
    ['log', '--reverse', '--format=%aI|%cI', `${baseRef}..${headRef}`],
    { encoding: 'utf8' }
  ).trim();
  if (!out) return null;
  const firstLine = out.split(/\r?\n/)[0]?.trim();
  if (!firstLine) return null;
  const [authorIso, commitIso] = firstLine.split('|');
  const authorMs = Date.parse(authorIso ?? '');
  const commitMs = Date.parse(commitIso ?? '');
  if (Number.isFinite(authorMs) && Number.isFinite(commitMs)) {
    return new Date(Math.min(authorMs, commitMs)).toISOString();
  }
  if (Number.isFinite(commitMs)) return new Date(commitMs).toISOString();
  if (Number.isFinite(authorMs)) return new Date(authorMs).toISOString();
  return null;
}
