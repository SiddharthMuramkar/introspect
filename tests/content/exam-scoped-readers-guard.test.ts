import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.join(REPO_ROOT, 'src');

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] as const;

type GuardedTable = 'review_flags' | 'mock_results' | 'fix_rounds';

const TABLE_SQL_PATTERNS: Readonly<Record<GuardedTable, readonly RegExp[]>> = {
  review_flags: [
    /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|ONLY|TRUNCATE|REFERENCES)\s+(?:public\.)?"?review_flags"?\b/i,
    /\b(?:public\.)?"?review_flags"?\s*\.\s*[a-z_][a-z0-9_]*\b/i,
    /\bto_regclass\s*\(\s*['"](?:public\.)?review_flags['"]\s*\)/i,
  ],
  mock_results: [
    /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|ONLY|TRUNCATE|REFERENCES)\s+(?:public\.)?"?mock_results"?\b/i,
    /\b(?:public\.)?"?mock_results"?\s*\.\s*[a-z_][a-z0-9_]*\b/i,
    /\bto_regclass\s*\(\s*['"](?:public\.)?mock_results['"]\s*\)/i,
  ],
  fix_rounds: [
    /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|ONLY|TRUNCATE|REFERENCES)\s+(?:public\.)?"?fix_rounds"?\b/i,
    /\b(?:public\.)?"?fix_rounds"?\s*\.\s*[a-z_][a-z0-9_]*\b/i,
    /\bto_regclass\s*\(\s*['"](?:public\.)?fix_rounds['"]\s*\)/i,
  ],
};

const ACTIVE_RELEASE_SQL_PATTERNS = [
  /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|ONLY|TRUNCATE|REFERENCES)\s+(?:public\.)?"?active_release"?\b/i,
  /\b(?:public\.)?"?active_release"?\s*\.\s*[a-z_][a-z0-9_]*\b/i,
  /\bto_regclass\s*\(\s*['"](?:public\.)?active_release['"]\s*\)/i,
] as const;

const FORBIDDEN_FIX_ROUND_ACTIVE_RELEASE_SYMBOLS = new Set([
  'activeReleaseForExam',
  'openExams',
  'requireExam',
  'examOfAttempt',
  'getActiveReleasePair',
]);

/**
 * Exact owning modules & scoped function exceptions (#208):
 * - `review_flags`: ONLY `src/lib/mocks/review-flags.ts`
 * - `mock_results`: `src/lib/mocks/service.ts` AND strictly inside
 *   `recordMockResultAndReviewFlagsInTx` in `src/lib/mocks/review-flags.ts`
 * - `fix_rounds`: `src/lib/assessments/fix-rounds.ts` AND strictly inside
 *   `loadOpenedReviewStepsAfterTests` in `src/lib/course/home-service.ts`
 */
const TABLE_OWNERS: Readonly<
  Record<
    GuardedTable,
    {
      readonly fullModules: ReadonlySet<string>;
      readonly scopedFunctions: Readonly<Record<string, ReadonlySet<string>>>;
    }
  >
> = {
  review_flags: {
    fullModules: new Set(['src/lib/mocks/review-flags.ts']),
    scopedFunctions: {},
  },
  mock_results: {
    fullModules: new Set(['src/lib/mocks/service.ts']),
    scopedFunctions: {
      'src/lib/mocks/review-flags.ts': new Set(['recordMockResultAndReviewFlagsInTx']),
    },
  },
  fix_rounds: {
    fullModules: new Set(['src/lib/assessments/fix-rounds.ts']),
    scopedFunctions: {
      'src/lib/course/home-service.ts': new Set(['loadOpenedReviewStepsAfterTests']),
    },
  },
};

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

function getEnclosingFunctionName(node: ts.Node): string | null {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isFunctionDeclaration(current) && current.name) {
      return current.name.text;
    }
    if (ts.isMethodDeclaration(current) && ts.isIdentifier(current.name)) {
      return current.name.text;
    }
    if (
      (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) &&
      current.parent
    ) {
      if (ts.isVariableDeclaration(current.parent) && ts.isIdentifier(current.parent.name)) {
        return current.parent.name.text;
      }
      if (ts.isPropertyAssignment(current.parent) && ts.isIdentifier(current.parent.name)) {
        return current.parent.name.text;
      }
    }
    current = current.parent;
  }
  return null;
}

function getAllEnclosingFunctionNames(node: ts.Node): string[] {
  const names: string[] = [];
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isFunctionDeclaration(current) && current.name) {
      names.push(current.name.text);
    } else if (ts.isMethodDeclaration(current) && ts.isIdentifier(current.name)) {
      names.push(current.name.text);
    } else if (
      (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) &&
      current.parent
    ) {
      if (ts.isVariableDeclaration(current.parent) && ts.isIdentifier(current.parent.name)) {
        names.push(current.parent.name.text);
      } else if (
        ts.isPropertyAssignment(current.parent) &&
        ts.isIdentifier(current.parent.name)
      ) {
        names.push(current.parent.name.text);
      }
    }
    current = current.parent;
  }
  return names;
}

function matchesTableSql(table: GuardedTable, text: string): boolean {
  return TABLE_SQL_PATTERNS[table].some((pattern) => pattern.test(text));
}

export interface ExamScopedReaderViolation {
  readonly kind: 'forbidden_table_access' | 'missing_exam_scope' | 'fix_rounds_active_release';
  readonly table?: GuardedTable;
  readonly file: string;
  readonly line: number;
  readonly enclosingFunction?: string | null;
  readonly message: string;
  readonly snippet: string;
}

const SRC_DISK_FILES: readonly string[] = walkSourceFiles(SRC_ROOT);

