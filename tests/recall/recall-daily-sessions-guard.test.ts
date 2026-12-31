import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.join(REPO_ROOT, 'src');
const RECALL_SERVICE_PATH = 'src/lib/recall/service.ts';

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] as const;

const RECALL_DAILY_SESSIONS_SQL_PATTERNS = [
  /\b(?:FROM|JOIN|INTO|UPDATE|DELETE\s+FROM|TABLE|ONLY|TRUNCATE|REFERENCES)\s+(?:public\.)?"?recall_daily_sessions"?\b/i,
  /\b(?:public\.)?"?recall_daily_sessions"?\s*\.\s*[a-z_][a-z0-9_]*\b/i,
  /\bto_regclass\s*\(\s*['"](?:public\.)?recall_daily_sessions['"]\s*\)/i,
] as const;

const LEARNER_SCOPED_RECALL_HELPERS = [
  'getCourseHomeRecallSummary',
  'getOrCreateDailyRecallSession',
  'recordRecallSurfaceAnswer',
  'getRecallQuestionContextForTutor',
  'updateRecallSessionNavigation',
  'skipRecallForToday',
] as const;

const LEARNER_SCOPED_HELPER_SET = new Set<string>(LEARNER_SCOPED_RECALL_HELPERS);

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

const SRC_DISK_FILES: readonly string[] = walkSourceFiles(SRC_ROOT);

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

function matchesRecallDailySessionsSql(text: string): boolean {
  return RECALL_DAILY_SESSIONS_SQL_PATTERNS.some((pattern) => pattern.test(text));
}

function isSingleExamScopedDailySessionsSql(sql: string): boolean {
  // Single-exam SELECT/UPDATE/DELETE filter (`exam_id = $...` or `rds.exam_id = ...`)
  if (/\b(?:[a-z_][a-z0-9_]*\.)?exam_id\s*=\s*(?!ANY\b)/i.test(sql)) {
    return true;
  }
  // INSERT specifying `exam_id` in its column list
  if (
    /\bINSERT\s+INTO\s+(?:public\.)?"?recall_daily_sessions"?\s*\([^)]*\bexam_id\b/i.test(sql)
  ) {
    return true;
  }
  return false;
}

function isCrossExamOpenExclusionSql(sql: string): boolean {
  return (
    /\bexam_id\s*=\s*ANY\s*\(/i.test(sql) &&
    /\bexam_id\s*<>/i.test(sql) &&
    /\blearner_id\s*=/i.test(sql) &&
    /\blocal_date\s*=/i.test(sql)
  );
}

function isOwnedSingleSessionExamLookupSql(sql: string): boolean {
  return (
    /\bSELECT\s+exam_id\b/i.test(sql) &&
    /\btutor_session_id\s*=/i.test(sql) &&
    /\blearner_id\s*=/i.test(sql)
  );
}

export interface RecallDailySessionsGuardViolation {
  readonly kind:
    | 'forbidden_table_access'
    | 'unscoped_daily_sessions_sql'
    | 'missing_exam_id_param'
    | 'missing_exam_id_at_callsite'
    | 'forbidden_active_release_pair';
  readonly file: string;
  readonly line: number;
  readonly enclosingFunction?: string | null;
  readonly message: string;
  readonly snippet: string;
}

function collapseSnippet(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > 140 ? `${collapsed.slice(0, 137)}...` : collapsed;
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

function extractExamIdParamStatus(fnNode: ts.FunctionLikeDeclaration): {
  declared: boolean;
  required: boolean;
} {
  for (const param of fnNode.parameters) {
    if (ts.isIdentifier(param.name) && param.name.text === 'examId') {
      return {
        declared: true,
        required:
          !param.questionToken && !param.initializer && !isNullableOrOptionalType(param.type),
      };
    }
    const typeNode = param.type;
    if (typeNode && ts.isTypeLiteralNode(typeNode)) {
      const paramOptional = Boolean(param.questionToken || param.initializer);
      for (const member of typeNode.members) {
        if (
          ts.isPropertySignature(member) &&
          member.name &&
          ts.isIdentifier(member.name) &&
          member.name.text === 'examId'
        ) {
          return {
            declared: true,
            required:
              !paramOptional && !member.questionToken && !isNullableOrOptionalType(member.type),
          };
        }
      }
    }
  }
  return { declared: false, required: false };
}

function analyzeRecallDailySessionsGuard(options?: {
  virtualFiles?: Readonly<Record<string, string>>;
}): {
  readonly scannedFiles: readonly string[];
  readonly violations: readonly RecallDailySessionsGuardViolation[];
} {
  const virtualFiles = options?.virtualFiles ?? {};
  const allFiles = Array.from(
    new Set([...SRC_DISK_FILES, ...Object.keys(virtualFiles)])
  ).sort();

  const readContent = (relPath: string): string =>
    Object.prototype.hasOwnProperty.call(virtualFiles, relPath)
      ? virtualFiles[relPath]
      : fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');

  const violations: RecallDailySessionsGuardViolation[] = [];

  for (const relPath of allFiles) {
    const content = readContent(relPath);
    const sf = ts.createSourceFile(
      relPath,
      content,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(relPath)
    );
    const reportedLines = new Set<string>();

    const checkSqlNode = (node: ts.Node, text: string) => {
      if (!matchesRecallDailySessionsSql(text)) return;

      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      const oneBasedLine = line + 1;
      const enclosingNames = getAllEnclosingFunctionNames(node);
      const nearestFn = enclosingNames[0] ?? null;

      if (relPath !== RECALL_SERVICE_PATH) {
        const key = `forbidden:${oneBasedLine}`;
        if (reportedLines.has(key)) return;
        reportedLines.add(key);
        violations.push({
          kind: 'forbidden_table_access',
          file: relPath,
          line: oneBasedLine,
          enclosingFunction: nearestFn,
          message: `Forbidden direct recall_daily_sessions SQL in ${relPath}:${oneBasedLine}${nearestFn ? ` (${nearestFn})` : ''} — allowed only in ${RECALL_SERVICE_PATH}.`,
          snippet: collapseSnippet(text),
        });
        return;
      }

      // Inside src/lib/recall/service.ts: require single-exam scoping except the 2 bounded exceptions.
      if (isSingleExamScopedDailySessionsSql(text)) {
        return;
      }
      if (
        enclosingNames.includes('selectDailyRecallForExam') &&
        isCrossExamOpenExclusionSql(text)
      ) {
        return;
      }
      if (
        enclosingNames.includes('getOwnedRecallDailySessionExamId') &&
        isOwnedSingleSessionExamLookupSql(text)
      ) {
        return;
      }

      const key = `unscoped:${oneBasedLine}`;
      if (reportedLines.has(key)) return;
      reportedLines.add(key);
      violations.push({
        kind: 'unscoped_daily_sessions_sql',
        file: relPath,
        line: oneBasedLine,
        enclosingFunction: nearestFn,
        message: `Unscoped recall_daily_sessions SQL in ${relPath}:${oneBasedLine}${nearestFn ? ` (${nearestFn})` : ''} — must filter/insert by exam_id (except selectDailyRecallForExam openExams exclusion and getOwnedRecallDailySessionExamId).`,
        snippet: collapseSnippet(text),
      });
    };

    const visit = (node: ts.Node) => {
      // Check call sites across src/ for learner-scoped recall helpers passing explicit `examId`
      if (ts.isCallExpression(node)) {
        let calledName: string | null = null;
        if (ts.isIdentifier(node.expression)) {
          calledName = node.expression.text;
        } else if (ts.isPropertyAccessExpression(node.expression)) {
          calledName = node.expression.name.text;
        }
        if (calledName && LEARNER_SCOPED_HELPER_SET.has(calledName)) {
          const firstArg = node.arguments[0];
          const hasExplicitExamIdProp =
            firstArg !== undefined &&
            ts.isObjectLiteralExpression(firstArg) &&
            firstArg.properties.some((prop) => {
              if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
                return ts.isIdentifier(prop.name) && prop.name.text === 'examId';
              }
              return false;
            });
          if (!hasExplicitExamIdProp) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            violations.push({
              kind: 'missing_exam_id_at_callsite',
              file: relPath,
              line: line + 1,
              enclosingFunction: getAllEnclosingFunctionNames(node)[0] ?? null,
              message: `Call to ${calledName} in ${relPath}:${line + 1} must pass an object literal with explicit examId.`,
              snippet: collapseSnippet(node.getText(sf)),
            });
          }
        }
      }

      // Check SQL string / template / concatenation literals
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateExpression(node)
      ) {
        const value = extractStaticStringValue(node);
        if (value !== null) {
          checkSqlNode(node, value);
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
          checkSqlNode(node, combined);
          return;
        }
      }

      ts.forEachChild(node, visit);
    };

    ts.forEachChild(sf, visit);
  }

  // Inspect src/lib/recall/service.ts declarations & forbidden exam-less release lookup
  const serviceContent = readContent(RECALL_SERVICE_PATH);
  const serviceSf = ts.createSourceFile(
    RECALL_SERVICE_PATH,
    serviceContent,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const serviceFns = new Map<string, { node: ts.FunctionLikeDeclaration; line: number }>();

  const collectServiceNodes = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const spec of clause.namedBindings.elements) {
          const imported = spec.propertyName?.text ?? spec.name.text;
          if (imported === 'getActiveReleasePair') {
            const { line } = serviceSf.getLineAndCharacterOfPosition(spec.getStart(serviceSf));
            violations.push({
              kind: 'forbidden_active_release_pair',
              file: RECALL_SERVICE_PATH,
              line: line + 1,
              message: `${RECALL_SERVICE_PATH}:${line + 1} must not import exam-less getActiveReleasePair; use activeReleaseForExam instead.`,
              snippet: collapseSnippet(node.getText(serviceSf)),
            });
          }
        }
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      const { line } = serviceSf.getLineAndCharacterOfPosition(node.getStart(serviceSf));
      serviceFns.set(node.name.text, { node, line: line + 1 });
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      const { line } = serviceSf.getLineAndCharacterOfPosition(node.getStart(serviceSf));
      serviceFns.set(node.name.text, { node: node.initializer, line: line + 1 });
    }
    ts.forEachChild(node, collectServiceNodes);
  };
  ts.forEachChild(serviceSf, collectServiceNodes);

  for (const helperName of LEARNER_SCOPED_RECALL_HELPERS) {
    const fn = serviceFns.get(helperName);
    if (!fn) {
      violations.push({
        kind: 'missing_exam_id_param',
        file: RECALL_SERVICE_PATH,
        line: 1,
        enclosingFunction: helperName,
        message: `Expected learner-scoped recall helper ${helperName} in ${RECALL_SERVICE_PATH}.`,
        snippet: helperName,
      });
      continue;
    }
    const status = extractExamIdParamStatus(fn.node);
    if (!status.declared) {
      violations.push({
        kind: 'missing_exam_id_param',
        file: RECALL_SERVICE_PATH,
        line: fn.line,
        enclosingFunction: helperName,
        message: `${helperName} in ${RECALL_SERVICE_PATH}:${fn.line} must declare an examId parameter.`,
        snippet: collapseSnippet(fn.node.parameters.map((p) => p.getText(serviceSf)).join(', ')),
      });
    } else if (!status.required) {
      violations.push({
        kind: 'missing_exam_id_param',
        file: RECALL_SERVICE_PATH,
        line: fn.line,
        enclosingFunction: helperName,
        message: `${helperName} in ${RECALL_SERVICE_PATH}:${fn.line} must require non-optional, non-nullable examId.`,
        snippet: collapseSnippet(fn.node.parameters.map((p) => p.getText(serviceSf)).join(', ')),
      });
    }
  }

  // Verify the two bounded exception functions exist in src/lib/recall/service.ts
  for (const expectedFn of ['selectDailyRecallForExam', 'getOwnedRecallDailySessionExamId']) {
    if (!serviceFns.has(expectedFn)) {
      violations.push({
        kind: 'unscoped_daily_sessions_sql',
        file: RECALL_SERVICE_PATH,
        line: 1,
        enclosingFunction: expectedFn,
        message: `Expected helper ${expectedFn} in ${RECALL_SERVICE_PATH}.`,
        snippet: expectedFn,
      });
    }
  }

  return {
    scannedFiles: allFiles,
    violations,
  };
}

