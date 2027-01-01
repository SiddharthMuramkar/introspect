import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.join(REPO_ROOT, 'src');

const FORBIDDEN_CLIENT_TARGETS = [
  'src/lib/content/ccar-p-contract.ts',
  'src/lib/content/ccdv-p-contract.ts',
  'src/lib/content/exam-contracts.ts',
  'src/lib/content/exam-registry.ts',
  'src/lib/content/exam-visibility.ts',
  'src/lib/content/topic-source-blocks.ts',
] as const;

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] as const;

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

/**
 * Checks for a genuine top-of-file directive prologue (`'use client'` or `'use server'`),
 * ignoring comments and ignoring strings inside normal runtime statements.
 */
function hasDirectivePrologue(sourceFile: ts.SourceFile, directive: 'use client' | 'use server'): boolean {
  for (const stmt of sourceFile.statements) {
    if (!ts.isExpressionStatement(stmt) || !ts.isStringLiteral(stmt.expression)) {
      break;
    }
    if (stmt.expression.text === directive) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts ONLY runtime module import/re-export specifiers from a TypeScript/JavaScript source file.
 * Skips type-only edges:
 * - `import type ... from '...'`
 * - `import { type A, type B } from '...'`
 * - `export type ... from '...'`
 * - `export { type A, type B } from '...'`
 * - `typeof import('...')` (parsed as `ImportTypeNode`, never a runtime `CallExpression`)
 *
 * Captures all runtime edges:
 * - value `import` (default, namespace, named with >=1 non-type specifier, side-effect `import '...'`)
 * - value re-exports (`export * from '...'`, `export * as ns from '...'`, `export { val } from '...'`)
 * - dynamic `import('...')`, `require('...')`, and `import x = require('...')`
 */
function extractRuntimeImportSpecifiers(sourceFile: ts.SourceFile): string[] {
  const specifiers: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (!clause) {
        // Side-effect import: `import './mod'`
        specifiers.push(node.moduleSpecifier.text);
      } else if (!clause.isTypeOnly) {
        const hasDefault = Boolean(clause.name);
        const bindings = clause.namedBindings;
        if (!bindings) {
          // Default-only import: `import Foo from './mod'`
          if (hasDefault) {
            specifiers.push(node.moduleSpecifier.text);
          }
        } else if (ts.isNamespaceImport(bindings)) {
          // `import * as ns from './mod'`
          specifiers.push(node.moduleSpecifier.text);
        } else if (ts.isNamedImports(bindings)) {
          // Skip ONLY if there is no default import AND there is at least one named specifier
          // and EVERY named specifier is `type`-only (`import { type A, type B } from '...'`).
          const allInlineTypeOnly =
            !hasDefault &&
            bindings.elements.length > 0 &&
            bindings.elements.every((el) => el.isTypeOnly);
          if (!allInlineTypeOnly) {
            specifiers.push(node.moduleSpecifier.text);
          }
        }
      }
      return;
    }

    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      if (!node.isTypeOnly) {
        const clause = node.exportClause;
        if (clause && ts.isNamedExports(clause)) {
          const allInlineTypeOnly =
            clause.elements.length > 0 && clause.elements.every((el) => el.isTypeOnly);
          if (!allInlineTypeOnly) {
            specifiers.push(node.moduleSpecifier.text);
          }
        } else {
          // `export * from '...'` or `export * as ns from '...'`
          specifiers.push(node.moduleSpecifier.text);
        }
      }
      return;
    }

    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text);
      return;
    }

    if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0];
      const literalSpec =
        ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg)
          ? firstArg.text
          : null;
      if (literalSpec !== null) {
        const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
        const isRequireCall = ts.isIdentifier(node.expression) && node.expression.text === 'require';
        if (isDynamicImport || isRequireCall) {
          specifiers.push(literalSpec);
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sourceFile, visit);
  return specifiers;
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

export interface ClientImportViolation {
  readonly entry: string;
  readonly target: string;
  readonly chain: readonly string[];
}

export interface ClientImportGraphAnalysis {
  readonly clientEntries: readonly string[];
  readonly serverActionBoundariesHit: readonly string[];
  readonly violations: readonly ClientImportViolation[];
}

const DISK_FILES_CACHE = walkSourceFiles(SRC_ROOT);
const DISK_FILE_SET = new Set(DISK_FILES_CACHE);
const DISK_PARSED_CACHE = new Map<
  string,
  {
    isUseClient: boolean;
    isUseServer: boolean;
    runtimeSpecifiers: string[];
  }
>();

function parseDiskModule(relPath: string) {
  const cached = DISK_PARSED_CACHE.get(relPath);
  if (cached) return cached;
  const abs = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  const content = fs.readFileSync(abs, 'utf8');
  const sf = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(relPath)
  );
  const parsed = {
    isUseClient: hasDirectivePrologue(sf, 'use client'),
    isUseServer: hasDirectivePrologue(sf, 'use server'),
    runtimeSpecifiers: extractRuntimeImportSpecifiers(sf),
  };
  DISK_PARSED_CACHE.set(relPath, parsed);
  return parsed;
}