function scanFileForTableOwnership(
  relPath: string,
  content: string
): ExamScopedReaderViolation[] {
  const sf = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relPath)
  );
  const violations: ExamScopedReaderViolation[] = [];
  const reported = new Set<string>();

  const checkStringNode = (node: ts.Node, text: string) => {
    const enclosingNames = getAllEnclosingFunctionNames(node);
    const nearestFn = getEnclosingFunctionName(node);

    for (const table of ['review_flags', 'mock_results', 'fix_rounds'] as const) {
      if (!matchesTableSql(table, text)) continue;

      const ownership = TABLE_OWNERS[table];
      if (ownership.fullModules.has(relPath)) continue;

      const allowedFns = ownership.scopedFunctions[relPath];
      if (allowedFns && enclosingNames.some((fnName) => allowedFns.has(fnName))) {
        continue;
      }

      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      const oneBasedLine = line + 1;
      const dedupeKey = `${table}:${oneBasedLine}`;
      if (reported.has(dedupeKey)) continue;
      reported.add(dedupeKey);

      const collapsed = text.replace(/\s+/g, ' ').trim();
      const snippet = collapsed.length > 140 ? `${collapsed.slice(0, 137)}...` : collapsed;
      const allowedSummary = [
        ...ownership.fullModules,
        ...Object.entries(ownership.scopedFunctions).map(
          ([file, fns]) => `${file} (${[...fns].join(', ')})`
        ),
      ].join(', ');

      violations.push({
        kind: 'forbidden_table_access',
        table,
        file: relPath,
        line: oneBasedLine,
        enclosingFunction: nearestFn,
        message: `Forbidden direct ${table} SQL in ${relPath}:${oneBasedLine}${nearestFn ? ` (${nearestFn})` : ''} — allowed only in ${allowedSummary}.`,
        snippet,
      });
    }
  };

  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      const value = extractStaticStringValue(node);
      if (value !== null) {
        checkStringNode(node, value);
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
        checkStringNode(node, combined);
        return;
      }
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);
  return violations;
}

function scanFixRoundsForActiveRelease(
  relPath: string,
  content: string
): ExamScopedReaderViolation[] {
  const sf = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relPath)
  );
  const violations: ExamScopedReaderViolation[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const spec of clause.namedBindings.elements) {
          const imported = spec.propertyName?.text ?? spec.name.text;
          if (FORBIDDEN_FIX_ROUND_ACTIVE_RELEASE_SYMBOLS.has(imported)) {
            const { line } = sf.getLineAndCharacterOfPosition(spec.getStart(sf));
            violations.push({
              kind: 'fix_rounds_active_release',
              file: relPath,
              line: line + 1,
              message: `Fix Rounds must never query active_release directly or via ${imported} (${relPath}:${line + 1}).`,
              snippet: node.getText(sf).replace(/\s+/g, ' ').trim(),
            });
          }
        }
      }
    }

    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      const value = extractStaticStringValue(node);
      if (value && ACTIVE_RELEASE_SQL_PATTERNS.some((p) => p.test(value))) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push({
          kind: 'fix_rounds_active_release',
          file: relPath,
          line: line + 1,
          message: `Fix Rounds must never query active_release (${relPath}:${line + 1}).`,
          snippet: value.replace(/\s+/g, ' ').trim().slice(0, 140),
        });
      }
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);
  return violations;
}

interface NamedFunctionInfo {
  readonly name: string;
  readonly node: ts.FunctionLikeDeclaration;
  readonly line: number;
  readonly paramTexts: readonly string[];
  readonly requiredParamCount: number;
  readonly sqlLiterals: ReadonlyArray<{ readonly line: number; readonly text: string }>;
}

function collectNamedFunctions(relPath: string, content: string): Map<string, NamedFunctionInfo> {
  const sf = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relPath)
  );
  const byName = new Map<string, NamedFunctionInfo>();

  const extractSqlLiterals = (fnNode: ts.Node) => {
    const literals: Array<{ line: number; text: string }> = [];
    const walk = (n: ts.Node) => {
      if (
        ts.isStringLiteral(n) ||
        ts.isNoSubstitutionTemplateLiteral(n) ||
        ts.isTemplateExpression(n)
      ) {
        const text = extractStaticStringValue(n);
        if (text !== null) {
          const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
          literals.push({ line: line + 1, text });
        }
        if (ts.isTemplateExpression(n)) {
          for (const span of n.templateSpans) walk(span.expression);
        }
        return;
      }
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const combined = extractStaticStringValue(n);
        if (combined !== null) {
          const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
          literals.push({ line: line + 1, text: combined });
          return;
        }
      }
      ts.forEachChild(n, walk);
    };
    ts.forEachChild(fnNode, walk);
    return literals;
  };

  const register = (name: string, fnNode: ts.FunctionLikeDeclaration) => {
    const { line } = sf.getLineAndCharacterOfPosition(fnNode.getStart(sf));
    const paramTexts = fnNode.parameters.map((p) => p.getText(sf));
    const requiredParamCount = fnNode.parameters.filter(
      (p) => !p.questionToken && !p.initializer && !p.dotDotDotToken
    ).length;
    byName.set(name, {
      name,
      node: fnNode,
      line: line + 1,
      paramTexts,
      requiredParamCount,
      sqlLiterals: extractSqlLiterals(fnNode),
    });
  };

  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      register(node.name.text, node);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      register(node.name.text, node.initializer);
    }
    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);
  return byName;
}

function hasExamIdSqlFilter(sql: string): boolean {
  return /\bexam_id\s*=/i.test(sql);
}

function isExamScopedSql(table: GuardedTable, sql: string): boolean {
  if (hasExamIdSqlFilter(sql)) {
    return true;
  }
  if (
    table === 'fix_rounds' &&
    /\bINSERT\s+INTO\s+(?:public\.)?"?fix_rounds"?\s*\([^)]*\bexam_id\b/i.test(sql)
  ) {
    return true;
  }
  return false;
}

