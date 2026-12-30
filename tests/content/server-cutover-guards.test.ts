import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.join(REPO_ROOT, 'src');

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] as const;

const BLUEPRINT_MODULE_PATH = 'src/lib/course/blueprint.ts';
const LEARNER_COPY_MODULE_PATH = 'src/lib/course/learner-copy.ts';

/**
 * Narrowed allowlist of `src/` files permitted to import `src/lib/course/blueprint.ts`
 * until #223 and #224 pass server props (#213).
 * Outside `src/`, `tests/helpers/learner-copy-scanner.ts` and existing tests may also read it.
 */
const ALLOWED_BLUEPRINT_IMPORTERS = new Set<string>([
  'src/components/landing/LandingPage.tsx',
  'src/components/course/CourseOverviewView.tsx',
]);

/**
 * Narrowed allowlist of `src/` files permitted to reference `EXAM_DOMAIN_PLAIN_LINES`
 * or `getExamDomainPlainLine` until #224 and #225 switch to DTO fields (#213).
 */
const ALLOWED_LEGACY_PLAIN_LINE_FILES = new Set<string>([
  LEARNER_COPY_MODULE_PATH,
  BLUEPRINT_MODULE_PATH,
  'src/components/mocks/MockExamsIndexView.tsx',
  'src/components/results/MockExamResultsView.tsx',
]);

const LEGACY_PLAIN_LINE_IDENTIFIERS = new Set<string>([
  'EXAM_DOMAIN_PLAIN_LINES',
  'getExamDomainPlainLine',
]);

const DELETED_BLUEPRINT_IDENTIFIERS = new Set<string>([
  'CANONICAL_MOCK_EXAMS',
  'CanonicalMockExamBlueprint',
]);

const FIRST_COURSE_ORDER_RE =
  /\b(?:FROM|JOIN)\s+(?:public\.)?"?courses"?\b[\s\S]*?\bORDER\s+BY\b[\s\S]*?\bcourse_id\b/i;

export interface ServerCutoverViolation {
  readonly kind:
    | 'forbidden_blueprint_import'
    | 'forbidden_deleted_blueprint_symbol'
    | 'forbidden_legacy_plain_line'
    | 'exam_free_outline_call'
    | 'exam_free_scoped_reader_call'
    | 'first_course_order_query'
    | 'silent_a1_archetype_fallback';
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly snippet: string;
}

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

function resolveModuleSpecifierToRepoRel(
  importerRelPath: string,
  specifier: string
): string | null {
  const cleaned = specifier.trim();
  if (!cleaned) return null;

  let candidateWithoutExt: string;
  if (cleaned.startsWith('@/')) {
    candidateWithoutExt = `src/${cleaned.slice(2)}`;
  } else if (cleaned.startsWith('./') || cleaned.startsWith('../')) {
    const importerDir = path.posix.dirname(importerRelPath);
    candidateWithoutExt = path.posix.normalize(path.posix.join(importerDir, cleaned));
  } else {
    return null;
  }

  // Strip known extension if explicitly provided
  const stripped = candidateWithoutExt.replace(/\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/i, '');
  return `${stripped}.ts`;
}

function isBlueprintSpecifier(importerRelPath: string, specifier: string): boolean {
  return resolveModuleSpecifierToRepoRel(importerRelPath, specifier) === BLUEPRINT_MODULE_PATH;
}

function isNullishOrEmptyExpression(expr: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(expr)) {
    return isNullishOrEmptyExpression(expr.expression);
  }
  if (expr.kind === ts.SyntaxKind.NullKeyword) {
    return true;
  }
  if (ts.isIdentifier(expr) && expr.text === 'undefined') {
    return true;
  }
  if (ts.isVoidExpression(expr)) {
    return true;
  }
  if (
    (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) &&
    expr.text.trim().length === 0
  ) {
    return true;
  }
  return false;
}

function isA1StringLiteral(expr: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(expr)) {
    return isA1StringLiteral(expr.expression);
  }
  return (
    (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) &&
    expr.text === 'A1'
  );
}

function hasExplicitNonNullObjectProp(
  expr: ts.Expression | undefined,
  propName: string
): boolean {
  if (!expr) return false;
  const unwrapped = ts.isParenthesizedExpression(expr) ? expr.expression : expr;
  if (!ts.isObjectLiteralExpression(unwrapped)) {
    // Non-literal options variable/helper cannot be verified statically; conservatively treat as missing only when omitted/nullish
    return !isNullishOrEmptyExpression(unwrapped);
  }
  for (const prop of unwrapped.properties) {
    if (ts.isPropertyAssignment(prop)) {
      const name = ts.isIdentifier(prop.name)
        ? prop.name.text
        : ts.isStringLiteral(prop.name)
          ? prop.name.text
          : null;
      if (name === propName) {
        return !isNullishOrEmptyExpression(prop.initializer);
      }
    } else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === propName) {
      return true;
    }
  }
  return false;
}

