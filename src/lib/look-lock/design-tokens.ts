import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertGitRefReadable,
  readGitRefFileUtf8,
  type IssueBodyRevision,
  type IssueRevisionHistory,
} from './allowed-changes';
import {
  LOOK_LOCK_DESIGN_TOKEN_MIGRATION_REL_PATH,
  LOOK_LOCK_DESIGN_TOKENS_REL_PATH,
  type LookLockViewportId,
} from './manifest';

export const LOOK_FINISHED_MESSAGE = 'The look is finished. Undo this change.' as const;

export interface ViewportLayoutGeometry {
  pageWidth: number;
  pageInnerWidth: number;
  lessonColumnOuterWidth: number;
  lessonColumnContentWidth: number;
  tutorWidth: number;
}

export interface StaticDesignSnapshot {
  themeTokens: Record<string, string>;
  lessonSoftColors: Record<string, string>;
  tailwindSteps: Record<string, string>;
  outsideTokenTextSizes: Record<string, number>;
  outsideTokenColors: Record<string, number>;
}

export interface RuntimeDesignSnapshot {
  resolvedSharedClasses: Record<string, Record<string, string>>;
  layoutGeometry: Record<LookLockViewportId, ViewportLayoutGeometry>;
}

export interface DesignTokenSnapshot extends StaticDesignSnapshot, RuntimeDesignSnapshot {
  schemaVersion: 1;
}

export interface DesignTokenComparisonResult {
  ok: boolean;
  skippedInitialBaseline: boolean;
  message: string;
  violations: string[];
}

export interface SharedClassProbeSpec {
  key: string;
  tag: 'button' | 'div' | 'span' | 'input' | 'pre' | 'code' | 'blockquote' | 'a';
  className: string;
  attrs?: Record<string, string>;
  child?: { tag: 'code'; text: string };
  disabled?: boolean;
}

export const SHARED_STYLE_PROPERTIES = [
  'backgroundColor',
  'color',
  'borderTopColor',
  'borderTopWidth',
  'borderTopLeftRadius',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'lineHeight',
  'letterSpacing',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'minHeight',
  'boxShadow',
] as const;

export const SHARED_CLASS_PROBES: readonly SharedClassProbeSpec[] = [
  { key: '.btn-primary', tag: 'button', className: 'btn-primary' },
  { key: '.btn-primary:disabled', tag: 'button', className: 'btn-primary', disabled: true },
  { key: '.btn-secondary', tag: 'button', className: 'btn-secondary' },
  { key: '.btn-secondary:disabled', tag: 'button', className: 'btn-secondary', disabled: true },
  { key: '.btn-lg', tag: 'button', className: 'btn-primary btn-lg' },
  { key: '.btn-quiet', tag: 'button', className: 'btn-quiet' },
  { key: '.panel', tag: 'div', className: 'panel' },
  { key: '.side-panel', tag: 'div', className: 'side-panel' },
  { key: '.lesson-menu', tag: 'div', className: 'lesson-menu' },
  { key: '.account-menu', tag: 'div', className: 'account-menu' },
  { key: '.lesson-menu-item', tag: 'button', className: 'lesson-menu-item' },
  { key: '.source-card', tag: 'div', className: 'source-card' },
  { key: '.tag', tag: 'span', className: 'tag' },
  { key: '.citation-pill', tag: 'button', className: 'citation-pill' },
  { key: '.choice', tag: 'div', className: 'choice' },
  { key: '.choice[data-result="right"]', tag: 'div', className: 'choice', attrs: { 'data-result': 'right' } },
  { key: '.choice[data-result="wrong"]', tag: 'div', className: 'choice', attrs: { 'data-result': 'wrong' } },
  { key: '.choice[data-result="tried"]', tag: 'div', className: 'choice', attrs: { 'data-result': 'tried' } },
  { key: '.choice[data-result="missed"]', tag: 'div', className: 'choice', attrs: { 'data-result': 'missed' } },
  { key: '.field', tag: 'input', className: 'field' },
  { key: '.field[aria-invalid="true"]', tag: 'input', className: 'field', attrs: { 'aria-invalid': 'true' } },
  { key: '.tab', tag: 'button', className: 'tab' },
  { key: '.tab[aria-selected="true"]', tag: 'button', className: 'tab', attrs: { 'aria-selected': 'true' } },
  { key: '.code-block', tag: 'pre', className: 'code-block' },
  { key: '.code-block code', tag: 'pre', className: 'code-block', child: { tag: 'code', text: 'const x = 1;' } },
  { key: '.prose-code', tag: 'code', className: 'prose-code' },
  { key: '.prose-quote', tag: 'blockquote', className: 'prose-quote' },
] as const;

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripTsComments(src: string): string {
  // Remove block comments and full-line // comments without damaging URLs like https://
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[ \t])\/\/[^\n]*/gm, '$1');
}

