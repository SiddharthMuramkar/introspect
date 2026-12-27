import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LOOK_FINISHED_MESSAGE,
  checkDesignTokensAgainstBase,
  compareDesignTokenSnapshots,
  extractStaticDesignSnapshot,
  type DesignTokenSnapshot,
  type RuntimeDesignSnapshot,
} from '@/lib/look-lock/design-tokens';
import { LOOK_LOCK_DESIGN_TOKENS_REL_PATH } from '@/lib/look-lock/manifest';

const SAMPLE_RUNTIME: RuntimeDesignSnapshot = {
  resolvedSharedClasses: {
    '.btn-primary': {
      backgroundColor: 'rgb(252, 224, 177)',
      color: 'rgb(12, 15, 20)',
      fontSize: '15px',
      borderTopLeftRadius: '8px',
    },
    '.panel': {
      backgroundColor: 'rgb(19, 24, 34)',
      borderTopColor: 'rgb(37, 45, 59)',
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
  it('extracts theme tokens, lesson soft colours, Tailwind steps, and ~50 outside-token text sizes and colours from the real repo', () => {
    const snap = extractStaticDesignSnapshot(process.cwd());

    expect(snap.themeTokens['--color-canvas']).toBe('#0c0f14');
    expect(snap.themeTokens['--color-accent']).toBe('#fce0b1');
    expect(snap.themeTokens['--font-sans']).toContain('--font-hanken-grotesk');
    expect(snap.themeTokens['--text-ui']).toBe('0.9375rem');

    expect(snap.lessonSoftColors['--color-role-user']).toBe('#83c4e7');
    expect(snap.lessonSoftColors['--color-code-line']).toBe('transparent');

    expect(snap.tailwindSteps['--spacing']).toBe('0.25rem');
    expect(snap.tailwindSteps['--radius-lg']).toBe('0.5rem');
    expect(Object.keys(snap.tailwindSteps).some((k) => k.startsWith('--shadow-'))).toBe(true);

    const totalTextSizes = Object.values(snap.outsideTokenTextSizes).reduce((a, b) => a + b, 0);
    const totalColors = Object.values(snap.outsideTokenColors).reduce((a, b) => a + b, 0);
    expect(totalTextSizes).toBeGreaterThanOrEqual(45);
    expect(totalTextSizes).toBeLessThanOrEqual(70);
    expect(totalColors).toBeGreaterThanOrEqual(45);
    expect(totalColors).toBeLessThanOrEqual(70);
    expect(snap.outsideTokenTextSizes['text-xs']).toBeGreaterThanOrEqual(20);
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
      await fs.writeFile(cssPath, origCss.replace('--color-accent: #fce0b1;', '--color-accent: #ff0000;'), 'utf8');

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
});