const SRC_DISK_FILES: readonly string[] = walkSourceFiles(SRC_ROOT);

function scanFileForServerCutoverViolations(
  relPath: string,
  content: string
): ServerCutoverViolation[] {
  const sf = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relPath)
  );
  const violations: ServerCutoverViolation[] = [];

  const record = (
    kind: ServerCutoverViolation['kind'],
    node: ts.Node,
    message: string
  ) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    const snippet = node.getText(sf).replace(/\s+/g, ' ').trim();
    violations.push({
      kind,
      file: relPath,
      line: line + 1,
      message,
      snippet: snippet.length > 140 ? `${snippet.slice(0, 137)}...` : snippet,
    });
  };

  const checkSpecifier = (specifierNode: ts.Node, specifier: string, statementNode: ts.Node) => {
    if (isBlueprintSpecifier(relPath, specifier) && !ALLOWED_BLUEPRINT_IMPORTERS.has(relPath)) {
      record(
        'forbidden_blueprint_import',
        statementNode,
        `Forbidden import of ${BLUEPRINT_MODULE_PATH} from ${relPath} — only LandingPage and CourseOverviewView may read the UI-only blueprint in src/.`
      );
    }
  };

  const visit = (node: ts.Node) => {
    // 1. Static import / export-from declarations
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      checkSpecifier(node.moduleSpecifier, node.moduleSpecifier.text, node);
    }

    // 2. Dynamic import() and require() + exam-free getCourseOutline() calls
    if (ts.isCallExpression(node)) {
      if (
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
        node.arguments.length >= 1
      ) {
        const argValue = extractStaticStringValue(node.arguments[0]);
        if (argValue !== null) {
          checkSpecifier(node.arguments[0], argValue, node);
        }
      }

      const calleeName = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : null;

      if (calleeName === 'getCourseOutline') {
        const thirdArg = node.arguments[2];
        if (node.arguments.length < 3 || !thirdArg || isNullishOrEmptyExpression(thirdArg)) {
          record(
            'exam_free_outline_call',
            node,
            `Exam-free getCourseOutline() call in ${relPath} — app source must pass an explicit non-null examCode as the 3rd argument.`
          );
        }
      }

      if (calleeName === 'getOpenReviewFlagsForLearner') {
        const fourthArg = node.arguments[3];
        if (node.arguments.length < 4 || !fourthArg || isNullishOrEmptyExpression(fourthArg)) {
          record(
            'exam_free_scoped_reader_call',
            node,
            `Exam-free getOpenReviewFlagsForLearner() call in ${relPath} — app source must pass an explicit non-null examId.`
          );
        }
      }

      if (
        calleeName === 'getLearnerMockResultsByForm' ||
        calleeName === 'getActiveFixRoundForLearner'
      ) {
        const thirdArg = node.arguments[2];
        if (node.arguments.length < 3 || !thirdArg || isNullishOrEmptyExpression(thirdArg)) {
          record(
            'exam_free_scoped_reader_call',
            node,
            `Exam-free ${calleeName}() call in ${relPath} — app source must pass an explicit non-null examId.`
          );
        }
      }

      if (calleeName === 'getSuggestedNextMockForLearner') {
        if (!hasExplicitNonNullObjectProp(node.arguments[3], 'examId')) {
          record(
            'exam_free_scoped_reader_call',
            node,
            `Exam-free getSuggestedNextMockForLearner() call in ${relPath} — app source must pass options.examId.`
          );
        }
      }

      if (
        calleeName === 'getOrCreateDailyRecallSession' ||
        calleeName === 'getCourseHomeRecallSummary'
      ) {
        if (!hasExplicitNonNullObjectProp(node.arguments[0], 'examId')) {
          record(
            'exam_free_scoped_reader_call',
            node,
            `Exam-free ${calleeName}() call in ${relPath} — app source must pass params.examId.`
          );
        }
      }
    }

    // 3. Deleted CANONICAL_MOCK_EXAMS & narrowed legacy plain-line helpers
    if (ts.isIdentifier(node)) {
      if (DELETED_BLUEPRINT_IDENTIFIERS.has(node.text)) {
        record(
          'forbidden_deleted_blueprint_symbol',
          node,
          `Forbidden reference to deleted blueprint symbol "${node.text}" in ${relPath} — read plannedMocks from the server exam contract instead.`
        );
      }

      if (
        LEGACY_PLAIN_LINE_IDENTIFIERS.has(node.text) &&
        !ALLOWED_LEGACY_PLAIN_LINE_FILES.has(relPath)
      ) {
        record(
          'forbidden_legacy_plain_line',
          node,
          `Forbidden use of "${node.text}" in ${relPath} — allowed only in learner-copy.ts, blueprint.ts, MockExamsIndexView, and MockExamResultsView.`
        );
      }
    }

    // 4. Alphabetical first-course SQL queries against `courses`
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      const value = extractStaticStringValue(node);
      if (value !== null && FIRST_COURSE_ORDER_RE.test(value)) {
        record(
          'first_course_order_query',
          node,
          `Forbidden alphabetical first-course query (ORDER BY course_id) against courses in ${relPath}.`
        );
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
      if (combined !== null && FIRST_COURSE_ORDER_RE.test(combined)) {
        record(
          'first_course_order_query',
          node,
          `Forbidden alphabetical first-course query (ORDER BY course_id) against courses in ${relPath}.`
        );
        return;
      }
    }

    // 5. Silent 'A1' scenario archetype fallback (`x.scenario_archetype ?? 'A1'` or `|| 'A1'`)
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
      isA1StringLiteral(node.right) &&
      /archetype/i.test(node.left.getText(sf))
    ) {
      record(
        'silent_a1_archetype_fallback',
        node,
        `Forbidden silent 'A1' archetype fallback in ${relPath} — require a real scenario archetype whenever scenario_id is present.`
      );
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);
  return violations;
}