function sortRecord<T>(obj: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(obj).sort()) {
    out[key] = obj[key];
  }
  return out;
}

/**
 * Extracts all balanced `{ ... }` blocks whose header immediately precedes `{` and matches `headerRe`.
 * Returns both the extracted block interiors and the CSS string with those blocks blanked out.
 */
function extractCssBlocks(
  css: string,
  headerRe: RegExp
): { blocks: string[]; stripped: string } {
  const blocks: string[] = [];
  const ranges: Array<[number, number]> = [];
  const globalRe = new RegExp(headerRe.source, headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`);

  for (const match of css.matchAll(globalRe)) {
    if (match.index === undefined) continue;
    const openBraceIdx = css.indexOf('{', match.index + match[0].length - 1);
    if (openBraceIdx === -1) continue;
    let depth = 0;
    let closeBraceIdx = -1;
    for (let i = openBraceIdx; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          closeBraceIdx = i;
          break;
        }
      }
    }
    if (closeBraceIdx !== -1) {
      blocks.push(css.slice(openBraceIdx + 1, closeBraceIdx));
      ranges.push([match.index, closeBraceIdx + 1]);
    }
  }

  let stripped = css;
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    const [start, end] = ranges[i];
    stripped = stripped.slice(0, start) + stripped.slice(end);
  }
  return { blocks, stripped };
}

function parseCustomProperties(blockBody: string, prefixFilter?: (name: string) => boolean): Record<string, string> {
  const props: Record<string, string> = {};
  const declRe = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g;
  for (const match of blockBody.matchAll(declRe)) {
    const name = match[1].trim();
    const val = match[2].replace(/\s+/g, ' ').trim();
    if (!prefixFilter || prefixFilter(name)) {
      props[name] = val;
    }
  }
  return sortRecord(props);
}

function incrementCount(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function normalizeColorLiteral(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*,\s*/g, ', ')
    .replace(/\s*\/\s*/g, ' / ');
}

const TAILWIND_BUILTIN_TEXT_SIZE_RE =
  /(?<![a-zA-Z0-9_-])(?:[a-z0-9-]+:)*(text-(?:xs|sm|base|lg|xl|[2-9]xl))(?![a-zA-Z0-9_-])/g;

const TAILWIND_ARBITRARY_TEXT_SIZE_RE =
  /(?<![a-zA-Z0-9_-])(?:[a-z0-9-]+:)*(text-\[(?:[0-9.]+(?:px|rem|em|vw|vh|%)|clamp\([^\]\s]+\))\])(?![a-zA-Z0-9_-])/g;

const INLINE_FONT_SIZE_RE = /\bfontSize\s*:\s*(?:['"`]([^'"`]+)['"`]|([0-9.]+))/g;

const TAILWIND_PALETTE_COLOR_RE =
  /(?<![a-zA-Z0-9_-])(?:[a-z0-9-]+:)*((?:bg|text|border|border-[trblxy]|fill|stroke|ring|outline|divide|decoration|accent|caret|from|via|to|shadow|placeholder)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950))(?::?[a-z0-9-]*)?(?:\/(?:[0-9]+|\[[^\]]+\]))?)(?![a-zA-Z0-9_-])/g;

