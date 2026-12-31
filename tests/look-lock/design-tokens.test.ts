import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LOOK_FINISHED_MESSAGE,
  checkDesignTokensAgainstBase,
  checkDesignTokensForPr,
  compareDesignTokenSnapshots,
  extractDesignTokenMigrationShasFromIssueBody,
  extractStaticDesignSnapshot,
  readDesignTokenMigrationSpec,
  type DesignTokenSnapshot,
  type RuntimeDesignSnapshot,
} from '@/lib/look-lock/design-tokens';
import {
  LOOK_LOCK_DESIGN_TOKENS_REL_PATH,
  LOOK_LOCK_DESIGN_TOKEN_MIGRATION_REL_PATH,
} from '@/lib/look-lock/manifest';

const SAMPLE_RUNTIME: RuntimeDesignSnapshot = {
  resolvedSharedClasses: {
    '.btn-primary': {
      backgroundColor: 'rgb(238, 240, 244)',
      color: 'rgb(13, 15, 18)',
      fontSize: '15px',
      borderTopLeftRadius: '8px',
    },
    '.panel': {
      backgroundColor: 'rgb(20, 23, 28)',
      borderTopColor: 'rgb(39, 45, 56)',
      borderTopLeftRadius: '12px',
    },
  },
  layoutGeometry: {
    '1512x850': {
      pageWidth: 1024,
      pageInnerWidth: 960,
      lessonColumnOuterWidth: 768,
      lessonColumnContentWidth: 712,
      tutorWidth: 400,
    },
    '1728x990': {
      pageWidth: 1024,
      pageInnerWidth: 960,
      lessonColumnOuterWidth: 768,
      lessonColumnContentWidth: 712,
      tutorWidth: 400,
    },
  },
};

function makeSnapshot(repoRoot: string, runtime: RuntimeDesignSnapshot = SAMPLE_RUNTIME): DesignTokenSnapshot {
  const staticPart = extractStaticDesignSnapshot(repoRoot);
  return {
    schemaVersion: 1,
    ...staticPart,
    ...runtime,
  };
}