/**
 * Walks the runtime module import graph starting from every `'use client'` file in `src/`
 * (plus any virtual overlay files keyed by repo-relative POSIX paths), stopping at `'use server'`
 * Server Action boundaries and skipping type-only edges.
 */
function analyzeClientRuntimeImportGraph(options?: {
  forbiddenTargets?: readonly string[];
  virtualFiles?: Readonly<Record<string, string>>;
}): ClientImportGraphAnalysis {
  const forbiddenSet = new Set(options?.forbiddenTargets ?? FORBIDDEN_CLIENT_TARGETS);
  const virtualFiles = options?.virtualFiles ?? {};

  const allFileSet = new Set<string>([...DISK_FILES_CACHE, ...Object.keys(virtualFiles)]);

  const fileExists = (relPath: string): boolean => {
    if (Object.prototype.hasOwnProperty.call(virtualFiles, relPath)) return true;
    return DISK_FILE_SET.has(relPath);
  };

  const virtualParsedCache = new Map<
    string,
    {
      isUseClient: boolean;
      isUseServer: boolean;
      runtimeSpecifiers: string[];
    }
  >();

  const parseModule = (relPath: string) => {
    if (Object.prototype.hasOwnProperty.call(virtualFiles, relPath)) {
      const cached = virtualParsedCache.get(relPath);
      if (cached) return cached;
      const sf = ts.createSourceFile(
        relPath,
        virtualFiles[relPath],
        ts.ScriptTarget.Latest,
        true,
        getScriptKind(relPath)
      );
      const parsed = {
        isUseClient: hasDirectivePrologue(sf, 'use client'),
        isUseServer: hasDirectivePrologue(sf, 'use server'),
        runtimeSpecifiers: extractRuntimeImportSpecifiers(sf),
      };
      virtualParsedCache.set(relPath, parsed);
      return parsed;
    }
    return parseDiskModule(relPath);
  };

  const resolveLocalModule = (fromRelPath: string, specifier: string): string | null => {
    let baseRel: string;
    if (specifier.startsWith('@/')) {
      baseRel = `src/${specifier.slice(2)}`;
    } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const fromDir = path.posix.dirname(fromRelPath);
      baseRel = path.posix.normalize(path.posix.join(fromDir, specifier));
    } else {
      // External package import (react, next/*, zod, etc.)
      return null;
    }

    const candidates: string[] = [baseRel];
    // TypeScript ESM specifier mapping (e.g. `./foo.js` -> `./foo.ts`)
    if (baseRel.endsWith('.js') || baseRel.endsWith('.mjs') || baseRel.endsWith('.cjs')) {
      const stem = baseRel.replace(/\.(?:m|c)?js$/, '');
      candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
    }
    for (const ext of SOURCE_EXTENSIONS) {
      candidates.push(`${baseRel}${ext}`);
    }
    for (const ext of SOURCE_EXTENSIONS) {
      candidates.push(`${baseRel}/index${ext}`);
    }

    for (const candidate of candidates) {
      if (fileExists(candidate)) {
        return candidate;
      }
    }
    return null;
  };

  const clientEntries: string[] = [];
  for (const relPath of [...allFileSet].sort()) {
    const parsed = parseModule(relPath);
    if (parsed?.isUseClient) {
      clientEntries.push(relPath);
    }
  }

  const violations: ClientImportViolation[] = [];
  const serverActionBoundariesHit = new Set<string>();

  for (const entry of clientEntries) {
    // BFS per client entrypoint so every reported violation shows the shortest exact chain.
    const queue: Array<{ file: string; chain: string[] }> = [{ file: entry, chain: [entry] }];
    const visited = new Set<string>([entry]);
    const reportedTargetsForEntry = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift()!;
      const parsed = parseModule(current.file);
      if (!parsed) continue;

      for (const spec of parsed.runtimeSpecifiers) {
        const resolved = resolveLocalModule(current.file, spec);
        if (!resolved) continue;

        const targetParsed = parseModule(resolved);
        if (targetParsed?.isUseServer) {
          // Next.js replaces `'use server'` imports from client modules with RPC stubs;
          // server-side imports inside Server Action files never enter browser bundles.
          serverActionBoundariesHit.add(resolved);
          continue;
        }

        const nextChain = [...current.chain, resolved];
        if (forbiddenSet.has(resolved)) {
          if (!reportedTargetsForEntry.has(resolved)) {
            reportedTargetsForEntry.add(resolved);
            violations.push({
              entry,
              target: resolved,
              chain: nextChain,
            });
          }
          continue;
        }

        if (!visited.has(resolved)) {
          visited.add(resolved);
          queue.push({ file: resolved, chain: nextChain });
        }
      }
    }
  }

  return {
    clientEntries,
    serverActionBoundariesHit: [...serverActionBoundariesHit].sort(),
    violations,
  };
}

