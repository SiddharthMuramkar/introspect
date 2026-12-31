import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.join(REPO_ROOT, 'src');

/**
 * Sole application source files permitted to query `active_release` directly (#206):
 * - `src/lib/content/exam-visibility.ts` (the sole request-path reader)
 * - `src/lib/content/release-cli.ts` (release CLI lifecycle tooling)
 *
 * Test fixture seed helpers (`tests/**`) and offline eval/verification scripts
 * (`scripts/question-on-screen/run.ts`, `scripts/beginner/collect.ts`,
 * `scripts/look-lock-verify.ts`) are intentionally outside the scanned application
 * surface; `scripts/drift-monitor.ts` IS scanned alongside all of `src/`.
 */
const ALLOWED_ACTIVE_RELEASE_FILES = new Set<string>([
  'src/lib/content/exam-visibility.ts',
  'src/lib/content/release-cli.ts',
]);

const EXTRA_APPLICATION_FILES = ['scripts/drift-monitor.ts'] as const;

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] as const;

/**
 * Matches SQL table/column references against `active_release` inside runtime string
 * or template literals while ignoring prose comments (AST comments are never visited).
 */
const ACTIVE_RELEASE_SQL_PATTERNS = [
  /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|ONLY|TRUNCATE|REFERENCES)\s+(?:public\.)?"?active_release"?\b/i,
  /\b(?:public\.)?"?active_release"?\s*\.\s*[a-z_][a-z0-9_]*\b/i,
  /\bto_regclass\s*\(\s*['"](?:public\.)?active_release['"]\s*\)/i,
] as const;

function toPosixRel(absPath: string): string {
  return path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
}

function getScriptKind(filePath: string): ts.ScriptKind {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (
      entry.isFile() &&
      SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext)) &&
      !entry.name.endsWith('.d.ts')
    ) {
      results.push(toPosixRel(full));
    }
  }
  return results.sort();
}

function extractStaticStringValue(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      text += '${...}' + span.literal.text;
    }
    return text;
  }
  if (ts.isParenthesizedExpression(node)) {
    return extractStaticStringValue(node.expression);
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = extractStaticStringValue(node.left);
    const right = extractStaticStringValue(node.right);
    if (left !== null && right !== null) {
      return left + right;
    }
  }
  return null;
}

function matchesActiveReleaseSql(text: string): boolean {
  return ACTIVE_RELEASE_SQL_PATTERNS.some((pattern) => pattern.test(text));
}

export interface ActiveReleaseViolation {
  readonly file: string;
  readonly line: number;
  readonly snippet: string;
}

const APPLICATION_DISK_FILES: readonly string[] = Array.from(
  new Set([
    ...walkSourceFiles(SRC_ROOT),
    ...EXTRA_APPLICATION_FILES.filter((rel) => fs.existsSync(path.join(REPO_ROOT, rel))),
  ])
).sort();

function scanSourceForActiveReleaseSql(relPath: string, content: string): ActiveReleaseViolation[] {
  const sf = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relPath)
  );
  const violations: ActiveReleaseViolation[] = [];
  const reportedLines = new Set<number>();

  const recordIfMatch = (node: ts.Node, text: string) => {
    if (!matchesActiveReleaseSql(text)) return;
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    const oneBasedLine = line + 1;
    if (reportedLines.has(oneBasedLine)) return;
    reportedLines.add(oneBasedLine);
    const collapsed = text.replace(/\s+/g, ' ').trim();
    const snippet = collapsed.length > 140 ? `${collapsed.slice(0, 137)}...` : collapsed;
    violations.push({ file: relPath, line: oneBasedLine, snippet });
  };

  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      const value = extractStaticStringValue(node);
      if (value !== null) {
        recordIfMatch(node, value);
      }
      if (ts.isTemplateExpression(node)) {
        for (const span of node.templateSpans) {
          visit(span.expression);
        }
      }
      return;
    }

    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const combined = extractStaticStringValue(node);
      if (combined !== null) {
        recordIfMatch(node, combined);
        return;
      }
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);
  return violations;
}