function analyzeServerCutoverGuards(options?: {
  virtualFiles?: Readonly<Record<string, string>>;
}): {
  readonly scannedFiles: readonly string[];
  readonly violations: readonly ServerCutoverViolation[];
} {
  const virtualFiles = options?.virtualFiles ?? {};
  const allFiles = Array.from(
    new Set([...SRC_DISK_FILES, ...Object.keys(virtualFiles)])
  ).sort();

  const readContent = (relPath: string): string =>
    Object.prototype.hasOwnProperty.call(virtualFiles, relPath)
      ? virtualFiles[relPath]
      : fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');

  const violations: ServerCutoverViolation[] = [];
  for (const relPath of allFiles) {
    violations.push(...scanFileForServerCutoverViolations(relPath, readContent(relPath)));
  }

  return { scannedFiles: allFiles, violations };
}

describe('Server contract cutover static guards (#213)', () => {
  it('enforces blueprint, legacy plain-line, exam-required outline, first-course SQL, and archetype invariants across all app source (src/)', () => {
    const analysis = analyzeServerCutoverGuards();
    expect(analysis.scannedFiles.length).toBeGreaterThan(100);
    expect(analysis.violations).toEqual([]);

    // Confirm narrowed blueprint module stays present for LandingPage, CourseOverviewView,
    // and learner-copy scanner, with CANONICAL_MOCK_EXAMS permanently removed.
    const blueprintSource = fs.readFileSync(path.join(REPO_ROOT, BLUEPRINT_MODULE_PATH), 'utf8');
    expect(blueprintSource).not.toContain('CANONICAL_MOCK_EXAMS');
    expect(blueprintSource).not.toContain('CanonicalMockExamBlueprint');

    // Confirm existing learner-copy scanner continues covering the narrowed blueprint module.
    const scannerSource = fs.readFileSync(
      path.join(REPO_ROOT, 'tests/helpers/learner-copy-scanner.ts'),
      'utf8'
    );
    expect(scannerSource).toContain('src/lib/course/blueprint.ts');

    // Confirm getCourseOutline preserves optional examId signature for legacy test compatibility.
    const projectionsSource = fs.readFileSync(
      path.join(REPO_ROOT, 'src/lib/content/projections.ts'),
      'utf8'
    );
    expect(projectionsSource).toMatch(
      /export\s+async\s+function\s+getCourseOutline\s*\(\s*db:\s*DbQueryable,\s*releaseId\?:\s*string,\s*examId\?:/
    );
  });

  it('catches forbidden blueprint imports (static, relative, dynamic import, require) outside LandingPage and CourseOverviewView', () => {
    const analysis = analyzeServerCutoverGuards({
      virtualFiles: {
        'src/lib/course/rogue-service.ts': `
          import { CANONICAL_EXAM_DOMAINS } from './blueprint';
          export const count = CANONICAL_EXAM_DOMAINS.length;
        `,
        'src/app/rogue/page.tsx': `
          import { CANONICAL_EXAM_TOPICS } from '@/lib/course/blueprint';
          export const x = CANONICAL_EXAM_TOPICS;
        `,
        'src/lib/mocks/rogue-dynamic.ts': `
          export async function load() {
            return import('@/lib/course/blueprint');
          }
        `,
        'src/lib/debrief/rogue-require.ts': `
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          export const bp = require('../course/blueprint');
        `,
      },
    });

    const blueprintViolations = analysis.violations.filter(
      (v) => v.kind === 'forbidden_blueprint_import'
    );
    expect(blueprintViolations.map((v) => v.file).sort()).toEqual([
      'src/app/rogue/page.tsx',
      'src/lib/course/rogue-service.ts',
      'src/lib/debrief/rogue-require.ts',
      'src/lib/mocks/rogue-dynamic.ts',
    ]);
  });

  it('catches forbidden legacy plain-line helper usage and deleted CANONICAL_MOCK_EXAMS references', () => {
    const analysis = analyzeServerCutoverGuards({
      virtualFiles: {
        'src/lib/course/rogue-plain.ts': `
          import { getExamDomainPlainLine, EXAM_DOMAIN_PLAIN_LINES } from './learner-copy';
          export const label = getExamDomainPlainLine('d1') ?? EXAM_DOMAIN_PLAIN_LINES.d1;
        `,
        'src/lib/mocks/rogue-mock-list.ts': `
          export const slots = CANONICAL_MOCK_EXAMS;
        `,
      },
    });

    expect(
      analysis.violations.some(
        (v) =>
          v.kind === 'forbidden_legacy_plain_line' &&
          v.file === 'src/lib/course/rogue-plain.ts'
      )
    ).toBe(true);
    expect(
      analysis.violations.some(
        (v) =>
          v.kind === 'forbidden_deleted_blueprint_symbol' &&
          v.file === 'src/lib/mocks/rogue-mock-list.ts'
      )
    ).toBe(true);
  });

  it('catches exam-free getCourseOutline calls, alphabetical first-course SQL queries, and silent A1 archetype fallbacks', () => {
    const analysis = analyzeServerCutoverGuards({
      virtualFiles: {
        'src/lib/course/rogue-outline.ts': `
          import { getCourseOutline } from '@/lib/content/projections';
          export async function bad1(pool: any) {
            return getCourseOutline(pool);
          }
          export async function bad2(pool: any, rel: string) {
            return getCourseOutline(pool, rel);
          }
          export async function bad3(pool: any, rel: string) {
            return getCourseOutline(pool, rel, undefined);
          }
          export async function bad4(pool: any, rel: string) {
            return getCourseOutline(pool, rel, '');
          }
          export async function good(pool: any, rel: string) {
            return getCourseOutline(pool, rel, 'ccar-f');
          }
        `,
        'src/lib/content/rogue-first-course.ts': `
          export const SQL = \`
            SELECT course_id, title
              FROM courses
             WHERE content_release_id = $1
             ORDER BY course_id ASC
             LIMIT 1
          \`;
        `,
        'src/lib/mocks/rogue-archetype.ts': `
          export function resolve(row: { scenario_archetype: string | null }) {
            return row.scenario_archetype ?? 'A1';
          }
        `,
      },
    });

    const outlineViolations = analysis.violations.filter(
      (v) => v.kind === 'exam_free_outline_call'
    );
    expect(outlineViolations).toHaveLength(4);
    expect(outlineViolations.every((v) => v.file === 'src/lib/course/rogue-outline.ts')).toBe(
      true
    );

    expect(
      analysis.violations.filter((v) => v.kind === 'first_course_order_query')
    ).toHaveLength(1);
    expect(
      analysis.violations.filter((v) => v.kind === 'silent_a1_archetype_fallback')
    ).toHaveLength(1);
  });

  it('catches exam-free calls to review-flag, mock-result, Fix Round, next-mock suggestion, and daily recall readers', () => {
    const analysis = analyzeServerCutoverGuards({
      virtualFiles: {
        'src/lib/course/rogue-readers.ts': `
          export async function badCalls(db: any, learnerId: string, rel: string) {
            await getOpenReviewFlagsForLearner(db, learnerId, rel);
            await getLearnerMockResultsByForm(db, learnerId);
            await getActiveFixRoundForLearner(db, learnerId, undefined);
            await getSuggestedNextMockForLearner(db, learnerId, rel, { isCourseOpen: true });
            await getOrCreateDailyRecallSession({ learnerId });
            await getCourseHomeRecallSummary({ learnerId, contentReleaseId: rel });
          }
          export async function goodCalls(db: any, learnerId: string, rel: string, examId: string) {
            await getOpenReviewFlagsForLearner(db, learnerId, rel, examId);
            await getLearnerMockResultsByForm(db, learnerId, examId);
            await getActiveFixRoundForLearner(db, learnerId, examId);
            await getSuggestedNextMockForLearner(db, learnerId, rel, { examId });
            await getOrCreateDailyRecallSession({ learnerId, examId });
            await getCourseHomeRecallSummary({ learnerId, examId, contentReleaseId: rel });
          }
        `,
      },
    });

    const readerViolations = analysis.violations.filter(
      (v) => v.kind === 'exam_free_scoped_reader_call'
    );
    expect(readerViolations).toHaveLength(6);
    expect(readerViolations.every((v) => v.file === 'src/lib/course/rogue-readers.ts')).toBe(
      true
    );
  });
});