function formatViolations(violations: readonly ClientImportViolation[]): string {
  return violations
    .map((v) => `Forbidden client runtime import of ${v.target}:\n  ${v.chain.join(' -> ')}`)
    .join('\n\n');
}

describe('Client bundle isolation guard for exam-contracts, exam-registry & exam-visibility (#204, #206)', () => {
  it('ensures no "use client" module reaches exam-contracts.ts, exam-registry.ts, or exam-visibility.ts at runtime', () => {
    const analysis = analyzeClientRuntimeImportGraph();
    expect(analysis.clientEntries.length).toBeGreaterThan(0);
    expect(analysis.violations, formatViolations(analysis.violations)).toEqual([]);
  });

  it('ensures no "use client" module reaches src/lib/content/schemas.ts at runtime after SCENARIO_ARCHETYPES extraction', () => {
    const analysis = analyzeClientRuntimeImportGraph({
      forbiddenTargets: ['src/lib/content/schemas.ts'],
    });
    expect(analysis.clientEntries.length).toBeGreaterThan(0);
    expect(analysis.violations, formatViolations(analysis.violations)).toEqual([]);
  });

  it('fails with the full runtime import chain on direct client imports of exam-contracts or exam-registry', () => {
    const directContracts = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/components/__test_leak_contracts.tsx': `
          'use client';
          import { getDefaultCcarFContract } from '@/lib/content/exam-contracts';
          export function Leak() { return String(getDefaultCcarFContract().examCode); }
        `,
      },
    });
    expect(directContracts.violations).toEqual([
      {
        entry: 'src/components/__test_leak_contracts.tsx',
        target: 'src/lib/content/exam-contracts.ts',
        chain: [
          'src/components/__test_leak_contracts.tsx',
          'src/lib/content/exam-contracts.ts',
        ],
      },
    ]);

    const directRegistry = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/components/__test_leak_registry.tsx': `
          "use client";
          import { normalizeExamCode } from '@/lib/content/exam-registry';
          export function Leak() { return normalizeExamCode('ccar-f'); }
        `,
      },
    });
    expect(directRegistry.violations).toEqual([
      {
        entry: 'src/components/__test_leak_registry.tsx',
        target: 'src/lib/content/exam-registry.ts',
        chain: [
          'src/components/__test_leak_registry.tsx',
          'src/lib/content/exam-registry.ts',
        ],
      },
    ]);

    const directVisibility = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/components/__test_leak_visibility.tsx': `
          'use client';
          import { openExams } from '@/lib/content/exam-visibility';
          export function Leak() { return String(typeof openExams); }
        `,
      },
    });
    expect(directVisibility.violations).toEqual([
      {
        entry: 'src/components/__test_leak_visibility.tsx',
        target: 'src/lib/content/exam-visibility.ts',
        chain: [
          'src/components/__test_leak_visibility.tsx',
          'src/lib/content/exam-visibility.ts',
        ],
      },
    ]);
  });

  it('fails with the full runtime import chain on transitive leaks via learner-copy.ts or scenario-labels.ts', () => {
    const learnerCopySource = fs.readFileSync(
      path.join(REPO_ROOT, 'src/lib/course/learner-copy.ts'),
      'utf8'
    );
    const viaLearnerCopyRegistry = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/lib/course/learner-copy.ts': `import { type ExamCode, normalizeExamCode } from '@/lib/content/exam-registry';\n${learnerCopySource}\nexport const __leak: (raw: string) => ExamCode = normalizeExamCode;\n`,
      },
    });
    expect(viaLearnerCopyRegistry.violations.length).toBeGreaterThan(0);
    const navigatorLeak = viaLearnerCopyRegistry.violations.find(
      (v) => v.entry === 'src/components/course/CourseCurriculumNavigator.tsx'
    );
    expect(navigatorLeak).toEqual({
      entry: 'src/components/course/CourseCurriculumNavigator.tsx',
      target: 'src/lib/content/exam-registry.ts',
      chain: [
        'src/components/course/CourseCurriculumNavigator.tsx',
        'src/lib/course/learner-copy.ts',
        'src/lib/content/exam-registry.ts',
      ],
    });

    const viaLearnerCopyContracts = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/lib/course/learner-copy.ts': `import { getDefaultCcarFContract } from '@/lib/content/exam-contracts';\n${learnerCopySource}\nexport const __leak = getDefaultCcarFContract;\n`,
      },
    });
    const navigatorContractLeak = viaLearnerCopyContracts.violations.find(
      (v) => v.entry === 'src/components/course/CourseCurriculumNavigator.tsx'
    );
    expect(navigatorContractLeak).toEqual({
      entry: 'src/components/course/CourseCurriculumNavigator.tsx',
      target: 'src/lib/content/exam-contracts.ts',
      chain: [
        'src/components/course/CourseCurriculumNavigator.tsx',
        'src/lib/course/learner-copy.ts',
        'src/lib/content/exam-contracts.ts',
      ],
    });

    const viaLearnerCopyVisibility = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/lib/course/learner-copy.ts': `import { requireExam } from '@/lib/content/exam-visibility';\n${learnerCopySource}\nexport const __leak = requireExam;\n`,
      },
    });
    const navigatorVisibilityLeak = viaLearnerCopyVisibility.violations.find(
      (v) => v.entry === 'src/components/course/CourseCurriculumNavigator.tsx'
    );
    expect(navigatorVisibilityLeak).toEqual({
      entry: 'src/components/course/CourseCurriculumNavigator.tsx',
      target: 'src/lib/content/exam-visibility.ts',
      chain: [
        'src/components/course/CourseCurriculumNavigator.tsx',
        'src/lib/course/learner-copy.ts',
        'src/lib/content/exam-visibility.ts',
      ],
    });

    const scenarioLabelsSource = fs.readFileSync(
      path.join(REPO_ROOT, 'src/lib/assessments/scenario-labels.ts'),
      'utf8'
    );
    const viaScenarioLabels = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/lib/assessments/scenario-labels.ts': `import { getDefaultCcarFContract } from '@/lib/content/exam-contracts';\n${scenarioLabelsSource}\nexport const __leak = getDefaultCcarFContract;\n`,
      },
    });
    expect(viaScenarioLabels.violations.length).toBeGreaterThan(0);
    const mockRunnerLeak = viaScenarioLabels.violations.find(
      (v) => v.entry === 'src/components/mocks/MockExamRunner.tsx'
    );
    expect(mockRunnerLeak).toEqual({
      entry: 'src/components/mocks/MockExamRunner.tsx',
      target: 'src/lib/content/exam-contracts.ts',
      chain: [
        'src/components/mocks/MockExamRunner.tsx',
        'src/lib/assessments/scenario-labels.ts',
        'src/lib/content/exam-contracts.ts',
      ],
    });

    // Multi-hop transitive chain: client -> scenario-labels -> schemas -> exam-registry
    const schemasSource = fs.readFileSync(
      path.join(REPO_ROOT, 'src/lib/content/schemas.ts'),
      'utf8'
    );
    const multiHop = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/lib/assessments/scenario-labels.ts': scenarioLabelsSource.replace(
          "@/lib/content/scenario-archetypes",
          "@/lib/content/schemas"
        ),
        'src/lib/content/schemas.ts': `import { examOfId } from './exam-registry';\n${schemasSource}\nexport const __leak = examOfId;\n`,
      },
    });
    const multiHopViolation = multiHop.violations.find(
      (v) => v.entry === 'src/components/mocks/MockExamRunner.tsx'
    );
    expect(multiHopViolation).toEqual({
      entry: 'src/components/mocks/MockExamRunner.tsx',
      target: 'src/lib/content/exam-registry.ts',
      chain: [
        'src/components/mocks/MockExamRunner.tsx',
        'src/lib/assessments/scenario-labels.ts',
        'src/lib/content/schemas.ts',
        'src/lib/content/exam-registry.ts',
      ],
    });
  });

  it('catches runtime re-exports and dynamic imports while skipping type-only edges and stopping at "use server" boundaries', () => {
    // 1. Runtime re-export and dynamic import MUST fail
    const reExportAndDynamic = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/components/__test_reexport_client.tsx': `
          'use client';
          import { leaked } from '@/lib/course/__test_reexport_helper';
          export function C() { return String(leaked); }
        `,
        'src/lib/course/__test_reexport_helper.ts': `
          export { normalizeExamCode as leaked } from '@/lib/content/exam-registry';
        `,
        'src/components/__test_dynamic_client.tsx': `
          'use client';
          export async function load() { return import('@/lib/content/exam-contracts'); }
        `,
        'src/components/__test_dynamic_visibility.tsx': `
          'use client';
          export async function load() { return import('@/lib/content/exam-visibility'); }
        `,
      },
    });
    expect(reExportAndDynamic.violations).toEqual([
      {
        entry: 'src/components/__test_dynamic_client.tsx',
        target: 'src/lib/content/exam-contracts.ts',
        chain: [
          'src/components/__test_dynamic_client.tsx',
          'src/lib/content/exam-contracts.ts',
        ],
      },
      {
        entry: 'src/components/__test_dynamic_visibility.tsx',
        target: 'src/lib/content/exam-visibility.ts',
        chain: [
          'src/components/__test_dynamic_visibility.tsx',
          'src/lib/content/exam-visibility.ts',
        ],
      },
      {
        entry: 'src/components/__test_reexport_client.tsx',
        target: 'src/lib/content/exam-registry.ts',
        chain: [
          'src/components/__test_reexport_client.tsx',
          'src/lib/course/__test_reexport_helper.ts',
          'src/lib/content/exam-registry.ts',
        ],
      },
    ]);

    // 2. Type-only edges MUST be skipped
    const typeOnly = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/components/__test_type_only.tsx': `
          'use client';
          import type { ExamContract } from '@/lib/content/exam-contracts';
          import { type ExamCode, type ExamRegistryEntry } from '@/lib/content/exam-registry';
          import type { ExamContext, ExamViewer } from '@/lib/content/exam-visibility';
          export type { ExamContract } from '@/lib/content/exam-contracts';
          export { type ExamCode } from '@/lib/content/exam-registry';
          export type { ExamContext } from '@/lib/content/exam-visibility';
          export type Alias = typeof import('@/lib/content/exam-contracts').getDefaultCcarFContract;
          export function ok(code: ExamCode, c: ExamContract, e: ExamRegistryEntry, ctx: ExamContext, v: ExamViewer) {
            return Boolean(code && c && e && ctx && v);
          }
        `,
      },
    });
    expect(typeOnly.violations).toEqual([]);

    // 3. 'use server' Server Action boundaries (such as src/app/(auth)/actions.ts) MUST stop traversal
    const authActionsSource = fs.readFileSync(
      path.join(REPO_ROOT, 'src/app/(auth)/actions.ts'),
      'utf8'
    );
    const serverActionBoundary = analyzeClientRuntimeImportGraph({
      virtualFiles: {
        'src/app/(auth)/actions.ts': authActionsSource.replace(
          "'use server';",
          "'use server';\nimport { normalizeExamCode } from '@/lib/content/exam-registry';\nimport { getDefaultCcarFContract } from '@/lib/content/exam-contracts';\nimport { openExams } from '@/lib/content/exam-visibility';\nvoid normalizeExamCode;\nvoid getDefaultCcarFContract;\nvoid openExams;"
        ),
      },
    });
    expect(serverActionBoundary.serverActionBoundariesHit).toContain('src/app/(auth)/actions.ts');
    expect(serverActionBoundary.violations).toEqual([]);
  });

  it('does not import Next.js "server-only" and runs cleanly under tsx and pnpm content:cli --help', () => {
    for (const relPath of FORBIDDEN_CLIENT_TARGETS) {
      const content = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
      expect(content).not.toMatch(/['"]server-only['"]/);
    }

    // Verify `tsx` loads exam-registry, exam-contracts, exam-visibility, and drift monitor without throwing a `server-only` error
    const tsxBin = path.join(REPO_ROOT, 'node_modules/.bin/tsx');
    const directProbe = execFileSync(
      tsxBin,
      [
        '-e',
        [
          "import { normalizeExamCode } from './src/lib/content/exam-registry';",
          "import { getDefaultCcarFContract, listProductionExamContracts } from './src/lib/content/exam-contracts';",
          "import { normalizeGuideVersion, canViewerOpenHiddenCourses, openExams, requireExam, examOfAttempt, activeReleaseForExam } from './src/lib/content/exam-visibility';",
          "import { runDriftMonitorCli } from './src/lib/pinecone/drift';",
          "const code = normalizeExamCode('CCAR-F');",
          'const contract = getDefaultCcarFContract();',
          'const prod = listProductionExamContracts();',
          "const stripped = normalizeGuideVersion('v1.2');",
          'const visitorHidden = canViewerOpenHiddenCourses(null);',
          'const allFns = [openExams, requireExam, examOfAttempt, activeReleaseForExam, runDriftMonitorCli].every((fn) => typeof fn === "function");',
          'console.log(JSON.stringify({ code, guideVersion: contract.guideVersion, prodCount: prod.length, stripped, visitorHidden, allFns }));',
        ].join(' '),
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'development' },
      }
    );
    expect(JSON.parse(directProbe.trim())).toEqual({
      code: 'ccar-f',
      guideVersion: '1.2',
      prodCount: 4,
      stripped: '1.2',
      visitorHidden: false,
      allFns: true,
    });

    // Verify `pnpm content:cli --help` runs cleanly under tsx
    const cliHelp = execFileSync(tsxBin, ['scripts/content-cli.ts', '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development' },
    });
    expect(cliHelp).toContain('Usage:');
  });
});