describe('Part 6: Design token and layout lock', () => {
  it('extracts adaptive Apple Paper Light / Obsidian Slate Dark theme tokens, Tailwind steps, and minimal outside-token text sizes and colours from the real repo', () => {
    const snap = extractStaticDesignSnapshot(process.cwd());

    expect(snap.themeTokens['--color-canvas']).toBe('light-dark(#F5F5F7, #0F1115)');
    expect(snap.themeTokens['--color-accent']).toBe('light-dark(#0062C4, #5AA9FF)');
    expect(snap.themeTokens['--color-ink']).toBe('light-dark(#1D1D1F, #F5F5F7)');
    expect(snap.themeTokens['--color-accent-fill']).toBe('light-dark(#0071E3, #0068D6)');
    expect(snap.themeTokens['--color-glass-tint']).toBe(
      'color-mix(in oklab, var(--color-glass-opaque) 82%, transparent)'
    );
    expect(snap.themeTokens['--color-role-user']).toBe('light-dark(#006B9E, #5AC8FA)');
    expect(snap.themeTokens['--font-sans']).toContain('--font-hanken-grotesk');
    expect(snap.themeTokens['--text-ui']).toBe('0.9375rem');

    // Unified equal-luminance role palette in @theme removes the legacy .lesson-page override block
    expect(snap.lessonSoftColors).toEqual({});

    expect(snap.tailwindSteps['--spacing']).toBe('0.25rem');
    expect(snap.tailwindSteps['--radius-lg']).toBe('0.5rem');
    expect(Object.keys(snap.tailwindSteps).some((k) => k.startsWith('--shadow-'))).toBe(true);

    // Outside-token sprawl was detoxed to minimal intentional exceptions (Google brand SVG hexes, viewport themeColor, inline code ratios)
    const totalTextSizes = Object.values(snap.outsideTokenTextSizes).reduce((a, b) => a + b, 0);
    const totalColors = Object.values(snap.outsideTokenColors).reduce((a, b) => a + b, 0);
    expect(totalTextSizes).toBeGreaterThanOrEqual(0);
    expect(totalTextSizes).toBeLessThanOrEqual(15);
    expect(totalColors).toBeGreaterThanOrEqual(0);
    expect(totalColors).toBeLessThanOrEqual(15);
    expect(snap.outsideTokenTextSizes['text-xs'] ?? 0).toBe(0);
  });

  it('fails for a changed token, a wider Tutor, a new colour, and one more use of an outside-token text size', () => {
    const base = makeSnapshot(process.cwd());

    // 1. Changed token
    const changedToken: DesignTokenSnapshot = structuredClone(base);
    changedToken.themeTokens['--color-accent'] = '#ffd700';
    const r1 = compareDesignTokenSnapshots(base, changedToken);
    expect(r1.ok).toBe(false);
    expect(r1.message).toContain(LOOK_FINISHED_MESSAGE);
    expect(r1.violations.some((v) => v.includes('--color-accent'))).toBe(true);

    // 2. Wider Tutor
    const widerTutor: DesignTokenSnapshot = structuredClone(base);
    widerTutor.layoutGeometry['1512x850'].tutorWidth = 420;
    const r2 = compareDesignTokenSnapshots(base, widerTutor);
    expect(r2.ok).toBe(false);
    expect(r2.message).toContain(LOOK_FINISHED_MESSAGE);
    expect(r2.violations.some((v) => v.includes('tutorWidth'))).toBe(true);

    // 3. New colour outside tokens
    const newColor: DesignTokenSnapshot = structuredClone(base);
    newColor.outsideTokenColors['bg-slate-900'] = 1;
    const r3 = compareDesignTokenSnapshots(base, newColor);
    expect(r3.ok).toBe(false);
    expect(r3.message).toContain(LOOK_FINISHED_MESSAGE);
    expect(r3.violations.some((v) => v.includes('bg-slate-900'))).toBe(true);

    // 4. One more use of an existing outside-token text size
    const moreTextSize: DesignTokenSnapshot = structuredClone(base);
    moreTextSize.outsideTokenTextSizes['text-xs'] = (base.outsideTokenTextSizes['text-xs'] ?? 0) + 1;
    const r4 = compareDesignTokenSnapshots(base, moreTextSize);
    expect(r4.ok).toBe(false);
    expect(r4.message).toContain(LOOK_FINISHED_MESSAGE);
    expect(r4.violations.some((v) => v.includes('text-xs'))).toBe(true);
  });

  it('allows fewer uses of outside-token text sizes and colours', () => {
    const base = makeSnapshot(process.cwd());
    const fewer: DesignTokenSnapshot = structuredClone(base);
    fewer.outsideTokenTextSizes['text-xs'] = Math.max(0, (base.outsideTokenTextSizes['text-xs'] ?? 1) - 1);
    const firstColorKey = Object.keys(base.outsideTokenColors)[0];
    delete fewer.outsideTokenColors[firstColorKey];

    const result = compareDesignTokenSnapshots(base, fewer);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('reads the saved copy from the PR target branch so editing design-tokens.baseline.json in the same PR still fails', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-look-lock-tokens-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', args, {
          cwd: tmpDir,
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Test',
            GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'Test',
            GIT_COMMITTER_EMAIL: 'test@example.com',
          },
          stdio: 'pipe',
        });

      // Set up minimal repo with globals.css, tailwind theme.css symlink, and one component
      await fs.mkdir(path.join(tmpDir, 'src/app'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'src/components'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'tests/visual'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'node_modules/tailwindcss'), { recursive: true });

      await fs.copyFile(
        path.join(process.cwd(), 'src/app/globals.css'),
        path.join(tmpDir, 'src/app/globals.css')
      );
      await fs.copyFile(
        path.join(process.cwd(), 'node_modules/tailwindcss/theme.css'),
        path.join(tmpDir, 'node_modules/tailwindcss/theme.css')
      );
      await fs.writeFile(
        path.join(tmpDir, 'src/components/Sample.tsx'),
        `export function Sample() { return <div className="text-xs text-ink">Hi</div>; }\n`,
        'utf8'
      );

      git('init', '-b', 'main');

      // Initial commit WITHOUT baseline -> PR check passes cleanly (#141 initial PR)
      git('add', '.');
      git('commit', '-m', 'initial without baseline');
      const initialCheck = checkDesignTokensAgainstBase({
        repoRoot: tmpDir,
        baseRef: 'main',
        currentRuntime: SAMPLE_RUNTIME,
      });
      expect(initialCheck.ok).toBe(true);
      expect(initialCheck.skippedInitialBaseline).toBe(true);

      // Commit baseline on main
      const baseSnap = makeSnapshot(tmpDir);
      await fs.writeFile(
        path.join(tmpDir, LOOK_LOCK_DESIGN_TOKENS_REL_PATH),
        JSON.stringify(baseSnap, null, 2) + '\n',
        'utf8'
      );
      git('add', '.');
      git('commit', '-m', 'add baseline');

      // Now create a PR branch that changes a token, adds a new colour, adds one more text-xs,
      // widens the Tutor, AND rewrites design-tokens.baseline.json to hide the changes!
      git('checkout', '-b', 'sneaky-pr');

      const cssPath = path.join(tmpDir, 'src/app/globals.css');
      const origCss = await fs.readFile(cssPath, 'utf8');
      await fs.writeFile(
        cssPath,
        origCss.replace('--color-accent: light-dark(#0062C4, #5AA9FF);', '--color-accent: #ff0000;'),
        'utf8'
      );

      await fs.writeFile(
        path.join(tmpDir, 'src/components/Sample.tsx'),
        `export function Sample() { return <div className="text-xs text-xs bg-blue-500 text-ink">Hi</div>; }\n`,
        'utf8'
      );

      const sneakyRuntime: RuntimeDesignSnapshot = structuredClone(SAMPLE_RUNTIME);
      sneakyRuntime.layoutGeometry['1512x850'].tutorWidth = 440;

      // Also tamper with design-tokens.baseline.json on the PR branch to match the sneaky values!
      const sneakySnap = makeSnapshot(tmpDir, sneakyRuntime);
      await fs.writeFile(
        path.join(tmpDir, LOOK_LOCK_DESIGN_TOKENS_REL_PATH),
        JSON.stringify(sneakySnap, null, 2) + '\n',
        'utf8'
      );
      git('add', '.');
      git('commit', '-m', 'sneaky visual change + edited baseline');

      const prCheck = checkDesignTokensAgainstBase({
        repoRoot: tmpDir,
        baseRef: 'main',
        currentRuntime: sneakyRuntime,
      });

      expect(prCheck.ok).toBe(false);
      expect(prCheck.message).toContain(LOOK_FINISHED_MESSAGE);
      expect(prCheck.violations.some((v) => v.includes('--color-accent'))).toBe(true);
      expect(prCheck.violations.some((v) => v.includes('tutorWidth'))).toBe(true);
      expect(prCheck.violations.some((v) => v.includes('bg-blue-500'))).toBe(true);
      expect(prCheck.violations.some((v) => v.includes('text-xs'))).toBe(true);

      // An unreadable/nonexistent baseRef must throw loudly instead of silently skipping Part 6
      expect(() =>
        checkDesignTokensAgainstBase({
          repoRoot: tmpDir,
          baseRef: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
          currentRuntime: sneakyRuntime,
        })
      ).toThrow(/not readable|Not a valid object/i);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('extractDesignTokenMigrationShasFromIssueBody extracts 40-char SHAs only from "## Design token migration"', () => {
    const shaA = 'a'.repeat(40);
    const shaB = 'b'.repeat(40);
    const unrelatedSha = 'c'.repeat(40);

    const body = [
      '## Summary',
      `Unrelated commit ${unrelatedSha} in summary.`,
      '',
      '## Design token migration',
      `- Base SHA: \`${shaA.toUpperCase()}\``,
      `- Follow-up SHA: ${shaB}`,
      '',
      '## Next section',
      `Should ignore ${'d'.repeat(40)} after section ends.`,
    ].join('\n');

    const extracted = extractDesignTokenMigrationShasFromIssueBody(body);
    expect(extracted.has(shaA)).toBe(true);
    expect(extracted.has(shaB)).toBe(true);
    expect(extracted.has(unrelatedSha)).toBe(false);
    expect(extracted.has('d'.repeat(40))).toBe(false);
    expect(extractDesignTokenMigrationShasFromIssueBody('No migration section here')).toEqual(
      new Set()
    );
  });

  it('checkDesignTokensForPr enforces pre-commit issue verification, locks layoutGeometry, verifies HEAD baseline, and auto-expires after merge', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-look-lock-migration-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', args, {
          cwd: tmpDir,
          encoding: 'utf8',
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Test',
            GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'Test',
            GIT_COMMITTER_EMAIL: 'test@example.com',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();

      await fs.mkdir(path.join(tmpDir, 'src/app'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'src/components'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'tests/visual'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'node_modules/tailwindcss'), { recursive: true });

      await fs.copyFile(
        path.join(process.cwd(), 'src/app/globals.css'),
        path.join(tmpDir, 'src/app/globals.css')
      );
      await fs.copyFile(
        path.join(process.cwd(), 'node_modules/tailwindcss/theme.css'),
        path.join(tmpDir, 'node_modules/tailwindcss/theme.css')
      );
      await fs.writeFile(
        path.join(tmpDir, 'src/components/Sample.tsx'),
        `export function Sample() { return <div className="text-ui text-ink">Hi</div>; }\n`,
        'utf8'
      );

      git('init', '-b', 'main');
      const baseSnap = makeSnapshot(tmpDir);
      await fs.writeFile(
        path.join(tmpDir, LOOK_LOCK_DESIGN_TOKENS_REL_PATH),
        JSON.stringify(baseSnap, null, 2) + '\n',
        'utf8'
      );
      git('add', '.');
      git('commit', '-m', 'main baseline');
      const mainSha = git('rev-parse', 'main');

      // Branch off main to perform an intentional palette migration
      git('checkout', '-b', 'palette-migration');
      const cssPath = path.join(tmpDir, 'src/app/globals.css');
      const origCss = await fs.readFile(cssPath, 'utf8');
      await fs.writeFile(
        cssPath,
        origCss.replace(
          '--color-accent: light-dark(#0062C4, #5AA9FF);',
          '--color-accent: light-dark(#0055B0, #77B7FF);'
        ),
        'utf8'
      );

      const migratedRuntime: RuntimeDesignSnapshot = structuredClone(SAMPLE_RUNTIME);
      migratedRuntime.resolvedSharedClasses['.btn-primary'].backgroundColor = 'rgb(240, 242, 246)';

      const migratedSnap = makeSnapshot(tmpDir, migratedRuntime);
      await fs.writeFile(
        path.join(tmpDir, LOOK_LOCK_DESIGN_TOKENS_REL_PATH),
        JSON.stringify(migratedSnap, null, 2) + '\n',
        'utf8'
      );
      await fs.writeFile(
        path.join(tmpDir, LOOK_LOCK_DESIGN_TOKEN_MIGRATION_REL_PATH),
        JSON.stringify({ schemaVersion: 1, issueNumber: 198, fromBaseSha: mainSha }, null, 2) +
          '\n',
        'utf8'
      );
      expect(readDesignTokenMigrationSpec(tmpDir)).toEqual({
        schemaVersion: 1,
        issueNumber: 198,
        fromBaseSha: mainSha,
      });
      git('add', '.');
      git('commit', '-m', 'migrate palette');

      const prFirstCommitAt = '2026-12-28T12:00:00.000Z';
      const validIssueBody = `## Design token migration\nfromBaseSha: \`${mainSha}\`\n`;

      // 1. Valid pre-commit issue authorization -> PASSES
      const authorized = await checkDesignTokensForPr({
        repoRoot: tmpDir,
        baseRef: 'main',
        currentRuntime: migratedRuntime,
        prFirstCommitAt,
        fetchIssueHistory: async (issueNumber) => ({
          number: issueNumber,
          createdAt: '2026-12-28T10:00:00.000Z',
          body: validIssueBody,
          revisions: [{ effectiveAt: '2026-12-28T10:00:00.000Z', body: validIssueBody }],
        }),
      });
      expect(authorized.ok).toBe(true);
      expect(authorized.violations).toEqual([]);
      expect(authorized.message).toContain('issue #198');

      // 2. Post-commit edit to issue -> FAILS (anti-gaming protection)
      const postCommitEdit = await checkDesignTokensForPr({
        repoRoot: tmpDir,
        baseRef: 'main',
        currentRuntime: migratedRuntime,
        prFirstCommitAt,
        fetchIssueHistory: async (issueNumber) => ({
          number: issueNumber,
          createdAt: '2026-12-28T10:00:00.000Z',
          body: validIssueBody,
          revisions: [
            { effectiveAt: '2026-12-28T10:00:00.000Z', body: 'Initial issue without migration section' },
            { effectiveAt: '2026-12-28T13:00:00.000Z', body: validIssueBody },
          ],
        }),
      });
      expect(postCommitEdit.ok).toBe(false);
      expect(postCommitEdit.violations.some((v) => v.includes('after the PR\'s first commit'))).toBe(
        true
      );

      // 3. Layout geometry remains strictly locked against baseRef even during authorized migration
      const widenedRuntime: RuntimeDesignSnapshot = structuredClone(migratedRuntime);
      widenedRuntime.layoutGeometry['1512x850'].tutorWidth = 440;
      const widenedCheck = await checkDesignTokensForPr({
        repoRoot: tmpDir,
        baseRef: 'main',
        currentRuntime: widenedRuntime,
        prFirstCommitAt,
        fetchIssueHistory: async (issueNumber) => ({
          number: issueNumber,
          createdAt: '2026-12-28T10:00:00.000Z',
          body: validIssueBody,
          revisions: [{ effectiveAt: '2026-12-28T10:00:00.000Z', body: validIssueBody }],
        }),
      });
      expect(widenedCheck.ok).toBe(false);
      expect(widenedCheck.violations.some((v) => v.includes('tutorWidth'))).toBe(true);

      // 4. Unlisted drift from HEAD baseline still fails even during authorized migration
      const driftedRuntime: RuntimeDesignSnapshot = structuredClone(migratedRuntime);
      driftedRuntime.resolvedSharedClasses['.btn-primary'].backgroundColor = 'rgb(1, 2, 3)';
      const driftedCheck = await checkDesignTokensForPr({
        repoRoot: tmpDir,
        baseRef: 'main',
        currentRuntime: driftedRuntime,
        prFirstCommitAt,
        fetchIssueHistory: async (issueNumber) => ({
          number: issueNumber,
          createdAt: '2026-12-28T10:00:00.000Z',
          body: validIssueBody,
          revisions: [{ effectiveAt: '2026-12-28T10:00:00.000Z', body: validIssueBody }],
        }),
      });
      expect(driftedCheck.ok).toBe(false);
      expect(driftedCheck.violations.some((v) => v.includes('.btn-primary'))).toBe(true);

      // 5. Once main advances past mainSha, the stale migration file is automatically inert
      git('checkout', 'main');
      await fs.writeFile(path.join(tmpDir, 'README.md'), 'advance main\n', 'utf8');
      git('add', 'README.md');
      git('commit', '-m', 'advance main');
      git('checkout', 'palette-migration');

      const staleMigrationCheck = await checkDesignTokensForPr({
        repoRoot: tmpDir,
        baseRef: 'main',
        currentRuntime: migratedRuntime,
        prFirstCommitAt,
        fetchIssueHistory: async (issueNumber) => ({
          number: issueNumber,
          createdAt: '2026-12-28T10:00:00.000Z',
          body: validIssueBody,
          revisions: [{ effectiveAt: '2026-12-28T10:00:00.000Z', body: validIssueBody }],
        }),
      });
      expect(staleMigrationCheck.ok).toBe(false);
      expect(staleMigrationCheck.violations.some((v) => v.includes('--color-accent'))).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