function isNullableOrOptionalType(typeNode: ts.TypeNode | undefined): boolean {
  if (!typeNode) return false;
  if (
    typeNode.kind === ts.SyntaxKind.UndefinedKeyword ||
    typeNode.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isUnionTypeNode(typeNode)) {
    return typeNode.types.some(isNullableOrOptionalType);
  }
  if (ts.isParenthesizedTypeNode(typeNode)) {
    return isNullableOrOptionalType(typeNode.type);
  }
  return false;
}

function hasExamParamSignature(paramTexts: readonly string[]): boolean {
  return paramTexts.some((p) => /\bexamId\b|\bexamCode\b|\bexam_id\b/i.test(p));
}

function hasRequiredExamParam(fnNode: ts.FunctionLikeDeclaration): boolean {
  for (const p of fnNode.parameters) {
    if (
      ts.isIdentifier(p.name) &&
      /^(?:examId|examCode|exam_id)$/i.test(p.name.text) &&
      !p.questionToken &&
      !p.initializer &&
      !isNullableOrOptionalType(p.type)
    ) {
      return true;
    }
    if (p.type && ts.isTypeLiteralNode(p.type) && !p.questionToken && !p.initializer) {
      for (const member of p.type.members) {
        if (
          ts.isPropertySignature(member) &&
          member.name &&
          ts.isIdentifier(member.name) &&
          /^(?:examId|examCode|exam_id)$/i.test(member.name.text) &&
          !member.questionToken &&
          !isNullableOrOptionalType(member.type)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Explicit allowlist of single-ID lookups / per-attempt writes inside owning modules that
 * are intentionally keyed by attempt_id, stable_form_id, or fix_rounds.id rather than
 * learner-wide exam_id (#208 AC 12). Every other SQL query touching `review_flags`,
 * `mock_results`, or `fix_rounds` inside the owning modules MUST be exam-scoped (`exam_id`).
 */
const OWNING_MODULE_SINGLE_ID_ALLOWLIST: Readonly<
  Record<
    string,
    Readonly<
      Record<
        string,
        Partial<
          Readonly<
            Record<
              GuardedTable,
              {
                readonly reason: string;
                readonly matches: (sql: string) => boolean;
              }
            >
          >
        >
      >
    >
  >
> = {
  'src/lib/mocks/review-flags.ts': {
    recordMockResultAndReviewFlagsInTx: {
      mock_results: {
        reason: 'single-attempt idempotency/insert or single-form first_attempt check',
        matches: (sql) =>
          /\bWHERE\s+attempt_id\s*=/i.test(sql) ||
          (/\bstable_form_id\s*=/i.test(sql) && /\battempt_kind\s*=\s*'first_attempt'/i.test(sql)) ||
          /\bINSERT\s+INTO\s+(?:public\.)?"?mock_results"?\s*\(\s*attempt_id\b/i.test(sql),
      },
      review_flags: {
        reason: 'single-attempt upsert keyed by source_attempt_id of finalized Mock Exam',
        matches: (sql) =>
          /\bINSERT\s+INTO\s+(?:public\.)?"?review_flags"?\s*\([^)]*\bsource_attempt_id\b/i.test(
            sql
          ),
      },
    },
  },
  'src/lib/mocks/service.ts': {
    getMockResultMetadataForAttempt: {
      mock_results: {
        reason: 'single-attempt metadata lookup keyed by attempt_id',
        matches: (sql) => /\battempt_id\s*=/i.test(sql),
      },
    },
  },
  'src/lib/assessments/fix-rounds.ts': {
    startFixRoundForAttempt: {
      fix_rounds: {
        reason: 'single-attempt existing fix round lookup keyed by source_attempt_id',
        matches: (sql) => /\bsource_attempt_id\s*=/i.test(sql),
      },
    },
    advanceFixRoundStep: {
      fix_rounds: {
        reason: 'single-round read/update keyed by fix_rounds.id',
        matches: (sql) => /\bWHERE\s+id\s*=/i.test(sql),
      },
    },
    stopFixRound: {
      fix_rounds: {
        reason: 'single-round read/update keyed by fix_rounds.id',
        matches: (sql) => /\bWHERE\s+id\s*=/i.test(sql),
      },
    },
    getFixRoundSourceAttemptId: {
      fix_rounds: {
        reason: 'single-round source_attempt_id lookup keyed by fix_rounds.id',
        matches: (sql) => /\bWHERE\s+id\s*=/i.test(sql),
      },
    },
    getLatestFixRoundForAttempt: {
      fix_rounds: {
        reason: 'single-attempt latest fix round lookup keyed by source_attempt_id',
        matches: (sql) => /\bsource_attempt_id\s*=/i.test(sql),
      },
    },
  },
};

const OWNING_MODULE_FILES = [
  'src/lib/mocks/review-flags.ts',
  'src/lib/mocks/service.ts',
  'src/lib/assessments/fix-rounds.ts',
] as const;

function scanOwningModuleSqlExamScope(
  relPath: string,
  content: string
): ExamScopedReaderViolation[] {
  const sf = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relPath)
  );
  const violations: ExamScopedReaderViolation[] = [];
  const reported = new Set<string>();
  const fileAllowlist = OWNING_MODULE_SINGLE_ID_ALLOWLIST[relPath] ?? {};

  const checkLiteral = (node: ts.Node, text: string) => {
    const enclosingNames = getAllEnclosingFunctionNames(node);
    const nearestFn = enclosingNames[0] ?? null;

    for (const table of ['review_flags', 'mock_results', 'fix_rounds'] as const) {
      if (!matchesTableSql(table, text)) continue;

      // Only audit tables owned by this module (non-owned tables are caught by ownershipViolations).
      const ownership = TABLE_OWNERS[table];
      const isOwnedHere =
        ownership.fullModules.has(relPath) ||
        Boolean(
          ownership.scopedFunctions[relPath] &&
            enclosingNames.some((fnName) => ownership.scopedFunctions[relPath].has(fnName))
        );
      if (!isOwnedHere) continue;

      if (isExamScopedSql(table, text)) continue;

      const allowlisted = enclosingNames.some((fnName) => {
        const entry = fileAllowlist[fnName]?.[table];
        return Boolean(entry && entry.matches(text));
      });
      if (allowlisted) continue;

      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      const oneBasedLine = line + 1;
      const dedupeKey = `${table}:${oneBasedLine}`;
      if (reported.has(dedupeKey)) continue;
      reported.add(dedupeKey);

      const collapsed = text.replace(/\s+/g, ' ').trim();
      const snippet = collapsed.length > 140 ? `${collapsed.slice(0, 137)}...` : collapsed;
      violations.push({
        kind: 'missing_exam_scope',
        table,
        file: relPath,
        line: oneBasedLine,
        enclosingFunction: nearestFn,
        message: `Unscoped ${table} SQL in owning module ${relPath}:${oneBasedLine}${nearestFn ? ` (${nearestFn})` : ''} — must filter/insert by exam_id or be an explicitly allowlisted single-ID lookup.`,
        snippet,
      });
    }
  };

  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)
    ) {
      const value = extractStaticStringValue(node);
      if (value !== null) {
        checkLiteral(node, value);
      }
      if (ts.isTemplateExpression(node)) {
        for (const span of node.templateSpans) visit(span.expression);
      }
      return;
    }

    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const combined = extractStaticStringValue(node);
      if (combined !== null) {
        checkLiteral(node, combined);
        return;
      }
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);
  return violations;
}

function analyzeExamScopedReaders(options?: {
  virtualFiles?: Readonly<Record<string, string>>;
}): {
  readonly scannedFiles: readonly string[];
  readonly ownershipViolations: readonly ExamScopedReaderViolation[];
  readonly fixRoundActiveReleaseViolations: readonly ExamScopedReaderViolation[];
  readonly examScopeViolations: readonly ExamScopedReaderViolation[];
} {
  const virtualFiles = options?.virtualFiles ?? {};
  const allFiles = Array.from(
    new Set([...SRC_DISK_FILES, ...Object.keys(virtualFiles)])
  ).sort();

  const readContent = (relPath: string): string =>
    Object.prototype.hasOwnProperty.call(virtualFiles, relPath)
      ? virtualFiles[relPath]
      : fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');

  const ownershipViolations: ExamScopedReaderViolation[] = [];
  const fixRoundActiveReleaseViolations: ExamScopedReaderViolation[] = [];

  for (const relPath of allFiles) {
    const content = readContent(relPath);
    ownershipViolations.push(...scanFileForTableOwnership(relPath, content));

    if (
      relPath === 'src/lib/assessments/fix-rounds.ts' ||
      relPath.startsWith('src/lib/fix-rounds/')
    ) {
      fixRoundActiveReleaseViolations.push(...scanFixRoundsForActiveRelease(relPath, content));
    }
  }

  const examScopeViolations: ExamScopedReaderViolation[] = [];

  const checkLearnerWideFunction = (params: {
    file: string;
    fnName: string;
    table: GuardedTable;
    requireNonOptionalExamParam?: boolean;
    onlyIf?: (fn: NamedFunctionInfo) => boolean;
  }) => {
    const { file, fnName, table } = params;
    const fns = collectNamedFunctions(file, readContent(file));
    const fn = fns.get(fnName);
    if (!fn) {
      examScopeViolations.push({
        kind: 'missing_exam_scope',
        table,
        file,
        line: 1,
        enclosingFunction: fnName,
        message: `Expected learner-wide function ${fnName} in ${file}.`,
        snippet: fnName,
      });
      return;
    }
    if (params.onlyIf && !params.onlyIf(fn)) {
      return;
    }
    if (!hasExamParamSignature(fn.paramTexts)) {
      examScopeViolations.push({
        kind: 'missing_exam_scope',
        table,
        file,
        line: fn.line,
        enclosingFunction: fnName,
        message: `Learner-wide ${fnName} in ${file}:${fn.line} must accept an exam parameter.`,
        snippet: fn.paramTexts.join(', '),
      });
    }
    if (params.requireNonOptionalExamParam) {
      if (!hasRequiredExamParam(fn.node)) {
        examScopeViolations.push({
          kind: 'missing_exam_scope',
          table,
          file,
          line: fn.line,
          enclosingFunction: fnName,
          message: `Learner-wide ${fnName} in ${file}:${fn.line} must require non-optional, non-nullable examId without a default.`,
          snippet: fn.paramTexts.join(', '),
        });
      }
    }

    const matchingSql = fn.sqlLiterals.filter((lit) => matchesTableSql(table, lit.text));
    if (matchingSql.length === 0) {
      examScopeViolations.push({
        kind: 'missing_exam_scope',
        table,
        file,
        line: fn.line,
        enclosingFunction: fnName,
        message: `Expected ${table} SQL inside ${fnName} (${file}:${fn.line}).`,
        snippet: fnName,
      });
      return;
    }
    for (const lit of matchingSql) {
      if (!hasExamIdSqlFilter(lit.text)) {
        examScopeViolations.push({
          kind: 'missing_exam_scope',
          table,
          file,
          line: lit.line,
          enclosingFunction: fnName,
          message: `Learner-wide ${fnName} in ${file}:${lit.line} queries ${table} without filtering by exam_id.`,
          snippet: lit.text.replace(/\s+/g, ' ').trim().slice(0, 140),
        });
      }
    }
  };

  // Audit EVERY review_flags / mock_results / fix_rounds query inside all three owning modules:
  // each must be exam-scoped (`exam_id`) or match the explicit single-ID allowlist.
  for (const owningFile of OWNING_MODULE_FILES) {
    examScopeViolations.push(...scanOwningModuleSqlExamScope(owningFile, readContent(owningFile)));
  }

  checkLearnerWideFunction({
    file: 'src/lib/mocks/review-flags.ts',
    fnName: 'getOpenReviewFlagsForLearner',
    table: 'review_flags',
    requireNonOptionalExamParam: true,
  });
  checkLearnerWideFunction({
    file: 'src/lib/assessments/fix-rounds.ts',
    fnName: 'getActiveFixRoundForLearner',
    table: 'fix_rounds',
    requireNonOptionalExamParam: true,
  });
  checkLearnerWideFunction({
    file: 'src/lib/assessments/fix-rounds.ts',
    fnName: 'closeOpenFixRoundsForLearnerInTx',
    table: 'fix_rounds',
    requireNonOptionalExamParam: true,
  });
  checkLearnerWideFunction({
    file: 'src/lib/mocks/service.ts',
    fnName: 'getLearnerMockResultsByForm',
    table: 'mock_results',
    requireNonOptionalExamParam: true,
  });

  // Also verify single-ID lookups inside owning modules exist and are permitted to stay keyed by ID
  // (they are intentionally NOT required to filter by exam_id).
  const singleIdChecks: ReadonlyArray<{ file: string; fnName: string; table: GuardedTable }> = [
    { file: 'src/lib/mocks/service.ts', fnName: 'getMockResultMetadataForAttempt', table: 'mock_results' },
    { file: 'src/lib/assessments/fix-rounds.ts', fnName: 'getLatestFixRoundForAttempt', table: 'fix_rounds' },
    { file: 'src/lib/assessments/fix-rounds.ts', fnName: 'advanceFixRoundStep', table: 'fix_rounds' },
    { file: 'src/lib/assessments/fix-rounds.ts', fnName: 'stopFixRound', table: 'fix_rounds' },
    { file: 'src/lib/assessments/fix-rounds.ts', fnName: 'getFixRoundSourceAttemptId', table: 'fix_rounds' },
    { file: 'src/lib/mocks/review-flags.ts', fnName: 'recordMockResultAndReviewFlagsInTx', table: 'mock_results' },
  ];
  for (const check of singleIdChecks) {
    const fns = collectNamedFunctions(check.file, readContent(check.file));
    const fn = fns.get(check.fnName);
    if (!fn) {
      examScopeViolations.push({
        kind: 'missing_exam_scope',
        table: check.table,
        file: check.file,
        line: 1,
        enclosingFunction: check.fnName,
        message: `Expected single-ID helper ${check.fnName} in ${check.file}.`,
        snippet: check.fnName,
      });
    }
  }

  return {
    scannedFiles: allFiles,
    ownershipViolations,
    fixRoundActiveReleaseViolations,
    examScopeViolations,
  };
}

function formatViolations(violations: readonly ExamScopedReaderViolation[]): string {
  return violations.map((v) => `${v.message}\n  ${v.snippet}`).join('\n\n');
}

describe('Exam-scoped readers & owning-module static guard (#208)', () => {
  it('confines review_flags, mock_results, and fix_rounds SQL strictly to their owning modules and scoped exceptions', () => {
    const analysis = analyzeExamScopedReaders();
    expect(analysis.scannedFiles.length).toBeGreaterThan(50);
    expect(
      analysis.ownershipViolations,
      formatViolations(analysis.ownershipViolations)
    ).toEqual([]);
    expect(
      analysis.fixRoundActiveReleaseViolations,
      formatViolations(analysis.fixRoundActiveReleaseViolations)
    ).toEqual([]);
    expect(
      analysis.examScopeViolations,
      formatViolations(analysis.examScopeViolations)
    ).toEqual([]);
  });

  it('scopes the Course home service fix_rounds exception strictly to loadOpenedReviewStepsAfterTests', () => {
    const analysis = analyzeExamScopedReaders({
      virtualFiles: {
        'src/lib/course/home-service.ts': [
          'export async function loadOpenedReviewStepsAfterTests(db: any, learnerId: string) {',
          '  return db.query(`SELECT steps_json FROM fix_rounds WHERE learner_id = $1`, [learnerId]);',
          '}',
          'export async function otherCourseHomeHelper(db: any, learnerId: string) {',
          '  return db.query(`SELECT id FROM fix_rounds WHERE learner_id = $1 AND status = \'open\'`, [learnerId]);',
          '}',
        ].join('\n'),
      },
    });

    expect(analysis.ownershipViolations).toHaveLength(1);
    expect(analysis.ownershipViolations[0]).toMatchObject({
      kind: 'forbidden_table_access',
      table: 'fix_rounds',
      file: 'src/lib/course/home-service.ts',
      line: 5,
      enclosingFunction: 'otherCourseHomeHelper',
    });
  });

  it('scopes review-flags.ts mock_results access strictly to recordMockResultAndReviewFlagsInTx', () => {
    const analysis = analyzeExamScopedReaders({
      virtualFiles: {
        'src/lib/mocks/review-flags.ts': [
          'export async function recordMockResultAndReviewFlagsInTx(client: any, ctx: any) {',
          '  await client.query(`SELECT attempt_id FROM mock_results WHERE attempt_id = $1`, [ctx.attemptId]);',
          '}',
          'export async function getOpenReviewFlagsForLearner(db: any, learnerId: string, examId: string) {',
          '  await db.query(`SELECT * FROM review_flags rf JOIN attempts a ON a.id = rf.source_attempt_id JOIN content_releases cr ON cr.id = a.pinned_content_release_id WHERE rf.learner_id = $1 AND cr.exam_id = $2`, [learnerId, examId]);',
          '  return db.query(`SELECT attempt_id FROM mock_results WHERE learner_id = $1`, [learnerId]);',
          '}',
        ].join('\n'),
      },
    });

    expect(analysis.ownershipViolations).toHaveLength(1);
    expect(analysis.ownershipViolations[0]).toMatchObject({
      kind: 'forbidden_table_access',
      table: 'mock_results',
      file: 'src/lib/mocks/review-flags.ts',
      line: 6,
      enclosingFunction: 'getOpenReviewFlagsForLearner',
    });
  });

  it('rejects direct queries in API routes, Fix Rounds mock_results queries, and Fix Rounds active_release access', () => {
    const analysis = analyzeExamScopedReaders({
      virtualFiles: {
        'src/app/api/fix-rounds/[roundId]/advance/route.ts': [
          'export async function POST(pool: any, roundId: string) {',
          '  return pool.query(`SELECT source_attempt_id FROM fix_rounds WHERE id = $1`, [roundId]);',
          '}',
        ].join('\n'),
        'src/app/api/course/leaked/route.ts': [
          'export async function GET(pool: any, learnerId: string) {',
          '  await pool.query("SELECT * FROM " + "review_flags WHERE learner_id = $1", [learnerId]);',
          '  await pool.query(`SELECT * FROM mock_results WHERE learner_id = $1`, [learnerId]);',
          '}',
        ].join('\n'),
        'src/lib/assessments/fix-rounds.ts': [
          "import { activeReleaseForExam } from '@/lib/content/exam-visibility';",
          'export async function closeOpenFixRoundsForLearnerInTx(client: any, learnerId: string, examId: string, now: Date) {',
          '  return client.query(`UPDATE fix_rounds SET status = \'stopped\' WHERE learner_id = $1 AND exam_id = $2`, [learnerId, examId]);',
          '}',
          'export async function getActiveFixRoundForLearner(db: any, learnerId: string, examId: string) {',
          '  return db.query(`SELECT * FROM fix_rounds WHERE learner_id = $1 AND exam_id = $2`, [learnerId, examId]);',
          '}',
          'export async function getLatestFixRoundForAttempt(db: any, learnerId: string, attemptId: string) {',
          '  return db.query(`SELECT * FROM fix_rounds WHERE learner_id = $1 AND source_attempt_id = $2`, [learnerId, attemptId]);',
          '}',
          'export async function advanceFixRoundStep(pool: any, params: any) {',
          '  return pool.query(`SELECT * FROM fix_rounds WHERE id = $1`, [params.roundId]);',
          '}',
          'export async function stopFixRound(pool: any, params: any) {',
          '  return pool.query(`UPDATE fix_rounds SET status = \'stopped\' WHERE id = $1`, [params.roundId]);',
          '}',
          'export async function getFixRoundSourceAttemptId(db: any, learnerId: string, roundId: string) {',
          '  return db.query(`SELECT source_attempt_id FROM fix_rounds WHERE id = $1 AND learner_id = $2`, [roundId, learnerId]);',
          '}',
          'export async function getSuggestedNextMockForLearner(db: any, learnerId: string) {',
          '  await activeReleaseForExam("ccar-f", db);',
          '  return db.query(`SELECT stable_form_id FROM mock_results WHERE learner_id = $1`, [learnerId]);',
          '}',
        ].join('\n'),
      },
    });

    expect(
      analysis.ownershipViolations.map((v) => ({ file: v.file, table: v.table, line: v.line }))
    ).toEqual([
      { file: 'src/app/api/course/leaked/route.ts', table: 'review_flags', line: 2 },
      { file: 'src/app/api/course/leaked/route.ts', table: 'mock_results', line: 3 },
      { file: 'src/app/api/fix-rounds/[roundId]/advance/route.ts', table: 'fix_rounds', line: 2 },
      { file: 'src/lib/assessments/fix-rounds.ts', table: 'mock_results', line: 22 },
    ]);
    expect(analysis.fixRoundActiveReleaseViolations).toHaveLength(1);
    expect(analysis.fixRoundActiveReleaseViolations[0]).toMatchObject({
      kind: 'fix_rounds_active_release',
      file: 'src/lib/assessments/fix-rounds.ts',
      line: 1,
    });
  });

  it('requires exam_id on learner-wide reads/closes while allowing single-ID lookups inside owning modules', () => {
    const missingExamAnalysis = analyzeExamScopedReaders({
      virtualFiles: {
        'src/lib/mocks/service.ts': [
          'export async function getLearnerMockResultsByForm(db: any, learnerId: string) {',
          '  return db.query(`SELECT * FROM mock_results WHERE learner_id = $1`, [learnerId]);',
          '}',
          'export async function getMockResultMetadataForAttempt(db: any, learnerId: string, attemptId: string) {',
          '  return db.query(`SELECT * FROM mock_results WHERE attempt_id = $1 AND learner_id = $2`, [attemptId, learnerId]);',
          '}',
        ].join('\n'),
        'src/lib/assessments/fix-rounds.ts': [
          'export async function closeOpenFixRoundsForLearnerInTx(client: any, learnerId: string, now: Date) {',
          '  return client.query(`UPDATE fix_rounds SET status = \'stopped\' WHERE learner_id = $1`, [learnerId]);',
          '}',
          'export async function getActiveFixRoundForLearner(db: any, learnerId: string) {',
          '  return db.query(`SELECT * FROM fix_rounds WHERE learner_id = $1 AND status = \'open\'`, [learnerId]);',
          '}',
          'export async function getLatestFixRoundForAttempt(db: any, learnerId: string, attemptId: string) {',
          '  return db.query(`SELECT * FROM fix_rounds WHERE learner_id = $1 AND source_attempt_id = $2`, [learnerId, attemptId]);',
          '}',
          'export async function advanceFixRoundStep(pool: any, params: any) {',
          '  return pool.query(`SELECT * FROM fix_rounds WHERE id = $1`, [params.roundId]);',
          '}',
          'export async function stopFixRound(pool: any, params: any) {',
          '  return pool.query(`UPDATE fix_rounds SET status = \'stopped\' WHERE id = $1`, [params.roundId]);',
          '}',
          'export async function getFixRoundSourceAttemptId(db: any, learnerId: string, roundId: string) {',
          '  return db.query(`SELECT source_attempt_id FROM fix_rounds WHERE id = $1 AND learner_id = $2`, [roundId, learnerId]);',
          '}',
        ].join('\n'),
      },
    });

    const missingFnNames = new Set(
      missingExamAnalysis.examScopeViolations.map((v) => v.enclosingFunction)
    );
    expect(missingFnNames.has('getLearnerMockResultsByForm')).toBe(true);
    expect(missingFnNames.has('closeOpenFixRoundsForLearnerInTx')).toBe(true);
    expect(missingFnNames.has('getActiveFixRoundForLearner')).toBe(true);
    // Single-ID lookups MUST NOT be flagged as missing exam_id:
    expect(missingFnNames.has('getMockResultMetadataForAttempt')).toBe(false);
    expect(missingFnNames.has('getLatestFixRoundForAttempt')).toBe(false);
    expect(missingFnNames.has('advanceFixRoundStep')).toBe(false);
    expect(missingFnNames.has('stopFixRound')).toBe(false);

    const passingExamAnalysis = analyzeExamScopedReaders({
      virtualFiles: {
        'src/lib/mocks/service.ts': [
          'export async function getLearnerMockResultsByForm(db: any, learnerId: string, examId: string) {',
          '  return db.query(`SELECT mr.* FROM mock_results mr JOIN attempts a ON a.id = mr.attempt_id JOIN content_releases cr ON cr.id = a.pinned_content_release_id WHERE mr.learner_id = $1 AND cr.exam_id = $2`, [learnerId, examId]);',
          '}',
          'export async function getMockResultMetadataForAttempt(db: any, learnerId: string, attemptId: string) {',
          '  return db.query(`SELECT * FROM mock_results WHERE attempt_id = $1 AND learner_id = $2`, [attemptId, learnerId]);',
          '}',
        ].join('\n'),
      },
    });
    expect(passingExamAnalysis.examScopeViolations).toEqual([]);
  });

  it('rejects optional, defaulted, or nullable examId on all four learner-wide readers/closers', () => {
    const analysis = analyzeExamScopedReaders({
      virtualFiles: {
        'src/lib/mocks/review-flags.ts': [
          'export async function recordMockResultAndReviewFlagsInTx(client: any, ctx: any) {',
          '  return client.query(`SELECT attempt_id FROM mock_results WHERE attempt_id = $1`, [ctx.attemptId]);',
          '}',
          'export async function getOpenReviewFlagsForLearner(db: any, learnerId: string, releaseId?: string, examId?: string) {',
          '  return db.query(`SELECT * FROM review_flags rf JOIN attempts a ON a.id = rf.source_attempt_id JOIN content_releases cr ON cr.id = a.pinned_content_release_id WHERE rf.learner_id = $1 AND cr.exam_id = $2`, [learnerId, examId]);',
          '}',
        ].join('\n'),
        'src/lib/mocks/service.ts': [
          "export async function getLearnerMockResultsByForm(db: any, learnerId: string, examId: string = 'ccar-f') {",
          '  return db.query(`SELECT mr.* FROM mock_results mr JOIN attempts a ON a.id = mr.attempt_id JOIN content_releases cr ON cr.id = a.pinned_content_release_id WHERE mr.learner_id = $1 AND cr.exam_id = $2`, [learnerId, examId]);',
          '}',
          'export async function getMockResultMetadataForAttempt(db: any, learnerId: string, attemptId: string) {',
          '  return db.query(`SELECT * FROM mock_results WHERE attempt_id = $1 AND learner_id = $2`, [attemptId, learnerId]);',
          '}',
        ].join('\n'),
        'src/lib/assessments/fix-rounds.ts': [
          'export async function closeOpenFixRoundsForLearnerInTx(client: any, learnerId: string, examId: string | undefined, now: Date) {',
          '  return client.query(`UPDATE fix_rounds SET status = \'stopped\' WHERE learner_id = $1 AND exam_id = $2`, [learnerId, examId]);',
          '}',
          'export async function getActiveFixRoundForLearner(db: any, learnerId: string, examId?: string) {',
          '  return db.query(`SELECT * FROM fix_rounds WHERE learner_id = $1 AND exam_id = $2`, [learnerId, examId]);',
          '}',
          'export async function getLatestFixRoundForAttempt(db: any, learnerId: string, attemptId: string) {',
          '  return db.query(`SELECT * FROM fix_rounds WHERE learner_id = $1 AND source_attempt_id = $2`, [learnerId, attemptId]);',
          '}',
          'export async function advanceFixRoundStep(pool: any, params: any) {',
          '  return pool.query(`SELECT * FROM fix_rounds WHERE id = $1`, [params.roundId]);',
          '}',
          'export async function stopFixRound(pool: any, params: any) {',
          '  return pool.query(`UPDATE fix_rounds SET status = \'stopped\' WHERE id = $1`, [params.roundId]);',
          '}',
          'export async function getFixRoundSourceAttemptId(db: any, learnerId: string, roundId: string) {',
          '  return db.query(`SELECT source_attempt_id FROM fix_rounds WHERE id = $1 AND learner_id = $2`, [roundId, learnerId]);',
          '}',
        ].join('\n'),
      },
    });

    const flaggedFns = new Set(analysis.examScopeViolations.map((v) => v.enclosingFunction));
    expect(flaggedFns).toEqual(
      new Set([
        'getOpenReviewFlagsForLearner',
        'getLearnerMockResultsByForm',
        'getActiveFixRoundForLearner',
        'closeOpenFixRoundsForLearnerInTx',
      ])
    );
  });

  it('audits every review_flags, mock_results, and fix_rounds query inside owning modules against exam_id or single-ID allowlist', () => {
    const analysis = analyzeExamScopedReaders({
      virtualFiles: {
        'src/lib/mocks/review-flags.ts': [
          'export async function recordMockResultAndReviewFlagsInTx(client: any, ctx: any) {',
          '  return client.query(`SELECT attempt_id FROM mock_results WHERE attempt_id = $1`, [ctx.attemptId]);',
          '}',
          'export async function getOpenReviewFlagsForLearner(db: any, learnerId: string, releaseId: string | null, examId: string) {',
          '  return db.query(`SELECT * FROM review_flags rf JOIN attempts a ON a.id = rf.source_attempt_id JOIN content_releases cr ON cr.id = a.pinned_content_release_id WHERE rf.learner_id = $1 AND cr.exam_id = $2`, [learnerId, examId]);',
          '}',
          'export async function listUnscopedReviewFlags(db: any, learnerId: string) {',
          '  return db.query(`SELECT * FROM review_flags WHERE learner_id = $1 AND status = \'open\'`, [learnerId]);',
          '}',
        ].join('\n'),
        'src/lib/mocks/service.ts': [
          'export async function getLearnerMockResultsByForm(db: any, learnerId: string, examId: string) {',
          '  return db.query(`SELECT mr.* FROM mock_results mr JOIN attempts a ON a.id = mr.attempt_id JOIN content_releases cr ON cr.id = a.pinned_content_release_id WHERE mr.learner_id = $1 AND cr.exam_id = $2`, [learnerId, examId]);',
          '}',
          'export async function getMockResultMetadataForAttempt(db: any, learnerId: string, attemptId: string) {',
          '  // Allowlisted function name, but missing single-ID attempt_id filter!',
          '  return db.query(`SELECT * FROM mock_results WHERE learner_id = $1`, [learnerId]);',
          '}',
          'export async function listUnscopedMocks(db: any, learnerId: string) {',
          '  return db.query(`SELECT * FROM mock_results WHERE learner_id = $1`, [learnerId]);',
          '}',
        ].join('\n'),
        'src/lib/assessments/fix-rounds.ts': [
          'export async function closeOpenFixRoundsForLearnerInTx(client: any, learnerId: string, examId: string, now: Date) {',
          '  return client.query(`UPDATE fix_rounds SET status = \'stopped\' WHERE learner_id = $1 AND exam_id = $2`, [learnerId, examId]);',
          '}',
          'export async function getActiveFixRoundForLearner(db: any, learnerId: string, examId: string) {',
          '  return db.query(`SELECT * FROM fix_rounds WHERE learner_id = $1 AND exam_id = $2`, [learnerId, examId]);',
          '}',
          'export async function getLatestFixRoundForAttempt(db: any, learnerId: string, attemptId: string) {',
          '  return db.query(`SELECT * FROM fix_rounds WHERE learner_id = $1 AND source_attempt_id = $2`, [learnerId, attemptId]);',
          '}',
          'export async function advanceFixRoundStep(pool: any, params: any) {',
          '  return pool.query(`SELECT * FROM fix_rounds WHERE id = $1`, [params.roundId]);',
          '}',
          'export async function stopFixRound(pool: any, params: any) {',
          '  return pool.query(`UPDATE fix_rounds SET status = \'stopped\' WHERE id = $1`, [params.roundId]);',
          '}',
          'export async function getFixRoundSourceAttemptId(db: any, learnerId: string, roundId: string) {',
          '  return db.query(`SELECT source_attempt_id FROM fix_rounds WHERE id = $1 AND learner_id = $2`, [roundId, learnerId]);',
          '}',
          'export async function listUnscopedFixRounds(db: any, learnerId: string) {',
          '  return db.query(`SELECT * FROM fix_rounds WHERE learner_id = $1`, [learnerId]);',
          '}',
        ].join('\n'),
      },
    });

    expect(
      analysis.examScopeViolations.map((v) => ({
        file: v.file,
        fn: v.enclosingFunction,
        table: v.table,
      }))
    ).toEqual([
      {
        file: 'src/lib/mocks/review-flags.ts',
        fn: 'listUnscopedReviewFlags',
        table: 'review_flags',
      },
      {
        file: 'src/lib/mocks/service.ts',
        fn: 'getMockResultMetadataForAttempt',
        table: 'mock_results',
      },
      {
        file: 'src/lib/mocks/service.ts',
        fn: 'listUnscopedMocks',
        table: 'mock_results',
      },
      {
        file: 'src/lib/assessments/fix-rounds.ts',
        fn: 'listUnscopedFixRounds',
        table: 'fix_rounds',
      },
    ]);
  });

  it('ignores comments and non-SQL prose referencing guarded tables', () => {
    const analysis = analyzeExamScopedReaders({
      virtualFiles: {
        'src/lib/course/__test_prose_only.ts': [
          '// Never query review_flags, mock_results, or fix_rounds outside owning modules.',
          '/* SELECT * FROM review_flags; SELECT * FROM mock_results; SELECT * FROM fix_rounds; */',
          'export const note = "Historical mock_results and review_flags stay scoped per exam.";',
        ].join('\n'),
      },
    });
    expect(analysis.ownershipViolations).toEqual([]);
  });
});