function formatViolations(violations: readonly RecallDailySessionsGuardViolation[]): string {
  return violations.map((v) => `${v.message}\n  ${v.snippet}`).join('\n\n');
}

describe('recall_daily_sessions owning-module & exam-scoping static guard (#209)', () => {
  it('confines all recall_daily_sessions SQL to src/lib/recall/service.ts and enforces exam_id scoping and caller wiring across src/', () => {
    const analysis = analyzeRecallDailySessionsGuard();
    expect(analysis.scannedFiles.length).toBeGreaterThan(50);
    expect(analysis.violations, formatViolations(analysis.violations)).toEqual([]);
  });

  it('rejects direct recall_daily_sessions SQL in API routes or any file outside src/lib/recall/service.ts', () => {
    const analysis = analyzeRecallDailySessionsGuard({
      virtualFiles: {
        'src/app/api/recall/session/route.ts': [
          'export async function POST(pool: any, sessionId: string, learnerId: string) {',
          '  return pool.query(`SELECT exam_id FROM recall_daily_sessions WHERE tutor_session_id = $1 AND learner_id = $2`, [sessionId, learnerId]);',
          '}',
        ].join('\n'),
        'src/lib/course/leaked-recall.ts': [
          'export async function leaked(pool: any, learnerId: string) {',
          '  return pool.query("SELECT * FROM " + "recall_daily_sessions WHERE learner_id = $1", [learnerId]);',
          '}',
        ].join('\n'),
      },
    });

    const forbidden = analysis.violations.filter((v) => v.kind === 'forbidden_table_access');
    expect(forbidden.map((v) => ({ file: v.file, line: v.line }))).toEqual([
      { file: 'src/app/api/recall/session/route.ts', line: 2 },
      { file: 'src/lib/course/leaked-recall.ts', line: 2 },
    ]);
  });

  it('rejects unscoped recall_daily_sessions SQL inside service.ts outside the two bounded exceptions', () => {
    const analysis = analyzeRecallDailySessionsGuard({
      virtualFiles: {
        [RECALL_SERVICE_PATH]: [
          'async function selectDailyRecallForExam(db: any, learnerId: string, localDate: string, openExamIds: string[], examId: string) {',
          '  // Valid bounded exception #1:',
          '  await db.query(`SELECT exam_id, items_json FROM recall_daily_sessions WHERE learner_id = $1 AND local_date = $2 AND exam_id = ANY($3::text[]) AND exam_id <> $4`, [learnerId, localDate, openExamIds, examId]);',
          '  // Invalid: missing exam_id = ANY(...) openExams scope!',
          '  await db.query(`SELECT exam_id, items_json FROM recall_daily_sessions WHERE learner_id = $1 AND local_date = $2 AND exam_id <> $3`, [learnerId, localDate, examId]);',
          '}',
          'export async function getOwnedRecallDailySessionExamId(db: any, sessionId: string, learnerId: string) {',
          '  // Valid bounded exception #2:',
          '  return db.query(`SELECT exam_id FROM recall_daily_sessions WHERE tutor_session_id = $1 AND learner_id = $2 LIMIT 1`, [sessionId, learnerId]);',
          '}',
          'export async function getCourseHomeRecallSummary(params: { learnerId: string; examId: string }) {',
          '  // Invalid: unscoped read outside bounded exceptions',
          '  return params.learnerId && `SELECT items_json FROM recall_daily_sessions WHERE learner_id = $1 AND local_date = $2`;',
          '}',
          'export async function getOrCreateDailyRecallSession(params: { learnerId: string; examId: string }) { return params; }',
          'export async function recordRecallSurfaceAnswer(params: { learnerId: string; examId: string }) { return params; }',
          'export async function getRecallQuestionContextForTutor(params: { learnerId: string; examId: string }) { return params; }',
          'export async function updateRecallSessionNavigation(params: { learnerId: string; examId: string }) { return params; }',
          'export async function skipRecallForToday(params: { learnerId: string; examId: string }) { return params; }',
        ].join('\n'),
      },
    });

    const unscoped = analysis.violations.filter((v) => v.kind === 'unscoped_daily_sessions_sql');
    expect(
      unscoped.map((v) => ({ fn: v.enclosingFunction, line: v.line }))
    ).toEqual([
      { fn: 'selectDailyRecallForExam', line: 5 },
      { fn: 'getCourseHomeRecallSummary', line: 13 },
    ]);
  });

  it('rejects missing, optional, or nullable examId on ALL six learner-scoped helpers, callers omitting explicit examId, and exam-less getActiveReleasePair imports', () => {
    const analysis = analyzeRecallDailySessionsGuard({
      virtualFiles: {
        [RECALL_SERVICE_PATH]: [
          "import { getActiveReleasePair } from '@/lib/content/projections';",
          'async function selectDailyRecallForExam() { return getActiveReleasePair; }',
          'export async function getOwnedRecallDailySessionExamId(db: any, sessionId: string, learnerId: string) {',
          '  return db.query(`SELECT exam_id FROM recall_daily_sessions WHERE tutor_session_id = $1 AND learner_id = $2 LIMIT 1`, [sessionId, learnerId]);',
          '}',
          'export async function getCourseHomeRecallSummary(params: { learnerId: string }) { return params; }',
          'export async function getOrCreateDailyRecallSession(params: { learnerId: string; examId?: string }) { return params; }',
          'export async function recordRecallSurfaceAnswer(params: { learnerId: string; examId: string | undefined }) { return params; }',
          'export async function getRecallQuestionContextForTutor(params: { learnerId: string; examId?: string }) { return params; }',
          'export async function updateRecallSessionNavigation(params: { learnerId: string; examId?: string }) { return params; }',
          'export async function skipRecallForToday(params: { learnerId: string; examId?: string }) { return params; }',
        ].join('\n'),
        'src/app/api/recall/skip/route.ts': [
          "import { skipRecallForToday } from '@/lib/recall/service';",
          'export async function POST(opaqueParams: any) {',
          '  await skipRecallForToday({ learnerId: "l1" });',
          '  return skipRecallForToday(opaqueParams);',
          '}',
        ].join('\n'),
      },
    });

    expect(
      analysis.violations.filter((v) => v.kind === 'forbidden_active_release_pair')
    ).toHaveLength(1);
    expect(
      analysis.violations
        .filter((v) => v.kind === 'missing_exam_id_param')
        .map((v) => v.enclosingFunction)
    ).toEqual([
      'getCourseHomeRecallSummary',
      'getOrCreateDailyRecallSession',
      'recordRecallSurfaceAnswer',
      'getRecallQuestionContextForTutor',
      'updateRecallSessionNavigation',
      'skipRecallForToday',
    ]);
    expect(
      analysis.violations
        .filter((v) => v.kind === 'missing_exam_id_at_callsite')
        .map((v) => ({ file: v.file, line: v.line }))
    ).toEqual([
      { file: 'src/app/api/recall/skip/route.ts', line: 3 },
      { file: 'src/app/api/recall/skip/route.ts', line: 4 },
    ]);
  });
});