const HEX_COLOR_RE =
  /(?<=[\s'"`:(\[,=])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![a-zA-Z0-9_-])/g;

const FUNC_COLOR_RE =
  /(?<![a-zA-Z0-9-])(?:rgba?|hsla?|oklch|oklab|lab|lch)\([^)]+\)/gi;

function walkUiSourceFiles(rootDir: string): string[] {
  const results: string[] = [];
  const scanDirs = [path.join(rootDir, 'src/app'), path.join(rootDir, 'src/components')];

  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        if (/\.(?:test|spec)\.[a-z]+$/i.test(entry.name)) continue;
        if (/\.(?:tsx?|css)$/i.test(entry.name)) {
          results.push(full);
        }
      }
    }
  };

  for (const d of scanDirs) walk(d);
  return results.sort();
}

function resolveTailwindThemeCssPath(repoRoot: string): string {
  const direct = path.join(repoRoot, 'node_modules/tailwindcss/theme.css');
  if (fs.existsSync(direct)) return direct;
  const fallback = path.join(process.cwd(), 'node_modules/tailwindcss/theme.css');
  if (fs.existsSync(fallback)) return fallback;
  throw new Error('Could not locate node_modules/tailwindcss/theme.css');
}

export function extractStaticDesignSnapshot(repoRoot: string): StaticDesignSnapshot {
  const globalsCssPath = path.join(repoRoot, 'src/app/globals.css');
  const rawGlobals = fs.readFileSync(globalsCssPath, 'utf8');
  const cleanGlobals = stripCssComments(rawGlobals);

  // 1. @theme tokens
  const themeExtracted = extractCssBlocks(cleanGlobals, /@theme\s*\{/);
  const themeTokens = parseCustomProperties(
    themeExtracted.blocks.join('\n'),
    (name) => name.startsWith('--color-') || name.startsWith('--font-') || name.startsWith('--text-')
  );

  // 2. .lesson-page softer colours (exact `.lesson-page {`, NOT `.lesson-page .prose-quote {`)
  const lessonExtracted = extractCssBlocks(themeExtracted.stripped, /(?:^|[\s}])\.lesson-page\s*\{/);
  const lessonSoftColors = parseCustomProperties(
    lessonExtracted.blocks.join('\n'),
    (name) => name.startsWith('--color-')
  );

  // 3. Tailwind built-in spacing, corner radii, and shadows
  const tailwindThemeCss = stripCssComments(
    fs.readFileSync(resolveTailwindThemeCssPath(repoRoot), 'utf8')
  );
  const tailwindSteps = parseCustomProperties(
    tailwindThemeCss,
    (name) =>
      name === '--spacing' ||
      name.startsWith('--radius-') ||
      name.startsWith('--shadow-') ||
      name.startsWith('--inset-shadow-') ||
      name.startsWith('--drop-shadow-') ||
      name.startsWith('--text-shadow-')
  );

  // 4. Outside-token text sizes and colours across src/app and src/components
  const outsideTokenTextSizes: Record<string, number> = {};
  const outsideTokenColors: Record<string, number> = {};

  const files = walkUiSourceFiles(repoRoot);
  for (const filePath of files) {
    const ext = path.extname(filePath).toLowerCase();
    const raw = fs.readFileSync(filePath, 'utf8');

    if (ext === '.css') {
      // For globals.css, exclude @theme and .lesson-page blocks (already locked verbatim above)
      const isGlobals = path.resolve(filePath) === path.resolve(globalsCssPath);
      const cssBody = isGlobals ? lessonExtracted.stripped : stripCssComments(raw);

      // Literal CSS font-size outside var(--text-*)
      for (const m of cssBody.matchAll(/\bfont-size\s*:\s*([^;{}]+);/gi)) {
        const val = m[1].replace(/\s+/g, ' ').trim();
        if (val.startsWith('var(--text-') || val === 'inherit') continue;
        incrementCount(outsideTokenTextSizes, `css:font-size:${val}`);
      }

      // Raw colour literals in CSS outside @theme and .lesson-page
      for (const m of cssBody.matchAll(HEX_COLOR_RE)) {
        incrementCount(outsideTokenColors, normalizeColorLiteral(m[0]));
      }
      for (const m of cssBody.matchAll(FUNC_COLOR_RE)) {
        incrementCount(outsideTokenColors, normalizeColorLiteral(m[0]));
      }
      continue;
    }

    // .ts / .tsx source files
    const code = stripTsComments(raw);

    for (const m of code.matchAll(TAILWIND_BUILTIN_TEXT_SIZE_RE)) {
      incrementCount(outsideTokenTextSizes, m[1]);
    }
    for (const m of code.matchAll(TAILWIND_ARBITRARY_TEXT_SIZE_RE)) {
      incrementCount(outsideTokenTextSizes, m[1]);
    }
    for (const m of code.matchAll(INLINE_FONT_SIZE_RE)) {
      const val = (m[1] ?? m[2] ?? '').trim();
      if (val) {
        incrementCount(outsideTokenTextSizes, `style:fontSize:${val}`);
      }
    }

    for (const m of code.matchAll(TAILWIND_PALETTE_COLOR_RE)) {
      incrementCount(outsideTokenColors, m[1]);
    }
    for (const m of code.matchAll(HEX_COLOR_RE)) {
      incrementCount(outsideTokenColors, normalizeColorLiteral(m[0]));
    }
    for (const m of code.matchAll(FUNC_COLOR_RE)) {
      incrementCount(outsideTokenColors, normalizeColorLiteral(m[0]));
    }
  }

  return {
    themeTokens: sortRecord(themeTokens),
    lessonSoftColors: sortRecord(lessonSoftColors),
    tailwindSteps: sortRecord(tailwindSteps),
    outsideTokenTextSizes: sortRecord(outsideTokenTextSizes),
    outsideTokenColors: sortRecord(outsideTokenColors),
  };
}

function compareExactRecord(
  sectionLabel: string,
  baseline: Record<string, string>,
  current: Record<string, string>,
  violations: string[],
  disallowAdditions = true
): void {
  for (const [key, expectedVal] of Object.entries(baseline)) {
    if (!(key in current)) {
      violations.push(`${sectionLabel}: "${key}" was removed (was "${expectedVal}").`);
    } else if (current[key] !== expectedVal) {
      violations.push(
        `${sectionLabel}: "${key}" changed from "${expectedVal}" to "${current[key]}".`
      );
    }
  }
  if (disallowAdditions) {
    for (const [key, actualVal] of Object.entries(current)) {
      if (!(key in baseline)) {
        violations.push(`${sectionLabel}: new entry "${key}" ("${actualVal}") is not in the saved copy.`);
      }
    }
  }
}

function compareOutsideTokenCounts(
  sectionLabel: string,
  baseline: Record<string, number>,
  current: Record<string, number>,
  violations: string[]
): void {
  for (const [token, currentCount] of Object.entries(current)) {
    if (currentCount <= 0) continue;
    const baseCount = baseline[token];
    if (baseCount === undefined) {
      violations.push(
        `${sectionLabel}: "${token}" (${currentCount}×) is not in the saved copy.`
      );
    } else if (currentCount > baseCount) {
      violations.push(
        `${sectionLabel}: "${token}" is used more often (was ${baseCount}, now ${currentCount}).`
      );
    }
    // Fewer uses (currentCount < baseCount) or removal (0 uses) are explicitly allowed.
  }
}

export function compareDesignTokenSnapshots(
  baseline: DesignTokenSnapshot,
  current: DesignTokenSnapshot
): DesignTokenComparisonResult {
  const violations: string[] = [];

  compareExactRecord('Design token (@theme)', baseline.themeTokens, current.themeTokens, violations, true);
  compareExactRecord('Lesson soft colour (.lesson-page)', baseline.lessonSoftColors, current.lessonSoftColors, violations, true);
  compareExactRecord('Tailwind step', baseline.tailwindSteps, current.tailwindSteps, violations, false);

  // Resolved shared classes
  for (const [classKey, baseProps] of Object.entries(baseline.resolvedSharedClasses)) {
    const curProps = current.resolvedSharedClasses[classKey];
    if (!curProps) {
      violations.push(`Shared class "${classKey}" was removed.`);
      continue;
    }
    compareExactRecord(`Shared class ${classKey}`, baseProps, curProps, violations, false);
  }

  // Layout geometry at both laptop sizes
  for (const [viewport, baseGeom] of Object.entries(baseline.layoutGeometry)) {
    const curGeom = current.layoutGeometry[viewport as LookLockViewportId];
    if (!curGeom) {
      violations.push(`Layout geometry for viewport "${viewport}" was removed.`);
      continue;
    }
    for (const metric of [
      'pageWidth',
      'pageInnerWidth',
      'lessonColumnOuterWidth',
      'lessonColumnContentWidth',
      'tutorWidth',
    ] as const) {
      if (curGeom[metric] !== baseGeom[metric]) {
        violations.push(
          `Layout geometry (${viewport}) ${metric} changed from ${baseGeom[metric]}px to ${curGeom[metric]}px.`
        );
      }
    }
  }

  compareOutsideTokenCounts(
    'Outside-token text size',
    baseline.outsideTokenTextSizes,
    current.outsideTokenTextSizes,
    violations
  );
  compareOutsideTokenCounts(
    'Outside-token colour',
    baseline.outsideTokenColors,
    current.outsideTokenColors,
    violations
  );

  if (violations.length === 0) {
    return {
      ok: true,
      skippedInitialBaseline: false,
      message: 'Design tokens, shared classes, layout widths, and outside-token counts match the saved copy.',
      violations: [],
    };
  }

  return {
    ok: false,
    skippedInitialBaseline: false,
    message: `${LOOK_FINISHED_MESSAGE}\n${violations.map((v) => `  - ${v}`).join('\n')}`,
    violations,
  };
}

/**
 * Loads the saved design-token copy from `baseRef` (on PRs) so editing the saved copy
 * in the same PR cannot bypass the lock. If `baseRef` is null (local check), reads the
 * working tree baseline file. If `baseRef` has no saved copy yet (initial #141 PR), passes cleanly.
 */
export function checkDesignTokensAgainstBase(params: {
  repoRoot: string;
  baseRef: string | null;
  currentRuntime: RuntimeDesignSnapshot;
}): DesignTokenComparisonResult {
  const { repoRoot, baseRef, currentRuntime } = params;
  const staticCurrent = extractStaticDesignSnapshot(repoRoot);
  const current: DesignTokenSnapshot = {
    schemaVersion: 1,
    ...staticCurrent,
    ...currentRuntime,
  };

  let baselineRaw: string | null;
  if (baseRef) {
    baselineRaw = readGitRefFileUtf8(repoRoot, baseRef, LOOK_LOCK_DESIGN_TOKENS_REL_PATH);
    if (baselineRaw === null) {
      return {
        ok: true,
        skippedInitialBaseline: true,
        message: `Base branch "${baseRef}" has no saved design token copy yet; skipping base comparison.`,
        violations: [],
      };
    }
  } else {
    const localPath = path.join(repoRoot, LOOK_LOCK_DESIGN_TOKENS_REL_PATH);
    if (!fs.existsSync(localPath)) {
      return {
        ok: false,
        skippedInitialBaseline: false,
        message: `${LOOK_FINISHED_MESSAGE}\n  - Missing ${LOOK_LOCK_DESIGN_TOKENS_REL_PATH}. Run \`pnpm look:update\` to create the initial saved copy.`,
        violations: [`Missing ${LOOK_LOCK_DESIGN_TOKENS_REL_PATH}`],
      };
    }
    baselineRaw = fs.readFileSync(localPath, 'utf8');
  }

  const baseline = JSON.parse(baselineRaw) as DesignTokenSnapshot;
  return compareDesignTokenSnapshots(baseline, current);
}

export interface DesignTokenMigrationSpec {
  schemaVersion: 1;
  issueNumber: number;
  fromBaseSha: string;
}

const TOKEN_MIGRATION_HEADING_RE = /^(#{1,6})\s+Design token migration\s*$/im;

export function extractDesignTokenMigrationShasFromIssueBody(body: string): Set<string> {
  const found = new Set<string>();
  const headingMatch = TOKEN_MIGRATION_HEADING_RE.exec(body);
  if (!headingMatch || headingMatch.index === undefined) return found;
  const level = headingMatch[1].length;
  const remainder = body.slice(headingMatch.index + headingMatch[0].length);
  const nextHeadingRe = new RegExp(`^#{1,${level}}\\s+`, 'm');
  const nextMatch = nextHeadingRe.exec(remainder);
  const section =
    nextMatch && nextMatch.index !== undefined ? remainder.slice(0, nextMatch.index) : remainder;
  for (const m of section.toLowerCase().matchAll(/\b([0-9a-f]{40})\b/g)) {
    if (m[1]) found.add(m[1]);
  }
  return found;
}

function resolveRevisionAtOrBeforeMs(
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
  let latest: IssueBodyRevision | null = null;
  for (const item of sorted) {
    if (item.ms <= cutoffMs) latest = item.rev;
    else break;
  }
  return latest;
}

function resolveCommitSha(repoRoot: string, gitRef: string): string {
  assertGitRefReadable(repoRoot, gitRef);
  const resolvedRoot = path.resolve(repoRoot);
  return execFileSync(
    'git',
    ['-c', `safe.directory=${resolvedRoot}`, 'rev-parse', `${gitRef}^{commit}`],
    { cwd: resolvedRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  )
    .trim()
    .toLowerCase();
}

export function readDesignTokenMigrationSpec(repoRoot: string): DesignTokenMigrationSpec | null {
  const migrationPath = path.join(repoRoot, LOOK_LOCK_DESIGN_TOKEN_MIGRATION_REL_PATH);
  if (!fs.existsSync(migrationPath)) return null;
  const parsed = JSON.parse(fs.readFileSync(migrationPath, 'utf8')) as Partial<DesignTokenMigrationSpec>;
  if (
    parsed.schemaVersion !== 1 ||
    typeof parsed.issueNumber !== 'number' ||
    !Number.isInteger(parsed.issueNumber) ||
    parsed.issueNumber <= 0 ||
    typeof parsed.fromBaseSha !== 'string' ||
    !/^[0-9a-f]{40}$/i.test(parsed.fromBaseSha)
  ) {
    throw new Error(`Invalid ${LOOK_LOCK_DESIGN_TOKEN_MIGRATION_REL_PATH}`);
  }
  return {
    schemaVersion: 1,
    issueNumber: parsed.issueNumber,
    fromBaseSha: parsed.fromBaseSha.toLowerCase(),
  };
}

/**
 * PR-aware design token check that supports an explicit, pre-commit GitHub-issue-verified
 * token migration tied strictly to `baseRef`'s exact 40-char commit SHA.
 *
 * - Without a matching `fromBaseSha` migration file, runs the exact standard `baseRef` lock.
 * - Even during an authorized token migration, `layoutGeometry` remains strictly locked against
 *   `baseRef` and all tokens/classes/counts must match HEAD's `design-tokens.baseline.json`.
 * - Automatically becomes inert for all future PRs once merged to `main` (since `baseRef` advances).
 */
export async function checkDesignTokensForPr(params: {
  repoRoot: string;
  baseRef: string | null;
  currentRuntime: RuntimeDesignSnapshot;
  prFirstCommitAt: string | null;
  fetchIssueHistory?: (issueNumber: number) => Promise<IssueRevisionHistory | null>;
}): Promise<DesignTokenComparisonResult> {
  const { repoRoot, baseRef, currentRuntime, prFirstCommitAt, fetchIssueHistory } = params;
  if (!baseRef) {
    return checkDesignTokensAgainstBase({ repoRoot, baseRef: null, currentRuntime });
  }

  const baseRaw = readGitRefFileUtf8(repoRoot, baseRef, LOOK_LOCK_DESIGN_TOKENS_REL_PATH);
  if (baseRaw === null) {
    return {
      ok: true,
      skippedInitialBaseline: true,
      message: `Base branch "${baseRef}" has no saved design token copy yet; skipping base comparison.`,
      violations: [],
    };
  }

  const migration = readDesignTokenMigrationSpec(repoRoot);
  const baseSha = resolveCommitSha(repoRoot, baseRef);
  if (!migration || migration.fromBaseSha !== baseSha) {
    return checkDesignTokensAgainstBase({ repoRoot, baseRef, currentRuntime });
  }

  const violations: string[] = [];
  const prFirstCommitMs = prFirstCommitAt ? Date.parse(prFirstCommitAt) : Number.NaN;
  if (!fetchIssueHistory) {
    violations.push(
      `Design token migration #${migration.issueNumber} requires GitHub issue verification.`
    );
  } else if (!Number.isFinite(prFirstCommitMs)) {
    violations.push(
      `Could not determine PR first commit timestamp to verify design token migration #${migration.issueNumber}.`
    );
  } else {
    const issue = await fetchIssueHistory(migration.issueNumber);
    if (!issue) {
      violations.push(`Design token migration issue #${migration.issueNumber} could not be fetched.`);
    } else {
      const currentShas = extractDesignTokenMigrationShasFromIssueBody(issue.body);
      const revAtFirst = resolveRevisionAtOrBeforeMs(issue, prFirstCommitMs);
      const shasAtFirst = revAtFirst
        ? extractDesignTokenMigrationShasFromIssueBody(revAtFirst.body)
        : new Set<string>();
      if (!currentShas.has(baseSha)) {
        violations.push(
          `Issue #${migration.issueNumber} does not name "${baseSha}" under "## Design token migration".`
        );
      } else if (!revAtFirst || !shasAtFirst.has(baseSha)) {
        violations.push(
          `Design token migration for "${baseSha}" was added to issue #${migration.issueNumber} after the PR's first commit (${prFirstCommitAt}).`
        );
      }
    }
  }

  // Layout geometry remains strictly locked against baseRef even during a palette migration.
  const baseSnap = JSON.parse(baseRaw) as DesignTokenSnapshot;
  for (const [viewport, baseGeom] of Object.entries(baseSnap.layoutGeometry)) {
    const curGeom = currentRuntime.layoutGeometry[viewport as LookLockViewportId];
    if (!curGeom) {
      violations.push(`Layout geometry for viewport "${viewport}" was removed.`);
      continue;
    }
    for (const metric of [
      'pageWidth',
      'pageInnerWidth',
      'lessonColumnOuterWidth',
      'lessonColumnContentWidth',
      'tutorWidth',
    ] as const) {
      if (curGeom[metric] !== baseGeom[metric]) {
        violations.push(
          `Layout geometry (${viewport}) ${metric} changed from ${baseGeom[metric]}px to ${curGeom[metric]}px.`
        );
      }
    }
  }

  // All migrated tokens, shared classes, and outside-token counts must match HEAD baseline exactly.
  const headCheck = checkDesignTokensAgainstBase({ repoRoot, baseRef: null, currentRuntime });
  if (!headCheck.ok) {
    violations.push(...headCheck.violations);
  }

  if (violations.length > 0) {
    return {
      ok: false,
      skippedInitialBaseline: false,
      message: `${LOOK_FINISHED_MESSAGE}\n${violations.map((v) => `  - ${v}`).join('\n')}`,
      violations,
    };
  }

  return {
    ok: true,
    skippedInitialBaseline: false,
    message: `Authorized design-token migration (issue #${migration.issueNumber} from ${baseSha.slice(0, 8)}) verified; layout widths locked and HEAD baseline matches.`,
    violations: [],
  };
}
