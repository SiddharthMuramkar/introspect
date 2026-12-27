import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateAllowedChanges,
  extractAllowedScreenshotsFromIssueBody,
  parseAllowedChanges,
  readGitRefBaselineHashes,
  readGitRefFileBuffer,
  readGitRefFileUtf8,
  resolvePrFirstCommitIso,
  type IssueRevisionHistory,
} from '@/lib/look-lock/allowed-changes';
import {
  LOOK_LOCK_ALLOWED_CHANGES_REL_PATH,
  LOOK_LOCK_BASELINES_REL_DIR,
  LOOK_LOCK_DESIGN_TOKENS_REL_PATH,
} from '@/lib/look-lock/manifest';

const PR_FIRST_COMMIT = '2026-12-28T12:00:00Z';

function makeIssue(overrides: Partial<IssueRevisionHistory> & { number: number; body: string }): IssueRevisionHistory {
  return {
    number: overrides.number,
    createdAt: overrides.createdAt ?? '2026-12-27T10:00:00Z',
    body: overrides.body,
    revisions: overrides.revisions ?? [],
  };
}

describe('Part 5: Allowed screenshot changes gate', () => {
  it('extracts exact screenshot names under "Screenshots this ticket may change" without substring leaks', () => {
    const body = [
      '## What to build',
      'Mentions `landing` and `walkthrough` outside the allowed section.',
      '',
      '## Screenshots this ticket may change',
      '- `walkthrough-outcome`',
      '- `walkthrough-next-step`, `lesson-whole`',
      '',
      '## Acceptance criteria',
      '- [ ] `tutor-reply` stays unchanged.',
    ].join('\n');

    const names = extractAllowedScreenshotsFromIssueBody(body);
    expect(names.has('walkthrough-outcome')).toBe(true);
    expect(names.has('walkthrough-next-step')).toBe(true);
    expect(names.has('lesson-whole')).toBe(true);
    // Must not match prefixes or names from other sections
    expect(names.has('walkthrough')).toBe(false);
    expect(names.has('lesson')).toBe(false);
    expect(names.has('landing')).toBe(false);
    expect(names.has('tutor-reply')).toBe(false);
  });

  it('parses valid lines and rejects malformed lines', () => {
    const ok = parseAllowedChanges(
      [
        '# comment',
        '',
        'walkthrough-outcome #142',
        'lesson-whole #147  # optional note',
      ].join('\n')
    );
    expect(ok.errors).toEqual([]);
    expect(ok.entries).toEqual([
      { name: 'walkthrough-outcome', issueNumber: 142, lineNumber: 3 },
      { name: 'lesson-whole', issueNumber: 147, lineNumber: 4 },
    ]);

    const bad = parseAllowedChanges('walkthrough-outcome no-issue-number\n');
    expect(bad.errors.length).toBeGreaterThan(0);
  });

  it('passes when the base branch has no reference pictures yet (initial #141 PR)', async () => {
    const result = await evaluateAllowedChanges({
      baseReferenceHashes: new Map(),
      headReferenceHashes: new Map([
        ['1512x850/landing.png', 'sha-a'],
        ['1728x990/landing.png', 'sha-b'],
      ]),
      baseAllowedChangesText: null,
      headAllowedChangesText: '# initial list\n',
      liveMismatches: [],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async () => {
        throw new Error('should not fetch issues on initial PR');
      },
    });
    expect(result.ok).toBe(true);
    expect(result.skippedInitialBaseline).toBe(true);
  });

  it('fails when a live screenshot differs from its reference picture, even if listed with a valid issue', async () => {
    const result = await evaluateAllowedChanges({
      baseReferenceHashes: new Map([['1512x850/landing.png', 'sha-old']]),
      headReferenceHashes: new Map([['1512x850/landing.png', 'sha-new']]),
      baseAllowedChangesText: '',
      headAllowedChangesText: 'landing #142\n',
      liveMismatches: [{ viewport: '1512x850', name: 'landing', diffPixelCount: 12 }],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async (num) =>
        makeIssue({
          number: num,
          body: '## Screenshots this ticket may change\n- `landing`\n',
        }),
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => /not identical|differ/i.test(e))).toBe(true);
  });

  it('passes when a reference picture is replaced and a NEW line points to an issue naming it before the PR first commit', async () => {
    const result = await evaluateAllowedChanges({
      baseReferenceHashes: new Map([
        ['1512x850/walkthrough-outcome.png', 'sha-old'],
        ['1728x990/walkthrough-outcome.png', 'sha-old-2'],
      ]),
      headReferenceHashes: new Map([
        ['1512x850/walkthrough-outcome.png', 'sha-new'],
        ['1728x990/walkthrough-outcome.png', 'sha-new-2'],
      ]),
      baseAllowedChangesText: '# existing\n',
      headAllowedChangesText: '# existing\nwalkthrough-outcome #142\n',
      liveMismatches: [],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async (num) =>
        makeIssue({
          number: num,
          createdAt: '2026-12-27T10:00:00Z',
          body: '## Screenshots this ticket may change\n- `walkthrough-outcome`\n',
        }),
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('fails when only an OLD line from the base branch names the changed screenshot', async () => {
    const result = await evaluateAllowedChanges({
      baseReferenceHashes: new Map([['1512x850/walkthrough-outcome.png', 'sha-v1']]),
      headReferenceHashes: new Map([['1512x850/walkthrough-outcome.png', 'sha-v2']]),
      baseAllowedChangesText: 'walkthrough-outcome #142\n',
      headAllowedChangesText: 'walkthrough-outcome #142\n',
      liveMismatches: [],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async (num) =>
        makeIssue({
          number: num,
          body: '## Screenshots this ticket may change\n- `walkthrough-outcome`\n',
        }),
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => /walkthrough-outcome.*new line/i.test(e))).toBe(true);
  });

  it('fails for added or removed reference pictures without a new line, and passes with a valid new line', async () => {
    const addedNoLine = await evaluateAllowedChanges({
      baseReferenceHashes: new Map([['1512x850/landing.png', 'sha-1']]),
      headReferenceHashes: new Map([
        ['1512x850/landing.png', 'sha-1'],
        ['1512x850/config-step-done.png', 'sha-2'],
      ]),
      baseAllowedChangesText: '',
      headAllowedChangesText: '',
      liveMismatches: [],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async () => null,
    });
    expect(addedNoLine.ok).toBe(false);
    expect(addedNoLine.errors.some((e) => /config-step-done/.test(e))).toBe(true);

    const removedNoLine = await evaluateAllowedChanges({
      baseReferenceHashes: new Map([
        ['1512x850/landing.png', 'sha-1'],
        ['1512x850/sign-in.png', 'sha-2'],
      ]),
      headReferenceHashes: new Map([['1512x850/landing.png', 'sha-1']]),
      baseAllowedChangesText: '',
      headAllowedChangesText: '',
      liveMismatches: [],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async () => null,
    });
    expect(removedNoLine.ok).toBe(false);
    expect(removedNoLine.errors.some((e) => /sign-in/.test(e))).toBe(true);

    const addedWithLine = await evaluateAllowedChanges({
      baseReferenceHashes: new Map([['1512x850/landing.png', 'sha-1']]),
      headReferenceHashes: new Map([
        ['1512x850/landing.png', 'sha-1'],
        ['1512x850/config-step-done.png', 'sha-2'],
      ]),
      baseAllowedChangesText: '',
      headAllowedChangesText: 'config-step-done #143\n',
      liveMismatches: [],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async (num) =>
        makeIssue({
          number: num,
          body: '## Screenshots this ticket may change\n- `config-step-done`\n',
        }),
    });
    expect(addedWithLine.ok).toBe(true);
  });

  it('fails when the issue does not name that screenshot under "Screenshots this ticket may change"', async () => {
    const result = await evaluateAllowedChanges({
      baseReferenceHashes: new Map([['1512x850/landing.png', 'sha-1']]),
      headReferenceHashes: new Map([['1512x850/landing.png', 'sha-2']]),
      baseAllowedChangesText: '',
      headAllowedChangesText: 'landing #142\n',
      liveMismatches: [],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async (num) =>
        makeIssue({
          number: num,
          body: '## Screenshots this ticket may change\n- `walkthrough-outcome`\n',
        }),
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => /#142.*landing/i.test(e))).toBe(true);
  });

  it('fails when the screenshot name was added to the issue AFTER the PR first commit', async () => {
    const result = await evaluateAllowedChanges({
      baseReferenceHashes: new Map([['1512x850/landing.png', 'sha-1']]),
      headReferenceHashes: new Map([['1512x850/landing.png', 'sha-2']]),
      baseAllowedChangesText: '',
      headAllowedChangesText: 'landing #142\n',
      liveMismatches: [],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async (num) =>
        makeIssue({
          number: num,
          createdAt: '2026-12-27T10:00:00Z',
          body: '## Screenshots this ticket may change\n- `walkthrough-outcome`\n- `landing`\n',
          revisions: [
            {
              effectiveAt: '2026-12-27T10:00:00Z',
              body: '## Screenshots this ticket may change\n- `walkthrough-outcome`\n',
            },
            {
              effectiveAt: '2026-12-28T13:30:00Z', // 1.5 hours AFTER PR first commit!
              body: '## Screenshots this ticket may change\n- `walkthrough-outcome`\n- `landing`\n',
            },
          ],
        }),
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => /after.*first commit/i.test(e))).toBe(true);
  });

  it('passes when the screenshot name was added BEFORE the PR first commit even if the issue had another later edit', async () => {
    const result = await evaluateAllowedChanges({
      baseReferenceHashes: new Map([['1512x850/landing.png', 'sha-1']]),
      headReferenceHashes: new Map([['1512x850/landing.png', 'sha-2']]),
      baseAllowedChangesText: '',
      headAllowedChangesText: 'landing #142\n',
      liveMismatches: [],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async (num) =>
        makeIssue({
          number: num,
          createdAt: '2026-12-27T10:00:00Z',
          body: '## Notes\nClarified typo.\n\n## Screenshots this ticket may change\n- `landing`\n',
          revisions: [
            {
              effectiveAt: '2026-12-27T10:00:00Z',
              body: '## Screenshots this ticket may change\n- `walkthrough-outcome`\n',
            },
            {
              effectiveAt: '2026-12-28T11:00:00Z', // BEFORE PR first commit
              body: '## Screenshots this ticket may change\n- `landing`\n',
            },
            {
              effectiveAt: '2026-12-28T14:00:00Z', // Unrelated edit after PR first commit
              body: '## Notes\nClarified typo.\n\n## Screenshots this ticket may change\n- `landing`\n',
            },
          ],
        }),
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('fails when the issue itself was created after the PR first commit', async () => {
    const result = await evaluateAllowedChanges({
      baseReferenceHashes: new Map([['1512x850/landing.png', 'sha-1']]),
      headReferenceHashes: new Map([['1512x850/landing.png', 'sha-2']]),
      baseAllowedChangesText: '',
      headAllowedChangesText: 'landing #999\n',
      liveMismatches: [],
      prFirstCommitAt: PR_FIRST_COMMIT,
      fetchIssueHistory: async (num) =>
        makeIssue({
          number: num,
          createdAt: '2026-12-28T12:05:00Z',
          body: '## Screenshots this ticket may change\n- `landing`\n',
        }),
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => /after.*first commit/i.test(e))).toBe(true);
  });
});

describe('Git ref readers fail loudly on unreadable refs and cleanly handle pre-baseline commits', () => {
  function runGit(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
      stdio: 'pipe',
    }).trim();
  }

  it('throws loudly when the git ref is nonexistent/unreadable or repoRoot is not a git repo', async () => {
    const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-look-lock-git-badref-'));
    const nonGitDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-look-lock-nongit-'));
    try {
      await fs.writeFile(path.join(tmpRepo, 'README.md'), 'hello\n', 'utf8');
      runGit(tmpRepo, 'init', '-b', 'main');
      runGit(tmpRepo, 'add', '.');
      runGit(tmpRepo, 'commit', '-m', 'initial');

      const missingSha = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';

      expect(() => readGitRefBaselineHashes(tmpRepo, missingSha)).toThrow(
        /not readable|Not a valid object/i
      );
      expect(() =>
        readGitRefFileUtf8(tmpRepo, missingSha, LOOK_LOCK_DESIGN_TOKENS_REL_PATH)
      ).toThrow(/not readable|Not a valid object/i);
      expect(() =>
        readGitRefFileBuffer(tmpRepo, missingSha, `${LOOK_LOCK_BASELINES_REL_DIR}/1512x850/landing.png`)
      ).toThrow(/not readable|Not a valid object/i);
      expect(() => resolvePrFirstCommitIso(tmpRepo, missingSha, 'HEAD')).toThrow(
        /not readable|Not a valid object/i
      );
      expect(() => resolvePrFirstCommitIso(tmpRepo, 'HEAD', missingSha)).toThrow(
        /not readable|Not a valid object/i
      );

      // Non-git directory must also throw instead of silently returning empty / null
      expect(() => readGitRefBaselineHashes(nonGitDir, 'HEAD')).toThrow(
        /not readable|not a git repository/i
      );
      expect(() =>
        readGitRefFileUtf8(nonGitDir, 'HEAD', LOOK_LOCK_DESIGN_TOKENS_REL_PATH)
      ).toThrow(/not readable|not a git repository/i);
    } finally {
      await fs.rm(tmpRepo, { recursive: true, force: true });
      await fs.rm(nonGitDir, { recursive: true, force: true });
    }
  });

  it('cleanly returns empty Map / null on a valid commit predating baselines (even when files exist on disk in HEAD), and reads them once committed', async () => {
    const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-look-lock-git-valid-'));
    try {
      await fs.writeFile(path.join(tmpRepo, 'README.md'), 'initial\n', 'utf8');
      runGit(tmpRepo, 'init', '-b', 'main');
      runGit(tmpRepo, 'add', '.');
      runGit(tmpRepo, 'commit', '-m', 'pre-baseline commit');
      const preBaselineSha = runGit(tmpRepo, 'rev-parse', 'HEAD');

      // Case 1: files neither in preBaselineSha nor on disk
      expect(readGitRefBaselineHashes(tmpRepo, preBaselineSha).size).toBe(0);
      expect(
        readGitRefFileUtf8(tmpRepo, preBaselineSha, LOOK_LOCK_DESIGN_TOKENS_REL_PATH)
      ).toBeNull();
      expect(
        readGitRefFileBuffer(
          tmpRepo,
          preBaselineSha,
          `${LOOK_LOCK_BASELINES_REL_DIR}/1512x850/landing.png`
        )
      ).toBeNull();

      // Now add baselines + design tokens + allowed-changes on a new commit (so they EXIST on disk!)
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      await fs.mkdir(path.join(tmpRepo, LOOK_LOCK_BASELINES_REL_DIR, '1512x850'), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(tmpRepo, LOOK_LOCK_BASELINES_REL_DIR, '1512x850', 'landing.png'),
        pngBytes
      );
      await fs.writeFile(
        path.join(tmpRepo, LOOK_LOCK_DESIGN_TOKENS_REL_PATH),
        '{"schemaVersion":1}\n',
        'utf8'
      );
      await fs.writeFile(
        path.join(tmpRepo, LOOK_LOCK_ALLOWED_CHANGES_REL_PATH),
        '# allowed\n',
        'utf8'
      );
      runGit(tmpRepo, 'add', '.');
      runGit(tmpRepo, 'commit', '-m', 'add baselines');
      const withBaselinesSha = runGit(tmpRepo, 'rev-parse', 'HEAD');

      // Case 2: files exist on disk in HEAD, but NOT in preBaselineSha (git reports "exists on disk, but not in")
      expect(readGitRefBaselineHashes(tmpRepo, preBaselineSha).size).toBe(0);
      expect(
        readGitRefFileUtf8(tmpRepo, preBaselineSha, LOOK_LOCK_DESIGN_TOKENS_REL_PATH)
      ).toBeNull();
      expect(
        readGitRefFileUtf8(tmpRepo, preBaselineSha, LOOK_LOCK_ALLOWED_CHANGES_REL_PATH)
      ).toBeNull();
      expect(
        readGitRefFileBuffer(
          tmpRepo,
          preBaselineSha,
          `${LOOK_LOCK_BASELINES_REL_DIR}/1512x850/landing.png`
        )
      ).toBeNull();

      // Case 3: valid commit WITH baselines reads hashes, UTF-8 text, binary buffer, and first commit timestamp
      const hashes = readGitRefBaselineHashes(tmpRepo, withBaselinesSha);
      expect(hashes.size).toBe(1);
      expect(hashes.has('1512x850/landing.png')).toBe(true);
      expect(
        readGitRefFileUtf8(tmpRepo, withBaselinesSha, LOOK_LOCK_DESIGN_TOKENS_REL_PATH)
      ).toBe('{"schemaVersion":1}\n');
      expect(
        readGitRefFileBuffer(
          tmpRepo,
          withBaselinesSha,
          `${LOOK_LOCK_BASELINES_REL_DIR}/1512x850/landing.png`
        )
      ).toEqual(pngBytes);

      const firstCommitIso = resolvePrFirstCommitIso(tmpRepo, preBaselineSha, withBaselinesSha);
      expect(firstCommitIso).toBeTruthy();
      expect(Number.isFinite(Date.parse(firstCommitIso!))).toBe(true);
      expect(resolvePrFirstCommitIso(tmpRepo, withBaselinesSha, withBaselinesSha)).toBeNull();
    } finally {
      await fs.rm(tmpRepo, { recursive: true, force: true });
    }
  });
});
