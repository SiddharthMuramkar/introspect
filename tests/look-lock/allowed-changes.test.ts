import { describe, expect, it } from 'vitest';
import {
  evaluateAllowedChanges,
  extractAllowedScreenshotsFromIssueBody,
  parseAllowedChanges,
  type IssueRevisionHistory,
} from '@/lib/look-lock/allowed-changes';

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