function analyzeActiveReleaseAccess(options?: {
  virtualFiles?: Readonly<Record<string, string>>;
}): {
  readonly scannedFiles: readonly string[];
  readonly violations: readonly ActiveReleaseViolation[];
} {
  const virtualFiles = options?.virtualFiles ?? {};
  const allFiles = Array.from(
    new Set([...APPLICATION_DISK_FILES, ...Object.keys(virtualFiles)])
  ).sort();

  const violations: ActiveReleaseViolation[] = [];
  for (const relPath of allFiles) {
    if (ALLOWED_ACTIVE_RELEASE_FILES.has(relPath)) {
      continue;
    }
    const content = Object.prototype.hasOwnProperty.call(virtualFiles, relPath)
      ? virtualFiles[relPath]
      : fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
    violations.push(...scanSourceForActiveReleaseSql(relPath, content));
  }

  return {
    scannedFiles: allFiles,
    violations,
  };
}

function formatViolations(violations: readonly ActiveReleaseViolation[]): string {
  return violations
    .map(
      (v) =>
        `Forbidden direct active_release SQL in ${v.file}:${v.line} — route through src/lib/content/exam-visibility.ts instead:\n  ${v.snippet}`
    )
    .join('\n\n');
}

describe('Single active_release reader guard (#206)', () => {
  it('ensures no application file outside exam-visibility.ts and release-cli.ts queries active_release', () => {
    const analysis = analyzeActiveReleaseAccess();
    expect(analysis.scannedFiles.length).toBeGreaterThan(0);
    expect(analysis.scannedFiles).toContain('scripts/drift-monitor.ts');
    expect(analysis.violations, formatViolations(analysis.violations)).toEqual([]);
  });

  it('fails with file and line when an application file queries active_release via SELECT, JOIN, UPDATE, or concatenated SQL', () => {
    const analysis = analyzeActiveReleaseAccess({
      virtualFiles: {
        'src/lib/assessments/__test_direct_reader.ts': [
          '// Comments mentioning active_release must not trigger a violation.',
          'export async function bad(db: { query: (sql: string) => Promise<unknown> }) {',
          '  await db.query(`SELECT content_release_id FROM active_release WHERE singleton_id = 1`);',
          '  await db.query(`SELECT a.id FROM attempts a LEFT JOIN public.active_release ar ON ar.singleton_id = 1`);',
          '  await db.query("SELECT * FROM " + "active_release WHERE exam_id = $1");',
          '}',
        ].join('\n'),
        'scripts/drift-monitor.ts': [
          'export const leakedSql = `SELECT content_release_id FROM active_release LIMIT 1`;',
        ].join('\n'),
        'src/lib/content/exam-visibility.ts': [
          'export const allowedSql = `SELECT content_release_id FROM active_release`;',
        ].join('\n'),
        'src/lib/content/release-cli.ts': [
          'export const allowedCliSql = `UPDATE active_release SET live_since = now()`;',
        ].join('\n'),
      },
    });

    expect(analysis.violations).toEqual([
      {
        file: 'scripts/drift-monitor.ts',
        line: 1,
        snippet: 'SELECT content_release_id FROM active_release LIMIT 1',
      },
      {
        file: 'src/lib/assessments/__test_direct_reader.ts',
        line: 3,
        snippet: 'SELECT content_release_id FROM active_release WHERE singleton_id = 1',
      },
      {
        file: 'src/lib/assessments/__test_direct_reader.ts',
        line: 4,
        snippet: 'SELECT a.id FROM attempts a LEFT JOIN public.active_release ar ON ar.singleton_id = 1',
      },
      {
        file: 'src/lib/assessments/__test_direct_reader.ts',
        line: 5,
        snippet: 'SELECT * FROM active_release WHERE exam_id = $1',
      },
    ]);
  });

  it('ignores comments and non-SQL prose referencing active_release', () => {
    const analysis = analyzeActiveReleaseAccess({
      virtualFiles: {
        'src/lib/content/__test_comment_only.ts': [
          '// Route active_release lookups through exam-visibility.ts.',
          '/* SELECT content_release_id FROM active_release */',
          'export const docsNote = "See active_release documentation for lifecycle details.";',
        ].join('\n'),
      },
    });
    expect(analysis.violations).toEqual([]);
  });

  it('executes scripts/drift-monitor.ts cleanly under tsx without Next.js server-only errors', () => {
    const tsxBin = path.join(REPO_ROOT, 'node_modules/.bin/tsx');
    const result = spawnSync(tsxBin, ['scripts/drift-monitor.ts', '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development' },
    });

    const combinedOutput = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    expect(combinedOutput).toContain('Usage: tsx scripts/drift-monitor.ts');
    expect(combinedOutput).not.toMatch(/server-only/i);
  });
});
